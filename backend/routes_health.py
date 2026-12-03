"""Liveness plus the handful of facts a client needs before it signs in:
which server version this is, the oldest native build still allowed to talk
to it, and where the legal pages and support contact live."""
import os

from flask import Blueprint

health_bp = Blueprint('health', __name__)

# Set by the deploy (e.g. the git sha); 'dev' when run by hand.
APP_VERSION = os.getenv('K2_VERSION', 'dev')
# Native builds send their own version in X-K2-Client-Version; anything older
# than this gets a 426 from every /api route except this one, so the app can
# show "please update" instead of breaking on a response shape it doesn't
# understand. Bump it only for incompatible API changes; the API is otherwise
# additive-only so old builds keep working.
MIN_CLIENT_VERSION = os.getenv('K2_MIN_CLIENT_VERSION', '0.0.0')
CLIENT_VERSION_HEADER = 'X-K2-Client-Version'
SUPPORT_EMAIL = os.getenv('SUPPORT_EMAIL', 'k2bouldering@gmail.com')


def parse_version(text):
    """'1.2.3' -> (1, 2, 3); None for anything that isn't dotted integers
    (an unparseable header is ignored rather than locking a client out)."""
    if not isinstance(text, str):
        return None
    parts = text.strip().split('.')
    if not parts or not all(part.isdigit() for part in parts):
        return None
    return tuple(int(part) for part in parts)


def client_is_too_old(header_value):
    client = parse_version(header_value)
    minimum = parse_version(MIN_CLIENT_VERSION)
    if client is None or minimum is None:
        return False
    width = max(len(client), len(minimum))
    return client + (0,) * (width - len(client)) < minimum + (0,) * (width - len(minimum))


@health_bp.route('/api/health', methods=['GET'])
def get_health():
    return {
        'ok': True,
        'version': APP_VERSION,
        'min_client_version': MIN_CLIENT_VERSION,
        'support_email': SUPPORT_EMAIL,
    }
