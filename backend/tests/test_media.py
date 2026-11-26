from conftest import make_user


def test_media_is_public(client, db, tmp_path, monkeypatch):
    """Media is served without a session: production nginx already serves
    /media/ straight from disk, and the native apps load <img> tags with no
    cookies. Privacy comes from unguessable uuid filenames, not auth."""
    import app as app_module
    monkeypatch.setattr(app_module, 'MEDIA_DIR', str(tmp_path))

    user = make_user(db, 'mediauser', 'media@example.com')
    user_dir = tmp_path / str(user.id)
    user_dir.mkdir()
    (user_dir / 'test.jpg').write_bytes(b'FAKEJPEG')

    resp = client.get(f'/media/{user.id}/test.jpg')
    assert resp.status_code == 200
    assert resp.data == b'FAKEJPEG'
    assert 'immutable' in resp.headers.get('Cache-Control', '')


def test_media_missing_file_is_json_404(client, db, tmp_path, monkeypatch):
    import app as app_module
    monkeypatch.setattr(app_module, 'MEDIA_DIR', str(tmp_path))

    resp = client.get('/media/1/nope.jpg')
    assert resp.status_code == 404
    assert resp.is_json
