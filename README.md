# ArenaScope

ArenaScope is an MVP dashboard for sports calendars and market attention intelligence. Calendar fixtures come from TheSportsDB; other demand and trend indicators remain illustrative sample data.

> **Demo:** The current dashboard uses illustrative sample data. Public signals do not expose private operator deposits, wagers, revenue, or individual user behavior. No displayed metric represents actual operator GGR or predicts an individual's actions.

## Run locally

Requirements: Node.js 20.19 or newer and npm.

```bash
npm install
npm start
```

Copy `.env.example` to `.env`, replace `username:password` in `MONGODB_URI` with a MongoDB Atlas database user's credentials, then run the app. The calendar worker reads `THESPORTSDB_LEAGUE_IDS` from this file; the default `4328` is the English Premier League. `PORT` is optional locally and is assigned by Render in production.

## Sports calendar

The calendar worker calls TheSportsDB's V1 `eventsnextleague.php` schedule endpoint and stores normalized, deduplicated fixtures in MongoDB's `calendar_events` collection. The free endpoint returns a limited number of upcoming events per league; the initial configuration tracks one league. [TheSportsDB schedule documentation](https://www.thesportsdb.com/documentation)

Run the sync locally with Python 3.12+:

```bash
python -m pip install -r workers/requirements.txt
python workers/sync_calendar.py
```

The worker loads the local `.env`, retries transient API errors, uses short request timeouts, and upserts by source event ID. The backend exposes `GET /api/events` with optional `sport`, ISO country code, `from`, `to`, and `limit` filters (maximum 100 results and a 90-day range).

To run it every six hours, add a GitHub Actions repository secret named `MONGODB_URI`. The `Sync sports calendar` workflow can also be started manually. Optionally set the repository variable `THESPORTSDB_LEAGUE_IDS` to a comma-separated list of league IDs.

## Public holidays and weekends

The calendar API adds a `calendarMarkers` object to each fixture, with a weekend flag and any matching public holidays for its country and local date. Public holidays are fetched from the open [Nager.Date API](https://date.nager.at/Api) for the current and next year, for ISO-2 countries already present in `calendar_events`, and stored in MongoDB's `public_holidays` collection. The worker retries transient failures and upserts records so repeated runs do not create duplicates.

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
