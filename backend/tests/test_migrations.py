"""The migration chain must actually bring a fresh database to head.

Runs the real `flask db upgrade` in a subprocess against a throwaway SQLite
file — the same thing the production container does on start — and checks
the result with sqlite3. This exists because a migration once logged
"Running upgrade" and left the database exactly where it was."""
import os
import sqlite3
import subprocess
import sys

from alembic.script import ScriptDirectory
from alembic.config import Config

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def test_upgrade_brings_a_fresh_database_to_head(tmp_path):
    db_path = tmp_path / 'fresh.db'
    env = {
        **os.environ,
        'K2_DATABASE_URI': f'sqlite:///{db_path}',
        'FLASK_SECRET_KEY': 'test-secret',
    }
    result = subprocess.run(
        [sys.executable, '-m', 'flask', 'db', 'upgrade'],
        cwd=BACKEND_DIR, env=env, capture_output=True, text=True, timeout=120,
    )
    assert result.returncode == 0, result.stderr

    # Flask-Migrate sets script_location programmatically, so alembic.ini
    # alone doesn't know where the versions live.
    config = Config(os.path.join(BACKEND_DIR, 'migrations', 'alembic.ini'))
    config.set_main_option('script_location', os.path.join(BACKEND_DIR, 'migrations'))
    head = ScriptDirectory.from_config(config).get_current_head()

    connection = sqlite3.connect(db_path)
    try:
        (version,) = connection.execute('SELECT version_num FROM alembic_version').fetchone()
        tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        user_columns = {row[1] for row in connection.execute('PRAGMA table_info(users)')}
    finally:
        connection.close()

    assert version == head
    assert {'users', 'posts', 'api_tokens', 'blocks', 'reports'} <= tables
    assert {'is_banned', 'banned_at', 'terms_accepted_at'} <= user_columns
