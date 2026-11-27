"""Regression tests for the production-readiness fixes made ahead of the
store launch: proxy hop counting, JSON error bodies, OAuth failure handling,
push endpoint validation."""
from unittest.mock import patch

import requests
from authlib.integrations.base_client import OAuthError
from authlib.integrations.base_client.errors import MismatchingStateError
from authlib.jose.errors import ExpiredTokenError
from werkzeug.test import EnvironBuilder

from conftest import make_user, login
from models import PushSubscription


def _remote_addr_seen_by_flask(app, environ_base, headers=None):
    """Runs one request through the real ProxyFix wrapper and captures the
    REMOTE_ADDR the Flask app underneath would see."""
    proxy_fix = app.wsgi_app
    seen = {}

    def capture(environ, start_response):
        seen['remote_addr'] = environ['REMOTE_ADDR']
        start_response('200 OK', [('Content-Type', 'text/plain')])
        return [b'']

    original_inner_app = proxy_fix.app
    proxy_fix.app = capture
    try:
        environ = EnvironBuilder(path='/api/health', environ_base=environ_base, headers=headers or {}).get_environ()
        proxy_fix(environ, lambda status, response_headers: None)
    finally:
        proxy_fix.app = original_inner_app
    return seen['remote_addr']


def test_single_nginx_hop_is_trusted(app):
    """Prod traffic is Funnel -> nginx -> gunicorn. nginx resolves the real
    client (realip) and overwrites X-Forwarded-For with that one address, so
    Flask trusts exactly one hop."""
    remote_addr = _remote_addr_seen_by_flask(
        app,
        environ_base={'REMOTE_ADDR': '172.18.0.2'},
        headers={'X-Forwarded-For': '203.0.113.9'},
    )
    assert remote_addr == '203.0.113.9'


def test_client_supplied_extra_hops_are_ignored(app):
    """If a client hands nginx its own X-Forwarded-For, nginx's overwrite
    leaves one value anyway; but even if two arrived, only the LAST (nginx's)
    may count — trusting two hops would let a LAN client pick its own IP."""
    remote_addr = _remote_addr_seen_by_flask(
        app,
        environ_base={'REMOTE_ADDR': '172.18.0.2'},
        headers={'X-Forwarded-For': '1.2.3.4, 203.0.113.9'},
    )
    assert remote_addr == '203.0.113.9'


def test_dev_without_proxies_keeps_socket_address(app):
    remote_addr = _remote_addr_seen_by_flask(app, environ_base={'REMOTE_ADDR': '127.0.0.1'})
    assert remote_addr == '127.0.0.1'


def test_unauthenticated_api_call_is_json_401(client, db):
    resp = client.get('/api/posts/1')
    assert resp.status_code == 401
    assert resp.get_json() == {'error': 'login required'}


def test_unknown_route_is_json_404(client, db):
    resp = client.get('/api/does-not-exist')
    assert resp.status_code == 404
    assert 'error' in resp.get_json()


def test_wrong_method_is_json_405(client, db):
    resp = client.delete('/api/health')
    assert resp.status_code == 405
    assert 'error' in resp.get_json()


def test_google_cancel_redirects_back_to_login(client, db):
    with patch('routes_auth.oauth') as mock_oauth:
        mock_oauth.google.authorize_access_token.side_effect = OAuthError(error='access_denied')
        resp = client.get('/api/auth/google/callback')
    assert resp.status_code == 302
    assert resp.headers['Location'].endswith('/login?error=oauth_cancelled')


def test_google_account_without_email_redirects_back_to_login(client, db):
    with patch('routes_auth.oauth') as mock_oauth:
        mock_oauth.google.authorize_access_token.return_value = {'userinfo': {'sub': 'g-1'}}
        resp = client.get('/api/auth/google/callback')
    assert resp.status_code == 302
    assert resp.headers['Location'].endswith('/login?error=oauth_no_email')


def test_apple_cancel_redirects_back_to_login(client, db):
    with patch('routes_auth.oauth') as mock_oauth:
        mock_oauth.apple.authorize_access_token.side_effect = OAuthError(error='user_cancelled_authorize')
        resp = client.post('/api/auth/apple/callback', data={})
    assert resp.status_code == 302
    assert resp.headers['Location'].endswith('/login?error=oauth_cancelled')


def test_state_mismatch_is_reported_distinctly(client, db):
    with patch('routes_auth.oauth') as mock_oauth:
        mock_oauth.google.authorize_access_token.side_effect = MismatchingStateError()
        resp = client.get('/api/auth/google/callback')
    assert resp.headers['Location'].endswith('/login?error=oauth_state')


def test_id_token_and_transport_errors_do_not_500(client, db):
    """JoseError is not an OAuthError subclass and requests exceptions are
    neither; both used to escape as a 500 page mid-login."""
    for error in (ExpiredTokenError(), requests.Timeout('token endpoint')):
        with patch('routes_auth.oauth') as mock_oauth:
            mock_oauth.google.authorize_access_token.side_effect = error
            resp = client.get('/api/auth/google/callback')
        assert resp.status_code == 302, error
        assert resp.headers['Location'].endswith('/login?error=oauth_failed'), error


def test_provider_failures_are_logged(client, db, caplog):
    with patch('routes_auth.oauth') as mock_oauth, caplog.at_level('WARNING'):
        mock_oauth.apple.authorize_access_token.side_effect = OAuthError(error='invalid_client')
        client.post('/api/auth/apple/callback', data={})
    assert 'apple sign-in failed (oauth_failed)' in caplog.text
    assert 'invalid_client' in caplog.text


def test_signup_sends_verification_email_in_background(client, db, monkeypatch):
    import routes_auth
    dispatched = []
    monkeypatch.setattr(routes_auth, 'run_in_background', lambda func, *args: dispatched.append((func, args)))

    resp = client.post('/api/auth/signup', json={'accept_terms': True, 
        'email': 'new@example.com', 'password': 'longenough1', 'display_name': 'New',
    })
    assert resp.status_code == 201
    assert len(dispatched) == 1
    func, args = dispatched[0]
    assert func is routes_auth.send_verification_email
    assert args[0] == 'new@example.com'
    assert isinstance(args[1], str) and args[1]  # the signed verify token


def test_push_subscribe_rejects_unknown_hosts(client, db):
    alice = make_user(db)
    login(client, alice)
    for endpoint in (
        'http://fcm.googleapis.com/fcm/send/abc',      # not https
        'https://backend:5000/api/admin/gyms',         # internal service
        'https://evil.example.com/fcm.googleapis.com', # host in path, not authority
        'https://fcm.googleapis.com.evil.example.com/x',
    ):
        resp = client.post('/api/push/subscribe', json={
            'endpoint': endpoint, 'keys': {'p256dh': 'p', 'auth': 'a'},
        })
        assert resp.status_code == 400, endpoint
    assert PushSubscription.query.count() == 0


def test_push_subscribe_accepts_every_major_browser_service(client, db):
    alice = make_user(db)
    login(client, alice)
    for endpoint in (
        'https://fcm.googleapis.com/fcm/send/abc',
        'https://web.push.apple.com/QOZ1',
        'https://updates.push.services.mozilla.com/wpush/v2/abc',
        'https://wns2-bl2p.notify.windows.com/w/?token=abc',
    ):
        resp = client.post('/api/push/subscribe', json={
            'endpoint': endpoint, 'keys': {'p256dh': 'p', 'auth': 'a'},
        })
        assert resp.status_code == 200, endpoint
    assert PushSubscription.query.count() == 4


def test_push_unsubscribe_only_removes_own_subscription(client, db):
    alice = make_user(db)
    bob = make_user(db, 'bob', 'bob@example.com')
    endpoint = 'https://fcm.googleapis.com/fcm/send/shared'
    db.session.add(PushSubscription(user_id=alice.id, endpoint=endpoint, p256dh='p', auth='a'))
    db.session.commit()

    login(client, bob)
    resp = client.delete('/api/push/subscribe', json={'endpoint': endpoint})
    assert resp.status_code == 200
    assert PushSubscription.query.filter_by(endpoint=endpoint).count() == 1


def test_push_public_key_is_503_when_unconfigured(client, db, monkeypatch):
    monkeypatch.delenv('VAPID_PUBLIC_KEY', raising=False)
    alice = make_user(db)
    login(client, alice)
    resp = client.get('/api/push/public-key')
    assert resp.status_code == 503
