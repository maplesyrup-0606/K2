from flask import Blueprint, send_from_directory

import app

media_bp = Blueprint('media', __name__)


# Deliberately public. In production nginx serves /media/ straight from disk
# (nginx.conf `location /media/`) and never reaches this route, so a
# login_required here only ever applied to the dev server and gave a false
# sense of privacy. Media URLs are unguessable uuid filenames instead, and
# the native apps load <img> tags without cookies — the privacy policy
# discloses "anyone with the link".
@media_bp.route("/media/<path:filepath>")
def serve_media(filepath):
    response = send_from_directory(app.MEDIA_DIR, filepath)
    response.headers['Cache-Control'] = 'public, max-age=31536000, immutable'
    return response
