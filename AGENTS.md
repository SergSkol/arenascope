# AGENTS.md

## Project Overview
This repository contains an MVP web application for **Sports iGaming Market & Trend Intelligence**. It aggregates indirect demand and market-context signals from free/open public APIs (sports schedules/results, betting odds movement, news volume/sentiment such as GDELT, regional audience interest such as Wikipedia pageviews, currency rates, and public holidays) and computes normalized hype/demand indices by country (GEO), sport/league, and time window.

> **Important Scope & Disclaimer:** Public APIs do **not** expose private operator deposits, wagers, or individual user behavior. All UI metrics and model outputs must be framed as **market attention, interest, and volatility/demand proxy indices**, not exact operator GGR or individual user predictions.

---

## Tech Stack & Runtime Environment
- **Node.js:** v26 (JavaScript — keep code idiomatic, clean, and compatible with modern Node.js 26 features).
- **Frontend:** Next.js + React (JavaScript) for interactive dashboards, GEO/sport/time-window filters, trend charts, and event hype heatmaps.
- **Backend / API Layer:** Express.js (JavaScript) exposing REST endpoints for pre-aggregated trend snapshots, time-series indices, entity lookups, and health checks.
- **Database & ODM:** MongoDB (e.g., MongoDB Atlas M0 free tier, ~512 MB storage limit including indexes) with **Mongoose**.
- **Data Ingestion & Analytics Workers:** **Python** scripts/workers fetching external APIs, normalizing entity names, computing rolling baselines / z-scores / anomaly flags, and persisting compact aggregates into MongoDB.
- **Deployment & Hosting:** **Render** (web services / cron jobs / background workers as appropriate for free/low-cost tiers).

---

## Repository & Architecture Guidelines
Structure or organize the project cleanly with clear boundaries between the Next.js frontend, Express API, Mongoose models, and Python ingestion pipelines:

- `frontend/` (or `apps/web/`): Next.js + React application.
  - Consume Express API endpoints rather than hitting external third-party APIs directly from the browser.
  - Provide clear controls for region/country, sport/league, date/horizon window, and metric type.
- `backend/` (or `apps/api/`): Express.js REST API + Mongoose schemas.
  - Validate query parameters (`country`, `sport`, `from`, `to`, `limit`) and handle invalid inputs gracefully (`400`/`404`).
  - Keep database queries indexed and lightweight to respect MongoDB free-tier memory/throughput limits.
- `workers/` (or `ingestion/`): Python data collection and scoring scripts.
  - Implement rate-limit handling, retries with backoff, timeouts, and caching/deduplication so free-tier external API quotas are not exhausted.
  - Aggregate raw API payloads into compact time-bucket documents (`hour` or `day` granularity) with computed z-scores/indices rather than storing massive raw dumps.
  - Enforce retention/pruning or rolling windows so MongoDB stays comfortably within its 512 MB free-tier quota.
- `render.yaml` (if used): Document services, environment variables, build/start commands, and scheduled jobs cleanly.

---

## Coding Standards & Best Practices
1. **Language Consistency:** Write application code in **JavaScript** (Node.js 26, Express, Next.js/React) and data/ingestion/analytics scripts in **Python**. Keep all documentation and comments clear and consistent.
2. **Configuration & Secrets:** Never hardcode API keys, connection strings, or secrets. Read all configuration from environment variables (`process.env` in JS, `os.environ` in Python) and document every required variable in `.env.example`.
3. **Resilience & Observability:**
   - Every external API call and database operation must have explicit error handling, timeouts, and structured logging.
   - Never crash the Express server or web UI when an upstream sports/news/odds API is rate-limited or temporarily down; serve cached/latest DB snapshots and report partial/stale status clearly.
4. **Data Integrity & Entity Normalization:**
   - Normalize country codes (ISO-2/ISO-3), sport/league names, and team/event identifiers so data from different sources can be aligned reliably.
   - Avoid lookahead bias in any trend or forecast score: compute rolling averages and z-scores strictly using historical data up to the observation timestamp.
5. **Free-Tier Efficiency:**
   - Minimize index bloat in Mongoose schemas (only index fields actually queried/sorted).
   - Paginate list endpoints and cap maximum query ranges so responses stay fast and payload sizes small.

---

## Working Rules for the AI Agent
- **Before Editing:** Inspect existing files, package manifests, environment templates, and schemas first. Do not invent file paths or assume dependencies exist without checking.
- **Incremental Changes:** Make focused, modular changes that match existing conventions in the repo. Avoid unrelated refactors across untouched modules.
- **Verification:** After making changes, verify syntax, lint/build steps, and test key endpoints or scripts where possible. Explicitly state what was run and verified vs. what could not be run in the current environment.
- **Ambiguity & Trade-offs:** When multiple valid approaches exist (e.g., monorepo vs. separate services on Render, cron job vs. background worker), pick a clean, pragmatic MVP default, implement it coherently, and briefly note trade-offs or follow-ups.
