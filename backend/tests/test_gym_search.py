import pytest
import requests

import routes_gyms
from conftest import make_user, login
from models import Gym, FavoriteGym


class FakeResponse:
    def __init__(self, body=None, status_code=200):
        self._body = body or {}
        self.status_code = status_code
        self.ok = status_code < 400

    def json(self):
        return self._body


def details_body(place_id='place-1', name='Progression Bouldering Gym',
                 city='Vancouver', region='BC', country='Canada'):
    return {
        'id': place_id,
        'displayName': {'text': name},
        'addressComponents': [
            {'longText': city, 'shortText': city, 'types': ['locality', 'political']},
            {'longText': 'British Columbia', 'shortText': region, 'types': ['administrative_area_level_1']},
            {'longText': country, 'shortText': 'CA', 'types': ['country', 'political']},
        ],
    }


@pytest.fixture
def google(monkeypatch):
    """Records each Places call and answers with the queued response."""
    monkeypatch.setenv('GOOGLE_PLACES_API_KEY', 'test-key')
    calls = []
    responses = []

    def fake_request(method, url, **kwargs):
        calls.append({'method': method, 'url': url, **kwargs})
        response = responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return response

    monkeypatch.setattr(routes_gyms.requests, 'request', fake_request)
    return calls, responses


def autocomplete_body(*places):
    return {'suggestions': [
        {'placePrediction': {
            'placeId': place_id,
            'text': {'text': f'{name}, {address}'},
            'structuredFormat': {'mainText': {'text': name}, 'secondaryText': {'text': address}},
        }}
        for place_id, name, address in places
    ]}


def test_search_adds_climbing_hint_and_flags_existing_gyms(client, db, google):
    calls, responses = google
    alice = make_user(db)
    known = Gym(name='Hive Vancouver', city='Vancouver', place_id='place-hive')
    db.session.add(known)
    db.session.commit()
    responses.append(FakeResponse(autocomplete_body(
        ('place-1', 'Progression Bouldering Gym', 'East 10th Avenue, Vancouver, BC, Canada'),
        ('place-hive', 'The Hive Vancouver', 'Vancouver, BC, Canada'),
    )))

    login(client, alice)
    response = client.get('/api/gyms/search?q=Progression Vancouver&session=abc')

    assert response.status_code == 200
    assert calls[0]['json'] == {'input': 'Progression Vancouver climbing', 'sessionToken': 'abc'}
    assert calls[0]['headers']['X-Goog-Api-Key'] == 'test-key'
    results = response.get_json()['results']
    assert results[0] == {
        'place_id': 'place-1',
        'name': 'Progression Bouldering Gym',
        'address': 'East 10th Avenue, Vancouver, BC, Canada',
        'gym_id': None,
        'gym': None,
    }
    assert results[1]['gym_id'] == known.id
    # The full payload too, so a picker whose gym list predates this gym can
    # still show its name once selected.
    assert results[1]['gym']['id'] == known.id
    assert results[1]['gym']['name'] == 'Hive Vancouver'
    assert results[1]['gym']['is_favorite'] is False


@pytest.mark.parametrize('query, broad, sent', [
    ('Hive bouldering', '', 'Hive bouldering'),
    ('Grand River Climbing', '', 'Grand River Climbing'),
    ('Hive Vancouver', '1', 'Hive Vancouver'),
])
def test_search_skips_hint_when_already_climbing_or_broad(client, db, google, query, broad, sent):
    calls, responses = google
    responses.append(FakeResponse(autocomplete_body()))
    login(client, make_user(db))

    client.get(f'/api/gyms/search?q={query}&broad={broad}')

    assert calls[0]['json']['input'] == sent


def test_search_validates_query(client, db, google):
    calls, _ = google
    login(client, make_user(db))

    assert client.get('/api/gyms/search?q=a').status_code == 400
    assert client.get(f'/api/gyms/search?q={"x" * 101}').status_code == 400
    assert calls == []


def test_search_reports_google_failures(client, db, google):
    _, responses = google
    login(client, make_user(db))

    responses.append(FakeResponse(status_code=429))
    quota = client.get('/api/gyms/search?q=Progression')
    assert quota.status_code == 503
    assert 'daily limit' in quota.get_json()['error']

    responses.append(requests.ConnectionError())
    assert client.get('/api/gyms/search?q=Progression').status_code == 502


def test_search_without_api_key_is_503(client, db, monkeypatch):
    monkeypatch.setenv('GOOGLE_PLACES_API_KEY', '')
    login(client, make_user(db))
    assert client.get('/api/gyms/search?q=Progression').status_code == 503


def test_add_gym_from_place(client, db, google):
    calls, responses = google
    responses.append(FakeResponse(details_body()))
    login(client, make_user(db))

    response = client.post('/api/gyms', json={'place_id': 'place-1', 'session': 'abc'})

    assert response.status_code == 201
    gym = response.get_json()
    assert (gym['name'], gym['city'], gym['region'], gym['country']) == (
        'Progression Bouldering Gym', 'Vancouver', 'BC', 'Canada',
    )
    assert calls[0]['url'].endswith('/places/place-1')
    assert calls[0]['params'] == {'sessionToken': 'abc'}
    assert calls[0]['headers']['X-Goog-FieldMask'] == 'id,displayName,addressComponents'
    assert Gym.query.filter_by(place_id='place-1').one().name == 'Progression Bouldering Gym'


def test_add_gym_returns_existing_place_without_calling_google(client, db, google):
    calls, _ = google
    alice = make_user(db)
    gym = Gym(name='Progression Vancouver', city='Vancouver', place_id='place-1')
    db.session.add(gym)
    db.session.commit()
    db.session.add(FavoriteGym(user_id=alice.id, gym_id=gym.id))
    db.session.commit()

    login(client, alice)
    response = client.post('/api/gyms', json={'place_id': 'place-1'})

    assert response.status_code == 200
    assert response.get_json()['id'] == gym.id
    assert response.get_json()['is_favorite'] is True
    assert calls == []
    assert Gym.query.count() == 1


def test_add_gym_disambiguates_taken_names(client, db, google):
    _, responses = google
    db.session.add_all([
        Gym(name='Boulders', city='Edmonton', place_id='place-edmonton'),
        Gym(name='Boulders (Calgary)', city='Calgary', region='AB', place_id='place-calgary-ab'),
    ])
    db.session.commit()
    login(client, make_user(db))

    responses.append(FakeResponse(details_body('place-toronto', 'Boulders', 'Toronto', 'ON')))
    assert client.post('/api/gyms', json={'place_id': 'place-toronto'}).get_json()['name'] == 'Boulders (Toronto)'

    # Same name and city as an existing gym: the state tells them apart.
    responses.append(FakeResponse(details_body('place-calgary-other', 'Boulders', 'Calgary', 'NS')))
    assert client.post('/api/gyms', json={'place_id': 'place-calgary-other'}).get_json()['name'] == 'Boulders (Calgary, NS)'


def test_unique_gym_name_gives_up_when_every_form_is_taken(db):
    db.session.add_all([
        Gym(name='Blocs'),
        Gym(name='Blocs (Paris)'),
        Gym(name='Blocs (Paris, IDF)'),
        Gym(name='Blocs (Paris, IDF, France)'),
    ])
    db.session.commit()

    assert routes_gyms.unique_gym_name('Blocs', 'Paris', 'IDF', 'France') is None
    assert routes_gyms.unique_gym_name('Blocs', 'Lyon', None, 'France') == 'Blocs (Lyon)'
    # Two branches of one chain in the same city share every location form;
    # the street is what tells them apart.
    assert routes_gyms.unique_gym_name('Blocs', 'Paris', 'IDF', 'France', street='Rue Oberkampf') == 'Blocs (Rue Oberkampf, Paris)'


def test_unique_gym_name_keeps_suffix_within_length_limit(db):
    long_name = 'A' * 130
    assert len(routes_gyms.unique_gym_name(long_name, 'Paris', None, None)) == 120
    db.session.add(Gym(name='A' * 120))
    db.session.commit()
    assert routes_gyms.unique_gym_name(long_name, 'Paris', None, None).endswith(' (Paris)')


def test_add_gym_validates_place_id(client, db, google):
    calls, _ = google
    login(client, make_user(db))

    assert client.post('/api/gyms', json={}).status_code == 400
    assert client.post('/api/gyms', json={'place_id': 7}).status_code == 400
    # A JSON list body used to AttributeError on .get and 500.
    assert client.post('/api/gyms', json=['place-1']).status_code == 400
    assert calls == []
    # Google documents no maximum place-id length (their example is 679 chars).
    assert routes_gyms.PLACE_ID_PATTERN.fullmatch('E' * 679)


def test_add_gym_limit_only_counts_successful_adds(app, client, db, google):
    """The daily limit is charged after the view, only for a 201 — not for
    validation errors, already-added places or Google outages."""
    calls, responses = google
    login(client, make_user(db))
    app.config['RATELIMIT_ENABLED'] = True
    try:
        for _ in range(25):
            assert client.post('/api/gyms', json={}).status_code == 400
        responses.append(FakeResponse(details_body('place-1')))
        assert client.post('/api/gyms', json={'place_id': 'place-1'}).status_code == 201
    finally:
        app.config['RATELIMIT_ENABLED'] = False


def test_gym_routes_require_login(client, db):
    assert client.get('/api/gyms/search?q=Progression').status_code == 401
    assert client.post('/api/gyms', json={'place_id': 'place-1'}).status_code == 401


def test_add_gym_rejects_place_ids_that_could_rewrite_the_google_url(client, db, google):
    calls, _ = google
    login(client, make_user(db))

    for bad in ('../../v1/places:searchText', 'x?fields=*', 'abc#frag', 'a b'):
        assert client.post('/api/gyms', json={'place_id': bad}).status_code == 400
    assert calls == []


class BadJsonResponse(FakeResponse):
    def json(self):
        raise ValueError('not json')


def test_malformed_google_responses_are_502_not_500(client, db, google):
    _, responses = google
    login(client, make_user(db))

    responses.append(BadJsonResponse())
    assert client.get('/api/gyms/search?q=Progression').status_code == 502

    # Suggestions without a placeId (e.g. query predictions) are skipped.
    responses.append(FakeResponse({'suggestions': [{'placePrediction': {'text': {'text': 'x'}}}, {'queryPrediction': {}}]}))
    response = client.get('/api/gyms/search?q=Progression')
    assert response.status_code == 200
    assert response.get_json()['results'] == []


def test_add_gym_retries_with_next_name_after_losing_a_name_race(client, db, google, monkeypatch):
    _, responses = google
    responses.append(FakeResponse(details_body('place-toronto', 'Boulders', 'Toronto', 'ON')))
    login(client, make_user(db))

    # Simulate another request grabbing "Boulders" between our check and commit.
    real_unique_gym_name = routes_gyms.unique_gym_name
    raced = []

    def racing_unique_gym_name(*args):
        if not raced:
            raced.append(True)
            db.session.add(Gym(name='Boulders', place_id='place-elsewhere'))
            db.session.commit()
            return 'Boulders'
        return real_unique_gym_name(*args)

    monkeypatch.setattr(routes_gyms, 'unique_gym_name', racing_unique_gym_name)
    response = client.post('/api/gyms', json={'place_id': 'place-toronto'})

    assert response.status_code == 201
    assert response.get_json()['name'] == 'Boulders (Toronto)'
