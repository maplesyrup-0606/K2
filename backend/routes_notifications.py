from flask import Blueprint, request
from flask_login import current_user, login_required

from extensions import db
from models import Notification
from helpers import notification_payload, hidden_user_ids

notifications_bp = Blueprint('notifications', __name__)

DEFAULT_LIMIT = 20
MAX_LIMIT = 50


@notifications_bp.route('/api/notifications', methods=['GET'])
@login_required
def list_notifications():
    try:
        limit = min(int(request.args.get('limit', DEFAULT_LIMIT)), MAX_LIMIT)
        offset = max(int(request.args.get('offset', 0)), 0)
    except ValueError:
        return {'error': 'limit/offset must be integers'}, 400

    # Activity from people either side of a block (or banned) stays stored
    # but out of sight, so unblocking brings it back.
    visible = Notification.query.filter(
        Notification.user_id == current_user.id,
        ~Notification.actor_id.in_(hidden_user_ids(current_user.id)),
    )
    notifications = (
        visible
        .order_by(Notification.created_at.desc(), Notification.id.desc())
        .offset(offset)
        .limit(limit)
        .all()
    )

    unread_count = visible.filter(Notification.is_read.is_(False)).count()

    return {
        'notifications' : [notification_payload(n) for n in notifications],
        'unread_count': unread_count,
        'next_offset': offset + len(notifications) if len(notifications) == limit else None,
    }

@notifications_bp.route('/api/notifications/read', methods=['POST'])
@login_required
def mark_notifications_read():
    data = request.get_json(silent=True) or {}
    ids = data.get('ids')

    q = Notification.query.filter_by(user_id=current_user.id, is_read=False)
    if isinstance(ids, list) and len(ids) > 0:
        # validate they're all ints
        try:
            ids = [int(x) for x in ids]
        except (ValueError, TypeError):
            return {'error': 'ids must be integers'}, 400
        q = q.filter(Notification.id.in_(ids))

    q.update({'is_read': True})
    db.session.commit()
    return {'ok': True}
