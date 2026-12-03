import app as app_module
from datetime import datetime, timezone

from flask import Blueprint, request
from flask_login import current_user

from cascades import delete_comment_records, delete_post_records, remove_media_paths
from extensions import db
from models import ApiToken, Gym, Plan, Report, User
from helpers import iso_utc, admin_required, gym_payload, user_payload

admin_bp = Blueprint('admin', __name__)


@admin_bp.route('/api/admin/gyms', methods=['POST'])
@admin_required
def add_gym():
    data = request.get_json(silent=True) or {}
    name = (data.get('name') or '').strip()

    if not (1 <= len(name) <= 120):
        return {'error': 'name must be 1-120 chars'}, 400

    city = (data.get('city') or '').strip() or None
    if city and len(city) > 120:
        return {'error': 'city must be 1-120 chars'}, 400

    country = (data.get('country') or '').strip() or None
    if country and len(country) > 120:
        return {'error': 'country must be 1-120 chars'}, 400

    existing = Gym.query.filter_by(name=name).first()
    if existing is not None:
        return gym_payload(existing), 200

    gym = Gym(name=name, city=city, country=country)
    db.session.add(gym)
    db.session.commit()
    return gym_payload(gym), 201

@admin_bp.route('/api/admin/gyms/<int:gym_id>', methods=['PATCH'])
@admin_required
def update_gym(gym_id):
    gym = db.session.get(Gym, gym_id)
    if gym is None:
        return {'error': 'gym not found'}, 404

    data = request.get_json(silent=True) or {}
    if 'name' in data:
        name = (data['name'] or '').strip()
        if not (1 <= len(name) <= 120):
            return {'error': 'name must be 1-120 chars'}, 400

        existing = Gym.query.filter_by(name=name).first()
        if existing is not None and existing.id != gym_id:
            return {'error': 'name already taken'}, 409

        gym.name = name

    if 'city' in data:
        city = (data['city'] or '').strip() or None
        if city and len(city) > 120:
            return {'error': 'city must be 1-120 chars'}, 400
        gym.city = city

    if 'country' in data:
        country = (data['country'] or '').strip() or None
        if country and len(country) > 120:
            return {'error': 'country must be 1-120 chars'}, 400
        gym.country = country

    db.session.commit()
    return gym_payload(gym)

@admin_bp.route('/api/admin/gyms/<int:gym_id>', methods=['DELETE'])
@admin_required
def remove_gym(gym_id):
    gym = db.session.get(Gym, gym_id)
    if gym is None:
        return {'error': 'gym not found'}, 404

    in_use = Plan.query.filter_by(gym_id=gym_id).first() is not None
    if in_use:
        return {'error' : 'gym is referenced by existing plans'}, 409

    db.session.delete(gym)
    db.session.commit()
    return '', 204


def _find_user(identifier):
    """Resolve what an admin typed: an email (has an '@' past the first char),
    else a username (a leading '@' is allowed), else a numeric user id."""
    if '@' in identifier[1:]:
        return User.query.filter_by(email=identifier.lower()).first()
    username = identifier.lstrip('@')
    user = User.query.filter(db.func.lower(User.username) == username.lower()).first()
    if user is None and username.isdigit():
        user = db.session.get(User, int(username))
    return user


@admin_bp.route('/api/admin/admins', methods=['GET'])
@admin_required
def list_admins():
    admins = User.query.filter_by(is_admin=True).order_by(User.id).all()
    return {'admins': [user_payload(admin) for admin in admins]}


@admin_bp.route('/api/admin/admins', methods=['POST'])
@admin_required
def add_admin():
    data = request.get_json(silent=True) or {}
    identifier = (data.get('identifier') or '').strip()
    if not (1 <= len(identifier) <= 255):
        return {'error': 'enter an email, username, or user id'}, 400

    user = _find_user(identifier)
    if user is None:
        return {'error': 'no user found with that email, username, or id'}, 404
    if user.is_admin:
        return {'error': f'{user.display_name} is already an admin'}, 409
    # Signup lets a later registrant overwrite an unverified account, so
    # promoting one could hand admin to whoever completes that signup.
    if not user.email_verified:
        return {'error': f'{user.display_name} has not verified their email yet'}, 409

    user.is_admin = True
    db.session.commit()
    return user_payload(user), 201


# ─── Moderation queue ────────────────────────────────────────────────────────

def _user_card(user):
    if user is None:
        return None
    return {
        'id': user.id,
        'username': user.username,
        'display_name': user.display_name,
        'avatar_url': user.avatar_url,
        'is_banned': user.is_banned,
    }


def _report_payload(report):
    post = report.post
    comment = report.comment
    return {
        'id': report.id,
        'target_type': report.target_type,
        'reason': report.reason,
        'details': report.details,
        'status': report.status,
        'action': report.action,
        'created_at': iso_utc(report.created_at),
        'resolved_at': iso_utc(report.resolved_at) if report.resolved_at else None,
        'resolved_by': _user_card(report.resolved_by),
        'reporter': _user_card(report.reporter),
        'reported_user': _user_card(report.reported_user),
        # None once the content has been deleted (the FK is nulled then).
        'post': {'id': post.id, 'photo_path': post.photo_path, 'notes': post.notes} if post else None,
        'comment': {'id': comment.id, 'post_id': comment.post_id, 'body': comment.body} if comment else None,
    }


@admin_bp.route('/api/admin/reports', methods=['GET'])
@admin_required
def list_reports():
    status = request.args.get('status', 'open')
    if status not in ('open', 'closed'):
        return {'error': 'status must be open or closed'}, 400
    reports = (
        Report.query
        .filter_by(status=status)
        .order_by(Report.created_at.desc(), Report.id.desc())
        .limit(200)
        .all()
    )
    return {
        'reports': [_report_payload(report) for report in reports],
        'open_count': Report.query.filter_by(status='open').count(),
    }


def _close_reports(reports, action):
    now = datetime.now(timezone.utc)
    for report in reports:
        report.status = 'closed'
        report.action = action
        report.resolved_at = now
        report.resolved_by_id = current_user.id


@admin_bp.route('/api/admin/reports/<int:report_id>/resolve', methods=['POST'])
@admin_required
def resolve_report(report_id):
    """dismiss: close this report only. remove: delete the reported post or
    comment (every open report on it closes as 'removed'). ban: suspend the
    reported account, remove the reported content if any, and close every
    open report about that account as 'banned'."""
    report = db.session.get(Report, report_id)
    if report is None:
        return {'error': 'report not found'}, 404
    if report.status != 'open':
        return {'error': 'report is already closed'}, 409

    data = request.get_json(silent=True) or {}
    action = data.get('action')
    if action not in ('dismiss', 'remove', 'ban'):
        return {'error': 'action must be dismiss, remove or ban'}, 400

    if action == 'dismiss':
        _close_reports([report], 'dismissed')
        db.session.commit()
        return _report_payload(report)

    reported_user = report.reported_user
    media_paths = []
    if action == 'ban':
        if reported_user.id == current_user.id:
            return {'error': 'you cannot ban yourself'}, 400
        if reported_user.is_admin:
            return {'error': 'demote the admin before banning them'}, 409

    # Removing content: the cascade nulls the FK on every report pointing at
    # it and closes the open ones as 'removed'. For a ban we overwrite that
    # with 'banned' below, since that was the decision taken.
    # Remember which reports on this content were open: the cascade closes
    # them as 'removed' and nulls their FK, so they cannot be found afterwards.
    open_on_content = []
    if report.post is not None:
        open_on_content = Report.query.filter_by(post_id=report.post.id, status='open').all()
    elif report.comment is not None:
        open_on_content = Report.query.filter_by(comment_id=report.comment.id, status='open').all()
    if report.post is not None:
        media_paths.append(delete_post_records(report.post))
    elif report.comment is not None:
        delete_comment_records(report.comment)
    elif action == 'remove':
        return {'error': 'there is no content to remove — dismiss or ban instead'}, 400

    if action == 'ban':
        reported_user.is_banned = True
        reported_user.banned_at = datetime.now(timezone.utc)
        # Native sessions die with the tokens; cookie sessions die on their
        # next request (app.load_user refuses banned accounts).
        ApiToken.query.filter_by(user_id=reported_user.id).delete(synchronize_session=False)
        _close_reports(
            Report.query.filter_by(reported_user_id=reported_user.id, status='open').all(),
            'banned',
        )
        # The cascade above already closed reports on the removed item with
        # synchronize_session=False, so refresh this row before relabelling.
        db.session.refresh(report)
        _close_reports({r.id: r for r in [report, *open_on_content]}.values(), 'banned')
    else:
        db.session.refresh(report)
        if report.status == 'open':
            _close_reports([report], 'removed')
        else:
            report.resolved_by_id = current_user.id

    db.session.commit()
    remove_media_paths(app_module.MEDIA_DIR, media_paths)
    return _report_payload(report)


@admin_bp.route('/api/admin/users/<int:user_id>/ban', methods=['DELETE'])
@admin_required
def unban_user(user_id):
    user = db.session.get(User, user_id)
    if user is None:
        return {'error': 'user not found'}, 404
    user.is_banned = False
    user.banned_at = None
    db.session.commit()
    return _user_card(user)
