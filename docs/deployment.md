# Deployment

Version: 1.0

---

# Overview

The application will be deployed using Docker containers.

Hosting Platform

Fly.io

Production runs the API and built frontend in one image on
`nfl-confidence-web` (root `fly.toml`). Use local development and PR checks
for testing. The legacy `fly.dev.toml` remains for reference during retirement.
Do not target the old hosted app or substitute production for a test database.

---

# Environments

Development

Local machine

Testing

GitHub Actions

Production

Fly.io

---

# Services

Frontend

React application

Backend

FastAPI application

Database

PostgreSQL

Email

Resend

---

# Environment Variables

Frontend

VITE_API_URL (optional; defaults to the same-origin `/api/v1` path)

BACKEND_URL (optional Vite development proxy target; defaults to `http://127.0.0.1:8000`)

Backend

DATABASE_URL

GOOGLE_CLIENT_ID

GOOGLE_CLIENT_SECRET

JWT_SECRET

RESEND_API_KEY

NFL_API_KEY

APP_URL

GOOGLE_OAUTH_REDIRECT_URL (production: `https://nfl-confidence-web.fly.dev/api/v1/auth/google/callback`)

---

# Local Development

Run the frontend at `http://localhost:5173` and the backend at its local port. The
frontend calls `/api/v1` on its own origin, and Vite proxies `/api` to `BACKEND_URL`.
This keeps local browser requests same-origin, so the frontend does not need to know
the backend hostname and local CORS is not involved in the normal workflow.

Set `VITE_API_URL` only when the frontend must call an API hosted on a separate origin.
In that deployment, configure the backend `CORS_ORIGINS` allowlist to contain the exact
frontend origin; do not use `*` with credentialed requests.

### Neon Free with a local application

Neon Free can provide the hosted PostgreSQL database while the frontend and backend
remain local. The application only requires a PostgreSQL `DATABASE_URL`; Fly Managed
Postgres is not required.

1. Create a Neon project on the Free plan and copy its pooled PostgreSQL connection
	string. Keep the connection string out of tracked files and chat.
2. Set `DATABASE_URL` in the local backend environment to that connection string.
3. Run the migrations and optional deterministic fixture from the backend directory:

```powershell
.venv\Scripts\python.exe -m alembic upgrade head
.venv\Scripts\python.exe -m scripts.seed_test_data --season 2026
```

4. Start the backend directly with its virtual environment and start the frontend with
	Vite. Do not start the Docker Compose backend at the same time, because Compose
	overrides `DATABASE_URL` with its local PostgreSQL service.

Neon Free scales compute to zero after inactivity and includes a monthly compute
allowance. The app has no in-process scheduler, so a locally running backend does no
recurring database work on its own; scheduled jobs only run when something calls
`POST /api/v1/internal/tick` (see "Scheduled jobs" below).
`/api/v1/health/ready` always reports `scheduler: external`.

---

# Docker

One image, `docker/Dockerfile` (Python 3.12, non-root): it builds the SPA and serves it with the API.
Fly builds it, and `docker-compose.yml` runs the same image (service `app`, port 8000) beside a
local Postgres. The separate frontend (nginx) and backend Dockerfiles were removed on 2026-11-14:
the nginx one proxied local `/api` calls to the production API host.

## Fly.io first deployment

The legacy provisioning notes below refer to an older split architecture.
Do not use them for routine releases or to recreate hosted development.
For the current app, see [Continuous Deployment](#continuous-deployment).

Run these commands from the repository root in PowerShell. Install and
authenticate `flyctl` first, then confirm that the selected organization is the
one that should own the apps.

```powershell
fly auth login
fly apps create nfl-confidence-api
fly apps create nfl-confidence-web
```

If an app already exists, the corresponding `fly apps create` command can be
skipped. The backend runs on one machine that Fly stops when idle. It has no
in-process scheduler: an external cron wakes it (see "Scheduled jobs"). Multiple
machines are safe for scheduling because each job slot is claimed once in the database.

### Provision Postgres

Use Fly Managed Postgres for a new deployment. The exact plan names depend on
the Fly account and `flyctl` version; select a supported production plan when
the command prompts:

```powershell
fly mpg create --name nfl-confidence-db --region iad
fly mpg list
fly mpg attach <cluster-id-or-name> --app nfl-confidence-api
fly secrets list --app nfl-confidence-api
```

The attach operation supplies `DATABASE_URL` to the API app. The backend
normalizes Fly's `postgres://` or `postgresql://` form to the installed
`psycopg` driver. If your account still exposes the legacy Fly Postgres CLI,
use `fly postgres create` and `fly postgres attach` instead. Confirm that the
database is reachable before deploying the frontend.

### Set production secrets

Do not commit these values or paste them into chat. Generate the JWT secret in
your local PowerShell session and send secrets directly to Fly:

```powershell
$jwt = & .\backend\.venv\Scripts\python.exe -c "import secrets; print(secrets.token_urlsafe(64))"

fly secrets set --app nfl-confidence-api `
  ENVIRONMENT=production `
  JWT_SECRET=$jwt `
  APP_URL=https://nfl-confidence-web.fly.dev `
  CORS_ORIGINS=https://nfl-confidence-web.fly.dev `
	GOOGLE_OAUTH_REDIRECT_URL=https://nfl-confidence-web.fly.dev/api/v1/auth/google/callback `
  GOOGLE_CLIENT_ID='<google-client-id>' `
  GOOGLE_CLIENT_SECRET='<google-client-secret>' `
  RESEND_API_KEY='<resend-api-key>' `
  EMAIL_FROM='NFL Confidence <picks@your-verified-domain.example>'
```

`DATABASE_URL` should already be present from the Postgres attach. If it is
not, stop and attach the database before continuing rather than copying a
password into a tracked file. Verify the non-secret names and values with:

```powershell
fly secrets list --app nfl-confidence-api
```

The list command shows names and timestamps, not secret values. The production
configuration rejects the insecure local JWT default. The frontend proxy makes
browser API requests same-origin, while the rollout cookie remains `Secure`,
`HttpOnly`, and `SameSite=None` until the private-window callback flow has been
verified; tighten it to `SameSite=Lax` in a follow-up after that check.

### Configure Google OAuth

In Google Cloud Console, create or select a Web application OAuth client. Add:

- Authorized JavaScript origin: `https://nfl-confidence-web.fly.dev`
- Authorized redirect URI: `https://nfl-confidence-web.fly.dev/api/v1/auth/google/callback`

The callback is proxied by the frontend to FastAPI. On success it sets the
refresh cookie on the web origin and redirects the browser to `APP_URL`; the SPA
then bootstraps the session through the same-origin proxy. Keep the old API
callback URI authorized only during rollout if it is needed for rollback.
The API bounds Google discovery and token exchange with
`GOOGLE_OAUTH_TIMEOUT_SECONDS` (8 seconds by default) and returns a structured
authentication error if the provider or network does not respond in time.
Do not add a trailing slash to either URI unless the deployed route also has
one. Keep the Google consent screen in testing mode until the invited users are
known, or complete Google's production verification requirements before a
larger launch.

### Configure Resend

In Resend, add and verify the sending domain you will use for `EMAIL_FROM`.
Publish the DNS records Resend provides, wait for the domain to show as
verified, create an API key with sending permission, and set that key as
`RESEND_API_KEY`. Use a real sender such as
`NFL Confidence <picks@your-verified-domain.example>`; the local `.local`
sender must never be used in production. Send one invite email during smoke
testing and confirm both delivery and the Resend event log.

Without a domain, send through Gmail instead: turn on 2-step verification for the
sending Google account, create an app password, and set `SMTP_USER` (the Gmail
address) and `SMTP_PASSWORD` (the app password) as secrets. When `SMTP_PASSWORD`
is set, all mail goes through `smtp.gmail.com:587` and Resend is not used. Resend
cannot send from a `gmail.com` address.

### Deploy the combined app

Use the release workflow below for regular deployments. For a separately
approved manual release, use only the root configuration. The release command
runs Alembic before the new machine receives traffic.

```powershell
fly deploy . --config .\fly.toml
fly status --app nfl-confidence-web
Invoke-WebRequest https://nfl-confidence-web.fly.dev/
```

The build uses `/api/v1` as the API path on the same origin. If the Fly app
name changes, update `fly.toml`, deploy again, and set `APP_URL`,
`CORS_ORIGINS`, and `GOOGLE_OAUTH_REDIRECT_URL` to the final URL.

Check `/api/v1/health/ready` for database and schema health and the external
scheduler. Investigate any 503 before continuing.

## Deployment smoke test

Use read-only health checks in production. For the write tests below, use an
isolated local instance with synthetic data and a mail sink. Use the local
origin for all requests. Do not write test picks or send test reminders in
production.

1. Open the local frontend and sign in with Google. Confirm
	the browser returns to the frontend and a refresh preserves the session. In
	a private/incognito window, confirm the post-redirect request is to
	`/api/v1/auth/refresh`, the refresh cookie is
	`HttpOnly` and scoped to `/api/v1/auth`, and logout remains effective after reload.
2. As commissioner, create the private league and send an invite. Accept it
	with a second Google account and verify both members appear.
3. Seed the local test database with a synthetic schedule.
4. Submit one complete set of picks. Confirm `GET /api/v1/weeks/current`
	exposes the earliest kickoff in `locksAt`.
5. After that kickoff, confirm the UI is read-only and a direct `POST
	/api/v1/picks` receives a validation error.
6. Invoke a score sync in a production-like environment, or wait for a real
	final game. Confirm history, weekly standings, tie handling, and the payout
	values update. Re-run the sync and verify totals do not change.
7. Create an incomplete member and a complete member before Wednesday's
	reminder time. Run the reminder callable once, confirm only the incomplete
	member receives mail, then run it again and confirm no duplicate delivery.
8. Review local logs for unexpected failures.

## Google OAuth troubleshooting

If Google account selection returns an API `Internal Server Error`, watch the
API logs while reproducing the login. Do not paste or replay the callback URL:
its `code` and `state` query values are sensitive and single-use.

```powershell
fly logs --app nfl-confidence-web
fly secrets list --app nfl-confidence-web
```

The secrets list should contain `DATABASE_URL`, `GOOGLE_CLIENT_ID`,
`GOOGLE_CLIENT_SECRET`, and `JWT_SECRET`; it does not display their values.
`JWT_SECRET` must be a non-default production secret because it signs access
tokens and protects the OAuth session state.

The Google OAuth client must use these exact production URLs:

- JavaScript origin: `https://nfl-confidence-web.fly.dev`
- Redirect URI: `https://nfl-confidence-web.fly.dev/api/v1/auth/google/callback`

The callback should finish with a `303` redirect to the frontend. A `401`
indicates a provider, session, or incomplete-claims authentication failure; a
`409` indicates that the Google email is already linked to a different Google
account. Any remaining `500` should be investigated in the Fly logs, especially
for database connectivity or migration errors.

## Scheduled jobs

Fly can stop the idle machine, so scheduling runs outside the app.
[cron-job.org](https://cron-job.org) runs the production `tick` job at :05
each hour. It calls `POST /api/v1/internal/tick` on the production host using
the configured tick credential. The optional :03 health probe is disabled.
Keep a single automatic tick schedule.

Enable failure notifications on the `tick` job. The app decides, in
`SCHEDULER_TIMEZONE` (default `America/Chicago`), which jobs are due and runs them.
Each job is claimed once per slot (`job_executions.slot_key`, unique per job): the
score syncs and pick lock are hourly slots, while the single-shot jobs (import,
reminder, weekly report, overnight sync) are due from their hour until the end of that
local day and keyed by date, so a late tick still runs them once. A `failed` slot, or
one stuck `running` for 10+ minutes, is retried by the next tick.

On a day with games the tick also runs `live_score_sync`, and between ticks an open app does, at
most once per `LIVE_SYNC_MINUTES` (default 10). This needs no change at cron-job.org. A faster
`tick` schedule there would also sync every 10 minutes with no app open, at the price of keeping the
machine and Neon awake for it.

Production requires a matching `TICK_TOKEN` on the app and the external job.

Optional watchdog, production app only: with `HEALTHCHECKS_PING_KEY` (a healthchecks.io project
ping key) set, every tick pings the `nfl-tick` check (`/fail` if any job failed), and
healthchecks.io emails when a tick fails or stops arriving.

Without `TICK_TOKEN` the endpoint answers `503`; with a wrong one, `401`. The GitHub
workflow `.github/workflows/scheduled-tick.yml` is for manual production recovery
only. Select `main` and type `prod` for the environment input. It uses
`TICK_TOKEN_PROD` and `APP_BASE_URL_PROD`. Check the hourly job first to avoid
a duplicate tick. Do not use recovery as a test.

Windows and days are settings, not code (`SUNDAY_SYNC_START_HOUR`/`_END_HOUR`
inclusive, `MONTHU_SYNC_START_HOUR`/`_END_HOUR`, `OVERNIGHT_SYNC_HOUR`, `IMPORT_DAY`,
`IMPORT_HOUR`, `REMINDER_DAY`, `REMINDER_HOUR`); defaults are in
`backend/app/core/config.py`. The sync jobs also record every run in `job_executions`
(`GET /api/v1/admin/jobs/status`).

To run a recurring operation by hand from the backend directory, use the manual job
dispatcher:

```powershell
.venv\Scripts\python.exe -m scripts.import_nfl_schedule --season 2026 --week 1
.venv\Scripts\python.exe -m scripts.run_job lock
.venv\Scripts\python.exe -m scripts.run_job sync
.venv\Scripts\python.exe -m scripts.run_job reminders
```

Run `lock` around the earliest kickoff, `sync` during and after live games, and
`reminders` at the configured reminder time. Each command uses the configured
`DATABASE_URL` and prints its affected-row count.

---

# Continuous Integration

Every Pull Request

- Install dependencies
- Run linter
- Run backend tests
- Run frontend tests
- Build frontend

---

# Continuous Deployment

After both test jobs pass, only a push to `main` can deploy. The deploy job
uses the `production` GitHub environment (allow only the `main` branch).
Set its `FLY_DEPLOY_TOKEN` to an app-scoped deploy grant for
`nfl-confidence-web`. The deploy step passes it to Fly as
`FLY_API_TOKEN`.
There is no fallback to the shared repository credential.

Changing the workflow on `main` does not update older branches. Until the old
`develop` workflow is replaced, avoid pushes and merges there. Do not rerun
legacy deployment jobs. Verify production and audit remaining clients
before retiring the shared credential.

---

# Monitoring

Liveness endpoint

/api/v1/health

Readiness endpoint

/api/v1/health/ready

The liveness endpoint only confirms that the FastAPI process is responding. The
readiness endpoint also verifies the database connection; configure Fly's HTTP health check
against `/api/v1/health/ready` so traffic is not routed to an instance that cannot
reach the database.

Application logs

Application logs currently use the container's standard output. Scheduled job
failures are logged with the job id and traceback; collect these logs in the
hosting platform before enabling automated production alerts.

Database backups

Daily

Retention

30 days

---

# Rollback

Previous Docker image retained.

Rollback requires:

- Previous image
- Previous migration state
- Verification health check

## Operational schedule

Jobs run when the hourly tick finds them due (Chicago time): the next-week import on
Tuesday from 9:00 AM, an expired-pick check every tick, score syncs hourly during the
Sunday (10:00-23:00) and Monday/Thursday (19:00-22:00) windows, an overnight sync from
2:00 AM, weekly reminders on Wednesday from 5:00 PM, and a commissioner report on
Tuesday from 8:00 AM. A fresh production database must be migrated and seeded with the
active league before the import can run;
use the backend schedule import CLI for the initial week.
