# ArenaScope

ArenaScope is an MVP dashboard for sports market attention and trend intelligence. It presents aggregated public signals as directional attention and volatility indices.

> **Demo:** The current dashboard uses illustrative sample data. Public signals do not expose private operator deposits, wagers, revenue, or individual user behavior. No displayed metric represents actual operator GGR or predicts an individual's actions.

## Run locally

Requirements: Node.js 20.19 or newer and npm.

```bash
npm install
npm start
```

Copy `.env.example` to `.env`, replace `username:password` in `MONGODB_URI` with a MongoDB Atlas database user's credentials, then run the app. If the URI is missing or still has the example placeholders, the app continues in demo mode and serves its illustrative data. `PORT` is optional locally and is assigned by Render in production.

## Deploy to Render

1. Push this repository to GitHub or GitLab.
2. In Render, choose **New → Blueprint** and connect the repository.
3. Render reads `render.yaml`, installs dependencies, and starts the web service. Add the real `MONGODB_URI` in the Render environment settings; `.env` is local and is excluded from Git.

The service exposes `GET /api/health` for health checks and `GET /api/snapshot` for the dashboard snapshot. On first connection it seeds the `dashboard_snapshots` collection with the demo snapshot; later requests read that saved document. Set `MONGODB_URI` in Render's environment settings after deploying the Blueprint.

## MVP interactions

- Filter by region, sport, and time window.
- Search events and switch between all, live, and upcoming views.
- Export the event radar to CSV.
- View regional attention and public data-source status.
- Explore a world map with countries marked for ongoing and upcoming competitions.

All charts and metrics are illustrative mock data; upstream sports, news, odds, and audience APIs are not connected yet.

## Project layout

- `backend/` — Node.js HTTP server and Mongoose models.
- `public/` — dashboard HTML, CSS, JavaScript, and favicon.
