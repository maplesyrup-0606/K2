"""Avatar uploads and the shared image-upload validator (pixel cap)."""
import io
import os

import pytest
from PIL import Image

import helpers
from conftest import make_user, login
from models import Gym, User


@pytest.fixture
def media_dir(tmp_path, monkeypatch):
    import app as app_module
    monkeypatch.setattr(app_module, 'MEDIA_DIR', str(tmp_path))
    return tmp_path


def png_upload(size=(40, 30), name='pic.png'):
    buffer = io.BytesIO()
    Image.new('RGB', size, 'red').save(buffer, format='PNG')
    buffer.seek(0)
    return (buffer, name)


def upload_avatar(client, photo):
    return client.post('/api/users/me/avatar', data={'photo': photo}, content_type='multipart/form-data')


def test_avatar_gets_unguessable_filename(client, db, media_dir):
    alice = make_user(db)
    login(client, alice)

    resp = upload_avatar(client, png_upload())
    assert resp.status_code == 200
    avatar_url = resp.get_json()['avatar_url']
    assert avatar_url.startswith(f'/media/{alice.id}/avatar-')
    assert avatar_url.endswith('.jpg')
    assert avatar_url != f'/media/{alice.id}/avatar.jpg'
    assert os.path.exists(media_dir / avatar_url[len('/media/'):])


def test_replacing_avatar_deletes_the_previous_file(client, db, media_dir):
    alice = make_user(db)
    login(client, alice)

    first_url = upload_avatar(client, png_upload()).get_json()['avatar_url']
    second_url = upload_avatar(client, png_upload()).get_json()['avatar_url']

    assert first_url != second_url
    assert not os.path.exists(media_dir / first_url[len('/media/'):])
    assert os.path.exists(media_dir / second_url[len('/media/'):])


def test_replacing_legacy_fixed_avatar_removes_it(client, db, media_dir):
    """Users who uploaded before the uuid change have /media/<id>/avatar.jpg;
    their next upload must clean that file up too."""
    alice = make_user(db)
    legacy_dir = media_dir / str(alice.id)
    legacy_dir.mkdir()
    (legacy_dir / 'avatar.jpg').write_bytes(b'OLD')
    alice.avatar_url = f'/media/{alice.id}/avatar.jpg'
    db.session.commit()
    login(client, alice)

    resp = upload_avatar(client, png_upload())
    assert resp.status_code == 200
    assert not (legacy_dir / 'avatar.jpg').exists()


def test_google_avatar_url_is_left_alone_on_disk(client, db, media_dir):
    alice = make_user(db)
    alice.avatar_url = 'https://lh3.googleusercontent.com/a/photo'
    db.session.commit()
    login(client, alice)

    resp = upload_avatar(client, png_upload())
    assert resp.status_code == 200
    assert db.session.get(User, alice.id).avatar_url.startswith(f'/media/{alice.id}/avatar-')


def test_avatar_rejects_non_image(client, db, media_dir):
    alice = make_user(db)
    login(client, alice)
    resp = upload_avatar(client, (io.BytesIO(b'not an image'), 'evil.png'))
    assert resp.status_code == 400
    assert resp.get_json()['error'] == 'photo is not a valid image'


def test_avatar_rejects_oversized_image(client, db, media_dir, monkeypatch):
    # A 25M-pixel PNG is slow to build in a test; lower the cap instead.
    monkeypatch.setattr(helpers, 'MAX_UPLOAD_PIXELS', 100)
    alice = make_user(db)
    login(client, alice)
    resp = upload_avatar(client, png_upload(size=(20, 20)))
    assert resp.status_code == 400
    assert 'too large' in resp.get_json()['error']


def test_post_photo_rejects_oversized_image(client, db, media_dir, monkeypatch):
    monkeypatch.setattr(helpers, 'MAX_UPLOAD_PIXELS', 100)
    alice = make_user(db)
    gym = Gym(name='Test Gym')
    db.session.add(gym)
    db.session.commit()
    login(client, alice)
    resp = client.post('/api/posts', data={
        'photo': png_upload(size=(20, 20)),
        'grade_scale': 'v',
        'grade_value': '3',
        'outcome': 'sent',
        'attempts_bucket': '1',
        'hold_color': '#ff0000',
        'gym_id': str(gym.id),
    }, content_type='multipart/form-data')
    assert resp.status_code == 400
    assert 'too large' in resp.get_json()['error']
