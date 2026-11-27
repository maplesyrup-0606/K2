import os
import re
import uuid
from datetime import datetime, timezone, timedelta
from difflib import SequenceMatcher

from flask import Blueprint, request
from flask_login import current_user, login_required, logout_user
from PIL import Image, ImageOps
from sqlalchemy import func

import app
from cascades import delete_user_records, remove_media_paths
from extensions import db
from models import User, Post, Follow, Notification, SocialLink, Block
from helpers import (
    hidden_user_ids,
    is_hidden_from,
    validate_image_upload,
    iso_utc,
    user_payload,
    post_payload,
    _instagram_handle,
    _follow_state,
    _fuzzy_subsequence,
    normalize_instagram_handle,
    prune_notifications,
    send_push,
    valid_timezone,
)

users_bp = Blueprint('users', __name__)

USERNAME_RE = re.compile(r'^[a-z0-9_]{3,30}$')
BIO_MAX_LEN = 160
FOLLOW_LIST_MAX_LIMIT = 50
INSTAGRAM_HANDLE_RE = re.compile(r'^[a-zA-Z0-9_.]{1,30}$')


@users_bp.route('/api/users/me', methods=['PATCH'])
@login_required
def update_me():
    data = request.get_json(silent=True) or {}

    if 'display_name' in data:
        display_name = (data['display_name'] or '').strip()
        if not (1 <= len(display_name) <= 120):
            return {'error': 'display_name must be 1-120 characters'}, 400
        current_user.display_name = display_name
        if not current_user.is_onboarded:
            current_user.is_onboarded = True
        current_user.profile_customized = True

    if 'username' in data:
        username = (data['username'] or '').strip().lower()
        if not USERNAME_RE.match(username):
            return {'error': 'username must be 3-30 characters: lowercase letters, numbers, underscores only'}, 400
        if username != current_user.username:
            if User.query.filter_by(username=username).first():
                return {'error': 'username is already taken'}, 409
            current_user.username = username
        current_user.profile_customized = True

    if 'bio' in data:
        bio = data['bio']
        if bio is not None:
            bio = bio.strip()
            if len(bio) > BIO_MAX_LEN:
                return {'error': f'bio must be at most {BIO_MAX_LEN} characters'}, 400
            if bio == '':
                bio = None
        current_user.bio = bio

    if 'instagram_handle' in data:
        raw = data['instagram_handle']
        handle = normalize_instagram_handle(raw) if raw else ''
        existing_link = db.session.get(SocialLink, (current_user.id, 'instagram'))
        if not handle:
            if existing_link is not None:
                db.session.delete(existing_link)
        else:
            if not INSTAGRAM_HANDLE_RE.match(handle):
                return {'error': 'instagram_handle must be 1-30 letters, numbers, periods, or underscores'}, 400
            if existing_link is None:
                db.session.add(SocialLink(user_id=current_user.id, platform='instagram', handle=handle))
            else:
                existing_link.handle = handle

    if 'timezone' in data:
        tz_name = valid_timezone(data['timezone'])
        if tz_name is None:
            return {'error': 'timezone must be a valid IANA zone name'}, 400
        current_user.tz_name = tz_name

    db.session.commit()
    return user_payload(current_user)


@users_bp.route('/api/users/me', methods=['DELETE'])
@login_required
def delete_me():
    """Permanently deletes the signed-in account and everything it owns.
    Both app stores require this to be possible from inside the app. The
    body must echo the username so a stray request can't wipe an account;
    the client asks the user to type it."""
    data = request.get_json(silent=True)
    confirm = data.get('confirm') if isinstance(data, dict) else None
    if not isinstance(confirm, str) or confirm.strip().lower() != current_user.username:
        return {'error': 'type your username to confirm'}, 400

    if current_user.is_admin and User.query.filter_by(is_admin=True).count() == 1:
        return {'error': 'you are the only admin — make someone else an admin first'}, 409

    user = current_user._get_current_object()
    media_paths = delete_user_records(user)
    db.session.commit()
    # The cookie session (and any remember token) still names the deleted id;
    # drop it so the next request is anonymous rather than a 401 surprise.
    logout_user()
    remove_media_paths(app.MEDIA_DIR, media_paths)
    return '', 204


@users_bp.route('/api/users/me/avatar', methods=['POST'])
@login_required
def update_avatar():
    photo = request.files.get('photo')
    if photo is None or photo.filename == '':
        return {'error': 'photo is required'}, 400

    photo_error = validate_image_upload(photo)
    if photo_error:
        return {'error': photo_error}, 400

    user_dir = os.path.join(app.MEDIA_DIR, str(current_user.id))
    os.makedirs(user_dir, exist_ok=True)
    # A fresh uuid per upload rather than a fixed avatar.jpg: /media/ is
    # public and cached for a year as immutable, so a stable per-user path
    # was both enumerable by user id and showed stale avatars after a change.
    filename = f"avatar-{uuid.uuid4().hex}.jpg"
    avatar_disk = os.path.join(user_dir, filename)

    with Image.open(photo.stream) as img:
        img = ImageOps.exif_transpose(img)
        img = img.convert('RGB')
        img.thumbnail((400, 400), Image.LANCZOS)
        img.save(avatar_disk, format='JPEG', quality=85, optimize=True)

    _remove_uploaded_avatar(current_user)
    current_user.avatar_url = f"/media/{current_user.id}/{filename}"
    current_user.profile_customized = True
    db.session.commit()
    return user_payload(current_user)


def _remove_uploaded_avatar(user):
    """Deletes the user's current avatar file if it is one we stored (as
    opposed to a Google profile picture URL). Covers the legacy fixed
    avatar.jpg path as well as uuid-named ones."""
    own_prefix = f"/media/{user.id}/"
    if not user.avatar_url or not user.avatar_url.startswith(own_prefix):
        return
    relative_path = user.avatar_url[len('/media/'):]
    try:
        os.remove(os.path.join(app.MEDIA_DIR, relative_path))
    except OSError:
        pass


@users_bp.route('/api/users/<username>', methods=['GET'])
@login_required
def get_user(username):
    user = User.query.filter_by(username=username).first()

    # Someone who blocked the viewer, or a banned account, is simply not
    # found. Someone the viewer blocked *is* returned (with is_blocked) so
    # the profile page can offer Unblock; their content lists come back empty.
    if user is None or user.is_banned or db.session.get(Block, (user.id, current_user.id)) is not None:
        return {'error': 'user not found'}, 404

    return {
        'id': user.id,
        'username': user.username,
        'display_name': user.display_name,
        'avatar_url': user.avatar_url,
        'bio': user.bio,
        'instagram_handle': _instagram_handle(user),
        'created_at': iso_utc(user.created_at),
        **_follow_state(user),
    }


@users_bp.route('/api/users/<username>/follow', methods=['POST'])
@login_required
def follow_user(username):
    user = User.query.filter_by(username=username).first()
    if user is None or is_hidden_from(current_user.id, user):
        return {'error': 'user not found'}, 404
    if user.id == current_user.id:
        return {'error': 'cannot follow yourself'}, 400
    if db.session.get(Follow, (current_user.id, user.id)) is None:
        db.session.add(Follow(follower_id=current_user.id, followed_id=user.id))
        db.session.add(Notification(
            user_id=user.id,
            actor_id=current_user.id,
            type='follow',
        ))
        db.session.commit()
        prune_notifications(user.id)
        send_push(
            user.id,
            title='New follower',
            body=f'{current_user.display_name} started following you',
            url=f'/u/{current_user.username}',
        )
    return _follow_state(user)


@users_bp.route('/api/users/me/following', methods=['GET'])
@login_required
def list_following():
    followees = (
        db.session.query(User)
        .join(Follow, Follow.followed_id == User.id)
        .filter(Follow.follower_id == current_user.id)
        .order_by(User.display_name.asc())
        .all()
    )
    return {
        'users': [
            {
                'id': u.id,
                'username': u.username,
                'display_name': u.display_name,
                'avatar_url': u.avatar_url,
            }
            for u in followees
        ]
    }


def _follow_list_response(username, listing_followers):
    """One page of the people who follow `username` (listing_followers) or
    whom `username` follows, newest follow first. Deliberately exposes only
    the public card fields — never email."""
    user = User.query.filter_by(username=username).first()
    if user is None:
        return {'error': 'user not found'}, 404

    try:
        limit = min(max(int(request.args.get('limit', 20)), 1), FOLLOW_LIST_MAX_LIMIT)
        offset = max(int(request.args.get('offset', 0)), 0)
    except ValueError:
        return {'error': 'limit/offset must be integers'}, 400

    if listing_followers:
        join_on, filter_on = Follow.follower_id == User.id, Follow.followed_id == user.id
    else:
        join_on, filter_on = Follow.followed_id == User.id, Follow.follower_id == user.id

    # One extra row tells us whether another page exists without a count query.
    rows = (
        db.session.query(User)
        .join(Follow, join_on)
        .filter(filter_on)
        .filter(~User.id.in_(hidden_user_ids(current_user.id)))
        .order_by(Follow.created_at.desc(), User.id.desc())
        .offset(offset)
        .limit(limit + 1)
        .all()
    )
    return {
        'users': [
            {
                'id': u.id,
                'username': u.username,
                'display_name': u.display_name,
                'avatar_url': u.avatar_url,
            }
            for u in rows[:limit]
        ],
        'next_offset': offset + limit if len(rows) > limit else None,
    }


@users_bp.route('/api/users/<username>/followers', methods=['GET'])
@login_required
def list_followers(username):
    return _follow_list_response(username, listing_followers=True)


@users_bp.route('/api/users/<username>/following', methods=['GET'])
@login_required
def list_user_following(username):
    return _follow_list_response(username, listing_followers=False)


@users_bp.route('/api/users/<username>/block', methods=['POST'])
@login_required
def block_user(username):
    user = User.query.filter_by(username=username).first()
    if user is None or user.is_banned:
        return {'error': 'user not found'}, 404
    if user.id == current_user.id:
        return {'error': 'cannot block yourself'}, 400
    if db.session.get(Block, (current_user.id, user.id)) is None:
        db.session.add(Block(blocker_id=current_user.id, blocked_id=user.id))
        # Blocking severs the relationship in both directions; unblocking
        # later does not restore it.
        Follow.query.filter(
            db.or_(
                db.and_(Follow.follower_id == current_user.id, Follow.followed_id == user.id),
                db.and_(Follow.follower_id == user.id, Follow.followed_id == current_user.id),
            )
        ).delete(synchronize_session=False)
        db.session.commit()
    return _follow_state(user)


@users_bp.route('/api/users/<username>/block', methods=['DELETE'])
@login_required
def unblock_user(username):
    user = User.query.filter_by(username=username).first()
    if user is None:
        return {'error': 'user not found'}, 404
    block = db.session.get(Block, (current_user.id, user.id))
    if block is not None:
        db.session.delete(block)
        db.session.commit()
    return _follow_state(user)


@users_bp.route('/api/users/me/blocked', methods=['GET'])
@login_required
def list_blocked():
    blocked = (
        db.session.query(User)
        .join(Block, Block.blocked_id == User.id)
        .filter(Block.blocker_id == current_user.id)
        .order_by(Block.created_at.desc())
        .all()
    )
    return {'users': [
        {'id': u.id, 'username': u.username, 'display_name': u.display_name, 'avatar_url': u.avatar_url}
        for u in blocked
    ]}


@users_bp.route('/api/users/<username>/follow', methods=['DELETE'])
@login_required
def unfollow_user(username):
    user = User.query.filter_by(username=username).first()
    if user is None:
        return {'error': 'user not found'}, 404
    existing = db.session.get(Follow, (current_user.id, user.id))
    if existing is not None:
        db.session.delete(existing)
        db.session.commit()
    return _follow_state(user)


@users_bp.route('/api/users', methods=['GET'])
@login_required
def search_users():
    q = request.args.get('q', '').strip().lower()
    if not q:
        return {'users': []}

    def score(user):
        best = 0.0
        for field in (user.username, user.display_name):
            text = (field or '').lower()
            if not text or not _fuzzy_subsequence(q, text):
                continue
            s = SequenceMatcher(None, q, text).ratio()
            # Prefix and substring hits rank above scattered subsequences
            if text.startswith(q):
                s += 1.0
            elif q in text:
                s += 0.5
            best = max(best, s)
        return best

    candidates = (
        User.query
        .filter_by(is_onboarded=True)
        .filter(~User.id.in_(hidden_user_ids(current_user.id)))
        .all()
    )
    scored = [(score(u), u) for u in candidates]
    matches = sorted(
        (item for item in scored if item[0] > 0),
        key=lambda item: item[0],
        reverse=True,
    )[:20]
    return {'users': [{
        'id': u.id,
        'username': u.username,
        'display_name': u.display_name,
        'avatar_url': u.avatar_url,
    } for _, u in matches]}

@users_bp.route('/api/users/<username>/posts', methods=['GET'])
@login_required
def list_user_posts(username):
    user = User.query.filter_by(username=username).first()

    if user is None or is_hidden_from(current_user.id, user):
        return {'error': 'user not found'}, 404

    try:
        limit = min(int(request.args.get('limit', 20)), 50)
        offset = max(int(request.args.get('offset', 0)), 0)

    except ValueError:
        return {'error': 'limit/offset must be integers'}, 400


    posts = (
        Post.query
        .filter_by(user_id=user.id)
        .order_by(Post.climbed_at.desc(), Post.id.desc())
        .limit(limit)
        .offset(offset)
        .all()
    )

    return {
        'posts': [post_payload(p) for p in posts],
        'next_offset': offset + len(posts) if len(posts) == limit else None,
    }

WINDOW_DAYS = {'30d':30,'90d':90,'1y':365}
@users_bp.route('/api/users/<username>/stats', methods=['GET'])
@login_required
def get_user_stats(username):
    user = User.query.filter_by(username=username).first()
    if user is None:
        return {'error' : 'user not found'}, 404

    window = request.args.get('window', '30d')
    if window != 'all' and window not in WINDOW_DAYS:
        return {'error': 'window must be one of: 30d, 90d, 1y, all'}, 400

    cutoff = None
    if window in WINDOW_DAYS:
        cutoff = datetime.now(timezone.utc) - timedelta(days=WINDOW_DAYS[window])

    base = Post.query.filter_by(user_id=user.id)
    if cutoff is not None:
        base = base.filter(Post.climbed_at >= cutoff)

    sessions = (
        base.with_entities(func.count(func.distinct(func.date(Post.climbed_at))))
        .scalar()
        or 0
    )

    sends = base.filter(Post.outcome == 'sent')
    total_sends = sends.count()

    flash_count = sends.filter(Post.attempts_bucket == '1').count()

    v_rows = (
        sends.filter(Post.grade_scale == 'v')
        .with_entities(Post.grade_value, func.count())
        .group_by(Post.grade_value)
        .all()
    )
    v_pyramid = {gv : count for gv, count in v_rows}

    comp_rows = (
        sends.filter(Post.grade_scale == 'comp')
        .with_entities(Post.grade_value, func.count())
        .group_by(Post.grade_value)
        .all()
    )
    comp_pyramid = {gv : count for gv, count in comp_rows}

    hardest_v = max(v_pyramid.keys(), default=None)
    hardest_comp = max(comp_pyramid.keys(), default=None)

    return {
        'window': window,
        'sessions': sessions,
        'total_sends': total_sends,
        'flash_count': flash_count,
        'hardest_v': hardest_v,
        'hardest_comp': hardest_comp,
        'v_pyramid': v_pyramid,
        'comp_pyramid': comp_pyramid,
    }
