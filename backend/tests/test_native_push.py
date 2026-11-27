"""Native (FCM) push: device-token registration and delivery."""
import json
from types import SimpleNamespace

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

import fcm
import helpers
from conftest import login, make_user
from models import NativePushToken

TOKEN_A = 'fcm-token-a'
TOKEN_B = 'fcm-token-b'


def forget_request_user():
    from flask import g
    for key in ('_login_user', 'api_token'):
        g.pop(key, None)


def make_token(db, user, token=TOKEN_A, platform='ios'):
    row = NativePushToken(user_id=user.id, platform=platform, token=token)
    db.session.add(row)
    db.session.commit()
    return row


# ─── Registration ────────────────────────────────────────────────────────────

def test_register_and_unregister_device(client, db):
    alice = make_user(db)
    login(client, alice)

    resp = client.post('/api/push/devices', json={'platform': 'ios', 'token': TOKEN_A})
    assert resp.status_code == 200
    row = NativePushToken.query.one()
    assert (row.user_id, row.platform, row.token) == (alice.id, 'ios', TOKEN_A)

    # Re-registering the same token is idempotent.
    assert client.post('/api/push/devices', json={'platform': 'ios', 'token': TOKEN_A}).status_code == 200
    assert NativePushToken.query.count() == 1

    assert client.delete('/api/push/devices', json={'token': TOKEN_A}).status_code == 200
    assert NativePushToken.query.count() == 0
    # Unregistering something unknown is fine too.
    assert client.delete('/api/push/devices', json={'token': 'nope'}).status_code == 200
    assert client.delete('/api/push/devices', json={}).status_code == 200


def test_token_follows_the_account_that_last_signed_in(client, db):
    alice, bob = make_user(db), make_user(db, 'bob', 'bob@example.com')
    login(client, alice)
    client.post('/api/push/devices', json={'platform': 'android', 'token': TOKEN_A})

    forget_request_user()
    login(client, bob)
    client.post('/api/push/devices', json={'platform': 'android', 'token': TOKEN_A})
    row = NativePushToken.query.one()
    assert row.user_id == bob.id

    # Alice can no longer remove Bob's registration of that device.
    forget_request_user()
    login(client, alice)
    client.delete('/api/push/devices', json={'token': TOKEN_A})
    assert NativePushToken.query.count() == 1


def test_register_validation(client, db):
    alice = make_user(db)
    login(client, alice)
    for body in (
        {}, {'platform': 'web', 'token': TOKEN_A}, {'platform': 'ios'},
        {'platform': 'ios', 'token': ''}, {'platform': 'ios', 'token': 7},
        {'platform': 'ios', 'token': 'x' * 513},
    ):
        assert client.post('/api/push/devices', json=body).status_code == 400, body
    assert NativePushToken.query.count() == 0
    assert client.post('/api/push/devices', json={'platform': 'ios', 'token': 'x' * 512}).status_code == 200


def test_requires_login(client, db):
    assert client.post('/api/push/devices', json={'platform': 'ios', 'token': TOKEN_A}).status_code == 401


# ─── Delivery ────────────────────────────────────────────────────────────────

def service_account_json():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption(),
    ).decode()
    return json.dumps({
        'type': 'service_account',
        'project_id': 'k2-test',
        'private_key_id': 'kid-1',
        'private_key': pem,
        'client_email': 'push@k2-test.iam.gserviceaccount.com',
        'token_uri': 'https://oauth2.googleapis.com/token',
    })


class FakeResponse:
    def __init__(self, status_code, payload=None, text=''):
        self.status_code = status_code
        self.ok = status_code < 400
        self._payload = payload or {}
        self.text = text or json.dumps(self._payload)

    def json(self):
        return self._payload

    def raise_for_status(self):
        if not self.ok:
            raise fcm.requests.HTTPError(f'{self.status_code}')


@pytest.fixture
def firebase(monkeypatch):
    """Configured Firebase credentials and a fake transport that records
    every POST. `responses` maps a token to the FCM reply for it."""
    monkeypatch.setenv('FIREBASE_SERVICE_ACCOUNT_JSON', service_account_json())
    monkeypatch.setattr(fcm, '_access_token', {'value': None, 'expires_at': 0.0})
    monkeypatch.setattr(helpers, 'run_in_background', lambda func, *args: func(*args))
    monkeypatch.delenv('VAPID_PRIVATE_KEY', raising=False)
    calls = []
    responses = {}

    def fake_post(url, **kwargs):
        calls.append(SimpleNamespace(url=url, **kwargs))
        if url.endswith('/token'):
            return FakeResponse(200, {'access_token': 'ya29.test', 'expires_in': 3600})
        token = kwargs['json']['message']['token']
        return responses.get(token, FakeResponse(200, {'name': 'projects/k2-test/messages/1'}))

    monkeypatch.setattr(fcm, '_post', fake_post)
    return calls, responses


def test_send_push_delivers_to_native_tokens(db, firebase):
    calls, _ = firebase
    alice = make_user(db)
    make_token(db, alice, TOKEN_A, 'ios')
    make_token(db, alice, TOKEN_B, 'android')

    helpers.send_push(alice.id, title='New follower', body='Bob follows you', tag='follow', url='/u/bob')

    token_exchange = [call for call in calls if call.url.endswith('/token')]
    sends = [call for call in calls if call.url.endswith(':send')]
    assert len(token_exchange) == 1
    assert token_exchange[0].data['grant_type'] == 'urn:ietf:params:oauth:grant-type:jwt-bearer'
    assert len(sends) == 2
    assert sends[0].url == 'https://fcm.googleapis.com/v1/projects/k2-test/messages:send'
    assert sends[0].headers == {'Authorization': 'Bearer ya29.test'}
    message = sends[0].json['message']
    assert message['notification'] == {'title': 'New follower', 'body': 'Bob follows you'}
    assert message['data'] == {'url': '/u/bob', 'tag': 'follow'}
    assert {call.json['message']['token'] for call in sends} == {TOKEN_A, TOKEN_B}

    # The access token is cached across sends.
    helpers.send_push(alice.id, title='Again', body='x')
    assert len([call for call in calls if call.url.endswith('/token')]) == 1


def test_dead_tokens_are_deleted(db, firebase):
    _, responses = firebase
    alice = make_user(db)
    make_token(db, alice, TOKEN_A)
    make_token(db, alice, TOKEN_B)
    responses[TOKEN_A] = FakeResponse(404, {'error': {'status': 'NOT_FOUND', 'details': [{'errorCode': 'UNREGISTERED'}]}})
    responses[TOKEN_B] = FakeResponse(500, {'error': {'status': 'INTERNAL'}})

    helpers.send_push(alice.id, title='Hi', body='there')

    remaining = [row.token for row in NativePushToken.query.all()]
    assert remaining == [TOKEN_B]  # transient failure keeps the row


def test_unconfigured_firebase_is_a_silent_noop(db, monkeypatch):
    monkeypatch.delenv('FIREBASE_SERVICE_ACCOUNT_JSON', raising=False)
    monkeypatch.setattr(helpers, 'run_in_background', lambda func, *args: func(*args))
    calls = []
    monkeypatch.setattr(fcm, '_post', lambda *args, **kwargs: calls.append(args))
    alice = make_user(db)
    make_token(db, alice)

    helpers.send_push(alice.id, title='Hi', body='there')
    assert calls == []
    assert NativePushToken.query.count() == 1


def test_deleting_the_account_removes_device_tokens(client, db, tmp_path, monkeypatch):
    import app as app_module
    monkeypatch.setattr(app_module, 'MEDIA_DIR', str(tmp_path))
    alice = make_user(db)
    make_token(db, alice)
    login(client, alice)
    assert client.delete('/api/users/me', json={'confirm': 'alice'}).status_code == 204
    assert NativePushToken.query.count() == 0
