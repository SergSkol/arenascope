# ArenaScope

ArenaScope is an MVP dashboard for sports calendars and market attention intelligence. Calendar fixtures come from TheSportsDB; other demand and trend indicators remain illustrative sample data.

> **Demo:** The current dashboard uses illustrative sample data. Public signals do not expose private operator deposits, wagers, revenue, or individual user behavior. No displayed metric represents actual operator GGR or predicts an individual's actions.

## Run locally

Requirements: Node.js 20.19 or newer and npm.

```bash
npm install
npm start
```

Copy `.env.example` to `.env`, replace `username:password` in `MONGODB_URI` with a MongoDB Atlas database user's credentials, then run the app. The calendar worker reads `THESPORTSDB_LEAGUE_IDS` from this file. The default list tracks English Premier League (4328), Spanish La Liga (4335), German Bundesliga (4331), and NBA (4387). `PORT` is optional locally and is assigned by Render in production.

## Environment variables

Use the same variable names in the correct environment; do not commit real credentials:

| Variable | Local `.env` | GitHub Actions | Render web service |
| --- | --- | --- | --- |
| `MONGODB_URI` | Required by the app and workers | Required repository **secret** for both sync workflows | Required service environment variable for the API |
| `THESPORTSDB_LEAGUE_IDS` | Optional; defaults to `4328,4335,4331,4387` | Optional repository **variable** to override the workflow default | Not needed; Render does not run the calendar worker |
| `PORT` | Optional; defaults to `3000` | Not needed | Assigned by Render automatically |

In GitHub, configure these under **Settings → Secrets and variables → Actions**. Use **Secrets** for `MONGODB_URI` and **Variables** for `THESPORTSDB_LEAGUE_IDS`. If that GitHub variable already exists, it overrides the workflow's default league list. The holiday workflow uses the same MongoDB secret and derives holiday GEOs from the countries in the stored fixtures, so it needs no separate country variable.

## Sports calendar

The calendar worker calls TheSportsDB's V1 `eventsnextleague.php` schedule endpoint once for each configured league ID and stores normalized, deduplicated fixtures in MongoDB's `calendar_events` collection. The default sample covers football in England, Spain, and Germany plus basketball in the United States. The free endpoint returns only one upcoming event per league; use a larger list to widen league and GEO coverage, keeping that per-league limit in mind. [TheSportsDB schedule documentation](https://www.thesportsdb.com/docs/api)

Run the sync locally with Python 3.12+:

```bash
python -m pip install -r workers/requirements.txt
python workers/sync_calendar.py
```

The worker loads the local `.env`, retries transient API errors, uses short request timeouts, and upserts by source event ID. The backend exposes `GET /api/events` with optional `sport`, ISO country code, `from`, `to`, and `limit` filters (maximum 100 results and a 90-day range).

To run it every six hours, add a GitHub Actions repository secret named `MONGODB_URI`. The `Sync sports calendar` workflow can also be started manually. Optionally set the repository variable `THESPORTSDB_LEAGUE_IDS` to a comma-separated list of league IDs; if it is set already, update it to the desired list because it takes precedence over the workflow default.

## Public holidays and weekends

The calendar API adds a `calendarMarkers` object to each fixture, with a weekend flag and any matching public holidays for its country and local date. Public holidays are fetched from the open [Nager.Date API](https://date.nager.at/Api) for the current and next year and stored in MongoDB's `public_holidays` collection. The worker discovers GEOs from the country codes of events in `calendar_events`, so holiday coverage follows the leagues configured for the sports calendar. It retries transient failures and upserts records so repeated runs do not create duplicates.

Run the holiday sync locally after the sports calendar has at least one fixture:

```bash
python workers/sync_holidays.py
```

The `Sync public holidays` GitHub Actions workflow runs weekly and can also be started manually. It uses the same `MONGODB_URI` repository secret as the sports calendar workflow. A fixture's weekend marker is computed from its local event date, so it remains available even if a holiday sync has not run yet.

## Deploy to Render

1. Push this repository to GitHub or GitLab.
2. In Render, choose **New → Blueprint** and connect the repository.
3. Render reads `render.yaml`, installs dependencies, and starts the web service. Add the real `MONGODB_URI` in the Render environment settings; `.env` is local and is excluded from Git.

The service exposes `GET /api/health` for health checks, `GET /api/snapshot` for the dashboard snapshot, and `GET /api/events` for calendar fixtures. On first connection it seeds the `dashboard_snapshots` collection with the demo snapshot; later requests read that saved document. Set `MONGODB_URI` in Render's environment settings after deploying the Blueprint.

## MVP interactions

- Filter by region, sport, and time window.
- Search fixtures and filter them by sport and league.
- Export the event radar to CSV.
- View regional attention and public data-source status.
- Explore a world map with countries marked for ongoing and upcoming competitions.

The market attention, news, odds, and regional interest indicators are illustrative mock data. They do not represent operator deposits, wagers, revenue, or individual behavior.

## Project layout

- `backend/` — Node.js API server and Mongoose models.
- `public/` — dashboard HTML, CSS, JavaScript, and favicon.
- `workers/` — Python schedule ingestion worker.
