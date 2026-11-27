"""Native (Capacitor) Google / Apple sign-in: ID-token verification and the
account that comes out of it."""
import time

import pytest
from authlib.jose import JsonWebKey, jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

import native_auth
from conftest import make_user
from models import ApiToken, User

WEB_CLIENT = 'web-client.apps.googleusercontent.com'
IOS_CLIENT = 'ios-client.apps.googleusercontent.com'


def make_key(kid):
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = private_key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption(),
    )
    public_pem = private_key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    jwk = JsonWebKey.import_key(public_pem, {'kty': 'RSA', 'kid': kid, 'use': 'sig', 'alg': 'RS256'}).as_dict()
    return pem, jwk


KEY_PEM, KEY_JWK = make_key('key-1')
OTHER_PEM, OTHER_JWK = make_key('key-2')


def sign(claims, pem=KEY_PEM, kid='key-1'):
    return jwt.encode({'alg': 'RS256', 'kid': kid}, claims, pem).decode()


def google_claims(**overrides):
    now = int(time.time())
    claims = {
        'iss': 'https://accounts.google.com', 'aud': WEB_CLIENT, 'sub': 'g-123',
        'email': 'alice@example.com', 'email_verified': True, 'name': 'Alice Climbs',
        'picture': 'https://lh3.example/alice.jpg', 'iat': now, 'exp': now + 300,
    }
    claims.update(overrides)
    return claims


def apple_claims(**overrides):
    now = int(time.time())
    claims = {
        'iss': 'https://appleid.apple.com', 'aud': native_auth.DEFAULT_APPLE_NATIVE_CLIENT_ID,
        'sub': 'a-123', 'email': 'bob@privaterelay.appleid.com', 'email_verified': 'true',
        'iat': now, 'exp': now + 300,
    }
    claims.update(overrides)
    return claims


@pytest.fixture
def provider_keys(monkeypatch):
    """Serve our test JWKS instead of Google's/Apple's, and count fetches."""
    served = {'keys': [KEY_JWK]}
    fetches = []

    def fake_fetch(url):
        fetches.append(url)
        return served

    monkeypatch.setattr(native_auth, '_fetch_jwks', fake_fetch)
    monkeypatch.setattr(native_auth, '_jwks_cache', {})
    monkeypatch.setenv('GOOGLE_CLIENT_ID', WEB_CLIENT)
    monkeypatch.setenv('GOOGLE_NATIVE_CLIENT_IDS', IOS_CLIENT)
    monkeypatch.delenv('APPLE_CLIENT_ID', raising=False)
    monkeypatch.delenv('APPLE_NATIVE_CLIENT_ID', raising=False)
    return served, fetches


def test_google_native_sign_in_creates_user_and_issues_token(client, db, provider_keys):
    resp = client.post('/api/auth/google/native', json={'id_token': sign(google_claims()), 'client': 'android'})
    assert resp.status_code == 200, resp.get_json()
    body = resp.get_json()
    assert body['email'] == 'alice@example.com'
    assert body['display_name'] == 'Alice Climbs'
    assert body['token']
    user = User.query.one()
    assert user.google_sub == 'g-123'
    assert user.avatar_url == 'https://lh3.example/alice.jpg'
    assert user.email_verified is True
    assert user.terms_accepted_at is not None
    assert ApiToken.query.one().label == 'android'


def test_google_native_accepts_every_configured_audience(client, db, provider_keys):
    resp = client.post('/api/auth/google/native', json={'id_token': sign(google_claims(aud=IOS_CLIENT))})
    assert resp.status_code == 200
    # Second sign-in with the same sub lands on the same account.
    resp = client.post('/api/auth/google/native', json={'id_token': sign(google_claims(aud=WEB_CLIENT))})
    assert resp.status_code == 200
    assert User.query.count() == 1


@pytest.mark.parametrize('bad', [
    {'aud': 'someone-elses-client'},
    {'iss': 'https://evil.example.com'},
    {'exp': int(time.time()) - 60},
    {'email': None},
    {'email_verified': False},
])
def test_google_native_rejects_bad_tokens(client, db, provider_keys, bad):
    resp = client.post('/api/auth/google/native', json={'id_token': sign(google_claims(**bad))})
    assert resp.status_code == 401, bad
    assert User.query.count() == 0


def test_google_native_rejects_forged_signature_and_garbage(client, db, provider_keys):
    forged = sign(google_claims(), pem=OTHER_PEM, kid='key-1')
    assert client.post('/api/auth/google/native', json={'id_token': forged}).status_code == 401
    assert client.post('/api/auth/google/native', json={'id_token': 'not.a.jwt'}).status_code == 401
    assert client.post('/api/auth/google/native', json={'id_token': ''}).status_code == 400
    assert client.post('/api/auth/google/native', json={}).status_code == 400
    assert client.post('/api/auth/google/native', json={'id_token': 7}).status_code == 400
    assert User.query.count() == 0


def test_key_rotation_triggers_one_refetch(client, db, provider_keys):
    served, fetches = provider_keys
    # Warm the cache with key-1, then the provider rotates to key-2.
    assert client.post('/api/auth/google/native', json={'id_token': sign(google_claims())}).status_code == 200
    served['keys'] = [OTHER_JWK]
    rotated = sign(google_claims(sub='g-456', email='carol@example.com'), pem=OTHER_PEM, kid='key-2')
    assert client.post('/api/auth/google/native', json={'id_token': rotated}).status_code == 200
    assert fetches.count(native_auth.GOOGLE_JWKS_URL) == 2


def test_unconfigured_provider_is_refused(client, db, provider_keys, monkeypatch):
    monkeypatch.delenv('GOOGLE_CLIENT_ID')
    monkeypatch.delenv('GOOGLE_NATIVE_CLIENT_IDS')
    resp = client.post('/api/auth/google/native', json={'id_token': sign(google_claims())})
    assert resp.status_code == 401


def test_apple_native_uses_the_name_the_client_forwards(client, db, provider_keys):
    resp = client.post('/api/auth/apple/native', json={
        'id_token': sign(apple_claims()), 'full_name': '  Bob Boulder ', 'client': 'ios',
    })
    assert resp.status_code == 200, resp.get_json()
    assert resp.get_json()['display_name'] == 'Bob Boulder'
    user = User.query.one()
    assert user.apple_sub == 'a-123'
    assert ApiToken.query.one().label == 'ios'

    # Apple never sends the name again; the account keeps it.
    resp = client.post('/api/auth/apple/native', json={'id_token': sign(apple_claims())})
    assert resp.status_code == 200
    assert resp.get_json()['display_name'] == 'Bob Boulder'
    assert User.query.count() == 1


def test_apple_native_rejects_wrong_audience_and_services_id_is_allowed_when_set(client, db, provider_keys, monkeypatch):
    assert client.post('/api/auth/apple/native', json={'id_token': sign(apple_claims(aud='com.other.app'))}).status_code == 401
    monkeypatch.setenv('APPLE_CLIENT_ID', 'com.k2bouldering.web')
    assert client.post('/api/auth/apple/native', json={'id_token': sign(apple_claims(aud='com.k2bouldering.web'))}).status_code == 200


def test_native_sign_in_refuses_banned_accounts(client, db, provider_keys):
    banned = make_user(db, 'bad', 'bad@example.com', google_sub='g-bad')
    banned.is_banned = True
    db.session.commit()
    resp = client.post('/api/auth/google/native', json={'id_token': sign(google_claims(sub='g-bad', email='bad@example.com'))})
    assert resp.status_code == 403
    assert resp.get_json()['code'] == 'suspended'
    assert ApiToken.query.count() == 0
