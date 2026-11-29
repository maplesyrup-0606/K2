import os
import socket
import sqlite3

from dotenv import load_dotenv
from flask import Flask, request
from sqlalchemy import event
from sqlalchemy.engine import Engine
from werkzeug.exceptions import HTTPException
from werkzeug.middleware.proxy_fix import ProxyFix
from flask_cors import CORS

# Before any local import: helpers.py and emailer.py read FRONTEND_URL from
# the environment at import time, so loading .env after them (as this file
# used to) silently left every emailed link pointing at localhost whenever
# the process wasn't launched through docker-compose's `environment:` block.
load_dotenv()

# This host advertises IPv6 addresses but outbound IPv6 to the internet is a
# black hole (SYN sent, nothing ever comes back — confirmed live: `curl -6`
# to accounts.google.com times out completely while `curl -4` succeeds in
# ~0.1s). Python's stdlib tries getaddrinfo()'s results in order, which
# prefers IPv6 when present, so any outbound call (OAuth token exchange,
# SMTP) silently hangs forever picking the dead route. Filtering to IPv4
# here, before anything else in this process makes a network call, fixes it
# app-wide — smtplib, requests, and Authlib's OAuth client all resolve
# through this same stdlib function.
_orig_getaddrinfo = socket.getaddrinfo
def _ipv4_only_getaddrinfo(*args, **kwargs):
    return [r for r in _orig_getaddrinfo(*args, **kwargs) if r[0] == socket.AF_INET]
socket.getaddrinfo = _ipv4_only_getaddrinfo

from extensions import db, migrate, login_manager, oauth, limiter
from helpers import FRONTEND_URL, load_user_from_bearer_token

app = Flask(__name__)
# Exactly one trusted hop: nginx. It resolves the real client address itself
# (realip from the Funnel hop, see nginx.conf) and OVERWRITES
# X-Forwarded-For with a single value, so the last entry is always nginx's
# verdict. History: nginx used to append to the header Funnel had already
# set, leaving two entries; ProxyFix took the last one — the docker bridge —
# so every request shared one remote_addr and every per-IP rate limit
# (signup 5/h, resend-verification 3/h, ...) was one bucket for the whole
# app. Trusting two hops here instead would let anyone reaching nginx
# directly on :8080 spoof their address with a hand-made two-entry header.
app.wsgi_app = ProxyFix(app.wsgi_app, x_proto=1, x_host=1, x_for=1)

# The Capacitor shells serve the bundled frontend from their own origin
# (capacitor://localhost on iOS, https://localhost on Android) and call this
# API cross-origin with a bearer token, so those origins must be allowed
# alongside the web app's. ALLOWED_ORIGINS (comma-separated) overrides the
# whole list when set.
NATIVE_APP_ORIGINS = ['capacitor://localhost', 'https://localhost', 'http://localhost']
ALLOWED_ORIGINS = [
    origin.strip() for origin in os.getenv('ALLOWED_ORIGINS', '').split(',') if origin.strip()
] or [FRONTEND_URL, *NATIVE_APP_ORIGINS]

CORS(
    app,
    resources={r"/api/*": {"origins": ALLOWED_ORIGINS}},
    supports_credentials=True,
)

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
app.config['SECRET_KEY'] = os.getenv("FLASK_SECRET_KEY")
if not app.config['SECRET_KEY']:
    # Without this the app boots fine and then 500s on the first login
    # (itsdangerous can't sign with None) — fail at startup instead.
    raise RuntimeError('FLASK_SECRET_KEY is not set')
# K2_DATABASE_URI must be honored here: Flask-SQLAlchemy 3.x creates the
# engine at SQLAlchemy(app) time, so config changes after import are ignored.
# Tests rely on this env var to avoid touching the real app.db.
app.config['SQLALCHEMY_DATABASE_URI'] = os.getenv(
    'K2_DATABASE_URI', f'sqlite:///{os.path.join(BASE_DIR, 'app.db')}'
)
app.config['SQLALCHEMY_TRACK_MODIFICATIONS'] = False
# Background threads (push sends, feedback forwarding) commit alongside
# request threads, and gunicorn runs threaded workers now. pysqlite's
# default 5s busy timeout was the only thing between that and "database is
# locked" errors. WAL mode would help more, but docker-compose bind-mounts
# app.db as a single file, so WAL's -wal/-shm sidecars would live in the
# container's throwaway layer — revisit once the DB moves to a directory
# mount or off this host.
app.config['SQLALCHEMY_ENGINE_OPTIONS'] = {'connect_args': {'timeout': 15}}
app.config['SESSION_COOKIE_SAMESITE'] = 'Lax'
app.config['SESSION_COOKIE_HTTPONLY'] = True
app.config['SESSION_COOKIE_SECURE'] = True
# The remember_token cookie is separate from the session cookie and has
# weaker Flask-Login defaults (SECURE=False, SAMESITE=None) — harden it too.
app.config['REMEMBER_COOKIE_SAMESITE'] = 'Lax'
app.config['REMEMBER_COOKIE_HTTPONLY'] = True
app.config['REMEMBER_COOKIE_SECURE'] = True
app.config['MAX_CONTENT_LENGTH'] = 10 * 1024 * 1024 # 10MB

# K2_MEDIA_DIR lets dev (dev.sh) and the test suite (tests/conftest.py) keep
# their uploads apart from production's backend/media. Deleting a post or an
# account removes files under this directory, so it must never be the
# production folder outside production.
MEDIA_DIR = os.environ.get('K2_MEDIA_DIR') or os.path.join(BASE_DIR, 'media')
os.makedirs(MEDIA_DIR, exist_ok=True)


@event.listens_for(Engine, 'connect')
def enforce_sqlite_foreign_keys(dbapi_connection, _connection_record):
    # SQLite ignores FOREIGN KEY clauses unless each connection opts in. The
    # models declare no ON DELETE behaviour, so cascades.py spells every one
    # out by hand; with this on, a dependent it misses fails the commit
    # instead of silently leaving an orphan. migrations/env.py turns it back
    # off for Alembic's batch table rebuilds, which drop referenced tables.
    if isinstance(dbapi_connection, sqlite3.Connection):
        dbapi_connection.execute('PRAGMA foreign_keys=ON')


db.init_app(app)
migrate.init_app(app, db)
login_manager.init_app(app)
limiter.init_app(app)
from models import User, Post, SessionCover, Reaction, Gym, Plan, PlanAttendee, PlanInvite, Notification, Follow, SocialLink

oauth.init_app(app)
oauth.register(
    name='google',
    client_id=os.getenv("GOOGLE_CLIENT_ID"),
    client_secret=os.getenv("GOOGLE_CLIENT_SECRET"),
    server_metadata_url='https://accounts.google.com/.well-known/openid-configuration',
    client_kwargs={
            'scope':'openid email profile',
            # Authlib's OAuth2Session has no default timeout otherwise — a
            # stalled call to Google (metadata fetch, token exchange,
            # userinfo) hangs the handling thread forever with no error and
            # no log line. Same class of bug as the SMTP timeout fix.
            'default_timeout': 10,
    }
)
oauth.register(
    name='apple',
    client_id=os.getenv('APPLE_CLIENT_ID'),
    # Not a static secret — a short-lived ES256 JWT generated by
    # backend/scripts/generate_apple_client_secret.py and pasted in here.
    # See that script's docstring for rotation (Apple caps it at ~6 months).
    client_secret=os.getenv('APPLE_CLIENT_SECRET'),
    # Same server_metadata_url pattern as Google above — lets Authlib
    # resolve Apple's JWKS itself for id_token verification in
    # apple_callback, rather than hand-wiring authorize/token/jwks URLs.
    server_metadata_url='https://appleid.apple.com/.well-known/openid-configuration',
    client_kwargs={'scope': 'name email', 'response_mode': 'form_post', 'default_timeout': 10},
)


@login_manager.user_loader
def load_user(user_id):
    user = db.session.get(User, int(user_id))
    # A ban takes effect on the next request, even for sessions already
    # signed in: the cookie still names them, but they resolve to nobody.
    if user is None or user.is_banned:
        return None
    return user


# Native apps authenticate with `Authorization: Bearer <token>` instead of
# the session cookie; flask-login only calls this when the cookie has no user.
login_manager.request_loader(load_user_from_bearer_token)


@login_manager.unauthorized_handler
def unauthorized():
    return {'error': 'login required'}, 401


# Clients render `error` verbatim, so framework-generated descriptions that
# read like internals ("5 per 1 hour", "The data value transmitted exceeds
# the capacity limit.") get human wording here, once, instead of per view.
FRIENDLY_HTTP_ERRORS = {
    413: 'That upload is too large.',
    429: 'Too many attempts — try again later.',
}


@app.errorhandler(HTTPException)
def handle_http_exception(error):
    """Every API consumer speaks JSON, but Werkzeug's default error pages are
    HTML — the web client got away with it only because api.js swallows a
    failed res.json(). Native clients need a real body. This covers 401 from
    login_required, 404/405 routing, 413 from MAX_CONTENT_LENGTH, 429 from
    flask-limiter, and the 500 Flask wraps unhandled exceptions in (outside
    TESTING/DEBUG, where they propagate so tests see the traceback). Flask
    has already logged the traceback for 500s before calling this."""
    message = FRIENDLY_HTTP_ERRORS.get(error.code) or error.description or error.name
    return {'error': message}, error.code


import routes_health
from routes_health import health_bp
from routes_auth import auth_bp
from routes_users import users_bp
from routes_posts import posts_bp
from routes_sessions import sessions_bp
from routes_plans import plans_bp
from routes_gyms import gyms_bp
from routes_admin import admin_bp
from routes_notifications import notifications_bp
from routes_media import media_bp
from routes_comments import comments_bp
from routes_invites import invites_bp
from routes_push import push_bp
from routes_feedback import feedback_bp
from routes_reports import reports_bp

@app.before_request
def refuse_outdated_native_clients():
    """426 for native builds older than K2_MIN_CLIENT_VERSION (see
    routes_health). /api/health itself stays reachable so the client can
    learn the minimum, and requests without the header (the web app, which
    is always current) are untouched."""
    if request.path == '/api/health' or not request.path.startswith('/api/'):
        return None
    client_version = request.headers.get(routes_health.CLIENT_VERSION_HEADER)
    if client_version is None or not routes_health.client_is_too_old(client_version):
        return None
    return {
        'error': 'This version of K2 is too old — please update the app.',
        'code': 'update_required',
        'min_client_version': routes_health.MIN_CLIENT_VERSION,
    }, 426


app.register_blueprint(health_bp)
app.register_blueprint(auth_bp)
app.register_blueprint(users_bp)
app.register_blueprint(posts_bp)
app.register_blueprint(sessions_bp)
app.register_blueprint(plans_bp)
app.register_blueprint(gyms_bp)
app.register_blueprint(admin_bp)
app.register_blueprint(notifications_bp)
app.register_blueprint(media_bp)
app.register_blueprint(comments_bp)
app.register_blueprint(invites_bp)
app.register_blueprint(push_bp)
app.register_blueprint(feedback_bp)
app.register_blueprint(reports_bp)

if __name__ == '__main__':
    app.run(debug=True, port=5000)
