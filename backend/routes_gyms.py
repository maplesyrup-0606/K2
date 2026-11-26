"""Gyms: listing, favorites, and adding new gyms found through Google Places.

Google is only the search box. Every Places call goes through the backend so
the API key never reaches the browser, and the only Google data we keep for
good is the place_id; the name and address are copied once at creation."""
import os
import re

import requests
from flask import Blueprint, request
from flask_limiter.util import get_remote_address
from flask_login import current_user, login_required
from sqlalchemy.exc import IntegrityError

from extensions import db, limiter
from models import FavoriteGym, Gym
from helpers import gym_payload

gyms_bp = Blueprint('gyms', __name__)

PLACES_URL = 'https://places.googleapis.com/v1'
PLACES_TIMEOUT_SECONDS = 5
# A bare name like "Progression Vancouver" ranks physio clinics and cafés
# above the gym, so searches lean towards climbing unless the user already
# said so or asked for every kind of place.
CLIMBING_WORDS = ('climb', 'boulder', 'bloc')
# Google's city lives under different component types depending on country
# (e.g. postal_town in the UK); the first one present wins.
CITY_COMPONENT_TYPES = ('locality', 'postal_town', 'administrative_area_level_3', 'sublocality_level_1')
GYM_NAME_MAX = 120
# Google place IDs are URL-safe base64; anything else could rewrite the
# Places URL we call with our key. Google documents no maximum length and
# publishes a 679-character example, so only the alphabet is checked.
PLACE_ID_PATTERN = re.compile(r'[A-Za-z0-9_-]{1,2048}')


class PlacesError(Exception):
    def __init__(self, message, status):
        super().__init__(message)
        self.message = message
        self.status = status


def _user_key():
    if current_user.is_authenticated:
        return f'user:{current_user.id}'
    return get_remote_address()


def _places_request(method, path, **kwargs):
    api_key = os.getenv('GOOGLE_PLACES_API_KEY')
    if not api_key:
        raise PlacesError("Gym search isn't set up yet", 503)
    headers = {'X-Goog-Api-Key': api_key, **kwargs.pop('headers', {})}
    try:
        response = requests.request(
            method, f'{PLACES_URL}/{path}', headers=headers,
            timeout=PLACES_TIMEOUT_SECONDS, **kwargs,
        )
    except requests.RequestException:
        raise PlacesError('Gym search is unavailable right now', 502)
    # 429 is our own daily quota cap in Google Cloud doing its job.
    if response.status_code == 429:
        raise PlacesError('Gym search has hit its daily limit, try again tomorrow', 503)
    if not response.ok:
        raise PlacesError('Gym search is unavailable right now', 502)
    try:
        return response.json()
    except ValueError:
        raise PlacesError('Gym search is unavailable right now', 502)


def search_places(text, session_token=None):
    payload = {'input': text}
    if session_token:
        payload['sessionToken'] = session_token
    body = _places_request('POST', 'places:autocomplete', json=payload)
    results = []
    for suggestion in body.get('suggestions', []):
        prediction = suggestion.get('placePrediction')
        if not prediction or not prediction.get('placeId'):
            continue
        formatted = prediction.get('structuredFormat', {})
        results.append({
            'place_id': prediction['placeId'],
            'name': formatted.get('mainText', {}).get('text') or prediction.get('text', {}).get('text', ''),
            'address': formatted.get('secondaryText', {}).get('text', ''),
        })
    return results


def place_details(place_id, session_token=None):
    params = {'sessionToken': session_token} if session_token else {}
    body = _places_request(
        'GET', f'places/{place_id}', params=params,
        headers={'X-Goog-FieldMask': 'id,displayName,addressComponents'},
    )
    components = body.get('addressComponents', [])

    def component(types, key='longText'):
        for wanted in types:
            for part in components:
                if wanted in part.get('types', []):
                    return part.get(key)
        return None

    return {
        'place_id': body.get('id', place_id),
        'name': body.get('displayName', {}).get('text', '').strip(),
        'city': component(CITY_COMPONENT_TYPES),
        # Short form ("BC", "WA") reads better in a "Name (City, BC)" suffix.
        'region': component(('administrative_area_level_1',), key='shortText'),
        'country': component(('country',)),
        'street': component(('route',)),
    }


def unique_gym_name(name, city, region, country, street=None):
    """Google's name if it's free, else disambiguated by city, then state,
    then country, and finally by street — two branches of one chain in the
    same city share every other form. None when even that is taken."""
    location = [part for part in (city, region, country) if part]
    suffixes = [''] + [f' ({", ".join(location[:count])})' for count in range(1, len(location) + 1)]
    if street and city:
        suffixes.append(f' ({street}, {city})')
    candidates = [f'{name[:GYM_NAME_MAX - len(suffix)].rstrip()}{suffix}' for suffix in suffixes]
    taken = {row.name for row in Gym.query.with_entities(Gym.name).filter(Gym.name.in_(candidates))}
    return next((candidate for candidate in candidates if candidate not in taken), None)


def _is_favorite(gym):
    return db.session.get(FavoriteGym, (current_user.id, gym.id)) is not None


def _json_body():
    """The request's JSON object, or {} — a JSON list/string/number body
    would otherwise AttributeError on .get and 500."""
    data = request.get_json(silent=True)
    return data if isinstance(data, dict) else {}


def _session_token():
    token = request.args.get('session') or _json_body().get('session')
    return token if isinstance(token, str) and 0 < len(token) <= 64 else None


@gyms_bp.route('/api/gyms', methods=['GET'])
@login_required
def list_gyms():
    favorite_ids = {
        row.gym_id for row in FavoriteGym.query.filter_by(user_id=current_user.id)
    }
    gyms = Gym.query.order_by(Gym.name.asc()).all()
    return {'gyms': [gym_payload(g, is_favorite=g.id in favorite_ids) for g in gyms]}


@gyms_bp.route('/api/gyms/<int:gym_id>/favorite', methods=['POST'])
@login_required
def favorite_gym(gym_id):
    gym = db.session.get(Gym, gym_id)
    if gym is None:
        return {'error': 'gym not found'}, 404
    if db.session.get(FavoriteGym, (current_user.id, gym_id)) is None:
        db.session.add(FavoriteGym(user_id=current_user.id, gym_id=gym_id))
        db.session.commit()
    return gym_payload(gym, is_favorite=True)


@gyms_bp.route('/api/gyms/<int:gym_id>/favorite', methods=['DELETE'])
@login_required
def unfavorite_gym(gym_id):
    gym = db.session.get(Gym, gym_id)
    if gym is None:
        return {'error': 'gym not found'}, 404
    existing = db.session.get(FavoriteGym, (current_user.id, gym_id))
    if existing is not None:
        db.session.delete(existing)
        db.session.commit()
    return gym_payload(gym, is_favorite=False)


@gyms_bp.route('/api/gyms/search', methods=['GET'])
@login_required
@limiter.limit('60 per minute;600 per day', key_func=_user_key)
def search_gyms():
    query = (request.args.get('q') or '').strip()
    if not (2 <= len(query) <= 100):
        return {'error': 'q must be 2-100 chars'}, 400

    broad = request.args.get('broad') == '1'
    text = query
    if not broad and not any(word in query.lower() for word in CLIMBING_WORDS):
        text = f'{query} climbing'

    try:
        results = search_places(text, _session_token())
    except PlacesError as error:
        return {'error': error.message}, error.status

    # Flag places that are already gyms here, so picking one just selects it.
    # The full payload rides along because the picker's gym list was loaded
    # when the composer opened — a gym someone else added since isn't in it,
    # and selecting a bare id the UI can't name shows "Select a gym".
    existing = {
        gym.place_id: gym
        for gym in Gym.query.filter(Gym.place_id.in_([result['place_id'] for result in results]))
    }
    for result in results:
        gym = existing.get(result['place_id'])
        result['gym_id'] = gym.id if gym else None
        result['gym'] = gym_payload(gym, is_favorite=_is_favorite(gym)) if gym else None
    return {'results': results}


@gyms_bp.route('/api/gyms', methods=['POST'])
@login_required
# Only a real add counts: without deduct_when the limiter charges before the
# view runs, so a Google outage or twenty taps on already-added places would
# lock the user out of adding gyms for the rest of the day.
@limiter.limit('20 per day', key_func=_user_key, deduct_when=lambda response: response.status_code == 201)
def add_gym():
    data = _json_body()
    place_id = data.get('place_id')
    if not isinstance(place_id, str) or not PLACE_ID_PATTERN.fullmatch(place_id):
        return {'error': 'place_id is required'}, 400

    existing = Gym.query.filter_by(place_id=place_id).first()
    if existing is not None:
        return gym_payload(existing, is_favorite=_is_favorite(existing)), 200

    try:
        details = place_details(place_id, _session_token())
    except PlacesError as error:
        return {'error': error.message}, error.status
    if not details['name']:
        return {'error': "Couldn't read that place's name"}, 502

    # Two tries: a commit can lose a race for the same place (return it) or
    # for the same name (pick the next free form and try again).
    for _ in range(2):
        name = unique_gym_name(
            details['name'], details['city'], details['region'], details['country'], details['street'],
        )
        if name is None:
            return {'error': 'A gym with that name already exists'}, 409
        gym = Gym(
            name=name,
            city=details['city'],
            region=details['region'],
            country=details['country'],
            place_id=place_id,
        )
        db.session.add(gym)
        try:
            db.session.commit()
            return gym_payload(gym), 201
        except IntegrityError:
            db.session.rollback()
            existing = Gym.query.filter_by(place_id=place_id).first()
            if existing is not None:
                return gym_payload(existing, is_favorite=_is_favorite(existing)), 200
    return {'error': 'A gym with that name already exists'}, 409
