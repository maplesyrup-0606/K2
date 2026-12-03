"""Verifying the ID tokens the native apps get from Google / Apple sign-in.

On the web the OAuth round-trip happens on our server (routes_auth, via
Authlib). Inside the Capacitor shells Google refuses to run OAuth in a web
view, so the device signs in with the platform SDK and hands us an OpenID
Connect ID token. Everything here is "do not trust that token until proven":
signature against the provider's published keys, issuer, audience (our
client ids), expiry.
"""
import base64
import json
import os
import time

import requests
from authlib.jose import JsonWebKey, JsonWebToken
from authlib.jose.errors import JoseError

GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs'
APPLE_JWKS_URL = 'https://appleid.apple.com/auth/keys'
GOOGLE_ISSUERS = ('https://accounts.google.com', 'accounts.google.com')
APPLE_ISSUERS = ('https://appleid.apple.com',)
# Native Sign in with Apple puts the app's bundle id in `aud`, not the
# Services ID the web flow uses.
DEFAULT_APPLE_NATIVE_CLIENT_ID = 'com.k2bouldering.app'
JWKS_TTL_SECONDS = 3600
JWKS_TIMEOUT_SECONDS = 10

# url -> (fetched_at, KeySet). Providers rotate keys rarely; a kid we don't
# know triggers one refetch (see _decode).
_jwks_cache = {}


class NativeTokenError(Exception):
    """The token is missing, malformed, forged, expired, or for someone else."""


def _fetch_jwks(url):
    response = requests.get(url, timeout=JWKS_TIMEOUT_SECONDS)
    response.raise_for_status()
    return response.json()


def _kid_of(token):
    """The `kid` from a compact JWS header, or None if it cannot be read."""
    try:
        header = token.split('.')[0]
        padded = header + '=' * (-len(header) % 4)
        return json.loads(base64.urlsafe_b64decode(padded)).get('kid')
    except (ValueError, AttributeError, IndexError):
        return None


def _key_set(url, force_refresh=False):
    cached = _jwks_cache.get(url)
    if cached is not None and not force_refresh and time.time() - cached[0] < JWKS_TTL_SECONDS:
        return cached[1]
    key_set = JsonWebKey.import_key_set(_fetch_jwks(url))
    _jwks_cache[url] = (time.time(), key_set)
    return key_set


def _split_env_list(name):
    return [value.strip() for value in os.getenv(name, '').split(',') if value.strip()]


def google_audiences():
    """Every Google client id that may appear in `aud`: the web client (also
    used by Android and as iOS's server client id) plus any extra native ids."""
    audiences = _split_env_list('GOOGLE_NATIVE_CLIENT_IDS')
    web_client = os.getenv('GOOGLE_CLIENT_ID')
    if web_client:
        audiences.append(web_client)
    return sorted(set(audiences))


def apple_audiences():
    audiences = {os.getenv('APPLE_NATIVE_CLIENT_ID', DEFAULT_APPLE_NATIVE_CLIENT_ID)}
    services_id = os.getenv('APPLE_CLIENT_ID')
    if services_id:
        audiences.add(services_id)
    return sorted(audience for audience in audiences if audience)


def _decode(token, jwks_url, issuers, audiences):
    if not audiences:
        raise NativeTokenError('sign-in provider is not configured on the server')
    jwt = JsonWebToken(['RS256'])
    claims_options = {
        'iss': {'essential': True, 'values': list(issuers)},
        'aud': {'essential': True, 'values': list(audiences)},
        'exp': {'essential': True},
        'sub': {'essential': True},
    }
    try:
        key_set = _key_set(jwks_url)
        kid = _kid_of(token)
        # Key rotation: a kid we have never seen justifies one refetch. Any
        # other failure (garbage token, bad signature) must not, or every
        # rejected sign-in would cost an outbound request to the provider.
        if kid is not None and all(getattr(key, 'kid', None) != kid for key in key_set.keys):
            key_set = _key_set(jwks_url, force_refresh=True)
        claims = jwt.decode(token, key_set, claims_options=claims_options)
        claims.validate()
    except (JoseError, ValueError, requests.RequestException) as error:
        raise NativeTokenError(str(error) or error.__class__.__name__) from error
    return claims


def _email_verified(claims):
    # Google emits a boolean; Apple a boolean or the string "true".
    value = claims.get('email_verified', True)
    return value not in (False, 'false', 'False')


def verify_google_id_token(token):
    """Returns {'sub', 'email', 'name', 'picture'} or raises NativeTokenError."""
    claims = _decode(token, GOOGLE_JWKS_URL, GOOGLE_ISSUERS, google_audiences())
    email = claims.get('email')
    if not email or not _email_verified(claims):
        raise NativeTokenError('Google account has no verified email')
    return {
        'sub': claims['sub'],
        'email': email,
        'name': claims.get('name'),
        'picture': claims.get('picture'),
    }


def verify_apple_id_token(token):
    """Returns {'sub', 'email'} or raises NativeTokenError. Apple never puts a
    name in the token; the client passes it separately on first sign-in."""
    claims = _decode(token, APPLE_JWKS_URL, APPLE_ISSUERS, apple_audiences())
    email = claims.get('email')
    if not email or not _email_verified(claims):
        raise NativeTokenError('Apple account has no verified email')
    return {'sub': claims['sub'], 'email': email}
