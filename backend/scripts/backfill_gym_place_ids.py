"""One-off: links gyms added before Google search to their Google place, so
picking them in "Add a gym" selects the existing gym instead of making a
duplicate. Two steps, with a human check in between:

    plan   Looks up every gym without a place_id (one autocomplete + one
           details call each) and writes the best match per gym to a JSON
           file. Changes nothing.
    apply  Reads that file and saves place_id (and region, if empty) for
           every gym whose "match" is not null. Set a wrong match to null
           in the file to skip that gym.

Usage (from backend/, after the place_id migration has run):
    .venv/bin/python scripts/backfill_gym_place_ids.py plan gym_matches.json
    .venv/bin/python scripts/backfill_gym_place_ids.py apply gym_matches.json

Uses the DB that K2_DATABASE_URI points at (app.db when unset).
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app import app
from extensions import db
from models import Gym
from routes_gyms import CLIMBING_WORDS, PlacesError, place_details, search_places


def plan(path):
    gyms = Gym.query.filter(Gym.place_id.is_(None)).order_by(Gym.id).all()
    entries = []
    for gym in gyms:
        query = ' '.join(part for part in (gym.name, gym.city) if part)
        if not any(word in query.lower() for word in CLIMBING_WORDS):
            query += ' climbing'
        match = error = None
        # One failure (timeout, quota) shouldn't throw away the lookups
        # already paid for: note it and keep going.
        try:
            results = search_places(query)
            if results:
                top = results[0]
                details = place_details(top['place_id'])
                match = {
                    'place_id': top['place_id'],
                    'google_name': details['name'],
                    'address': top['address'],
                    'region': details['region'],
                }
        except PlacesError as places_error:
            error = places_error.message
        entries.append({
            'gym_id': gym.id, 'name': gym.name, 'city': gym.city, 'country': gym.country,
            'match': match, 'error': error,
        })
        found = f"{match['google_name']} — {match['address']}" if match else f'NO MATCH ({error})' if error else 'NO MATCH'
        print(f'{gym.id:>4}  {gym.name} ({gym.city})\n      -> {found}')

    with open(path, 'w') as plan_file:
        json.dump(entries, plan_file, indent=2, ensure_ascii=False)
    print(f'\n{len(entries)} gyms written to {path}. Check every match, set wrong ones to null, then run apply.')


def apply(path):
    with open(path) as plan_file:
        entries = json.load(plan_file)
    linked = skipped = 0
    for entry in entries:
        match = entry.get('match')
        gym = db.session.get(Gym, entry['gym_id'])
        if match is None or gym is None or gym.place_id is not None:
            skipped += 1
            continue
        taken = Gym.query.filter_by(place_id=match['place_id']).first()
        if taken is not None:
            print(f"skip {gym.name}: place already linked to {taken.name}")
            skipped += 1
            continue
        gym.place_id = match['place_id']
        if gym.region is None:
            gym.region = match['region']
        linked += 1
    db.session.commit()
    print(f'linked {linked} gyms, skipped {skipped}')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('step', choices=('plan', 'apply'))
    parser.add_argument('path', help='JSON file to write (plan) or read (apply)')
    args = parser.parse_args()
    with app.app_context():
        try:
            plan(args.path) if args.step == 'plan' else apply(args.path)
        except PlacesError as error:
            print(f'Google Places failed: {error.message}')
            return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
