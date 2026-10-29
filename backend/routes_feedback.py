import base64
import os
import uuid
from datetime import datetime, timedelta, timezone

import requests
from flask import Blueprint, request
from flask_login import current_user, login_required
from PIL import Image, ImageOps, UnidentifiedImageError

import app
from emailer import run_in_background
from extensions import db, limiter
from helpers import ALLOWED_MIMES
from models import Feedback

feedback_bp = Blueprint('feedback', __name__)

CATEGORIES = ('bug', 'idea', 'confusing', 'other')
MAX_MESSAGE_LENGTH = 2000
MAX_PHOTOS = 3
# Decoding is what costs memory (~3 bytes/pixel) and the app runs one gunicorn
# worker, so cap pixels well below Pillow's own bomb threshold.
MAX_PHOTO_PIXELS = 25_000_000
FEEDBACK_MEDIA_SUBDIR = 'feedback'
# Apps Script cold-starts and uploads to Drive can take 10s+; this runs on a
# background thread, so waiting longer costs nothing.
SHEET_TIMEOUT_SECONDS = 45
SHEET_OK_RESPONSE = 'ok'
# Rows younger than this may still be on their first forward attempt; retrying
# them now could double-post.
RESYNC_MIN_AGE = timedelta(minutes=2)


def _encode_photos(feedback):
    """The sheet's Apps Script saves photos into Drive itself, so ship the
    bytes (base64) rather than K2 URLs that sit behind a login."""
    photos = []
    for index, path in enumerate(feedback.photo_paths or [], start=1):
        try:
            with open(os.path.join(app.MEDIA_DIR, path), 'rb') as photo_file:
                data = base64.b64encode(photo_file.read()).decode('ascii')
        except OSError as error:
            print(f'[feedback] missing photo {path} for #{feedback.id}: {error}')
            continue
        photos.append({'name': f'feedback-{feedback.id}-{index}.jpg', 'data': data})
    return photos


def forward_to_sheet(feedback_id):
    # Runs on a bare background thread, so it needs its own app context.
    # Deferred import: see helpers._send_push_sync.
    from app import app as flask_app
    webhook_url = os.getenv('FEEDBACK_SHEET_WEBHOOK_URL')
    if not webhook_url:
        return
    secret = os.getenv('FEEDBACK_SHEET_SECRET')
    if not secret:
        print('[feedback] skipped — FEEDBACK_SHEET_SECRET not set')
        return
    with flask_app.app_context():
        feedback = db.session.get(Feedback, feedback_id)
        if feedback is None or feedback.synced_at is not None:
            return
        photos = _encode_photos(feedback)
        created_at = feedback.created_at
        if created_at.tzinfo is None:
            # SQLite hands datetimes back naive; they were stored as UTC.
            created_at = created_at.replace(tzinfo=timezone.utc)
        payload = {
            'secret': secret,
            # Lets the Apps Script ignore a retry of a row it already wrote.
            # Ids restart at 1 in every database, so the script keys its
            # dedupe on env + id; otherwise a dev test blocks the same prod id.
            'id': feedback.id,
            'env': os.getenv('FEEDBACK_ENV', 'dev'),
            'created_at': created_at.isoformat(),
            'username': feedback.user.username,
            'category': feedback.category,
            'message': feedback.message,
            'page': feedback.page or '',
            'user_agent': feedback.user_agent or '',
            'photos': photos,
        }
        try:
            response = requests.post(webhook_url, json=payload, timeout=SHEET_TIMEOUT_SECONDS)
            response.raise_for_status()
        except requests.RequestException as error:
            print(f'[feedback] sheet forward failed for #{feedback_id}: {error}')
            return
        # Apps Script answers a wrong secret with a plain 200, so the body is
        # the only signal that the row actually landed.
        if response.text.strip() != SHEET_OK_RESPONSE:
            print(f'[feedback] sheet rejected #{feedback_id}: {response.text[:100]!r}')
            return
        feedback.synced_at = datetime.now(timezone.utc)
        db.session.commit()


def resync_pending_feedback():
    """Retries every row the sheet hasn't confirmed. Returns (sent, failed)."""
    cutoff = datetime.now(timezone.utc) - RESYNC_MIN_AGE
    pending_ids = [
        feedback_id for (feedback_id,) in
        db.session.query(Feedback.id)
        .filter(Feedback.synced_at.is_(None), Feedback.created_at < cutoff)
        .order_by(Feedback.id)
        .all()
    ]
    sent = 0
    for feedback_id in pending_ids:
        forward_to_sheet(feedback_id)
        db.session.expire_all()
        if db.session.get(Feedback, feedback_id).synced_at is not None:
            sent += 1
    return sent, len(pending_ids) - sent


def _validate_photos(photos):
    """Returns an error string, or None when every upload is a usable image."""
    if len(photos) > MAX_PHOTOS:
        return f'at most {MAX_PHOTOS} photos'
    for photo in photos:
        if photo.mimetype not in ALLOWED_MIMES:
            return 'photos must be jpeg, png, or webp'
        try:
            with Image.open(photo.stream) as image:
                if image.width * image.height > MAX_PHOTO_PIXELS:
                    return 'a photo is too large — try a smaller image'
                # load() decodes the pixels, unlike verify(), so truncated or
                # corrupt files fail here as a 400 instead of in _save_photo.
                image.load()
        except (UnidentifiedImageError, OSError, SyntaxError, ValueError, Image.DecompressionBombError):
            return 'a photo is not a valid image'
        photo.stream.seek(0)
    return None


def _save_photo(photo):
    """Re-encodes to a bounded JPEG (same as post photos) and returns its
    path relative to MEDIA_DIR."""
    directory = os.path.join(app.MEDIA_DIR, FEEDBACK_MEDIA_SUBDIR)
    os.makedirs(directory, exist_ok=True)
    filename = f'{uuid.uuid4().hex}.jpg'
    with Image.open(photo.stream) as image:
        image = ImageOps.exif_transpose(image).convert('RGB')
        image.thumbnail((1600, 1600), Image.LANCZOS)
        image.save(os.path.join(directory, filename), format='JPEG', quality=85, optimize=True)
    return f'{FEEDBACK_MEDIA_SUBDIR}/{filename}'


@feedback_bp.route('/api/feedback', methods=['POST'])
@login_required
@limiter.limit('10 per hour')
def submit_feedback():
    form = request.form
    category = form.get('category')
    message = (form.get('message') or '').strip()
    page = (form.get('page') or '').strip()[:200] or None
    photos = [photo for photo in request.files.getlist('photos') if photo.filename]

    if category not in CATEGORIES:
        return {'error': f"category must be one of: {', '.join(CATEGORIES)}"}, 400
    if not message:
        return {'error': 'message is required'}, 400
    if len(message) > MAX_MESSAGE_LENGTH:
        return {'error': f'message must be {MAX_MESSAGE_LENGTH} characters or fewer'}, 400
    photo_error = _validate_photos(photos)
    if photo_error:
        return {'error': photo_error}, 400

    saved_paths = []
    try:
        for photo in photos:
            saved_paths.append(_save_photo(photo))
        feedback = Feedback(
            user_id=current_user.id,
            category=category,
            message=message,
            page=page,
            user_agent=(request.headers.get('User-Agent') or '')[:500] or None,
            photo_paths=saved_paths or None,
        )
        db.session.add(feedback)
        db.session.commit()
    except Exception:
        # Don't strand files on disk for a row that never got written.
        db.session.rollback()
        for path in saved_paths:
            try:
                os.remove(os.path.join(app.MEDIA_DIR, path))
            except OSError:
                pass
        raise

    run_in_background(forward_to_sheet, feedback.id)
    return {'id': feedback.id}, 201
