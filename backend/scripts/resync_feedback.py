"""Re-sends feedback the Google Sheet never confirmed (synced_at is empty) —
e.g. Google was down, or the Apps Script was mid-redeploy. Safe to run any
time; rows younger than a couple of minutes are skipped.

Usage (inside the backend container, so it sees the real DB and .env):
    docker compose exec -T backend python scripts/resync_feedback.py

Hourly from the host's crontab:
    0 * * * * cd /path/to/K2 && docker compose exec -T backend python scripts/resync_feedback.py >> backups/resync.log 2>&1
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app import app
from routes_feedback import resync_pending_feedback


def main():
    if not os.getenv('FEEDBACK_SHEET_WEBHOOK_URL'):
        print('FEEDBACK_SHEET_WEBHOOK_URL is not set — nothing to sync to.')
        return 1
    with app.app_context():
        sent, failed = resync_pending_feedback()
    print(f'feedback resync: {sent} sent, {failed} still failing')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
