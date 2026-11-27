import json
import os
from datetime import datetime, timedelta, timezone

import requests
from authlib.integrations.base_client import OAuthError
from authlib.integrations.base_client.errors import MismatchingStateError
from authlib.jose.errors import JoseError
from flask import Blueprint, current_app, g, url_for, redirect, request
from flask_login import current_user, login_user, login_required, logout_user
from flask_limiter.util import get_remote_address
from itsdangerous import BadSignature, SignatureExpired
from werkzeug.security import generate_password_hash, check_password_hash

from extensions import db, oauth, limiter
from models import User
from native_auth import NativeTokenError, verify_apple_id_token, verify_google_id_token
from helpers import (
    FRONTEND_URL, generate_unique_username, user_payload,
    make_email_verify_token, read_email_verify_token,
    make_password_reset_token, read_password_reset_token,
    mint_api_token,
)
from emailer import (
    send_verification_email, send_password_reset_email, send_welcome_email,
    run_in_background,
)

auth_bp = Blueprint('auth', __name__)


# Provider error codes that mean the user backed out, as opposed to
# something being wrong on our side or the provider's.
OAUTH_CANCEL_CODES = {'access_denied', 'user_cancelled_authorize', 'consent_required', 'interaction_required'}
# Everything a provider round-trip can raise: Authlib's own OAuthError
# family (incl. MismatchingStateError), id_token verification failures
# (JoseError — NOT an OAuthError subclass), and transport errors from the
# token/JWKS fetches under the 10s default_timeout.
OAUTH_ROUND_TRIP_ERRORS = (OAuthError, JoseError, requests.RequestException)


def _back_to_login(reason):
    return redirect(f'{FRONTEND_URL}/login?error={reason}')


def _oauth_failed(provider, error):
    """A provider callback that didn't produce a usable identity. Used to
    bubble up as a bare Werkzeug 500 page mid-login (seen live in prod logs
    as `OAuthError: access_denied`). Classify so the UI can tell "you
    cancelled" from "something broke", and log the real error so an expired
    APPLE_CLIENT_SECRET or a redirect_uri mismatch is visible to us rather
    than disguised as a stream of user cancellations."""
    if isinstance(error, MismatchingStateError):
        reason = 'oauth_state'
    elif isinstance(error, OAuthError) and error.error in OAUTH_CANCEL_CODES:
        reason = 'oauth_cancelled'
    else:
        reason = 'oauth_failed'
    current_app.logger.warning('%s sign-in failed (%s): %r', provider, reason, error)
    return _back_to_login(reason)


def _request_email():
    data = request.get_json(silent=True) or {}
    return (data.get('email') or '').strip().lower()


def _ip_and_email_key():
    # Composite key rather than IP alone: K2's users plausibly share gym/
    # household wifi, so a pure per-IP limit risks one person's typo'd
    # attempts locking out friends on the same network.
    return f'{get_remote_address()}:{_request_email()}'


def _oauth_login(sub_field, sub, email, display_name, avatar_url):
    """Shared by google_callback and apple_callback: find-or-create-or-link
    a User by (provider, sub), then log them in. Factored out because both
    providers need the identical account-linking-by-email safety net."""
    # Providers don't guarantee lowercase emails; the password-auth paths
    # always normalize on write, so without this an OAuth login with
    # different casing than an existing row would miss the email lookup
    # below and create a duplicate account instead of linking.
    email = (email or '').strip().lower()
    user = User.query.filter_by(**{sub_field: sub}).first()

    if user is None:
        # No account has this provider identity yet. If an account already
        # exists under this email (e.g. an email/password signup, possibly
        # an unverified squatter placeholder), link onto it rather than
        # inserting a second row — a second insert would collide with the
        # unique constraint on email and 500 the real owner out.
        existing = User.query.filter_by(email=email).first()
        # Welcome email fires exactly once per account, at the moment it
        # first becomes real — a brand new OAuth account, or a password
        # placeholder claimed here for the first time. Not on later logins,
        # and not when OAuth is just added as a second method to an account
        # that was already verified (they got their welcome email already).
        send_welcome = existing is None or not existing.email_verified
        if existing is not None:
            was_verified = existing.email_verified
            setattr(existing, sub_field, sub)
            existing.email_verified = True
            if not existing.avatar_url and avatar_url:
                existing.avatar_url = avatar_url
            if not was_verified:
                # The prior password (if any) never proved ownership of this
                # inbox — an OAuth provider vouching for the email is strictly
                # stronger proof, so the unverified placeholder's password is
                # revoked rather than left attached to the now-claimed account.
                existing.password_hash = None
            user = existing
        else:
            user = User(
                email=email,
                username=generate_unique_username(),
                display_name=display_name or email.split('@')[0],
                avatar_url=avatar_url,
                email_verified=True,
                **{sub_field: sub},
            )
            db.session.add(user)

        db.session.commit()
        if send_welcome:
            run_in_background(send_welcome_email, email)

    # The login page states that continuing with Google/Apple accepts the
    # Terms and Privacy Policy. Stamp it the first time we see an account
    # without one — new accounts, and accounts that predate the policies.
    if user.terms_accepted_at is None:
        user.terms_accepted_at = datetime.now(timezone.utc)
        db.session.commit()
    if user.is_banned:
        return None
    login_user(user, remember=True, duration=timedelta(days=90))
    return user


@auth_bp.route('/api/auth/google/login')
def google_login():
    redirect_uri = os.getenv('OAUTH_REDIRECT_URI', url_for('auth.google_callback', _external=True))
    return oauth.google.authorize_redirect(redirect_uri)


@auth_bp.route('/api/auth/google/callback')
def google_callback():
    try:
        token = oauth.google.authorize_access_token()
    except OAUTH_ROUND_TRIP_ERRORS as error:
        return _oauth_failed('google', error)
    user_info = token.get('userinfo') or {}
    if not user_info.get('sub') or not user_info.get('email'):
        current_app.logger.warning('google sign-in returned no sub/email: %s', sorted(user_info))
        return _back_to_login('oauth_no_email')
    user = _oauth_login(
        'google_sub', user_info['sub'], user_info['email'],
        user_info.get('name'), user_info.get('picture'),
    )
    if user is None:
        return _back_to_login('account_suspended')
    return redirect(FRONTEND_URL)


@auth_bp.route('/api/auth/apple/login')
def apple_login():
    redirect_uri = os.getenv('APPLE_OAUTH_REDIRECT_URI', url_for('auth.apple_callback', _external=True))
    return oauth.apple.authorize_redirect(redirect_uri, response_mode='form_post')


@auth_bp.route('/api/auth/apple/callback', methods=['POST'])
def apple_callback():
    # Apple's callback is a cross-site auto-submitting form POST (mandated
    # by response_mode=form_post whenever scope includes name/email), not a
    # GET redirect like Google's — untested against a real Apple Developer
    # account; see the plan's flagged SameSite/Lax risk before shipping.
    try:
        token = oauth.apple.authorize_access_token()
    except OAUTH_ROUND_TRIP_ERRORS as error:
        return _oauth_failed('apple', error)
    # authorize_access_token() has already verified the id_token's signature
    # and audience against Apple's JWKS and exposed its claims as 'userinfo'
    # (same as Google). The previous explicit parse_id_token(token) call was
    # both redundant and broken: Authlib 1.4 requires a `nonce` argument, so
    # it raised TypeError on every real Apple sign-in.
    claims = token.get('userinfo') or {}
    email = claims.get('email')
    if not claims.get('sub') or not email:
        current_app.logger.warning('apple sign-in returned no sub/email: %s', sorted(claims))
        return _back_to_login('oauth_no_email')

    # Apple only includes the user's name on the FIRST authorization ever,
    # as a separate 'user' form field (not in the id_token) — must capture
    # it here or it's gone for good on subsequent logins.
    display_name = None
    user_field = request.form.get('user')
    if user_field:
        try:
            info = json.loads(user_field)
            name = info.get('name') or {}
            display_name = ' '.join(filter(None, [name.get('firstName'), name.get('lastName')])) or None
        except (ValueError, TypeError):
            pass

    user = _oauth_login('apple_sub', claims['sub'], email, display_name, None)
    if user is None:
        return _back_to_login('account_suspended')
    return redirect(FRONTEND_URL)


# ─── Native sign-in (Capacitor apps) ─────────────────────────────────────────
# The device runs the platform's Google / Apple sign-in and sends us the ID
# token; native_auth verifies it against the provider's keys. On success the
# response carries a bearer token, since the shells can't use the cookie.

def _native_sign_in(verify, sub_field, data, display_name_from_client=None):
    id_token = data.get('id_token')
    if not isinstance(id_token, str) or not id_token:
        return {'error': 'id_token is required'}, 400
    try:
        identity = verify(id_token)
    except NativeTokenError as error:
        current_app.logger.warning('%s native sign-in rejected: %s', sub_field, error)
        return {'error': 'Sign-in could not be verified. Try again.'}, 401

    user = _oauth_login(
        sub_field, identity['sub'], identity['email'],
        identity.get('name') or display_name_from_client, identity.get('picture'),
    )
    if user is None:
        return {'error': 'this account has been suspended', 'code': 'suspended'}, 403
    client = data.get('client')
    return _login_response(user, {'issue_token': True, 'client': client if isinstance(client, str) else None})


@auth_bp.route('/api/auth/google/native', methods=['POST'])
@limiter.limit('20 per minute')
def google_native():
    data = request.get_json(silent=True) or {}
    return _native_sign_in(verify_google_id_token, 'google_sub', data)


@auth_bp.route('/api/auth/apple/native', methods=['POST'])
@limiter.limit('20 per minute')
def apple_native():
    data = request.get_json(silent=True) or {}
    # Apple only reveals the name on the very first authorization, and only to
    # the app — so the client forwards it alongside the token.
    full_name = data.get('full_name')
    full_name = full_name.strip()[:120] if isinstance(full_name, str) else None
    return _native_sign_in(verify_apple_id_token, 'apple_sub', data, display_name_from_client=full_name or None)


@auth_bp.route('/api/auth/me')
def auth_me():
    if not current_user.is_authenticated:
        return {'user': None}, 401
    return user_payload(current_user)


@auth_bp.route('/api/auth/logout', methods=['POST'])
@login_required
def logout():
    # A native client authenticated with a bearer token: revoke that token so
    # "log out" means the device really is signed out, not just forgetful.
    api_token = getattr(g, 'api_token', None)
    if api_token is not None:
        db.session.delete(api_token)
        db.session.commit()
    logout_user()
    return {'ok' : True}


def _login_response(user, data):
    """Session cookie for everyone; plus a bearer token when the client asks
    for one (the native apps, which can't use the cookie cross-origin).
    `client` is a free-text label stored with the token."""
    login_user(user, remember=True, duration=timedelta(days=90))
    payload = user_payload(user)
    if data.get('issue_token'):
        label = data.get('client')
        payload['token'] = mint_api_token(user, label=label if isinstance(label, str) else None)
    return payload


@auth_bp.route('/api/auth/signup', methods=['POST'])
@limiter.limit('5 per hour')
def signup():
    data = request.get_json(silent=True) or {}
    email = (data.get('email') or '').strip().lower()
    password = data.get('password') or ''
    display_name = (data.get('display_name') or '').strip()

    if not email or '@' not in email or len(email) > 255:
        return {'error': 'valid email required'}, 400
    if not (8 <= len(password) <= 128):
        return {'error': 'password must be 8-128 characters'}, 400
    if data.get('accept_terms') is not True:
        return {'error': 'you need to accept the Terms of Service and Privacy Policy'}, 400
    accepted_at = datetime.now(timezone.utc)

    existing = User.query.filter_by(email=email).first()
    if existing is not None:
        if existing.email_verified or existing.password_hash is None:
            # Either a real, claimed account, or an OAuth-only account that
            # was never a password placeholder — refuse either way, don't
            # allow overwrite.
            return {'error': 'an account with this email already exists'}, 409
        # Unverified password-signup placeholder: nobody has proven ownership
        # of this inbox yet. Whoever clicks the (latest) verification link
        # wins the account — this is what actually closes the squatting hole.
        existing.password_hash = generate_password_hash(password)
        existing.display_name = display_name or existing.display_name
        existing.terms_accepted_at = accepted_at
        db.session.commit()
        run_in_background(send_verification_email, existing.email, make_email_verify_token(existing))
        return {'ok': True}, 200

    user = User(
        email=email,
        username=generate_unique_username(),
        display_name=display_name or email.split('@')[0],
        password_hash=generate_password_hash(password),
        email_verified=False,
        terms_accepted_at=accepted_at,
    )
    db.session.add(user)
    db.session.commit()
    run_in_background(send_verification_email, user.email, make_email_verify_token(user))
    return {'ok': True}, 201


@auth_bp.route('/api/auth/login', methods=['POST'])
@limiter.limit('10 per minute', key_func=_ip_and_email_key)
def login():
    data = request.get_json(silent=True) or {}
    email = (data.get('email') or '').strip().lower()
    password = data.get('password') or ''

    user = User.query.filter_by(email=email).first()
    if user is None or user.password_hash is None or not check_password_hash(user.password_hash, password):
        return {'error': 'invalid email or password'}, 401
    if not user.email_verified:
        return {'error': 'email not verified', 'code': 'unverified'}, 403
    if user.is_banned:
        return {'error': 'this account has been suspended', 'code': 'suspended'}, 403

    return _login_response(user, data)


@auth_bp.route('/api/auth/verify-email', methods=['POST'])
@limiter.limit('20 per hour')
def verify_email():
    token = (request.get_json(silent=True) or {}).get('token', '')
    try:
        data = read_email_verify_token(token)
    except SignatureExpired:
        return {'error': 'link expired'}, 410
    except BadSignature:
        return {'error': 'invalid link'}, 400

    user = db.session.get(User, data['uid'])
    if user is None or user.email != data['email']:
        return {'error': 'invalid link'}, 400
    user.email_verified = True
    db.session.commit()
    return {'ok': True}


@auth_bp.route('/api/auth/resend-verification', methods=['POST'])
@limiter.limit('3 per hour')
def resend_verification():
    email = _request_email()
    user = User.query.filter_by(email=email).first()
    if user is not None and not user.email_verified and user.password_hash is not None:
        run_in_background(send_verification_email, user.email, make_email_verify_token(user))
    # Always the same response — don't leak whether the email exists.
    return {'ok': True}


@auth_bp.route('/api/auth/forgot-password', methods=['POST'])
@limiter.limit('5 per hour', key_func=_ip_and_email_key)
def forgot_password():
    email = _request_email()
    user = User.query.filter_by(email=email).first()
    if user is not None and user.password_hash is not None:
        run_in_background(send_password_reset_email, user.email, make_password_reset_token(user))
    # Always the same response — don't leak whether the email exists.
    return {'ok': True}


@auth_bp.route('/api/auth/reset-password', methods=['POST'])
@limiter.limit('10 per hour')
def reset_password():
    data = request.get_json(silent=True) or {}
    token = data.get('token', '')
    new_password = data.get('new_password') or ''

    try:
        payload = read_password_reset_token(token)
    except SignatureExpired:
        return {'error': 'link expired'}, 410
    except BadSignature:
        return {'error': 'invalid link'}, 400

    if not (8 <= len(new_password) <= 128):
        return {'error': 'password must be 8-128 characters'}, 400

    user = db.session.get(User, payload['uid'])
    if user is None or user.email != payload['email']:
        return {'error': 'invalid link'}, 400

    user.password_hash = generate_password_hash(new_password)
    db.session.commit()
    return {'ok': True}
