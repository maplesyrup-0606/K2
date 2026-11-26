import base64
import io
from datetime import datetime, timedelta, timezone

import pytest
from PIL import Image

import helpers
import routes_feedback
from extensions import limiter
from conftest import make_user, login
from models import Feedback


@pytest.fixture(autouse=True)
def feedback_sheet_secret(monkeypatch):
    # conftest blanks the real webhook; tests that exercise forwarding set a
    # fake URL themselves. The secret just has to be non-empty to get that far.
    monkeypatch.setenv('FEEDBACK_SHEET_SECRET', 'test-secret')


@pytest.fixture(autouse=True)
def fresh_rate_limit():
    # The in-memory limiter is shared across the test session; without this a
    # dozen submissions across tests would trip the 10/hour cap.
    limiter.reset()


@pytest.fixture(autouse=True)
def feedback_media_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(routes_feedback.app, 'MEDIA_DIR', str(tmp_path))
    return tmp_path


def png_upload(name='shot.png'):
    buffer = io.BytesIO()
    Image.new('RGB', (40, 30), 'red').save(buffer, format='PNG')
    buffer.seek(0)
    return (buffer, name)


def submit(client, category='bug', message='x', photos=(), **extra):
    data = {'category': category, 'message': message, **extra}
    if photos:
        data['photos'] = list(photos)
    return client.post('/api/feedback', data=data, content_type='multipart/form-data')


@pytest.fixture
def inline_forward(monkeypatch):
    """Runs the background sheet forward inline so tests don't race a thread."""
    monkeypatch.setattr(routes_feedback, 'run_in_background', lambda func, *args: func(*args))


def test_requires_login(client, db):
    response = submit(client)
    assert response.status_code == 401


def test_creates_feedback_with_context(client, db):
    user = make_user(db)
    login(client, user)
    response = client.post(
        '/api/feedback',
        data={'category': 'idea', 'message': '  Add dark mode  ', 'page': '/u/alice'},
        content_type='multipart/form-data',
        headers={'User-Agent': 'TestAgent/1.0'},
    )
    assert response.status_code == 201
    row = db.session.get(Feedback, response.get_json()['id'])
    assert row.user_id == user.id
    assert row.category == 'idea'
    assert row.message == 'Add dark mode'
    assert row.page == '/u/alice'
    assert row.user_agent == 'TestAgent/1.0'


def test_rejects_bad_category(client, db):
    login(client, make_user(db))
    response = submit(client, category='rant')
    assert response.status_code == 400


def test_rejects_empty_message(client, db):
    login(client, make_user(db))
    response = submit(client, message='   ')
    assert response.status_code == 400


def test_rejects_overlong_message(client, db):
    login(client, make_user(db))
    response = submit(client, message='a' * 2001)
    assert response.status_code == 400


def test_forwards_to_sheet_and_marks_synced(client, db, inline_forward, monkeypatch):
    monkeypatch.setenv('FEEDBACK_SHEET_WEBHOOK_URL', 'https://script.example.com/hook')
    monkeypatch.setenv('FEEDBACK_SHEET_SECRET', 'shh')
    sent = []

    class FakeResponse:
        text = 'ok'

        def raise_for_status(self):
            pass

    def fake_post(url, json, timeout):
        sent.append((url, json))
        return FakeResponse()

    monkeypatch.setattr(routes_feedback.requests, 'post', fake_post)
    login(client, make_user(db))
    feedback_id = submit(client, message='broken').get_json()['id']

    assert sent[0][0] == 'https://script.example.com/hook'
    assert sent[0][1]['secret'] == 'shh'
    assert sent[0][1]['username'] == 'alice'
    assert sent[0][1]['message'] == 'broken'
    db.session.expire_all()
    assert db.session.get(Feedback, feedback_id).synced_at is not None


def test_failed_forward_leaves_row_unsynced(client, db, inline_forward, monkeypatch):
    monkeypatch.setenv('FEEDBACK_SHEET_WEBHOOK_URL', 'https://script.example.com/hook')

    def failing_post(url, json, timeout):
        raise routes_feedback.requests.ConnectionError('down')

    monkeypatch.setattr(routes_feedback.requests, 'post', failing_post)
    login(client, make_user(db))
    response = submit(client, message='broken')

    assert response.status_code == 201
    db.session.expire_all()
    assert db.session.get(Feedback, response.get_json()['id']).synced_at is None


def test_saves_photos_as_jpegs(client, db, feedback_media_dir):
    login(client, make_user(db))
    response = submit(client, photos=[png_upload('a.png'), png_upload('b.png')])

    assert response.status_code == 201
    paths = db.session.get(Feedback, response.get_json()['id']).photo_paths
    assert len(paths) == 2
    for path in paths:
        assert path.startswith('feedback/') and path.endswith('.jpg')
        assert (feedback_media_dir / path).is_file()


def test_rejects_too_many_photos(client, db):
    login(client, make_user(db))
    response = submit(client, photos=[png_upload(f'{index}.png') for index in range(4)])
    assert response.status_code == 400
    assert Feedback.query.count() == 0


def test_rejects_non_image_photo(client, db, feedback_media_dir):
    login(client, make_user(db))
    response = submit(client, photos=[(io.BytesIO(b'not an image'), 'evil.png')])
    assert response.status_code == 400
    assert Feedback.query.count() == 0
    assert not list(feedback_media_dir.iterdir())


def test_forward_includes_photo_bytes(client, db, inline_forward, monkeypatch):
    monkeypatch.setenv('FEEDBACK_SHEET_WEBHOOK_URL', 'https://script.example.com/hook')
    sent = []

    class FakeResponse:
        text = 'ok'

        def raise_for_status(self):
            pass

    monkeypatch.setattr(routes_feedback.requests, 'post', lambda url, json, timeout: sent.append(json) or FakeResponse())
    login(client, make_user(db))
    feedback_id = submit(client, photos=[png_upload()]).get_json()['id']

    photos = sent[0]['photos']
    assert [photo['name'] for photo in photos] == [f'feedback-{feedback_id}-1.jpg']
    assert base64.b64decode(photos[0]['data'])[:3] == b'\xff\xd8\xff'  # JPEG magic bytes


def test_sheet_rejection_leaves_row_unsynced(client, db, inline_forward, monkeypatch):
    monkeypatch.setenv('FEEDBACK_SHEET_WEBHOOK_URL', 'https://script.example.com/hook')

    class RejectedResponse:
        text = 'forbidden'

        def raise_for_status(self):
            pass

    monkeypatch.setattr(routes_feedback.requests, 'post', lambda url, json, timeout: RejectedResponse())
    login(client, make_user(db))
    response = submit(client, message='broken')

    assert response.status_code == 201
    db.session.expire_all()
    assert db.session.get(Feedback, response.get_json()['id']).synced_at is None


def test_submissions_are_rate_limited(client, db):
    login(client, make_user(db))
    statuses = [submit(client).status_code for _ in range(11)]
    assert statuses[:10] == [201] * 10
    assert statuses[10] == 429


def make_feedback(db, user, age=timedelta(hours=1), synced=False):
    created_at = datetime.now(timezone.utc) - age
    feedback = Feedback(
        user_id=user.id, category='bug', message='old', created_at=created_at,
        synced_at=created_at if synced else None,
    )
    db.session.add(feedback)
    db.session.commit()
    return feedback


def test_resync_sends_only_old_unsynced_rows(client, db, monkeypatch):
    monkeypatch.setenv('FEEDBACK_SHEET_WEBHOOK_URL', 'https://script.example.com/hook')
    sent = []

    class FakeResponse:
        text = 'ok'

        def raise_for_status(self):
            pass

    monkeypatch.setattr(routes_feedback.requests, 'post', lambda url, json, timeout: sent.append(json) or FakeResponse())
    user = make_user(db)
    stale = make_feedback(db, user)
    make_feedback(db, user, synced=True)
    make_feedback(db, user, age=timedelta(seconds=10))  # still on its first attempt

    result = routes_feedback.resync_pending_feedback()

    assert result == (1, 0)
    assert len(sent) == 1
    db.session.expire_all()
    assert db.session.get(Feedback, stale.id).synced_at is not None


def test_resync_reports_rows_that_still_fail(client, db, monkeypatch):
    monkeypatch.setenv('FEEDBACK_SHEET_WEBHOOK_URL', 'https://script.example.com/hook')

    def failing_post(url, json, timeout):
        raise routes_feedback.requests.ConnectionError('down')

    monkeypatch.setattr(routes_feedback.requests, 'post', failing_post)
    make_feedback(db, make_user(db))

    assert routes_feedback.resync_pending_feedback() == (0, 1)


def test_rejects_oversized_image(client, db, monkeypatch, feedback_media_dir):
    monkeypatch.setattr(helpers, 'MAX_UPLOAD_PIXELS', 100)
    login(client, make_user(db))
    response = submit(client, photos=[png_upload()])  # 40x30 = 1200 pixels
    assert response.status_code == 400
    assert Feedback.query.count() == 0
    assert not list(feedback_media_dir.iterdir())


def test_rejects_truncated_image(client, db, feedback_media_dir):
    buffer = io.BytesIO()
    Image.new('RGB', (200, 200), 'red').save(buffer, format='PNG')
    truncated = io.BytesIO(buffer.getvalue()[: len(buffer.getvalue()) // 2])
    login(client, make_user(db))
    response = submit(client, photos=[(truncated, 'cut.png')])
    assert response.status_code == 400
    assert not list(feedback_media_dir.iterdir())


def test_rejects_disallowed_mimetype(client, db):
    login(client, make_user(db))
    response = submit(client, photos=[(io.BytesIO(b'GIF89a'), 'anim.gif')])
    assert response.status_code == 400


def test_commit_failure_removes_saved_photos(client, db, monkeypatch, feedback_media_dir):
    login(client, make_user(db))

    def failing_commit():
        raise RuntimeError('db down')

    monkeypatch.setattr(db.session, 'commit', failing_commit)
    with pytest.raises(RuntimeError):
        submit(client, photos=[png_upload(), png_upload()])
    monkeypatch.undo()

    assert not list((feedback_media_dir / 'feedback').iterdir())


def test_route_hands_forwarding_to_background(client, db, monkeypatch):
    queued = []
    monkeypatch.setattr(routes_feedback, 'run_in_background', lambda func, *args: queued.append((func, args)))
    login(client, make_user(db))
    feedback_id = submit(client).get_json()['id']
    assert queued == [(routes_feedback.forward_to_sheet, (feedback_id,))]


def test_forward_skips_when_secret_unset(client, db, inline_forward, monkeypatch):
    monkeypatch.setenv('FEEDBACK_SHEET_WEBHOOK_URL', 'https://script.example.com/hook')
    monkeypatch.delenv('FEEDBACK_SHEET_SECRET', raising=False)
    sent = []
    monkeypatch.setattr(routes_feedback.requests, 'post', lambda *args, **kwargs: sent.append(1))
    login(client, make_user(db))
    submit(client)
    assert sent == []


def test_forward_payload_has_id_and_utc_timestamp(client, db, inline_forward, monkeypatch):
    monkeypatch.setenv('FEEDBACK_SHEET_WEBHOOK_URL', 'https://script.example.com/hook')
    monkeypatch.setenv('FEEDBACK_SHEET_SECRET', 'shh')
    sent = []

    class FakeResponse:
        text = 'ok'

        def raise_for_status(self):
            pass

    monkeypatch.setattr(routes_feedback.requests, 'post', lambda url, json, timeout: sent.append(json) or FakeResponse())
    login(client, make_user(db))
    feedback_id = submit(client).get_json()['id']

    assert sent[0]['id'] == feedback_id
    assert sent[0]['created_at'].endswith('+00:00')


def test_forward_payload_tags_environment(client, db, inline_forward, monkeypatch):
    monkeypatch.setenv('FEEDBACK_SHEET_WEBHOOK_URL', 'https://script.example.com/hook')
    monkeypatch.setenv('FEEDBACK_SHEET_SECRET', 'shh')
    sent = []

    class FakeResponse:
        text = 'ok'

        def raise_for_status(self):
            pass

    monkeypatch.setattr(routes_feedback.requests, 'post', lambda url, json, timeout: sent.append(json) or FakeResponse())
    login(client, make_user(db))

    monkeypatch.delenv('FEEDBACK_ENV', raising=False)
    submit(client)
    monkeypatch.setenv('FEEDBACK_ENV', 'prod')
    submit(client)

    assert [payload['env'] for payload in sent] == ['dev', 'prod']


def test_forward_ignores_already_synced_row(client, db, monkeypatch):
    monkeypatch.setenv('FEEDBACK_SHEET_WEBHOOK_URL', 'https://script.example.com/hook')
    monkeypatch.setenv('FEEDBACK_SHEET_SECRET', 'shh')
    sent = []
    monkeypatch.setattr(routes_feedback.requests, 'post', lambda *args, **kwargs: sent.append(1))
    feedback = make_feedback(db, make_user(db), synced=True)
    routes_feedback.forward_to_sheet(feedback.id)
    assert sent == []
