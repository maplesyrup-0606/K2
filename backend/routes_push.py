import os
from datetime import datetime, timezone
from urllib.parse import urlsplit

from flask import Blueprint, request
from flask_login import current_user, login_required

from extensions import db
from models import NativePushToken, PushSubscription

NATIVE_PLATFORMS = ('ios', 'android')
NATIVE_TOKEN_MAX_LEN = 512

push_bp = Blueprint('push', __name__)

# The server later POSTs to whatever endpoint a client registers (see
# helpers._send_push_sync), with VAPID auth headers attached. Without a host
# check that is a server-side request to an attacker-chosen URL — including
# other containers on the docker network. Browsers only ever hand out
# endpoints on their vendor's push service, so an allow-list is cheap.
PUSH_SERVICE_HOSTS = frozenset({
    'fcm.googleapis.com',                   # Chrome, Edge (Chromium), Brave, Opera, Samsung
    'updates.push.services.mozilla.com',    # Firefox
})
PUSH_SERVICE_HOST_SUFFIXES = (
    '.push.apple.com',                      # Safari (web.push.apple.com)
    '.notify.windows.com',                  # Edge (WNS)
    '.push.services.mozilla.com',           # Firefox regional
)


def _is_known_push_service(endpoint):
    try:
        parts = urlsplit(endpoint)
    except ValueError:
        return False
    host = (parts.hostname or '').lower()
    if parts.scheme != 'https' or not host:
        return False
    return host in PUSH_SERVICE_HOSTS or host.endswith(PUSH_SERVICE_HOST_SUFFIXES)


@push_bp.route('/api/push/public-key', methods=['GET'])
@login_required
def push_public_key():
    public_key = os.getenv('VAPID_PUBLIC_KEY')
    if not public_key:
        return {'error': 'push notifications are not configured'}, 503
    return {'public_key': public_key}


@push_bp.route('/api/push/subscribe', methods=['POST'])
@login_required
def push_subscribe():
    data = request.get_json(silent=True) or {}
    endpoint = data.get('endpoint')
    keys = data.get('keys') or {}
    p256dh = keys.get('p256dh')
    auth = keys.get('auth')
    if not endpoint or not p256dh or not auth:
        return {'error': 'endpoint and keys.p256dh/keys.auth are required'}, 400
    if not isinstance(endpoint, str) or len(endpoint) > 2048 or not _is_known_push_service(endpoint):
        return {'error': 'endpoint is not a recognised push service'}, 400

    existing = PushSubscription.query.filter_by(endpoint=endpoint).first()
    if existing is None:
        db.session.add(PushSubscription(
            user_id=current_user.id,
            endpoint=endpoint,
            p256dh=p256dh,
            auth=auth,
        ))
    else:
        # Same browser endpoint re-subscribing, possibly under a different
        # logged-in user (shared device) — keep the row pointed at whoever
        # just subscribed, and refresh the keys in case they rotated.
        existing.user_id = current_user.id
        existing.p256dh = p256dh
        existing.auth = auth
    db.session.commit()
    return {'subscribed': True}, 200


@push_bp.route('/api/push/devices', methods=['POST'])
@login_required
def register_device():
    """The native apps' counterpart to push_subscribe: an FCM registration
    token for this install. A token already on file moves to the account
    that just registered it (same phone, different sign-in)."""
    data = request.get_json(silent=True) or {}
    platform = data.get('platform')
    token = data.get('token')
    if platform not in NATIVE_PLATFORMS:
        return {'error': f"platform must be one of: {', '.join(NATIVE_PLATFORMS)}"}, 400
    if not isinstance(token, str) or not (1 <= len(token) <= NATIVE_TOKEN_MAX_LEN):
        return {'error': 'token is required'}, 400

    now = datetime.now(timezone.utc)
    existing = NativePushToken.query.filter_by(token=token).first()
    if existing is None:
        db.session.add(NativePushToken(user_id=current_user.id, platform=platform, token=token))
    else:
        existing.user_id = current_user.id
        existing.platform = platform
        existing.last_seen_at = now
    db.session.commit()
    return {'registered': True}, 200


@push_bp.route('/api/push/devices', methods=['DELETE'])
@login_required
def unregister_device():
    data = request.get_json(silent=True) or {}
    token = data.get('token')
    if isinstance(token, str) and token:
        NativePushToken.query.filter_by(token=token, user_id=current_user.id).delete(synchronize_session=False)
        db.session.commit()
    return {'registered': False}, 200


@push_bp.route('/api/push/subscribe', methods=['DELETE'])
@login_required
def push_unsubscribe():
    data = request.get_json(silent=True) or {}
    endpoint = data.get('endpoint')
    if endpoint:
        # Scoped to the caller: endpoints are unguessable, but there's no
        # reason to let one account delete another's subscription either.
        existing = PushSubscription.query.filter_by(endpoint=endpoint, user_id=current_user.id).first()
        if existing is not None:
            db.session.delete(existing)
            db.session.commit()
    return {'subscribed': False}, 200
