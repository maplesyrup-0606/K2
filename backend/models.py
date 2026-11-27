from flask_login import UserMixin
from datetime import datetime, timezone
from extensions import db

GRADE_SCALE = db.Enum('v', 'comp', name='grade_scale')


class User(db.Model, UserMixin):
    __tablename__ = 'users'

    id = db.Column(
        db.Integer, 
        primary_key=True
    )
    
    google_sub = db.Column(
        db.String(255),
        unique=True,
        nullable=True,
        index=True
    )

    apple_sub = db.Column(
        db.String(255),
        unique=True,
        nullable=True,
        index=True
    )

    password_hash = db.Column(db.String(255), nullable=True)

    email_verified = db.Column(
        db.Boolean,
        nullable=False,
        default=False
    )

    email = db.Column(
        db.String(255), 
        unique=True, 
        nullable=False, 
        index=True
    )
    
    username = db.Column(
        db.String(64), 
        unique=True, 
        nullable=False, 
        index=True
    )
    
    display_name = db.Column(
        db.String(120), 
        nullable=False
    )
    
    avatar_url = db.Column(db.String(500))
    
    is_admin = db.Column(
        db.Boolean, 
        nullable=False, 
        default=False
    )
    
    is_onboarded = db.Column(
        db.Boolean,
        nullable=False,
        default=False
    )

    profile_customized = db.Column(
        db.Boolean,
        nullable=False,
        default=False
    )

    bio = db.Column(db.String(160), nullable=True)

    # IANA name (e.g. 'America/Vancouver') reported by the user's browser.
    # Decides which local calendar day a new post belongs to; falls back to
    # helpers.DEFAULT_TIMEZONE while unset.
    tz_name = db.Column(db.String(64), nullable=True)

    created_at = db.Column(
        db.DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
    )

    # Set by an admin resolving a report with "ban". A banned user can't log
    # in (every loader returns None for them) and their content is hidden
    # from everyone via helpers.hidden_user_ids(). Reversible from the admin
    # queue; the content itself is left in place.
    is_banned = db.Column(db.Boolean, nullable=False, default=False, server_default=db.false())
    banned_at = db.Column(db.DateTime(timezone=True), nullable=True)

    # When the user accepted the Terms of Service and Privacy Policy: at
    # signup (explicit checkbox) or at first OAuth sign-in (the login page
    # states that continuing is acceptance). NULL for accounts that predate
    # the policies.
    terms_accepted_at = db.Column(db.DateTime(timezone=True), nullable=True)

    def __repr__(self):
        return f'<User {self.username}>'


class Post(db.Model):
    __tablename__ = 'posts'

    id = db.Column(db.Integer, primary_key=True)
    
    user_id = db.Column(
        db.Integer,
        db.ForeignKey('users.id'),
        nullable=False,
        index=True,
    )
    created_at = db.Column(
        db.DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
    )
    climbed_at = db.Column(
        db.DateTime(timezone=True),
        nullable=False,
        index=True,
        default=lambda: datetime.now(timezone.utc),
    )
    grade_scale = db.Column(GRADE_SCALE, nullable=False)
    grade_value = db.Column(db.Integer, nullable=False)
    outcome = db.Column(
        db.Enum('sent', 'projecting', 'gave_up', name='post_outcome'),
        nullable=False,
    )
    attempts_bucket = db.Column(
        db.Enum('1', '2', '3-4', '5-9', '10+', name='attempts_bucket'),
        nullable=False,
    )
    photo_path = db.Column(db.String(500), nullable=False)
    notes = db.Column(db.Text)
    hold_color = db.Column(db.String(7), nullable=True)
    # Local calendar day of the climb in the poster's timezone, frozen at
    # creation so a session never shifts if the user later travels. One
    # (user_id, climbed_on) pair == one session.
    # The default (UTC date of climbed_at) only covers callers that skip the
    # timezone step; create_post always passes the local day explicitly.
    climbed_on = db.Column(
        db.Date,
        nullable=False,
        index=True,
        default=lambda ctx: ctx.get_current_parameters()['climbed_at'].date(),
    )
    gym_id = db.Column(db.Integer, db.ForeignKey('gyms.id'))

    # relations
    user = db.relationship('User', backref='posts')
    gym = db.relationship('Gym')

class SessionCover(db.Model):
    """The cover photo a user picked for one of their sessions.

    Sessions themselves are derived (all of a user's posts sharing a
    climbed_on date); this table only stores the optional pick. No row means
    the cover defaults to the session's highest-graded post.
    """
    __tablename__ = 'session_covers'

    user_id = db.Column(db.Integer, db.ForeignKey('users.id'), primary_key=True)
    session_date = db.Column(db.Date, primary_key=True)
    post_id = db.Column(db.Integer, db.ForeignKey('posts.id'), nullable=False)


class Reaction(db.Model):
    __tablename__ = 'reactions'

    post_id = db.Column(db.Integer, db.ForeignKey('posts.id'), primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey('users.id'), primary_key=True)
    emoji = db.Column(db.String(16), primary_key=True)
    created_at = db.Column(
        db.DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
    )


class Comment(db.Model):
    __tablename__ = 'comments'

    id = db.Column(db.Integer, primary_key=True)
    post_id = db.Column(
        db.Integer,
        db.ForeignKey('posts.id'),
        nullable=False,
        index=True,
    )
    user_id = db.Column(
        db.Integer,
        db.ForeignKey('users.id'),
        nullable=False,
        index=True,
    )
    # Always points at a top-level comment (never at another reply) — this is
    # what keeps replies flat at one level deep. See routes_comments.py.
    parent_id = db.Column(
        db.Integer,
        db.ForeignKey('comments.id'),
        nullable=True,
        index=True,
    )
    # Who to @mention/notify — may differ from parent's author when replying
    # to a reply (the reply is flattened under parent, but credit still goes
    # to whoever was actually tapped "reply" on).
    reply_to_user_id = db.Column(db.Integer, db.ForeignKey('users.id'), nullable=True)
    body = db.Column(db.String(500), nullable=False)
    created_at = db.Column(
        db.DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
        index=True,
    )
    edited_at = db.Column(db.DateTime(timezone=True), nullable=True)

    # relations
    post = db.relationship('Post', backref='comments')
    user = db.relationship('User', foreign_keys=[user_id])
    reply_to_user = db.relationship('User', foreign_keys=[reply_to_user_id])


class Gym(db.Model):
    __tablename__ = 'gyms'
    # Named to match the migration, so autogenerate doesn't see drift.
    __table_args__ = (db.UniqueConstraint('place_id', name='uq_gyms_place_id'),)

    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(120), unique=True, nullable=False)
    city = db.Column(db.String(120))
    # State/province, used to tell same-named gyms apart in the same city.
    region = db.Column(db.String(120))
    country = db.Column(db.String(120))
    # Google Places ID: the one piece of Google data we may store forever,
    # and what stops the same real gym being added twice.
    place_id = db.Column(db.String(255))
    created_at = db.Column(
        db.DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
    )

    def __repr__(self):
        return f'<Gym {self.name}>'


class FavoriteGym(db.Model):
    __tablename__ = 'favorite_gyms'

    user_id = db.Column(
        db.Integer,
        db.ForeignKey('users.id'),
        primary_key=True,
    )
    gym_id = db.Column(
        db.Integer,
        db.ForeignKey('gyms.id'),
        primary_key=True,
        index=True,
    )
    created_at = db.Column(
        db.DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
    )

    # relations
    user = db.relationship('User')
    gym = db.relationship('Gym')


class Plan(db.Model):
    __tablename__ = 'plans'

    id = db.Column(db.Integer, primary_key=True)
    # organizer
    user_id = db.Column(
        db.Integer,
        db.ForeignKey('users.id'),
        nullable=False,
        index=True,
    )
    gym_id = db.Column(
        db.Integer,
        db.ForeignKey('gyms.id'),
        nullable=False,
        index=True,
    )
    note = db.Column(db.Text)
    created_at = db.Column(
        db.DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
    )
    planned_at = db.Column(
        db.DateTime(timezone=True),
        nullable=False,
        index=True,
    )

    # relations
    user = db.relationship('User', backref='plans')
    gym = db.relationship('Gym', backref='plans')


class PlanAttendee(db.Model):
    __tablename__ = 'plan_attendees'

    plan_id = db.Column(
        db.Integer,
        db.ForeignKey('plans.id'),
        primary_key=True,
    )
    user_id = db.Column(
        db.Integer,
        db.ForeignKey('users.id'),
        primary_key=True,
    )
    created_at = db.Column(
        db.DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
    )

    # relations
    plan = db.relationship('Plan', backref='attendees')
    user = db.relationship('User')


class PlanInvite(db.Model):
    __tablename__ = 'plan_invites'

    plan_id = db.Column(
        db.Integer,
        db.ForeignKey('plans.id'),
        primary_key=True,
    )
    user_id = db.Column(
        db.Integer,
        db.ForeignKey('users.id'),
        primary_key=True,
        index=True,
    )
    created_at = db.Column(
        db.DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
    )

    # relations
    plan = db.relationship('Plan', backref='invites')
    user = db.relationship('User')

class Follow(db.Model):
    __tablename__ = 'follows'

    follower_id = db.Column(
        db.Integer,
        db.ForeignKey('users.id'),
        primary_key=True,
    )
    followed_id = db.Column(
        db.Integer,
        db.ForeignKey('users.id'),
        primary_key=True,
        index=True,
    )
    created_at = db.Column(
        db.DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
    )

    # relations
    follower = db.relationship('User', foreign_keys=[follower_id])
    followed = db.relationship('User', foreign_keys=[followed_id])


class Notification(db.Model):
    __tablename__ = 'notifications'

    id = db.Column(db.Integer, primary_key=True)

    user_id = db.Column(
        db.Integer,
        db.ForeignKey('users.id'),
        nullable=False,
        index=True,
    )
    actor_id = db.Column(
        db.Integer,
        db.ForeignKey('users.id'),
        nullable=False,
    )
    type = db.Column(
        db.Enum(
            'reaction', 'plan_join', 'follow', 'plan_invite', 'comment', 'comment_reply',
            name='notification_type',
        ),
        nullable=False,
    )
    post_id = db.Column(db.Integer, db.ForeignKey('posts.id'))
    plan_id = db.Column(db.Integer, db.ForeignKey('plans.id'))
    comment_id = db.Column(db.Integer, db.ForeignKey('comments.id'))
    emoji = db.Column(db.String(16))
    is_read = db.Column(
        db.Boolean,
        nullable=False,
        default=False,
        index=True,
    )
    created_at = db.Column(
        db.DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
        index=True,
    )

    # relations
    actor = db.relationship('User', foreign_keys=[actor_id])
    post = db.relationship('Post', foreign_keys=[post_id])
    plan = db.relationship('Plan', foreign_keys=[plan_id])
    comment = db.relationship('Comment', foreign_keys=[comment_id])


class EmailInvite(db.Model):
    """One row per "invite a friend" email sent. Doubles as the audit trail
    and the source for the per-user daily cap / per-recipient dedupe in
    routes_invites.py — there's no token: registration is open, so the email
    is just a personal nudge with a link to the app."""
    __tablename__ = 'email_invites'

    id = db.Column(db.Integer, primary_key=True)
    inviter_id = db.Column(
        db.Integer,
        db.ForeignKey('users.id'),
        nullable=False,
        index=True,
    )
    email = db.Column(db.String(255), nullable=False)
    created_at = db.Column(
        db.DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
        index=True,
    )

    # relations
    inviter = db.relationship('User')


class SocialLink(db.Model):
    __tablename__ = 'social_links'

    user_id = db.Column(
        db.Integer,
        db.ForeignKey('users.id'),
        primary_key=True,
    )
    platform = db.Column(
        db.Enum('instagram', name='social_platform'),
        primary_key=True,
    )
    handle = db.Column(db.String(60), nullable=False)
    created_at = db.Column(
        db.DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
    )

    # relations
    user = db.relationship('User', backref='social_links')


class PushSubscription(db.Model):
    """One row per browser/device a user has enabled push notifications on
    (PushManager.subscribe() per install). `endpoint` is globally unique —
    it's the browser's own per-subscription push-service URL."""
    __tablename__ = 'push_subscriptions'

    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(
        db.Integer,
        db.ForeignKey('users.id'),
        nullable=False,
        index=True,
    )
    endpoint = db.Column(db.String(1000), unique=True, nullable=False)
    p256dh = db.Column(db.String(255), nullable=False)
    auth = db.Column(db.String(255), nullable=False)
    created_at = db.Column(
        db.DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
    )

    # relations
    user = db.relationship('User')

class NativePushToken(db.Model):
    """One row per installed native app (iOS/Android) that opted into push.
    The token is Firebase Cloud Messaging's registration token for that
    install; fcm.py delivers to it and deletes the row when FCM says the
    install is gone. A token moves to whichever account last signed in on
    that device (see routes_push.register_device)."""
    __tablename__ = 'native_push_tokens'

    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey('users.id'), nullable=False, index=True)
    platform = db.Column(db.Enum('ios', 'android', name='native_platform'), nullable=False)
    token = db.Column(db.String(512), unique=True, nullable=False)
    created_at = db.Column(
        db.DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
    )
    last_seen_at = db.Column(
        db.DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
    )

    # relations
    user = db.relationship('User')


class Feedback(db.Model):
    """One row per feedback submission. The DB is the source of truth;
    `synced_at` marks rows already forwarded to the Google Sheet so a failed
    forward can be retried later without double-posting."""
    __tablename__ = 'feedback'

    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(
        db.Integer,
        db.ForeignKey('users.id'),
        nullable=False,
        index=True,
    )
    category = db.Column(db.String(20), nullable=False)
    message = db.Column(db.Text, nullable=False)
    page = db.Column(db.String(200), nullable=True)
    user_agent = db.Column(db.String(500), nullable=True)
    # Relative paths under MEDIA_DIR, e.g. ['feedback/<uuid>.jpg'].
    photo_paths = db.Column(db.JSON, nullable=True)
    created_at = db.Column(
        db.DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
    )
    synced_at = db.Column(db.DateTime(timezone=True), nullable=True)

    # relations
    user = db.relationship('User')


class Block(db.Model):
    """blocker has blocked blocked. Symmetric in effect: neither sees the
    other's posts, sessions, comments, plans or notifications, and neither
    can follow, comment on or react to the other (see helpers.hidden_user_ids
    and helpers.blocked_between). Only the blocker can undo it."""
    __tablename__ = 'blocks'

    blocker_id = db.Column(db.Integer, db.ForeignKey('users.id'), primary_key=True)
    blocked_id = db.Column(db.Integer, db.ForeignKey('users.id'), primary_key=True, index=True)
    created_at = db.Column(
        db.DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
    )

    # relations
    blocker = db.relationship('User', foreign_keys=[blocker_id])
    blocked = db.relationship('User', foreign_keys=[blocked_id])


REPORT_TARGET_TYPES = ('post', 'comment', 'user')
REPORT_REASONS = ('spam', 'harassment', 'inappropriate', 'other')
REPORT_ACTIONS = ('dismissed', 'removed', 'banned')


class Report(db.Model):
    """A user flagging a post, comment or account for an admin to look at.
    `reported_user_id` is always set (the author, for post/comment targets)
    so the queue can group by who is being reported. When reported content
    is deleted — by its author or by an admin — the target FK is nulled and
    any open report on it closes as 'removed' (see cascades.py)."""
    __tablename__ = 'reports'

    id = db.Column(db.Integer, primary_key=True)
    reporter_id = db.Column(db.Integer, db.ForeignKey('users.id'), nullable=False, index=True)
    reported_user_id = db.Column(db.Integer, db.ForeignKey('users.id'), nullable=False, index=True)
    target_type = db.Column(db.Enum(*REPORT_TARGET_TYPES, name='report_target_type'), nullable=False)
    post_id = db.Column(db.Integer, db.ForeignKey('posts.id'), nullable=True, index=True)
    comment_id = db.Column(db.Integer, db.ForeignKey('comments.id'), nullable=True, index=True)
    reason = db.Column(db.Enum(*REPORT_REASONS, name='report_reason'), nullable=False)
    details = db.Column(db.String(500), nullable=True)
    status = db.Column(
        db.Enum('open', 'closed', name='report_status'),
        nullable=False,
        default='open',
        index=True,
    )
    action = db.Column(db.Enum(*REPORT_ACTIONS, name='report_action'), nullable=True)
    created_at = db.Column(
        db.DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
        index=True,
    )
    resolved_at = db.Column(db.DateTime(timezone=True), nullable=True)
    # NULL when the report closed itself because the content was deleted.
    resolved_by_id = db.Column(db.Integer, db.ForeignKey('users.id'), nullable=True)

    # relations
    reporter = db.relationship('User', foreign_keys=[reporter_id])
    reported_user = db.relationship('User', foreign_keys=[reported_user_id])
    resolved_by = db.relationship('User', foreign_keys=[resolved_by_id])
    post = db.relationship('Post', foreign_keys=[post_id])
    comment = db.relationship('Comment', foreign_keys=[comment_id])


class ApiToken(db.Model):
    """A long-lived bearer credential for the native apps. The web client
    keeps using the session cookie; a Capacitor shell runs from
    capacitor://localhost, which is cross-site to the API, so SameSite=Lax
    cookies never reach it. Only the sha256 of the token is stored — the raw
    value is shown once, at issue time."""
    __tablename__ = 'api_tokens'

    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(
        db.Integer,
        db.ForeignKey('users.id'),
        nullable=False,
        index=True,
    )
    token_hash = db.Column(db.String(64), unique=True, nullable=False)
    # Free text from the client ("ios", "android") so a user can tell their
    # devices apart in a future "signed-in devices" list.
    label = db.Column(db.String(40), nullable=True)
    created_at = db.Column(
        db.DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
    )
    last_used_at = db.Column(db.DateTime(timezone=True), nullable=True)

    # relations
    user = db.relationship('User')
