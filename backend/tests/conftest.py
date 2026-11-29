import os
import pytest
import tempfile

os.environ.setdefault('FLASK_SECRET_KEY', 'test-secret')
os.environ.setdefault('GMAIL_APP_PASSWORD', '')
# app.py runs load_dotenv(), which never overrides vars already set — blank
# these first so a dev's real sheet webhook in .env can't receive test rows.
os.environ['FEEDBACK_SHEET_WEBHOOK_URL'] = ''
os.environ['FEEDBACK_SHEET_SECRET'] = ''
# Same for Places: tests fake Google, and must never spend the real quota.
os.environ['GOOGLE_PLACES_API_KEY'] = ''

# Must be set BEFORE importing app: Flask-SQLAlchemy 3.x binds the engine at
# SQLAlchemy(app) time, so updating SQLALCHEMY_DATABASE_URI afterwards has no
# effect and tests would run against the real app.db.
_db_fd, _db_path = tempfile.mkstemp(suffix='.db')
os.environ['K2_DATABASE_URI'] = f'sqlite:///{_db_path}'
# Media must be a throwaway directory too: deleting a user or a post removes
# files under MEDIA_DIR, and test user ids (1, 2, ...) collide with real ones.
_media_dir = tempfile.mkdtemp(prefix='k2-test-media-')
os.environ['K2_MEDIA_DIR'] = _media_dir

from werkzeug.security import generate_password_hash

from app import app as flask_app, db as _db
from extensions import limiter
from models import User, Post, Gym, Plan, PlanAttendee, Reaction, Notification


@pytest.fixture(scope='session')
def app():
    flask_app.config.update({
        'TESTING': True,
        'WTF_CSRF_ENABLED': False,
        'SESSION_COOKIE_SECURE': False,
        # Note: RATELIMIT_ENABLED can't be turned off here — flask-limiter
        # reads it once in init_app, which app.py ran at import. The limiter
        # is live for the whole suite; see reset_rate_limits below.
    })
    with flask_app.app_context():
        # Hard guard: never run tests against the real database.
        assert _db_path in str(_db.engine.url), (
            f'tests are pointed at {_db.engine.url}, expected temp db {_db_path}'
        )
        _db.create_all()
        yield flask_app
        _db.drop_all()
    os.close(_db_fd)
    os.unlink(_db_path)


@pytest.fixture(autouse=True)
def reset_rate_limits(app):
    """The limiter's in-memory storage is shared across the session-scoped
    app, so without this every signup in the suite counts against one
    bucket and a later test gets 429s that depend on run order."""
    limiter.reset()


@pytest.fixture
def db(app):
    with app.app_context():
        yield _db
        _db.session.rollback()
        for table in reversed(_db.metadata.sorted_tables):
            _db.session.execute(table.delete())
        _db.session.commit()


@pytest.fixture
def client(app):
    return app.test_client()


def make_user(db, username='alice', email='alice@example.com', is_admin=False,
              password=None, google_sub=None, email_verified=True):
    u = User(
        google_sub=google_sub if google_sub is not None else (None if password else f'sub_{username}'),
        email=email,
        username=username,
        display_name=username.capitalize(),
        is_onboarded=True,
        is_admin=is_admin,
        password_hash=generate_password_hash(password) if password else None,
        email_verified=email_verified,
    )
    db.session.add(u)
    db.session.commit()
    return u


def login(client, user):
    with client.session_transaction() as sess:
        sess['_user_id'] = str(user.id)
        sess['_fresh'] = True
    # The `db` fixture holds one Flask app context open for the whole test,
    # so flask_login's per-app-context g._login_user cache survives across
    # multiple client requests. Without clearing it, calling login() a
    # second time in the same test (switching users) silently no-ops and
    # every request keeps resolving to the first user.
    from flask import g
    if '_login_user' in g:
        del g._login_user
