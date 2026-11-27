"""Deleting a row together with everything that points at it.

The models declare no ON DELETE behaviour, so every delete path has to spell
out its dependents. These helpers only stage work on the current session;
the caller commits. They are the single place that knows which tables
reference posts, plans, comments and users — app.py enables SQLite foreign
key enforcement, so a dependent missed here fails the commit loudly instead
of leaving an orphan behind.

Media files are *not* removed here: deleting bytes on disk cannot be rolled
back, so callers remove them after the transaction commits via
remove_media_paths().
"""
import os
import shutil
from datetime import datetime, timezone

from sqlalchemy import or_

from extensions import db
from models import (
    ApiToken,
    Block,
    Comment,
    EmailInvite,
    FavoriteGym,
    Feedback,
    Follow,
    NativePushToken,
    Notification,
    Plan,
    PlanAttendee,
    PlanInvite,
    Post,
    PushSubscription,
    Reaction,
    Report,
    SessionCover,
    SocialLink,
)


def _ids(query):
    return [row_id for (row_id,) in query]


def _detach_reports_from_removed_content(target_column, target_ids):
    """Reported content is going away: keep the report rows as the audit
    trail, drop the dangling FK, and close any still-open ones as 'removed'
    (true whoever did the removing)."""
    if not target_ids:
        return
    matching = Report.query.filter(target_column.in_(target_ids))
    matching.filter(Report.status == 'open').update(
        {'status': 'closed', 'action': 'removed', 'resolved_at': datetime.now(timezone.utc)},
        synchronize_session=False,
    )
    matching.update({target_column.key: None}, synchronize_session=False)


def _delete_comments_by_id(comment_ids):
    """Removes the given comments plus the replies nested under any of them
    (parent_id has no ON DELETE), and the notifications about either."""
    if not comment_ids:
        return
    doomed = set(comment_ids)
    doomed.update(_ids(db.session.query(Comment.id).filter(Comment.parent_id.in_(comment_ids))))
    _detach_reports_from_removed_content(Report.comment_id, doomed)
    Notification.query.filter(Notification.comment_id.in_(doomed)).delete(synchronize_session=False)
    Comment.query.filter(Comment.id.in_(doomed)).delete(synchronize_session=False)


def delete_comment_records(comment):
    _delete_comments_by_id([comment.id])


def delete_post_records(post):
    """Stages removal of a post and its reactions, comment thread, session
    cover pick and notifications. Returns the photo path (relative to
    MEDIA_DIR) for the caller to remove after commit."""
    _delete_comments_by_id(_ids(db.session.query(Comment.id).filter_by(post_id=post.id)))
    _detach_reports_from_removed_content(Report.post_id, [post.id])
    Notification.query.filter_by(post_id=post.id).delete(synchronize_session=False)
    Reaction.query.filter_by(post_id=post.id).delete(synchronize_session=False)
    SessionCover.query.filter_by(post_id=post.id).delete(synchronize_session=False)
    db.session.delete(post)
    return post.photo_path


def delete_plan_records(plan):
    Notification.query.filter_by(plan_id=plan.id).delete(synchronize_session=False)
    PlanAttendee.query.filter_by(plan_id=plan.id).delete(synchronize_session=False)
    PlanInvite.query.filter_by(plan_id=plan.id).delete(synchronize_session=False)
    db.session.delete(plan)


def delete_user_records(user):
    """Stages removal of a user and every row that references them, in both
    directions: their own content, and other people's reactions, comments
    and notifications that hang off it. Replies other users left under the
    user's comments go too (they would otherwise dangle); comments that
    merely @-mentioned the user keep their text and lose the mention link.

    Returns the media paths (relative to MEDIA_DIR) to remove once the
    transaction commits: the user's whole directory plus any feedback photos.
    """
    user_id = user.id
    media_paths = [str(user_id)]

    for post in Post.query.filter_by(user_id=user_id).all():
        delete_post_records(post)

    _delete_comments_by_id(_ids(db.session.query(Comment.id).filter_by(user_id=user_id)))
    Comment.query.filter_by(reply_to_user_id=user_id).update(
        {'reply_to_user_id': None}, synchronize_session=False,
    )

    Reaction.query.filter_by(user_id=user_id).delete(synchronize_session=False)
    SessionCover.query.filter_by(user_id=user_id).delete(synchronize_session=False)

    for plan in Plan.query.filter_by(user_id=user_id).all():
        delete_plan_records(plan)
    PlanAttendee.query.filter_by(user_id=user_id).delete(synchronize_session=False)
    PlanInvite.query.filter_by(user_id=user_id).delete(synchronize_session=False)

    Follow.query.filter(
        or_(Follow.follower_id == user_id, Follow.followed_id == user_id)
    ).delete(synchronize_session=False)
    Notification.query.filter(
        or_(Notification.user_id == user_id, Notification.actor_id == user_id)
    ).delete(synchronize_session=False)

    Block.query.filter(
        or_(Block.blocker_id == user_id, Block.blocked_id == user_id)
    ).delete(synchronize_session=False)
    # Reports they filed or that were about them go with the account; reports
    # they merely resolved as an admin stay, minus the resolver link.
    Report.query.filter(
        or_(Report.reporter_id == user_id, Report.reported_user_id == user_id)
    ).delete(synchronize_session=False)
    Report.query.filter_by(resolved_by_id=user_id).update(
        {'resolved_by_id': None}, synchronize_session=False,
    )

    for feedback in Feedback.query.filter_by(user_id=user_id).all():
        media_paths.extend(feedback.photo_paths or [])
        db.session.delete(feedback)

    for model in (EmailInvite, SocialLink, PushSubscription, NativePushToken, FavoriteGym, ApiToken):
        column = model.inviter_id if model is EmailInvite else model.user_id
        model.query.filter(column == user_id).delete(synchronize_session=False)

    db.session.delete(user)
    return media_paths


def remove_media_paths(media_dir, relative_paths):
    """Best-effort removal of files or directories under media_dir. Paths
    that resolve outside media_dir (or to media_dir itself) are skipped: the
    inputs come from our own database, but a bug there must never turn into
    an rm -rf of the whole media tree."""
    media_root = os.path.realpath(media_dir)
    for relative_path in relative_paths:
        if not relative_path:
            continue
        target = os.path.realpath(os.path.join(media_root, relative_path))
        if target == media_root or not target.startswith(media_root + os.sep):
            continue
        try:
            if os.path.isdir(target):
                shutil.rmtree(target)
            else:
                os.remove(target)
        except OSError:
            pass
