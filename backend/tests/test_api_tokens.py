"""Bearer-token auth for the native apps (models.ApiToken)."""
from datetime import datetime, timedelta, timezone

from conftest import make_user
from helpers import hash_api_token, mint_api_token, to_utc
from models import ApiToken

PASSWORD = 'longenough1'


def bearer(token):
    return {'Authorization': f'Bearer {token}'}


def forget_request_user():
    """The `db` fixture keeps one app context open for the whole test, so
    flask-login's per-context cache (g._login_user) and our g.api_token
    survive between client requests. Real requests start with a fresh g;
    mimic that so each call re-runs the bearer loader (see conftest.login)."""
    from flask import g
    for key in ('_login_user', 'api_token'):
        g.pop(key, None)


def test_bearer_token_authenticates_without_a_cookie(client, db):
    alice = make_user(db)
    token = mint_api_token(alice, label='ios')

    resp = client.get('/api/auth/me', headers=bearer(token))
    assert resp.status_code == 200
    assert resp.get_json()['id'] == alice.id


def test_only_the_hash_is_stored(client, db):
    alice = make_user(db)
    token = mint_api_token(alice)
    row = ApiToken.query.one()
    assert row.token_hash == hash_api_token(token)
    assert token != row.token_hash
    assert len(row.token_hash) == 64


def test_unknown_or_malformed_tokens_are_401(client, db):
    make_user(db)
    for header in (
        {'Authorization': 'Bearer nope'},
        {'Authorization': 'Bearer '},
        {'Authorization': 'Basic abc'},
        {'Authorization': 'nope'},
    ):
        resp = client.get('/api/auth/me', headers=header)
        assert resp.status_code == 401, header


def test_login_issues_token_only_when_asked(client, db):
    make_user(db, 'alice', 'alice@example.com', password=PASSWORD)

    plain = client.post('/api/auth/login', json={'email': 'alice@example.com', 'password': PASSWORD})
    assert plain.status_code == 200
    assert 'token' not in plain.get_json()
    assert ApiToken.query.count() == 0

    native = client.post('/api/auth/login', json={
        'email': 'alice@example.com', 'password': PASSWORD, 'issue_token': True, 'client': 'android',
    })
    assert native.status_code == 200
    token = native.get_json()['token']
    assert token
    row = ApiToken.query.one()
    assert row.label == 'android'
    assert row.token_hash == hash_api_token(token)


def test_logout_with_bearer_revokes_that_token_only(client, db):
    alice = make_user(db)
    phone = mint_api_token(alice, label='ios')
    tablet = mint_api_token(alice, label='ipad')

    resp = client.post('/api/auth/logout', headers=bearer(phone))
    assert resp.status_code == 200
    assert ApiToken.query.count() == 1
    forget_request_user()
    assert client.get('/api/auth/me', headers=bearer(phone)).status_code == 401
    forget_request_user()
    assert client.get('/api/auth/me', headers=bearer(tablet)).status_code == 200


def test_last_used_is_refreshed_at_most_hourly(client, db):
    alice = make_user(db)
    token = mint_api_token(alice)
    assert ApiToken.query.one().last_used_at is None

    client.get('/api/auth/me', headers=bearer(token))
    first_touch = ApiToken.query.one().last_used_at
    assert first_touch is not None

    forget_request_user()
    client.get('/api/auth/me', headers=bearer(token))
    assert ApiToken.query.one().last_used_at == first_touch

    stale = datetime.now(timezone.utc) - timedelta(hours=2)
    row = ApiToken.query.one()
    row.last_used_at = stale
    db.session.commit()
    forget_request_user()
    client.get('/api/auth/me', headers=bearer(token))
    assert to_utc(ApiToken.query.one().last_used_at) > stale


def test_cors_allows_native_origins(client, db):
    for origin in ('capacitor://localhost', 'https://localhost'):
        resp = client.options('/api/auth/me', headers={
            'Origin': origin,
            'Access-Control-Request-Method': 'GET',
            'Access-Control-Request-Headers': 'authorization',
        })
        assert resp.headers.get('Access-Control-Allow-Origin') == origin, origin
        assert 'authorization' in resp.headers.get('Access-Control-Allow-Headers', '').lower()
    resp = client.options('/api/auth/me', headers={
        'Origin': 'https://evil.example.com', 'Access-Control-Request-Method': 'GET',
    })
    assert resp.headers.get('Access-Control-Allow-Origin') is None
