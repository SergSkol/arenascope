# ArenaScope

**ArenaScope** is an MVP dashboard for sports calendars and market attention intelligence. Calendar fixtures, aggregated event news coverage, and bookmaker odds movement is collected from open sources.

> **Note:** The pre-match hype score is an experimental index built from available public news and odds signals. Public sources do not expose private operator deposits, wagers, revenue, or individual user behavior; the score is not a forecast of registrations or deposits.

[Live demo](https://arenascope.onrender.com/)

![alt text](image.png)

**What tasks does the application address, and what are its data sources?**

- Sports calendar and event-related hype — Sources: ESPN (unofficial API), TheSportsDB, API-Football, BallDontLie. These provide match schedules, team rosters, injury reports, and results, enabling the creation of a "heat map" of anticipated traffic peaks and load levels by day and hour.
- Odds movement and market "surges" (betting volume shifts) — Sources: The Odds API (includes a free tier), SharpAPI (offers a free usage limit). These allow for the comparison of betting lines across 100+ bookmakers by region (EU, UK, US, AU); a sharp drop in odds—known as a "steam move"—indicates where a large volume of player capital is being directed.
- Regional interest and search demand — Sources: Google Trends (via pytrends / SerpApi), MediaWiki (Wikipedia Pageviews API). A sudden spike in page views for teams or players in a specific country, occurring 24–48 hours before a match, serves as a strong indicator of an impending surge in betting activity from that region.
- News landscape and key developments — Sources: GDELT DOC 2.0 API, Reddit API (sports and betting-related subreddits), and RSS feeds from sports media outlets. These track surges in coverage regarding scandals, player transfers, injuries to key athletes, or regulatory changes within specific countries.
- Macroeconomic and payment context — Sources: ExchangeRate API, Nager.Date (national holidays). These track weekends, extended holiday periods, and sharp fluctuations in local currencies—all of which influence the purchasing power of the audience in a given region. 

**Trends and "Player Behavior" You Can Actually Observe:**

- Regional Preferences and Demand Shifts:
By comparing the markets offered by regional bookmakers (via The Odds API) with search trends and Wikipedia traffic by country, you can identify which niche disciplines—such as esports, cricket, table tennis, or local leagues—are gaining traction in a specific geographic region.
- Pre-match Hype Score:
A composite metric derived from the volume of news coverage (via GDELT), growth in Wikipedia page views, and odds volatility. A high score indicates an expected surge in new registrations and deposits for that day.
- "Public" vs. "Sharp" Behavior:
When there is widespread hype surrounding a favorite in the news and on social media, yet the betting lines at "sharp" bookmakers (e.g., Pinnacle) move in the opposite direction, it signals a classic imbalance in public betting—a pattern useful for fine-tuning bonuses and promotional campaigns.
- Forecasting Future Activity Peaks:
Overlaying the sports calendar with national holidays and weekends for specific countries (using Nager.Date) provides a ready-made forecast for timing marketing campaigns.

## Run locally

Requirements: Node.js 26 or newer and npm.

```bash
npm install
npm start
```

Copy `.env.example` to `.env`, replace `username:password` in `MONGODB_URI` with a MongoDB Atlas database user's credentials, then run the app. The calendar worker reads `THESPORTSDB_LEAGUE_IDS` from this file. The default list tracks English Premier League (4328), Spanish La Liga (4335), German Bundesliga (4331), and NBA (4387). `PORT` is optional locally and is assigned by Render in production.

## Environment variables

Use the same variable names in the correct environment; do not commit real credentials:

| Variable | Local `.env` | GitHub Actions | Render web service |
| --- | --- | --- | --- |
| `MONGODB_URI` | Required by the app and workers | Required repository **secret** for all sync workflows | Required service environment variable for the API |
| `THE_ODDS_API_KEY` | Required to run the odds worker | Required repository **secret** for the odds workflow | Not needed; odds are read from MongoDB |
| `ODDS_LEAGUE_IDS` | Defaults to all currently mapped supported leagues | Repository **variable** or **secret** may override odds leagues | Not needed; odds are read from MongoDB |
| `THESPORTSDB_LEAGUE_IDS` | Optional; defaults to `4328,4335,4331,4387` | Repository **variable** or **secret** may override the workflow default | Not needed; Render does not run the calendar worker |
| `THESPORTSDB_API_KEY` | Optional; defaults to `123` | Optional repository **secret** | Not needed; Render does not run the calendar worker |
| `PORT` | Optional; defaults to `3000` | Not needed | Assigned by Render automatically |
| `MAILJET_API_KEY` / `MAILJET_SECRET_KEY` | Required for account verification emails | Not needed | Required for sign-up verification emails |
| `MAILJET_FROM_EMAIL` / `MAILJET_FROM_NAME` | Required by Mailjet account verification emails | Not needed | Required sender settings |
| `CONTACT_NOTIFICATION_EMAIL` | Required recipient for verified-user and feedback notifications | Not needed | Required recipient for verified-user and feedback notifications |
| `APP_URL` | Optional public app URL used in verification links | Not needed | Required public URL, for example `https://your-app.onrender.com` |

In GitHub, configure these under **Settings → Secrets and variables → Actions**. Use **Secrets** for `MONGODB_URI` and **Variables** for `THESPORTSDB_LEAGUE_IDS`. If that GitHub variable already exists, it overrides the workflow's default league list. The holiday workflow uses the same MongoDB secret and derives holiday GEOs from the countries in the stored fixtures, so it needs no separate country variable.

> **Note:** There are all leagues IDs from https://www.thesportsdb.com/sport/leagues: 4517,4334,4337,4338,4346,4351,4356,4621,4406,4429,5730,5713,5722,5724,5725,5726,5727,5728,5729,5723,4414,4551,4430,4416,4415,4446,4371,4373,4393,4407,4370,4489,4934,4931,4925,5346,4419,4553,4425,5329,4426,4762,4760,4493,4445,4495,4709,4492,5379,5430,4559,4530,5425,5426,5631,4528,4715,5312,4463,4461,4460,4408,5020,4546,4549,4831,4591,4830,4994,5282,5007

Create an API key at [The Odds API](https://the-odds-api.com/) and add it in GitHub as a repository **secret** named `THE_ODDS_API_KEY`; do not commit the key. For local worker runs, put it in `.env`.

> **Note:** Supported leagues by The Odds API: 4328,4335,4331,4334,4337,4338,4346,4356,4621,4406,4387

## Sports calendar

The calendar worker calls TheSportsDB's V1 `eventsnextleague.php` schedule endpoint once for each configured league ID and stores normalized, deduplicated fixtures in MongoDB's `calendar_events` collection. The default sample covers football in England, Spain, and Germany plus basketball in the United States. See [Known data-source limitations](#known-data-source-limitations) for the free endpoint's per-league event limit. [TheSportsDB schedule documentation](https://www.thesportsdb.com/docs/api)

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

## News coverage

The GDELT worker searches the two teams in an upcoming fixture against news outlets located in that fixture's GEO, then stores a compact 24-hour article-count snapshot in MongoDB's `news_signals` collection. To reduce upstream throttling, each run samples one due fixture and the six-hour workflow rotates through the queue; with the default four leagues, each fixture is normally refreshed once a day. It keeps daily snapshots for 90 days and calculates a previous-day delta; a volume z-score is available after seven historical daily snapshots. The worker stores no article text.

`GET /api/news-signals` returns recent aggregates and accepts optional `country`, `sport`, `from`, `to`, and `limit` filters. The event table shows the latest article count and day-over-day change per fixture. GDELT's `sourcecountry` means the GEO of the publishing outlet, not the location of the article's readers, so this is a media-attention signal rather than a direct measure of local audience behavior. [GDELT DOC 2.0 API](https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/)

The `Sync GDELT news signals` GitHub Actions workflow runs every six hours after the sports-calendar sync and can also be started manually. It uses the existing `MONGODB_URI` repository secret; no GDELT API key is required.

## Odds movement

The odds worker fetches head-to-head (`h2h`) decimal odds for supported leagues and regional markets (UK for the Premier League, EU for La Liga and Bundesliga, US for NBA). It matches provider events to the sports calendar, then stores compact per-bookmaker and per-outcome snapshots in MongoDB's `odds_snapshots` collection. The dashboard reports the median change for the outcome with the largest movement across available bookmakers. A positive change means longer decimal odds; a negative change means shorter odds.

Run the worker locally after adding `THE_ODDS_API_KEY` and `MONGODB_URI` to `.env`:

```bash
python workers/sync_odds.py
```

The `Sync odds movement` GitHub Actions workflow runs twice daily (at 05:45 and 17:45 UTC) and can also be started manually. The first snapshot is a baseline; a movement is available after the next snapshot. The workflow currently requests one market for each of four configured league/region combinations, approximately 240 request credits per 30-day month at this schedule. The provider currently lists 500 free credits per month; manual runs, extra regions/markets, or retries may increase usage. Check [current plans](https://the-odds-api.com/) and [API v4 documentation](https://the-odds-api.com/liveapi/guides/v4/) before changing the frequency. The app builds movement from snapshots collected by this project; provider historical odds are not used.

`GET /api/odds-movements` returns recent per-fixture movement summaries and accepts optional `country`, `sport`, and `limit` filters.

## Additional context sources

`workers/sync_context.py` optionally collects RSS mention counts, Reddit search volume, Google Trends interest (pytrends or SerpApi), API-Football injury records, BallDontLie's NBA injury report, and SharpAPI odds rows into `context_signals`. Install the expanded worker requirements and run `python workers/sync_context.py`. The six-hour GitHub Actions workflow runs it automatically. Set provider keys as repository secrets or local environment variables; a missing key skips that provider. `GET /api/context-signals` exposes the compact records and accepts `country`, `source`, `signalType`, and `limit` filters.

ESPN's public, undocumented Site API is also queried for mapped leagues: the worker matches scheduled fixture teams to ESPN teams, then stores compact roster snapshots and each team's latest five completed results against that fixture in `context_signals` (`team_roster` and `recent_results`). Coverage is limited to the ESPN league mappings in the worker; ambiguous team-name matches are skipped. ESPN can change or restrict these endpoints without notice.

This is an ingestion/API foundation for demand heatmaps; it does not yet add a heatmap to the dashboard. Current fixtures do not carry API-Football fixture IDs, so its injury collection requires an `apiFootballFixtureId` mapping before it can return per-match data. BallDontLie injury access may require a paid tier. SharpAPI rows are stored by event and regional field when the provider supplies one; SharpAPI's general odds response does not itself guarantee a bookmaker region. Provider quotas and field availability vary by account.

## Pre-match hype index

`GET /api/hype-index` calculates a per-fixture 0–100 experimental score for upcoming events using available GDELT, Wikipedia, and bookmaker data. News and Wikipedia use `50 + 15 × volume z-score` when a seven-day baseline exists, or `50 + 0.25 × day-over-day percent change` while that baseline is unavailable. Odds uses `50 + 5 × the absolute median percentage move` for the strongest-moving head-to-head outcome, capped at 100. The score is the unweighted mean of available components. The UI shows coverage (`1/3` through `3/3`) and each component in the tooltip; with no usable components it displays `Waiting`.

News and Wikipedia z-scores need seven prior daily observations, and GDELT may be unavailable due to rate limiting. A partial score is directional and should not be read as a prediction of registrations, deposits, or operator revenue. Public-holiday timing is not included in this score.

## Campaign windows

`GET /api/campaign-windows` ranks upcoming GEO/date windows from calendar fixtures, country-wide public holidays, and the latest available news, Wikipedia, and odds signals. Each fixture contributes the day before, its match day, and the day after; adjacent dates in the same GEO are grouped into one window. The dashboard applies its shared GEO, sport, league, and time-window filters to this panel. The endpoint accepts `days` (1–90, default 30), optional ISO-2 `country`, `sport`, and `league`. Up to 50 windows are returned, ranked by score.

The 0–100 opportunity score combines the mean of available public-signal components (75%) with calendar context: up to 24 points for fixtures, 10 for one or more holidays, and 5 for a weekend. Without signal data the window uses a 45-point calendar-only starting value, so the UI separately reports signal coverage (`available/total`) and calendar availability. Reasons list the events, holidays, weekend timing, and signal families present. This is a prioritization aid from public data, not a forecast of operator registrations, deposits, revenue, or individual behavior. Holiday coverage follows the existing calendar overlay and excludes subdivision-specific holidays.

## Wikipedia audience interest

The `Sync Wikipedia audience interest` workflow resolves the two fixture teams to article titles, then stores their combined daily human pageviews in MongoDB's `audience_interest` collection. Article lookups are cached in `wikipedia_entity_cache`; daily snapshots are retained for 90 days. The worker runs daily at 07:15 UTC and can also be started manually. It uses no API key or new environment variable.

The worker selects an edition by fixture GEO (`en` for GB/US, `es` for ES, and `de` for DE). This is a **language-edition proxy**, not the physical GEO of readers: Wikimedia's per-article endpoint does not identify which country page visitors came from. GB and US therefore share the English-edition signal. The endpoint requires a descriptive User-Agent; the worker identifies the public project URL and throttles requests. Daily pageview data can be delayed by 24 hours or more, so the worker looks back and stores each available daily point in a 15-day window; the initial run can backfill that window. [Wikimedia Pageviews API](https://doc.wikimedia.org/generated-data-platform/aqs/analytics-api/documentation/), [Wikimedia API rate limits and client guidance](https://www.mediawiki.org/wiki/Wikimedia_APIs/Rate_limits)

`GET /api/hype-history` aggregates saved daily event scores into a timeline. It accepts `days` (1–90), `region`, and `sport`; the dashboard chart defaults to the last 30 days and supports 7/30/90-day ranges. Points with no usable source values are omitted, and each point reports fixture and full-signal coverage.

## User registration and sessions

The top-right **Profile** control shows a silhouette for a guest and the first letter of the user's name after sign-in. Guests can open sign-up or sign-in dialogs:

- Sign-up requires name, email, password, and password confirmation.
- Passwords are hashed with PBKDF2 and a per-user random salt before being stored in MongoDB.
- A 24-hour verification token is stored with the account and sent through Mailjet.
- The user must open the verification link before the account can sign in.
- After verification, `CONTACT_NOTIFICATION_EMAIL` receives a notification containing the user's name and email.
- Sign-in creates a 30-day HttpOnly session cookie stored by a hash in MongoDB.
- Authenticated users can edit their name, change their password, or sign out.

The account model is stored in the `users` collection and session records in `auth_sessions`. The API exposes `POST /api/auth/signup`, `POST /api/auth/signin`, `GET /api/auth/verify?token=...`, `GET /api/auth/me`, `POST /api/auth/signout`, `PUT /api/auth/profile`, and `PUT /api/auth/password`.

Configure `MAILJET_API_KEY`, `MAILJET_SECRET_KEY`, `MAILJET_FROM_EMAIL`, `MAILJET_FROM_NAME`, `CONTACT_NOTIFICATION_EMAIL`, and `APP_URL` before enabling account verification. Verification links use `APP_URL`; account and feedback features require a reachable MongoDB database.

## Feedback

The sidebar **Feedback** button opens a modal containing an email field and message text. Signed-in users have their verified account email inserted automatically and cannot change it in the form. Guests must enter a valid email address.

Feedback is sent through the Mailjet REST API to `CONTACT_NOTIFICATION_EMAIL`. The sender's email is included as `ReplyTo`, allowing the contact address to respond directly. The API validates email and message length and exposes `POST /api/feedback`.

## Known data-source limitations

| Source | Limitation |
| --- | --- |
| TheSportsDB free schedule endpoint | `eventsnextleague.php` returns only the next upcoming event per league. Adding league IDs expands the number of leagues covered, but does not provide each league's full schedule. [API documentation](https://www.thesportsdb.com/docs/api) |
| GDELT DOC 2.0 | Requests may be rate-limited; the worker samples one fixture per run, uses exponential backoff, and a sync can still fail if throttling continues. The current signal counts matching articles from the last 24 hours. `sourcecountry` identifies the publisher's GEO, not the readers' location. [GDELT documentation](https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/) |
| The Odds API free tier | Odds are current snapshots, not historical line data. The first run only establishes a baseline; movement appears after a later successful snapshot. Actual credit use varies with configured leagues and provider availability. [API v4 documentation](https://the-odds-api.com/liveapi/guides/v4/) |
| Wikimedia Pageviews | Pageviews are daily and can arrive 24 hours or more late. The API reports a Wikipedia language edition, not reader location; language is only a GEO proxy in this MVP. [Wikimedia Analytics API](https://doc.wikimedia.org/generated-data-platform/aqs/analytics-api/documentation/) |
| Nager.Date holiday overlay | GEOs are discovered from countries in the sports calendar. The API can return subdivision-specific holidays, but the dashboard currently overlays only country-wide holidays because fixtures are not mapped to states, counties, or provinces. |

These are public attention and calendar signals; they do not represent operator wagers, deposits, or audience-level behavior.

## Deploy to Render

1. Push this repository to GitHub or GitLab.
2. In Render, choose **New → Blueprint** and connect the repository.
3. Render reads `render.yaml`, installs dependencies, and starts the web service. Add the real `MONGODB_URI` in the Render environment settings; `.env` is local and is excluded from Git.

The service exposes `GET /api/health` for health checks, `GET /api/snapshot` for the dashboard snapshot, `GET /api/events` for calendar fixtures, `GET /api/news-signals` for GDELT aggregates, `GET /api/odds-movements` for odds snapshots, `GET /api/hype-index` for per-event scores, `GET /api/hype-history` for the historical chart, and the account and feedback endpoints described above. On first connection it seeds the `dashboard_snapshots` collection with the demo snapshot; later requests read that saved document. Set `MONGODB_URI` in Render's environment settings after deploying the Blueprint. Keep `THE_ODDS_API_KEY` in GitHub Actions only; the Render API reads stored snapshots from MongoDB and does not call The Odds API.

## MVP interactions

- Filter by region, sport, and time window.
- Search fixtures and filter them by sport and league.
- View GDELT news-coverage counts, Wikipedia pageview interest, and bookmaker odds movement for upcoming fixtures.
- Compare the available public-signal components behind the experimental pre-match hype score.
- Export the event radar to CSV after confirmation in the export dialog.
- Register, verify, and manage a user profile.
- Send feedback by email; signed-in users' email addresses are filled automatically.
- View regional attention and public data-source status.
- Explore a world map of country-level GEOs marked for ongoing and upcoming competitions.

The market attention, news, and regional interest indicators remain illustrative mock data. Odds movement and the experimental hype score use aggregated bookmaker prices and available news coverage; they do not represent operator deposits, wagers, revenue, or individual behavior.

## Project layout

- `backend/` — Node.js API server and Mongoose models.
- `public/` — dashboard HTML, CSS, JavaScript, and favicon.
- `workers/` — Python sports calendar, public holiday, GDELT news, odds, and Wikipedia pageview ingestion workers.

## Author <a name="authors"></a>

**Sergiy Shkolnik**

- GitHub: [@SergSkol](https://github.com/SergSkol)
- LinkedIn: [LinkedIn](https://www.linkedin.com/in/sergskol/)
- Telegram: [Telegram](https://t.me/sergskol)

## Acknowledgments <a name="acknowledgements"></a>

I would like to thank:
- [OpenAI](www.openai.com) for Codex
- [Microsoft](www.microsoft.com) for VSCode and Copilot

## License <a name="license"></a>

This project is [MIT](./LICENSE) licensed.
