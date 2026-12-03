# K2

A climbing log for indoor boulderers, built as an installable PWA. Log every climb with a photo, grade, outcome and attempts. Climbs are grouped into **sessions** (one day of climbing), so your profile reads as a history of days rather than a pile of posts. Follow other climbers, react and comment, plan gym trips together, and track your progress over time.

---

## Features

- **Sessions.** Every climb you log on the same day forms one session. A session has a date, a gym, the day's hardest send, totals (climbs, sends, flashes) and its climbs stacked in order.
  - You can pick which climb is the session cover. Without a pick, the cover is the highest-graded climb of the day, sent or not.
  - The hardest send is ranked within the V scale first. Ties go to sent over project-ing over gave up, then to fewer attempts. Comp grades only lead a day with no V climbs.
  - Project-ing is an outcome on a climb, not a tracked entity. Projecting climbs never count toward a session's hardest send.
- **Profile tabs.** *Sessions* (one tile per day), *Progress* (stats and grade pyramids) and *All* (a photo wall of every climb, grouped by month).
- **Home feed.** Session cards from everyone or only the people you follow. Opening one shows the full session.
- **Climbs.** Photo, grade (V scale or comp), outcome (sent, project-ing, gave up), attempts, hold color, gym and notes. Flashes are sent climbs on the first attempt. Share any climb to an Instagram story.
- **Social.** Follow and unfollow, follower and following lists, emoji reactions, threaded comments and climber search.
- **Plans.** Say when you're heading to the gym, invite others, and join or leave plans.
- **Notifications.** In-app bell plus Web Push for reactions, comments, new followers and plan activity, with a one-time prompt after login to enable them.
- **Accounts.** Sign in with Google, Apple or email and password (with email verification and password reset). Registration is open.
- **Admin.** Gym management and admin management from the app.
- **PWA.** Installable on iOS, Android and desktop, with dark mode and mobile-first bottom navigation.

---

## Tech stack

| Layer | Tech |
|---|---|
| Frontend | React 19, Vite 8, Tailwind v4, React Router v7 |
| Backend | Flask 3, SQLAlchemy 2, Flask-Migrate (Alembic), Flask-Limiter |
| Database | SQLite |
| Auth | Google and Apple OAuth via Authlib, email and password, sessions via Flask-Login |
| Media | Local filesystem at `backend/media/`, served by nginx in production |
| Email | Gmail SMTP with an App Password |
| Push | Web Push (VAPID) via pywebpush |
| Deployment | Docker Compose, nginx, gunicorn |
| Hosting | Tailscale Funnel (public HTTPS, no port forwarding needed) |
| PWA | vite-plugin-pwa and Workbox |

---

## Architecture

### Development

```
Browser (https://<your-ts-hostname>:5173)
   │
   ▼
Vite dev server :5173       ← serves React, proxies /api/* and /media/*
   │
   ▼
Flask dev server :5000      ← API + backend/dev.db
```

### Production

```
Internet
   │ HTTPS (Tailscale Funnel)
   ▼
https://<your-ts-hostname>
   │ HTTP :8080
   ▼
nginx container             ← serves the built React app, /media/*, proxies /api/*
   │ HTTP :5000 (internal Docker network)
   ▼
Flask/gunicorn container    ← API + backend/app.db (runs `flask db upgrade` on start)
```

Dev and prod use **separate databases**. The dev stack runs against `backend/dev.db`. `backend/app.db` is production only and is bind-mounted into the backend container.

### How sessions work

A session is never stored. It is the set of one user's posts that share a `climbed_on` date. The only stored piece is `session_covers`, the optional cover pick.

`posts.climbed_on` is the climber's **local** calendar day. The app sends the device's IANA timezone with each new post (and keeps `users.tz_name` in step with the device), and the server freezes the local day when the post is created. A late-evening climb stays on the day it happened, and a later timezone change never moves old sessions.

---

## Local development

### Prerequisites

- Python 3.12+
- Node.js 20+
- tmux (for `dev.sh`)
- A Google Cloud project with an OAuth Web Application client
- Tailscale with HTTPS certificates, if you want to reach dev from a phone

### 1. Clone

```bash
git clone https://github.com/maplesyrup-0606/K2.git
cd K2
```

### 2. Backend

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

Create `backend/.env` (see [Environment variables](#environment-variables)):

```
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
FLASK_SECRET_KEY=...
FRONTEND_URL=https://<your-ts-hostname>:5173
OAUTH_REDIRECT_URI=https://<your-ts-hostname>:5173/api/auth/google/callback
GMAIL_APP_PASSWORD=...
```

Session cookies are marked Secure, so sign-in only works over HTTPS. Open the dev site at the exact origin in `FRONTEND_URL`, and start the login from that page. A mismatched origin fails with an `OAuthError`.

### 3. Frontend

```bash
cd frontend
npm install
```

### 4. Run

```bash
./dev.sh          # tmux session: Flask on :5000 (left), Vite on :5173 (right)
./dev.sh kill     # stop it
```

`dev.sh` points Flask at `backend/dev.db` and runs `flask db upgrade` before starting, so the dev database is created and migrated on first run. Flask runs with `--debug`, so backend changes reload automatically.

### Tests

```bash
cd backend && .venv/bin/python -m pytest -q
cd frontend && npm run lint && npm run build
```

Backend tests run against a throwaway SQLite database, never against `app.db` or `dev.db`.

---

## Production deployment

### Prerequisites

- Docker and Docker Compose on the server
- Tailscale installed and authenticated on the server
- Funnel enabled in the [Tailscale admin ACL](https://login.tailscale.com/admin/acls):
  ```json
  "nodeAttrs": [{ "target": ["autogroup:member"], "attr": ["funnel"] }]
  ```
- Google OAuth client with these URIs added:
  - Redirect URI: `https://<your-ts-hostname>/api/auth/google/callback`
  - JS origin: `https://<your-ts-hostname>`

### First-time deploy

1. Create `backend/.env` with the variables below. The same file is read by the dev server and the production container, so a secret added for development is already present in production.
2. In `docker-compose.yml`, set `FRONTEND_URL` and `OAUTH_REDIRECT_URI` to your public domain (production is `https://k2bouldering.com`, served by a Cloudflare Tunnel to the frontend container on port 8080).
3. Run `./deploy.sh`.

### Deploying updates

```bash
./backup.sh      # always, before a deploy that carries a migration
./deploy.sh
```

`deploy.sh` rebuilds both containers from the working tree, restarts them, and re-enables Tailscale Funnel. The backend container runs `flask db upgrade` on start, so pending migrations apply as part of the deploy. The database and uploaded media are mounted as volumes and survive rebuilds.

Because the service worker caches aggressively, users may need to clear the site's cache to see a new frontend.

### Backups

`./backup.sh` takes a hot-safe SQLite backup of `backend/app.db` plus a snapshot of `backend/media/` into `backups/`, keeping the latest 30. Schedule it with cron (for example every 6 hours), and run it by hand before any deploy that carries a migration.

### Environment variables

| Variable | Description |
|---|---|
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google OAuth client |
| `OAUTH_REDIRECT_URI` | Google OAuth callback URL |
| `APPLE_CLIENT_ID` | Apple Services ID. Optional. The Apple button stays hidden on the frontend unless `VITE_APPLE_ENABLED=true` |
| `APPLE_CLIENT_SECRET` | ES256 JWT client secret for Apple. Generate it with `backend/scripts/generate_apple_client_secret.py`. It expires in about 6 months and must be re-generated to rotate |
| `APPLE_OAUTH_REDIRECT_URI` | Apple OAuth callback URL |
| `FLASK_SECRET_KEY` | Signs sessions and the email-verification and password-reset tokens |
| `FRONTEND_URL` | Public frontend URL, also used for CORS |
| `GMAIL_APP_PASSWORD` | Gmail App Password for verification, password-reset and invite emails |
| `GMAIL_FROM` | Sender address for those emails |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | Web Push signing keys |
| `VAPID_CLAIMS_EMAIL` | Contact address included in push requests |
| `K2_DATABASE_URI` | Overrides the database location. Set by `dev.sh` to `backend/dev.db` |
| `ALLOWED_ORIGINS` | Comma-separated CORS origins. Defaults to `FRONTEND_URL` plus the Capacitor origins (`capacitor://localhost`, `https://localhost`, `http://localhost`) |
| `K2_VERSION` | Server version reported by `/api/health` (set to the git sha on deploy) |
| `K2_MIN_CLIENT_VERSION` | Oldest native app version allowed; older builds (by their `X-K2-Client-Version` header) get 426 on every API route except `/api/health`. Bump only for incompatible API changes |
| `SUPPORT_EMAIL` | Contact shown by `/api/health`. Defaults to `k2bouldering@gmail.com` (also hard-coded in `frontend/src/lib/legal.js`) |
| `GOOGLE_NATIVE_CLIENT_IDS` | Extra Google client ids accepted in native ID tokens (comma-separated, e.g. the iOS client id). `GOOGLE_CLIENT_ID` is always accepted |
| `APPLE_NATIVE_CLIENT_ID` | Audience of native Sign in with Apple tokens — the iOS bundle id. Defaults to `com.k2bouldering.app` |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | Firebase service-account credentials (the JSON itself, or a path to the file) used to send push notifications to the native apps through FCM. Unset = native push silently skipped |

Frontend build-time variables (`frontend/.env`, baked in by Vite):

| Variable | Purpose |
|---|---|
| `VITE_API_BASE_URL` | API origin for the native builds (e.g. `https://k2.example.com`). Empty on the web, where nginx serves the API from the same origin |
| `VITE_APP_VERSION` | Native app version sent as `X-K2-Client-Version`. Leave unset for the web build |
| `VITE_APPLE_ENABLED` | `true` shows the Sign in with Apple button |

---

## Repository layout

```
K2/
├── README.md
├── dev.sh                          Local dev stack (tmux: Flask + Vite) on dev.db
├── deploy.sh                       Production deploy (rebuild, restart, Funnel)
├── backup.sh                       Hot SQLite + media backup into backups/
├── docker-compose.yml              Backend + frontend containers
├── nginx.conf                      Static files, /media, and the /api proxy
├── frontend/
│   ├── Dockerfile                  Multi-stage: builds React, serves via nginx
│   ├── vite.config.js              Vite + Tailwind + PWA + dev proxy
│   └── src/
│       ├── App.jsx                 Router, auth state, timezone sync
│       ├── api.js                  Fetch helpers (relative URLs, proxied in dev)
│       ├── sw.js                   Service worker (precache + push)
│       ├── components/             PostCard, SessionCards, PhotoWall, StatsPanel, …
│       ├── lib/                    sessionFormat, push, draftStorage, imageAspect, …
│       └── pages/                  Home, Profile, SessionPage, PostPage, Composer, Plans, …
└── backend/
    ├── Dockerfile                  Python + gunicorn; runs migrations on start
    ├── app.py                      App factory: config, extensions, blueprints
    ├── extensions.py               db, migrate, login manager, oauth
    ├── models.py                   SQLAlchemy models
    ├── helpers.py                  Payload serializers and shared helpers
    ├── routes_*.py                 One blueprint per resource: auth, users, posts,
    │                               sessions, comments, plans, gyms, admin,
    │                               notifications, push, invites, media, health
    ├── migrations/                 Alembic migration history
    ├── tests/                      pytest suite
    └── .env                        Secrets (not committed)
```

---

## Day-to-day

### Apply schema changes

```bash
cd backend && source .venv/bin/activate
flask db migrate -m "describe the change"
flask db upgrade            # development: run against dev.db
```

Run `flask db upgrade` against `dev.db` as soon as you change a model. A running debug server reloads onto the new models immediately and fails until the database catches up.

### Inspect the database

```bash
sqlite3 backend/dev.db ".tables"                 # development
sqlite3 backend/app.db ".tables"                 # production (read-only habits only)
```

### View production logs

```bash
docker compose logs backend --tail=50
docker compose logs frontend --tail=50
```

### Reset the development database

```bash
cd backend
rm dev.db
flask db upgrade
```

Never delete or reset `app.db`. It is the production database.

---

## Native apps (Capacitor)

The iOS and Android apps are Capacitor shells around the same React build, talking to the API over HTTPS with a bearer token instead of the session cookie. The native projects live in `frontend/ios` and `frontend/android` and are committed; the web bundle inside them is not (it is regenerated by `cap sync`).

```bash
cd frontend
npm run build:native     # vite build --mode native (reads frontend/.env.native) + cap sync
npm run cap:ios          # open the Xcode project (macOS only)
npm run cap:android      # open the Android Studio project
```

- The Capacitor CLI needs **Node 22+** (the web build is fine on Node 20). On the Linux dev box a standalone Node 22 lives in `~/.local/node22`; prefix commands with `PATH=~/.local/node22/bin:$PATH`, or use `nvm use 22` elsewhere.
- `frontend/.env.native` holds the API origin (`VITE_API_BASE_URL`) and the app version sent as `X-K2-Client-Version`. Keep the version in step with the native projects' version numbers.
- App id: `com.k2bouldering.app`. Deep-link intent filters / associated domains are added once the public domain is final (needs the AASA and `assetlinks.json` files under `frontend/public/.well-known/`).
- Inside the shell the service worker is not registered, the Android back button walks router history, deep links route through `lib/native.js`, and the status bar overlays the web view (pages pad with `env(safe-area-inset-*)`).

### Running the iOS app in the Simulator (macOS)

Requirements: Xcode 16+ with the iOS Simulator runtime, Node 22+ (`nvm use 22`). CocoaPods is not needed — the project uses Swift Package Manager.

```bash
git clone <repo> && cd K2/frontend          # or git pull on the store-readiness branch
npm ci
npm run build:native                         # bundles the web app and syncs it into ios/
npm run cap:ios                              # opens ios/App/App.xcodeproj in Xcode
```

In Xcode: pick an iPhone simulator in the toolbar and press Run. First build takes a few minutes while SPM resolves the Capacitor packages.

- To point the Simulator at a dev backend instead of prod, create `frontend/.env.native.local` with `VITE_API_BASE_URL=https://<your dev host>` before `build:native` (the Simulator shares the Mac's network and trusts its certificates; plain `http://localhost:5000` also works from the Simulator).
- Sign in with Apple and Google sign-in need the Apple Developer account (capability + Services ID) and Google OAuth clients; until then use email/password in the Simulator.
- Push needs `ios/App/App/GoogleService-Info.plist` from the Firebase project plus the Push Notifications capability; the app runs without them, the toggle just fails quietly.

#### App links (universal links / Android App Links)

`frontend/public/.well-known/` holds the two association files nginx serves at
`https://k2bouldering.com/.well-known/...` (no extension on Apple's, JSON type,
no caching). Both carry placeholders until the paid accounts exist:

| File | Fill in | Where it comes from |
|---|---|---|
| `apple-app-site-association` | `TEAMID` → the 10-character Team ID (both occurrences) | Apple Developer account → Membership |
| `assetlinks.json` | add the **release** signing key's SHA-256 next to the debug one | `keytool -list -v -keystore <release.jks>` (or Play Console → App signing, if Play manages the key) |

Then: iOS adds the Associated Domains capability (uses `ios/App/App/App.entitlements`),
Android needs nothing further (`AndroidManifest.xml` already declares the
`autoVerify` intent filter). Verify with
`curl -sI https://k2bouldering.com/.well-known/apple-app-site-association` (200,
`application/json`) and `adb shell pm get-app-links com.k2bouldering.app`.

## Running the Android app in the emulator (Linux, no GUI needed)

A JDK 21 and the Android SDK live under `~/.local` on the dev box (`~/.local/jdk21`, `~/.local/android-sdk`), installed without sudo. Build and run:

```bash
export JAVA_HOME=~/.local/jdk21 ANDROID_HOME=~/.local/android-sdk
export PATH=~/.local/node22/bin:$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH
cd frontend && npm run build:native
(cd android && ./gradlew assembleDebug)      # android/app/build/outputs/apk/debug/app-debug.apk
emulator -avd k2 -no-window -no-audio -gpu swiftshader_indirect &
adb wait-for-device && adb install -r android/app/build/outputs/apk/debug/app-debug.apk
adb shell monkey -p com.k2bouldering.app 1   # launch
adb exec-out screencap -p > shot.png         # look at it
```

Debug builds may talk to `http://10.0.2.2:5000` (the host's Flask dev server) thanks to `android/app/src/debug/res/xml/network_security_config.xml`; put that URL in `frontend/.env.native.local`. The emulator needs your user in the `kvm` group for hardware acceleration.
