"""Terms acceptance at signup / first OAuth login, and the native-client
minimum-version gate."""
from unittest.mock import patch

import routes_health
from conftest import make_user
from models import User

PASSWORD = 'longenough1'


def test_signup_requires_accepting_the_terms(client, db):
    base = {'email': 'new@example.com', 'password': PASSWORD, 'display_name': 'New'}
    for body in (base, {**base, 'accept_terms': False}, {**base, 'accept_terms': 'yes'}, {**base, 'accept_terms': 1}):
        resp = client.post('/api/auth/signup', json=body)
        assert resp.status_code == 400, body
        assert 'Terms' in resp.get_json()['error']
    assert User.query.count() == 0

    resp = client.post('/api/auth/signup', json={**base, 'accept_terms': True})
    assert resp.status_code == 201
    assert User.query.one().terms_accepted_at is not None


def test_first_oauth_login_records_acceptance(client, db):
    with patch('routes_auth.oauth') as mock_oauth:
        mock_oauth.google.authorize_access_token.return_value = {
            'userinfo': {'sub': 'sub-1', 'email': 'alice@example.com', 'name': 'Alice'},
        }
        assert client.get('/api/auth/google/callback?code=x&state=y').status_code == 302
    user = User.query.one()
    assert user.terms_accepted_at is not None

    # Accounts that predate the policies keep their NULL until they next
    # sign in through OAuth, which the login page says counts as acceptance.
    legacy = make_user(db, 'bob', 'bob@example.com', google_sub='sub-bob')
    assert legacy.terms_accepted_at is None
    from flask import g
    g.pop('_login_user', None)
    with patch('routes_auth.oauth') as mock_oauth:
        mock_oauth.google.authorize_access_token.return_value = {
            'userinfo': {'sub': 'sub-bob', 'email': 'bob@example.com', 'name': 'Bob'},
        }
        client.get('/api/auth/google/callback?code=x&state=y')
    assert db.session.get(User, legacy.id).terms_accepted_at is not None


def test_health_reports_versions_and_support(client):
    payload = client.get('/api/health').get_json()
    assert payload['ok'] is True
    assert payload['version'] == routes_health.APP_VERSION
    assert payload['min_client_version'] == routes_health.MIN_CLIENT_VERSION
    assert payload['support_email'] == 'k2bouldering@gmail.com'


def test_parse_version():
    assert routes_health.parse_version('1.2.3') == (1, 2, 3)
    assert routes_health.parse_version(' 10.0 ') == (10, 0)
    for bad in ('', 'abc', '1.x', '1..2', None, 3):
        assert routes_health.parse_version(bad) is None


def test_outdated_native_clients_get_426(client, db, monkeypatch):
    monkeypatch.setattr(routes_health, 'MIN_CLIENT_VERSION', '1.4.0')
    header = routes_health.CLIENT_VERSION_HEADER

    resp = client.get('/api/auth/me', headers={header: '1.3.9'})
    assert resp.status_code == 426
    assert resp.get_json() == {
        'error': 'This version of K2 is too old — please update the app.',
        'code': 'update_required',
        'min_client_version': '1.4.0',
    }
    # Health stays reachable so the client can read the minimum.
    assert client.get('/api/health', headers={header: '1.3.9'}).status_code == 200

    # Current/newer builds, the web app (no header) and junk headers pass
    # through to the normal handler (401 here: not signed in).
    for headers in ({header: '1.4.0'}, {header: '1.10.0'}, {header: '2'}, {}, {header: 'banana'}):
        assert client.get('/api/auth/me', headers=headers).status_code == 401, headers


def test_version_compare_pads_shorter_versions():
    from routes_health import parse_version
    import routes_health
    original = routes_health.MIN_CLIENT_VERSION
    routes_health.MIN_CLIENT_VERSION = '1.2.0'
    try:
        assert routes_health.client_is_too_old('1.2') is False
        assert routes_health.client_is_too_old('1.2.0') is False
        assert routes_health.client_is_too_old('1.1.9') is True
        assert routes_health.client_is_too_old('1.3') is False
        assert parse_version('1.2') == (1, 2)
    finally:
        routes_health.MIN_CLIENT_VERSION = original
