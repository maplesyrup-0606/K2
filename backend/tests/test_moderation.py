"""Report, block, ban and the admin moderation queue."""
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from conftest import login, make_user
from helpers import mint_api_token
from models import ApiToken, Block, Comment, Follow, Gym, Notification, Plan, PlanAttendee, Post, Reaction, Report, User

PASSWORD = 'longenough1'


def forget_request_user():
    from flask import g
    for key in ('_login_user', 'api_token'):
        g.pop(key, None)


def switch_user(client, user):
    forget_request_user()
    login(client, user)


def make_post(db, user, photo_name='climb.jpg'):
    post = Post(
        user_id=user.id, grade_scale='v', grade_value=3, outcome='sent',
        attempts_bucket='1', photo_path=f'{user.id}/{photo_name}',
    )
    db.session.add(post)
    db.session.commit()
    return post


def make_comment(db, post, user, body='hi', parent=None):
    comment = Comment(post_id=post.id, user_id=user.id, body=body, parent_id=parent.id if parent else None)
    db.session.add(comment)
    db.session.commit()
    return comment


def make_plan(db, organiser):
    gym = Gym.query.first() or Gym(name='Boulder Barn', city='Vancouver', country='Canada')
    db.session.add(gym)
    db.session.flush()
    plan = Plan(user_id=organiser.id, gym_id=gym.id, planned_at=datetime.now(timezone.utc) + timedelta(days=1))
    db.session.add(plan)
    db.session.commit()
    return plan


def post_ids(resp):
    return [post['id'] for post in resp.get_json()['posts']]


# ─── Blocking ────────────────────────────────────────────────────────────────

def test_block_hides_both_users_from_each_other(client, db):
    alice, bob, carol = make_user(db), make_user(db, 'bob', 'bob@example.com'), make_user(db, 'carol', 'carol@example.com')
    alices_post, bobs_post, carols_post = make_post(db, alice), make_post(db, bob), make_post(db, carol)
    make_comment(db, carols_post, bob, 'bob was here')
    make_comment(db, carols_post, alice, 'alice was here')
    bobs_plan = make_plan(db, bob)
    db.session.add(Follow(follower_id=alice.id, followed_id=bob.id))
    db.session.add(Follow(follower_id=bob.id, followed_id=alice.id))
    db.session.add(Notification(user_id=alice.id, actor_id=bob.id, type='follow'))
    db.session.add(Notification(user_id=alice.id, actor_id=carol.id, type='follow'))
    db.session.commit()

    login(client, alice)
    assert client.get('/api/notifications').get_json()['unread_count'] == 2
    resp = client.post('/api/users/bob/block')
    assert resp.status_code == 200
    assert resp.get_json()['is_blocked'] is True
    # Blocking severs the follow in both directions.
    assert Follow.query.count() == 0

    # Alice no longer sees Bob anywhere.
    assert bobs_post.id not in post_ids(client.get('/api/posts'))
    assert carols_post.id in post_ids(client.get('/api/posts'))
    feed_users = {s['user']['username'] for s in client.get('/api/sessions').get_json()['sessions']}
    assert feed_users == {'alice', 'carol'}
    comment_authors = [c['user']['username'] for c in client.get(f'/api/posts/{carols_post.id}/comments').get_json()['comments']]
    assert comment_authors == ['alice']
    notifications = client.get('/api/notifications').get_json()
    assert [n['actor']['username'] for n in notifications['notifications']] == ['carol']
    assert notifications['unread_count'] == 1
    assert client.get('/api/plans').get_json()['plans'] == []
    assert client.get('/api/users?q=bob').get_json()['users'] == []
    assert client.get(f'/api/posts/{bobs_post.id}').status_code == 404
    assert client.get('/api/users/bob/posts').status_code == 404
    assert client.get('/api/users/bob/sessions').status_code == 404
    # ...but can still load his profile card to unblock him.
    profile = client.get('/api/users/bob')
    assert profile.status_code == 200
    assert profile.get_json()['is_blocked'] is True
    assert [u['username'] for u in client.get('/api/users/me/blocked').get_json()['users']] == ['bob']

    # Bob, on the other side, is told Alice doesn't exist.
    switch_user(client, bob)
    assert client.get('/api/users/alice').status_code == 404
    assert alices_post.id not in post_ids(client.get('/api/posts'))
    assert client.get(f'/api/posts/{alices_post.id}').status_code == 404
    assert client.get('/api/users?q=alice').get_json()['users'] == []
    assert client.get('/api/plans').get_json()['plans'][0]['id'] == bobs_plan.id


def test_blocked_users_cannot_interact(client, db):
    alice, bob = make_user(db), make_user(db, 'bob', 'bob@example.com')
    alices_post = make_post(db, alice)
    bobs_post = make_post(db, bob)
    db.session.add(Block(blocker_id=alice.id, blocked_id=bob.id))
    db.session.commit()

    for actor, target_post, target_name in ((alice, bobs_post, 'bob'), (bob, alices_post, 'alice')):
        switch_user(client, actor)
        assert client.post(f'/api/users/{target_name}/follow').status_code == 404
        assert client.post(f'/api/posts/{target_post.id}/comments', json={'body': 'hey'}).status_code == 404
        assert client.post(f'/api/posts/{target_post.id}/reactions', json={'emoji': '🔥'}).status_code == 404
    assert Comment.query.count() == 0
    assert Reaction.query.count() == 0


def test_unblock_restores_visibility_but_not_the_follow(client, db):
    alice, bob = make_user(db), make_user(db, 'bob', 'bob@example.com')
    bobs_post = make_post(db, bob)
    db.session.add(Follow(follower_id=alice.id, followed_id=bob.id))
    db.session.commit()

    login(client, alice)
    client.post('/api/users/bob/block')
    resp = client.delete('/api/users/bob/block')
    assert resp.status_code == 200
    assert resp.get_json()['is_blocked'] is False
    assert resp.get_json()['is_following'] is False
    assert bobs_post.id in post_ids(client.get('/api/posts'))
    assert Block.query.count() == 0


def test_block_guards(client, db):
    alice = make_user(db)
    login(client, alice)
    assert client.post('/api/users/alice/block').status_code == 400
    assert client.post('/api/users/nobody/block').status_code == 404
    # Idempotent.
    make_user(db, 'bob', 'bob@example.com')
    assert client.post('/api/users/bob/block').status_code == 200
    assert client.post('/api/users/bob/block').status_code == 200
    assert Block.query.count() == 1


# ─── Reporting ───────────────────────────────────────────────────────────────

def test_report_post_comment_and_user(client, db):
    alice, bob = make_user(db), make_user(db, 'bob', 'bob@example.com')
    bobs_post = make_post(db, bob)
    bobs_comment = make_comment(db, bobs_post, bob)
    login(client, alice)

    resp = client.post('/api/reports', json={'target_type': 'post', 'target_id': bobs_post.id, 'reason': 'spam'})
    assert resp.status_code == 201
    resp = client.post('/api/reports', json={
        'target_type': 'comment', 'target_id': bobs_comment.id, 'reason': 'harassment', 'details': '  mean  ',
    })
    assert resp.status_code == 201
    resp = client.post('/api/reports', json={'target_type': 'user', 'target_id': bob.id, 'reason': 'other', 'details': ''})
    assert resp.status_code == 201

    reports = Report.query.order_by(Report.id).all()
    assert [r.target_type for r in reports] == ['post', 'comment', 'user']
    assert all(r.reported_user_id == bob.id and r.reporter_id == alice.id and r.status == 'open' for r in reports)
    assert reports[0].post_id == bobs_post.id and reports[0].comment_id is None
    assert reports[1].comment_id == bobs_comment.id and reports[1].post_id is None
    assert reports[1].details == 'mean'
    assert reports[2].details is None


def test_duplicate_open_report_is_not_filed_twice(client, db):
    alice, bob = make_user(db), make_user(db, 'bob', 'bob@example.com')
    bobs_post = make_post(db, bob)
    login(client, alice)
    body = {'target_type': 'post', 'target_id': bobs_post.id, 'reason': 'spam'}
    first = client.post('/api/reports', json=body)
    second = client.post('/api/reports', json=body)
    assert (first.status_code, second.status_code) == (201, 200)
    assert first.get_json()['id'] == second.get_json()['id']
    assert Report.query.count() == 1


def test_report_validation(client, db):
    alice, bob = make_user(db), make_user(db, 'bob', 'bob@example.com')
    alices_post = make_post(db, alice)
    login(client, alice)
    bad_bodies = [
        None, [], {},
        {'target_type': 'gym', 'target_id': 1, 'reason': 'spam'},
        {'target_type': 'post', 'target_id': '1', 'reason': 'spam'},
        {'target_type': 'post', 'target_id': True, 'reason': 'spam'},
        {'target_type': 'post', 'target_id': alices_post.id, 'reason': 'rude'},
        {'target_type': 'post', 'target_id': alices_post.id, 'reason': 'spam', 'details': 5},
        {'target_type': 'post', 'target_id': alices_post.id, 'reason': 'spam'},  # own post
        {'target_type': 'user', 'target_id': alice.id, 'reason': 'spam'},  # self
    ]
    for body in bad_bodies:
        assert client.post('/api/reports', json=body).status_code == 400, body
    assert client.post('/api/reports', json={'target_type': 'post', 'target_id': 999, 'reason': 'spam'}).status_code == 404
    assert client.post('/api/reports', json={'target_type': 'user', 'target_id': 999, 'reason': 'spam'}).status_code == 404
    assert Report.query.count() == 0


def test_author_deleting_reported_post_closes_the_report(client, db):
    alice, bob = make_user(db), make_user(db, 'bob', 'bob@example.com')
    bobs_post = make_post(db, bob)
    login(client, alice)
    client.post('/api/reports', json={'target_type': 'post', 'target_id': bobs_post.id, 'reason': 'spam'})

    switch_user(client, bob)
    assert client.delete(f'/api/posts/{bobs_post.id}').status_code == 204
    report = Report.query.one()
    assert (report.status, report.action, report.post_id, report.resolved_by_id) == ('closed', 'removed', None, None)
    assert report.resolved_at is not None


# ─── Admin queue ─────────────────────────────────────────────────────────────

def file_report(client, db, reporter, target_type, target):
    switch_user(client, reporter)
    resp = client.post('/api/reports', json={'target_type': target_type, 'target_id': target.id, 'reason': 'spam'})
    assert resp.status_code in (200, 201)
    return db.session.get(Report, resp.get_json()['id'])


def test_queue_is_admin_only(client, db):
    alice = make_user(db)
    login(client, alice)
    assert client.get('/api/admin/reports').status_code == 403
    assert client.post('/api/admin/reports/1/resolve', json={'action': 'dismiss'}).status_code == 403
    assert client.delete('/api/admin/users/1/ban').status_code == 403


def test_list_and_dismiss(client, db):
    admin = make_user(db, 'admin', 'admin@example.com', is_admin=True)
    alice, bob = make_user(db), make_user(db, 'bob', 'bob@example.com')
    bobs_post = make_post(db, bob)
    report = file_report(client, db, alice, 'post', bobs_post)

    switch_user(client, admin)
    listing = client.get('/api/admin/reports').get_json()
    assert listing['open_count'] == 1
    [item] = listing['reports']
    assert item['reporter']['username'] == 'alice'
    assert item['reported_user']['username'] == 'bob'
    assert item['post']['id'] == bobs_post.id
    assert item['comment'] is None

    resp = client.post(f'/api/admin/reports/{report.id}/resolve', json={'action': 'dismiss'})
    assert resp.status_code == 200
    assert resp.get_json()['status'] == 'closed'
    assert resp.get_json()['action'] == 'dismissed'
    assert resp.get_json()['resolved_by']['username'] == 'admin'
    assert client.get('/api/admin/reports').get_json()['reports'] == []
    assert [r['id'] for r in client.get('/api/admin/reports?status=closed').get_json()['reports']] == [report.id]
    # Already closed.
    assert client.post(f'/api/admin/reports/{report.id}/resolve', json={'action': 'dismiss'}).status_code == 409
    assert client.get('/api/admin/reports?status=weird').status_code == 400
    assert db.session.get(Post, bobs_post.id) is not None


def test_remove_deletes_content_and_closes_every_report_on_it(client, db):
    admin = make_user(db, 'admin', 'admin@example.com', is_admin=True)
    alice, bob, carol = make_user(db), make_user(db, 'bob', 'bob@example.com'), make_user(db, 'carol', 'carol@example.com')
    bobs_post = make_post(db, bob)
    bobs_comment = make_comment(db, bobs_post, bob)
    report_a = file_report(client, db, alice, 'post', bobs_post)
    report_c = file_report(client, db, carol, 'post', bobs_post)
    comment_report = file_report(client, db, alice, 'comment', bobs_comment)
    user_report = file_report(client, db, alice, 'user', bob)

    switch_user(client, admin)
    resp = client.post(f'/api/admin/reports/{report_a.id}/resolve', json={'action': 'remove'})
    assert resp.status_code == 200
    assert resp.get_json()['action'] == 'removed'
    assert resp.get_json()['post'] is None
    assert db.session.get(Post, bobs_post.id) is None
    # Carol's report on the same post closed too; the comment went with the
    # post so its report closed as well; the user report stays open.
    db.session.expire_all()
    assert (report_c.status, report_c.action) == ('closed', 'removed')
    assert (comment_report.status, comment_report.action, comment_report.comment_id) == ('closed', 'removed', None)
    assert user_report.status == 'open'
    assert report_a.resolved_by_id == admin.id
    assert db.session.get(User, bob.id).is_banned is False

    # A report with no content can't be "removed".
    assert client.post(f'/api/admin/reports/{user_report.id}/resolve', json={'action': 'remove'}).status_code == 400
    assert client.post(f'/api/admin/reports/{user_report.id}/resolve', json={'action': 'nuke'}).status_code == 400
    assert client.post('/api/admin/reports/999/resolve', json={'action': 'dismiss'}).status_code == 404


def test_ban_suspends_the_account_everywhere(client, db):
    admin = make_user(db, 'admin', 'admin@example.com', is_admin=True)
    alice = make_user(db)
    bob = make_user(db, 'bob', 'bob@example.com', password=PASSWORD, google_sub='sub-bob')
    bobs_post = make_post(db, bob)
    other_post = make_post(db, bob, 'other.jpg')
    bob_token = mint_api_token(bob, label='ios')
    post_report = file_report(client, db, alice, 'post', bobs_post)
    user_report = file_report(client, db, alice, 'user', bob)

    switch_user(client, admin)
    resp = client.post(f'/api/admin/reports/{post_report.id}/resolve', json={'action': 'ban'})
    assert resp.status_code == 200
    assert resp.get_json()['action'] == 'banned'
    assert resp.get_json()['reported_user']['is_banned'] is True
    db.session.expire_all()
    assert bob.is_banned is True and bob.banned_at is not None
    assert db.session.get(Post, bobs_post.id) is None           # the reported item is removed
    assert db.session.get(Post, other_post.id) is not None      # the rest of his content stays
    assert (user_report.status, user_report.action) == ('closed', 'banned')
    assert ApiToken.query.count() == 0

    # Hidden from everyone, including users who never blocked him.
    switch_user(client, alice)
    assert other_post.id not in post_ids(client.get('/api/posts'))
    assert client.get('/api/users/bob').status_code == 404
    assert client.get('/api/users?q=bob').get_json()['users'] == []

    # Can't get back in by any route.
    forget_request_user()
    client.post('/api/auth/logout')
    forget_request_user()
    resp = client.post('/api/auth/login', json={'email': 'bob@example.com', 'password': PASSWORD})
    assert resp.status_code == 403
    assert resp.get_json()['code'] == 'suspended'
    assert client.get('/api/auth/me', headers={'Authorization': f'Bearer {bob_token}'}).status_code == 401
    forget_request_user()
    with client.session_transaction() as sess:
        sess['_user_id'] = str(bob.id)
    assert client.get('/api/auth/me').status_code == 401
    forget_request_user()
    with patch('routes_auth.oauth') as mock_oauth:
        mock_oauth.google.authorize_access_token.return_value = {
            'userinfo': {'sub': 'sub-bob', 'email': 'bob@example.com', 'name': 'Bob'},
        }
        resp = client.get('/api/auth/google/callback?code=x&state=y')
    assert resp.status_code == 302
    assert resp.headers['Location'].endswith('/login?error=account_suspended')

    # Unban reverses it.
    switch_user(client, admin)
    resp = client.delete(f'/api/admin/users/{bob.id}/ban')
    assert resp.status_code == 200
    assert resp.get_json()['is_banned'] is False
    forget_request_user()
    resp = client.post('/api/auth/login', json={'email': 'bob@example.com', 'password': PASSWORD})
    assert resp.status_code == 200


def test_ban_refuses_admins_and_self(client, db):
    admin = make_user(db, 'admin', 'admin@example.com', is_admin=True)
    other_admin = make_user(db, 'boss', 'boss@example.com', is_admin=True)
    alice = make_user(db)
    report_on_admin = file_report(client, db, alice, 'user', other_admin)
    report_on_self = file_report(client, db, alice, 'user', admin)

    switch_user(client, admin)
    assert client.post(f'/api/admin/reports/{report_on_admin.id}/resolve', json={'action': 'ban'}).status_code == 409
    assert client.post(f'/api/admin/reports/{report_on_self.id}/resolve', json={'action': 'ban'}).status_code == 400
    assert User.query.filter_by(is_banned=True).count() == 0
    assert client.delete('/api/admin/users/999/ban').status_code == 404


def test_deleting_an_account_clears_its_blocks_and_reports(client, db):
    admin = make_user(db, 'admin', 'admin@example.com', is_admin=True)
    alice, bob = make_user(db), make_user(db, 'bob', 'bob@example.com')
    bobs_post = make_post(db, bob)
    db.session.add(Block(blocker_id=alice.id, blocked_id=bob.id))
    db.session.add(Block(blocker_id=bob.id, blocked_id=alice.id))
    db.session.commit()
    file_report(client, db, alice, 'post', bobs_post)
    filed_on_alice = file_report(client, db, bob, 'user', alice)
    switch_user(client, admin)
    client.post(f'/api/admin/reports/{filed_on_alice.id}/resolve', json={'action': 'dismiss'})

    switch_user(client, alice)
    assert client.delete('/api/users/me', json={'confirm': 'alice'}).status_code == 204
    assert Block.query.count() == 0
    assert Report.query.count() == 0

    # An admin's own deletion only detaches the resolver link from reports
    # they handled between other people.
    dave = make_user(db, 'dave', 'dave@example.com')
    kept = file_report(client, db, bob, 'post', make_post(db, dave, 'd.jpg'))
    switch_user(client, admin)
    client.post(f'/api/admin/reports/{kept.id}/resolve', json={'action': 'dismiss'})
    make_user(db, 'admin2', 'admin2@example.com', is_admin=True)
    assert client.delete('/api/users/me', json={'confirm': 'admin'}).status_code == 204
    db.session.expire_all()
    assert kept.status == 'closed' and kept.resolved_by_id is None


def test_blocked_users_cannot_reply_or_join_through_third_parties(client, db):
    # A block must also hold where the two meet indirectly: replying to the
    # other's comment under a third person's post, and joining their plan.
    alice, bob, carol = make_user(db), make_user(db, 'bob', 'bob@example.com'), make_user(db, 'carol', 'carol@example.com')
    carols_post = make_post(db, carol)
    alices_comment = make_comment(db, carols_post, alice, 'nice send')
    alices_plan = make_plan(db, alice)
    db.session.add(Block(blocker_id=alice.id, blocked_id=bob.id))
    db.session.commit()

    switch_user(client, bob)
    resp = client.post(f'/api/posts/{carols_post.id}/comments', json={'body': 'hey', 'reply_to_comment_id': alices_comment.id})
    assert resp.status_code == 404
    assert Comment.query.filter_by(user_id=bob.id).count() == 0
    assert client.post(f'/api/plans/{alices_plan.id}/join').status_code == 404
    assert PlanAttendee.query.filter_by(plan_id=alices_plan.id, user_id=bob.id).count() == 0
    # Bob can still talk to Carol on that post.
    assert client.post(f'/api/posts/{carols_post.id}/comments', json={'body': 'hey carol'}).status_code == 201
