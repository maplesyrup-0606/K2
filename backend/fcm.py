"""Firebase Cloud Messaging (HTTP v1) delivery for the native apps.

Web Push (helpers._send_push_sync) covers browsers; the iOS and Android
shells register an FCM token instead (models.NativePushToken) and get their
notifications through here. One Firebase project serves both platforms —
Firebase forwards to APNs for iOS — so there is one credential to manage:
FIREBASE_SERVICE_ACCOUNT_JSON, either the JSON itself or a path to it.

Access tokens are minted from the service account with a signed JWT (no
google-auth dependency; Authlib is already here) and cached until expiry.
"""
import json
import os
import time

import requests
from authlib.jose import jwt

from extensions import db

FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging'
DEFAULT_TOKEN_URL = 'https://oauth2.googleapis.com/token'
HTTP_TIMEOUT_SECONDS = 10
# Indirection so tests can swap the transport without touching `requests`.
_post = requests.post
_access_token = {'value': None, 'expires_at': 0.0}


def is_configured():
    return bool(os.getenv('FIREBASE_SERVICE_ACCOUNT_JSON'))


def _service_account():
    raw = os.getenv('FIREBASE_SERVICE_ACCOUNT_JSON', '').strip()
    if not raw:
        return None
    if raw.startswith('{'):
        return json.loads(raw)
    with open(raw, encoding='utf-8') as handle:
        return json.load(handle)


def _access_token_for(account):
    now = time.time()
    if _access_token['value'] and now < _access_token['expires_at'] - 60:
        return _access_token['value']
    token_url = account.get('token_uri') or DEFAULT_TOKEN_URL
    assertion = jwt.encode(
        {'alg': 'RS256', 'typ': 'JWT', 'kid': account.get('private_key_id')},
        {
            'iss': account['client_email'],
            'scope': FCM_SCOPE,
            'aud': token_url,
            'iat': int(now),
            'exp': int(now) + 3600,
        },
        account['private_key'],
    ).decode()
    response = _post(
        token_url,
        data={'grant_type': 'urn:ietf:params:oauth:grant-type:jwt-bearer', 'assertion': assertion},
        timeout=HTTP_TIMEOUT_SECONDS,
    )
    response.raise_for_status()
    body = response.json()
    _access_token['value'] = body['access_token']
    _access_token['expires_at'] = now + int(body.get('expires_in', 3600))
    return _access_token['value']


ANDROID_CHANNEL_ID = 'k2_default'


def _message(token, title, body, url, tag):
    data = {key: value for key, value in (('url', url), ('tag', tag)) if value}
    message = {
        'token': token,
        'notification': {'title': title, 'body': body},
        'data': data,
        'apns': {'payload': {'aps': {'sound': 'default', 'thread-id': tag or 'k2'}}},
        # channel_id must match the channel the app creates (lib/nativePush.js);
        # an unknown id would send the notification to Firebase's fallback channel.
        'android': {'priority': 'HIGH', 'notification': {'channel_id': ANDROID_CHANNEL_ID, **({'tag': tag} if tag else {})}},
    }
    return {'message': message}


def send_to_tokens(rows, title, body, url=None, tag=None):
    """Delivers one notification to each NativePushToken row. Rows FCM
    reports as gone (uninstalled app, rotated token) are deleted so they
    stop costing a request each time. Returns the number delivered. Never
    raises: this runs on the background push thread."""
    try:
        account = _service_account()
    except (OSError, ValueError) as error:
        print(f'[push] native skipped — FIREBASE_SERVICE_ACCOUNT_JSON unreadable: {error}')
        return 0
    if account is None:
        print('[push] native skipped — FIREBASE_SERVICE_ACCOUNT_JSON not set')
        return 0
    try:
        access_token = _access_token_for(account)
    except (requests.RequestException, KeyError, ValueError) as error:
        print(f'[push] could not get an FCM access token: {error}')
        return 0

    endpoint = f"https://fcm.googleapis.com/v1/projects/{account['project_id']}/messages:send"
    delivered = 0
    for row in rows:
        try:
            response = _post(
                endpoint,
                json=_message(row.token, title, body, url, tag),
                headers={'Authorization': f'Bearer {access_token}'},
                timeout=HTTP_TIMEOUT_SECONDS,
            )
        except requests.RequestException as error:
            print(f'[push] fcm send failed for user {row.user_id}: {error}')
            continue
        if response.ok:
            delivered += 1
        elif response.status_code == 404 or 'UNREGISTERED' in response.text:
            db.session.delete(row)
            db.session.commit()
        else:
            print(f'[push] fcm {response.status_code} for user {row.user_id}: {response.text[:200]}')
    return delivered
