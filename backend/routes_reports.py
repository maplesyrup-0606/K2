"""User-facing side of moderation: flag a post, comment or account for an
admin. The admin queue that consumes these lives in routes_admin.py."""
from flask import Blueprint, request
from flask_login import current_user, login_required

from extensions import db, limiter
from models import Comment, Post, Report, User, REPORT_REASONS, REPORT_TARGET_TYPES
from helpers import user_rate_limit_key

reports_bp = Blueprint('reports', __name__)

REPORT_DETAILS_MAX_LEN = 500


def _resolve_target(target_type, target_id):
    """Returns (reported_user, post, comment) for a valid target, else None.
    A missing target is reported as not found rather than silently accepted
    so a stale client can't file reports against nothing."""
    if target_type == 'post':
        post = db.session.get(Post, target_id)
        return (post.user, post, None) if post is not None else None
    if target_type == 'comment':
        comment = db.session.get(Comment, target_id)
        return (comment.user, None, comment) if comment is not None else None
    user = db.session.get(User, target_id)
    return (user, None, None) if user is not None else None


@reports_bp.route('/api/reports', methods=['POST'])
@login_required
@limiter.limit('20 per day', key_func=user_rate_limit_key)
def create_report():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return {'error': 'body must be a JSON object'}, 400

    target_type = data.get('target_type')
    if target_type not in REPORT_TARGET_TYPES:
        return {'error': f"target_type must be one of: {', '.join(REPORT_TARGET_TYPES)}"}, 400
    target_id = data.get('target_id')
    if not isinstance(target_id, int) or isinstance(target_id, bool):
        return {'error': 'target_id must be an integer'}, 400
    reason = data.get('reason')
    if reason not in REPORT_REASONS:
        return {'error': f"reason must be one of: {', '.join(REPORT_REASONS)}"}, 400
    details = data.get('details')
    if details is not None:
        if not isinstance(details, str):
            return {'error': 'details must be a string'}, 400
        details = details.strip()[:REPORT_DETAILS_MAX_LEN] or None

    target = _resolve_target(target_type, target_id)
    if target is None:
        return {'error': f'{target_type} not found'}, 404
    reported_user, post, comment = target
    if reported_user.id == current_user.id:
        return {'error': 'you cannot report yourself'}, 400

    # One open report per (reporter, target): repeat taps shouldn't pile up
    # duplicates in the queue, but the reporter still gets a success.
    existing = Report.query.filter_by(
        reporter_id=current_user.id, target_type=target_type, status='open',
        post_id=post.id if post else None,
        comment_id=comment.id if comment else None,
        reported_user_id=reported_user.id,
    ).first()
    if existing is not None:
        return {'id': existing.id, 'status': existing.status}, 200

    report = Report(
        reporter_id=current_user.id,
        reported_user_id=reported_user.id,
        target_type=target_type,
        post_id=post.id if post else None,
        comment_id=comment.id if comment else None,
        reason=reason,
        details=details,
    )
    db.session.add(report)
    db.session.commit()
    return {'id': report.id, 'status': report.status}, 201
