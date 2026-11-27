"""DELETE /api/users/me and the cascade helpers behind every delete path."""
import os
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy.exc import IntegrityError

import app as app_module
from cascades import remove_media_paths
from conftest import login, make_user
from helpers import mint_api_token
from models import (
    ApiToken, Comment, EmailInvite, FavoriteGym, Feedback, Follow, Gym,
    Notification, Plan, PlanAttendee, PlanInvite, Post, PushSubscription,
    Reaction, SessionCover, SocialLink, User,
)


@pytest.fixture
def media_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(app_module, 'MEDIA_DIR', str(tmp_path))
    return tmp_path


def make_post(db, user, photo_name='climb.jpg'):
    post = Post(
        user_id=user.id, grade_scale='v', grade_value=3, outcome='sent',
        attempts_bucket='1', photo_path=f'{user.id}/{photo_name}',
    )
    db.session.add(post)
    db.session.commit()
    return post


def make_gym(db):
    gym = Gym(name='Boulder Barn', city='Vancouver', country='Canada')
    db.session.add(gym)
    db.session.commit()
    return gym


def make_plan(db, organiser, gym):
    plan = Plan(
        user_id=organiser.id, gym_id=gym.id,
        planned_at=datetime.now(timezone.utc) + timedelta(days=1),
    )
    db.session.add(plan)
    db.session.commit()
    return plan


def touch(media_dir, relative_path):
    target = media_dir / relative_path
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(b'jpg')
    return target


def forget_request_user():
    from flask import g
    for key in ('_login_user', 'api_token'):
        g.pop(key, None)


def build_social_graph(db, media_dir):
    """Alice (the account being deleted) and Bob, entangled every way the
    schema allows. Returns (alice, bob, bobs_post, bobs_plan)."""
    alice = make_user(db, 'alice', 'alice@example.com')
    bob = make_user(db, 'bob', 'bob@example.com')
    gym = make_gym(db)

    alices_post = make_post(db, alice, 'alice-climb.jpg')
    bobs_post = make_post(db, bob, 'bob-climb.jpg')
    touch(media_dir, alices_post.photo_path)
    touch(media_dir, bobs_post.photo_path)
    touch(media_dir, f'{alice.id}/avatar-abc.jpg')
    alice.avatar_url = f'/media/{alice.id}/avatar-abc.jpg'

    # Bob reacts to and comments on Alice's post; Alice replies.
    db.session.add(Reaction(post_id=alices_post.id, user_id=bob.id, emoji='🔥'))
    bobs_comment_on_alice = Comment(post_id=alices_post.id, user_id=bob.id, body='nice')
    db.session.add(bobs_comment_on_alice)
    db.session.flush()
    db.session.add(Comment(
        post_id=alices_post.id, user_id=alice.id, parent_id=bobs_comment_on_alice.id,
        reply_to_user_id=bob.id, body='thanks',
    ))
    db.session.add(SessionCover(user_id=alice.id, session_date=alices_post.climbed_on, post_id=alices_post.id))

    # Alice comments on Bob's post; Bob replies to her (reply_to Alice).
    alices_comment_on_bob = Comment(post_id=bobs_post.id, user_id=alice.id, body='strong')
    db.session.add(alices_comment_on_bob)
    db.session.flush()
    bobs_reply = Comment(
        post_id=bobs_post.id, user_id=bob.id, parent_id=alices_comment_on_bob.id,
        reply_to_user_id=alice.id, body='cheers',
    )
    db.session.add(bobs_reply)
    # A separate top-level comment by Bob that only @-mentions Alice.
    db.session.add(Comment(post_id=bobs_post.id, user_id=bob.id, reply_to_user_id=alice.id, body='@alice look'))
    db.session.add(Reaction(post_id=bobs_post.id, user_id=alice.id, emoji='💪'))

    # Plans: Alice organises one Bob joins; Bob organises one Alice is invited to and joins.
    alices_plan = make_plan(db, alice, gym)
    bobs_plan = make_plan(db, bob, gym)
    db.session.add(PlanAttendee(plan_id=alices_plan.id, user_id=bob.id))
    db.session.add(PlanInvite(plan_id=alices_plan.id, user_id=bob.id))
    db.session.add(PlanAttendee(plan_id=bobs_plan.id, user_id=alice.id))
    db.session.add(PlanInvite(plan_id=bobs_plan.id, user_id=alice.id))

    db.session.add(Follow(follower_id=alice.id, followed_id=bob.id))
    db.session.add(Follow(follower_id=bob.id, followed_id=alice.id))

    # Notifications in both directions, pointing at every kind of target.
    db.session.add(Notification(user_id=alice.id, actor_id=bob.id, type='reaction', post_id=alices_post.id, emoji='🔥'))
    db.session.add(Notification(user_id=bob.id, actor_id=alice.id, type='reaction', post_id=bobs_post.id, emoji='💪'))
    db.session.add(Notification(user_id=bob.id, actor_id=alice.id, type='plan_join', plan_id=bobs_plan.id))
    db.session.add(Notification(user_id=alice.id, actor_id=bob.id, type='comment_reply', post_id=bobs_post.id, comment_id=bobs_reply.id))

    db.session.add(EmailInvite(inviter_id=alice.id, email='friend@example.com'))
    db.session.add(SocialLink(user_id=alice.id, platform='instagram', handle='alice'))
    db.session.add(PushSubscription(user_id=alice.id, endpoint='https://fcm.googleapis.com/fcm/send/a', p256dh='k', auth='a'))
    db.session.add(FavoriteGym(user_id=alice.id, gym_id=gym.id))
    touch(media_dir, 'feedback/alice-shot.jpg')
    db.session.add(Feedback(user_id=alice.id, category='bug', message='broken', photo_paths=['feedback/alice-shot.jpg']))
    db.session.commit()
    mint_api_token(alice, label='ios')
    return alice, bob, bobs_post, bobs_plan


def test_deleting_the_account_removes_everything_it_touched(client, db, media_dir):
    alice, bob, bobs_post, bobs_plan = build_social_graph(db, media_dir)
    alice_id, bob_id = alice.id, bob.id
    login(client, alice)

    resp = client.delete('/api/users/me', json={'confirm': 'alice'})
    assert resp.status_code == 204

    assert db.session.get(User, alice_id) is None
    assert db.session.get(User, bob_id) is not None

    # Nothing anywhere references Alice any more.
    for model, columns in (
        (Post, ['user_id']), (Comment, ['user_id']), (Reaction, ['user_id']),
        (SessionCover, ['user_id']), (Plan, ['user_id']),
        (PlanAttendee, ['user_id']), (PlanInvite, ['user_id']),
        (Follow, ['follower_id', 'followed_id']),
        (Notification, ['user_id', 'actor_id']),
        (EmailInvite, ['inviter_id']), (SocialLink, ['user_id']),
        (PushSubscription, ['user_id']), (FavoriteGym, ['user_id']),
        (Feedback, ['user_id']), (ApiToken, ['user_id']),
    ):
        for column in columns:
            assert model.query.filter(getattr(model, column) == alice_id).count() == 0, (model, column)

    # Bob's post survives; his comment thread lost Alice's comment and his
    # reply under it, but kept the one that only mentioned her.
    remaining_comments = Comment.query.filter_by(post_id=bobs_post.id).all()
    assert [comment.body for comment in remaining_comments] == ['@alice look']
    assert remaining_comments[0].reply_to_user_id is None
    assert Reaction.query.filter_by(post_id=bobs_post.id).count() == 0
    assert db.session.get(Plan, bobs_plan.id) is not None
    assert PlanAttendee.query.filter_by(plan_id=bobs_plan.id).count() == 0
    # Bob's notifications were all about Alice, so none remain.
    assert Notification.query.filter_by(user_id=bob_id).count() == 0

    # Media: Alice's whole directory and her feedback photo; Bob's untouched.
    assert not os.path.exists(media_dir / str(alice_id))
    assert not os.path.exists(media_dir / 'feedback' / 'alice-shot.jpg')
    assert os.path.exists(media_dir / bobs_post.photo_path)

    # The session is gone too.
    forget_request_user()
    assert client.get('/api/auth/me').status_code == 401


def test_deletion_over_a_bearer_token_revokes_it(client, db, media_dir):
    alice = make_user(db)
    token = mint_api_token(alice, label='ios')
    headers = {'Authorization': f'Bearer {token}'}

    resp = client.delete('/api/users/me', json={'confirm': 'alice'}, headers=headers)
    assert resp.status_code == 204
    assert ApiToken.query.count() == 0
    forget_request_user()
    assert client.get('/api/auth/me', headers=headers).status_code == 401


def test_deletion_requires_typing_the_username(client, db, media_dir):
    alice = make_user(db)
    login(client, alice)
    for body in (None, {}, {'confirm': ''}, {'confirm': 'bob'}, {'confirm': True}, ['alice']):
        resp = client.delete('/api/users/me', json=body)
        assert resp.status_code == 400, body
    assert db.session.get(User, alice.id) is not None

    resp = client.delete('/api/users/me', json={'confirm': '  Alice '})
    assert resp.status_code == 204
    assert db.session.get(User, alice.id) is None


def test_the_last_admin_cannot_delete_themselves(client, db, media_dir):
    admin = make_user(db, 'admin', 'admin@example.com', is_admin=True)
    login(client, admin)
    resp = client.delete('/api/users/me', json={'confirm': 'admin'})
    assert resp.status_code == 409
    assert db.session.get(User, admin.id) is not None

    make_user(db, 'second', 'second@example.com', is_admin=True)
    resp = client.delete('/api/users/me', json={'confirm': 'admin'})
    assert resp.status_code == 204


def test_deleting_a_post_takes_its_thread_and_notifications(client, db, media_dir):
    alice, bob = make_user(db), make_user(db, 'bob', 'bob@example.com')
    post = make_post(db, alice)
    touch(media_dir, post.photo_path)
    db.session.add(Reaction(post_id=post.id, user_id=bob.id, emoji='🔥'))
    top = Comment(post_id=post.id, user_id=bob.id, body='nice')
    db.session.add(top)
    db.session.flush()
    reply = Comment(post_id=post.id, user_id=alice.id, parent_id=top.id, body='ty')
    db.session.add(reply)
    db.session.flush()
    db.session.add(Notification(user_id=alice.id, actor_id=bob.id, type='reaction', post_id=post.id, emoji='🔥'))
    db.session.add(Notification(user_id=bob.id, actor_id=alice.id, type='comment_reply', post_id=post.id, comment_id=reply.id))
    db.session.add(SessionCover(user_id=alice.id, session_date=post.climbed_on, post_id=post.id))
    db.session.commit()

    login(client, alice)
    assert client.delete(f'/api/posts/{post.id}').status_code == 204

    assert Reaction.query.count() == 0
    assert Comment.query.count() == 0
    assert Notification.query.count() == 0
    assert SessionCover.query.count() == 0
    assert not os.path.exists(media_dir / post.photo_path)


def test_deleting_a_plan_takes_invites_and_notifications(client, db):
    alice, bob = make_user(db), make_user(db, 'bob', 'bob@example.com')
    plan = make_plan(db, alice, make_gym(db))
    db.session.add(PlanAttendee(plan_id=plan.id, user_id=bob.id))
    db.session.add(PlanInvite(plan_id=plan.id, user_id=bob.id))
    db.session.add(Notification(user_id=alice.id, actor_id=bob.id, type='plan_join', plan_id=plan.id))
    db.session.commit()

    login(client, alice)
    assert client.delete(f'/api/plans/{plan.id}').status_code == 204
    assert PlanAttendee.query.count() == 0
    assert PlanInvite.query.count() == 0
    assert Notification.query.count() == 0


def test_deleting_a_comment_takes_notifications_about_it_and_its_replies(client, db):
    alice, bob = make_user(db), make_user(db, 'bob', 'bob@example.com')
    post = make_post(db, bob)
    top = Comment(post_id=post.id, user_id=alice.id, body='q')
    db.session.add(top)
    db.session.flush()
    reply = Comment(post_id=post.id, user_id=bob.id, parent_id=top.id, body='a')
    db.session.add(reply)
    db.session.flush()
    db.session.add(Notification(user_id=bob.id, actor_id=alice.id, type='comment', post_id=post.id, comment_id=top.id))
    db.session.add(Notification(user_id=alice.id, actor_id=bob.id, type='comment_reply', post_id=post.id, comment_id=reply.id))
    db.session.commit()

    login(client, alice)
    assert client.delete(f'/api/comments/{top.id}').status_code == 204
    assert Comment.query.count() == 0
    assert Notification.query.count() == 0


def test_sqlite_enforces_foreign_keys(db):
    alice = make_user(db)
    db.session.add(Reaction(post_id=999_999, user_id=alice.id, emoji='🔥'))
    with pytest.raises(IntegrityError):
        db.session.commit()
    db.session.rollback()


def test_remove_media_paths_never_escapes_the_media_dir(tmp_path):
    media = tmp_path / 'media'
    outside = tmp_path / 'outside.txt'
    (media / '7').mkdir(parents=True)
    (media / '7' / 'a.jpg').write_bytes(b'x')
    (media / 'keep.jpg').write_bytes(b'x')
    outside.write_bytes(b'x')

    remove_media_paths(str(media), ['7', '', '.', '..', '../outside.txt', '/etc/hostname', 'missing.jpg'])

    assert not (media / '7').exists()
    assert (media / 'keep.jpg').exists()
    assert media.exists()
    assert outside.exists()
