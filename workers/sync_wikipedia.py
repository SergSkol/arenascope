"""Collect daily Wikipedia pageview aggregates for upcoming sports fixtures."""

from __future__ import annotations

import json
import math
import os
import re
import sys
import time
import unicodedata
from datetime import date, datetime, timedelta, timezone
from difflib import SequenceMatcher
from email.utils import parsedate_to_datetime
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urlsplit, unquote
from urllib.request import Request, urlopen

from pymongo import MongoClient, UpdateOne


API_ROOT = "https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article"
HTTP_TIMEOUT = 25
MAX_ATTEMPTS = 3
LOOKAHEAD_DAYS = 30
RETENTION_DAYS = 90
LANGUAGES = {"GB": "en", "US": "en", "ES": "es", "DE": "de"}
USER_AGENT = "ArenaScope/0.1 (https://github.com/SergSkol/arenascope) Python-urllib"
REQUEST_INTERVAL_SECONDS = 0.4
LAST_REQUEST_AT = 0.0


def log(level: str, message: str, **fields: object) -> None:
    print(json.dumps({"level": level, "message": message, **fields}, ensure_ascii=False), flush=True)


def load_local_env() -> None:
    env_file = os.path.join(os.path.dirname(os.path.dirname(__file__)), ".env")
    try:
        with open(env_file, encoding="utf-8") as source:
            for line in source:
                stripped = line.strip()
                if not stripped or stripped.startswith("#") or "=" not in stripped:
                    continue
                name, value = stripped.split("=", 1)
                name = name.removeprefix("export ").strip()
                os.environ.setdefault(name, value.strip().strip("\"'"))
    except FileNotFoundError:
        pass


def normalize_name(value: str) -> str:
    decomposed = unicodedata.normalize("NFKD", value)
    ascii_name = decomposed.encode("ascii", "ignore").decode("ascii").casefold()
    return re.sub(r"[^a-z0-9]+", "", ascii_name)


def date_stamp(value: date) -> str:
    return value.strftime("%Y%m%d") + "00"


def request_json(url: str) -> dict:
    global LAST_REQUEST_AT
    for attempt in range(1, MAX_ATTEMPTS + 1):
        wait_for = REQUEST_INTERVAL_SECONDS - (time.monotonic() - LAST_REQUEST_AT)
        if wait_for > 0:
            time.sleep(wait_for)
        LAST_REQUEST_AT = time.monotonic()
        request = Request(url, headers={"Accept": "application/json", "User-Agent": USER_AGENT})
        try:
            with urlopen(request, timeout=HTTP_TIMEOUT) as response:
                payload = json.loads(response.read())
            if not isinstance(payload, dict):
                raise ValueError("Wikimedia returned an unexpected response")
            return payload
        except HTTPError as error:
            if error.code == 404:
                return {"_not_found": True}
            if error.code not in (429, 500, 502, 503, 504) or attempt == MAX_ATTEMPTS:
                raise
            retry_after = error.headers.get("Retry-After") if error.headers else None
            delay = 2 ** attempt
            if retry_after:
                try:
                    delay = max(0, min(120, int(retry_after)))
                except ValueError:
                    try:
                        retry_at = parsedate_to_datetime(retry_after)
                        if retry_at.tzinfo is None:
                            retry_at = retry_at.replace(tzinfo=timezone.utc)
                        delay = max(0, min(120, int((retry_at - datetime.now(timezone.utc)).total_seconds())))
                    except (TypeError, ValueError):
                        pass
            log("warn", "Wikimedia request throttled; retrying", status=error.code, attempt=attempt, delay_seconds=delay)
            time.sleep(delay)
        except (URLError, TimeoutError, json.JSONDecodeError):
            if attempt == MAX_ATTEMPTS:
                raise
            time.sleep(2 ** attempt)
    return {}


def article_similarity(team: str, title: str) -> float:
    team_key = normalize_name(team)
    title_key = normalize_name(title)
    if not team_key or not title_key:
        return 0.0
    score = SequenceMatcher(None, team_key, title_key).ratio()
    if team_key in title_key or title_key in team_key:
        score = max(score, min(len(team_key), len(title_key)) / max(len(team_key), len(title_key)))
    return score


def resolve_article(team: str, language: str, sport: str, cache) -> str | None:
    normalized = normalize_name(team)
    if not normalized:
        return None
    cache_key = {"language": language, "normalizedName": normalized}
    cached = cache.find_one(cache_key, {"title": 1, "resolved": 1, "updatedAt": 1, "_id": 0})
    if cached:
        updated_at = cached.get("updatedAt")
        if updated_at and updated_at.tzinfo is None:
            updated_at = updated_at.replace(tzinfo=timezone.utc)
        if cached.get("resolved") or (updated_at and (datetime.now(timezone.utc) - updated_at).days < 7):
            return cached.get("title") if cached.get("resolved") else None

    sport_hint = {"football": "football club", "basketball": "basketball team"}.get(sport.casefold(), f"{sport} team")
    query = urlencode({
        "action": "query", "list": "search", "srsearch": f'"{team}" {sport_hint}',
        "srnamespace": 0, "srlimit": 10, "format": "json", "utf8": 1,
    })
    payload = request_json(f"https://{language}.wikipedia.org/w/api.php?{query}")
    candidates = payload.get("query", {}).get("search", [])
    ranked = sorted(
        ((article_similarity(team, item.get("title", "")), item.get("title")) for item in candidates),
        key=lambda result: result[0], reverse=True,
    )
    title = ranked[0][1] if ranked and ranked[0][0] >= 0.48 else None
    cache.update_one(cache_key, {"$set": {**cache_key, "title": title, "resolved": bool(title), "updatedAt": datetime.now(timezone.utc)}}, upsert=True)
    return title


def fetch_pageviews(language: str, title: str, start: date, end: date) -> dict[str, int] | None:
    project = f"{language}.wikipedia.org"
    encoded_title = quote(title.replace(" ", "_"), safe="")
    url = f"{API_ROOT}/{project}/all-access/user/{encoded_title}/daily/{date_stamp(start)}/{date_stamp(end)}"
    payload = request_json(url)
    if payload.get("_not_found"):
        return None
    items = payload.get("items", [])
    views = {}
    for item in items:
        timestamp = str(item.get("timestamp", ""))
        try:
            views[timestamp[:8]] = max(0, int(item.get("views", 0)))
        except (TypeError, ValueError):
            continue
    return views or None


def compute_baseline(daily_views: dict[date, int], signal_date: date) -> dict:
    previous_dates = sorted((day for day in daily_views if day < signal_date), reverse=True)[:7]
    previous_values = [daily_views[day] for day in previous_dates]
    previous_views = daily_views.get(previous_dates[0]) if previous_dates else None
    signal_views = daily_views[signal_date]
    delta = signal_views - previous_views if previous_views is not None else None
    change_percent = delta / previous_views * 100 if previous_views else None
    baseline_mean = sum(previous_values) / len(previous_values) if previous_values else None
    z_score = None
    if len(previous_values) >= 7 and baseline_mean is not None:
        variance = sum((value - baseline_mean) ** 2 for value in previous_values) / len(previous_values)
        standard_deviation = math.sqrt(variance)
        if standard_deviation > 0:
            z_score = (signal_views - baseline_mean) / standard_deviation
        elif signal_views > baseline_mean:
            z_score = 3.0
        else:
            z_score = 0.0
    return {
        "previousPageviews": previous_views,
        "pageviewDelta": delta,
        "changePercent": change_percent,
        "baselineMean": baseline_mean,
        "baselineDays": len(previous_values),
        "volumeZScore": z_score,
    }


def build_event_records(event: dict, cache, now: datetime) -> list[dict]:
    country_code = (event.get("countryCode") or "").upper()
    language = LANGUAGES.get(country_code, "en")
    sport = event.get("sport") or "sports"
    home_team = event.get("homeTeam") or ""
    away_team = event.get("awayTeam") or ""
    if not home_team or not away_team:
        return []

    home_title = resolve_article(home_team, language, sport, cache)
    away_title = resolve_article(away_team, language, sport, cache)
    if not home_title or not away_title:
        log("warn", "Could not map fixture teams to Wikipedia articles", event_id=event.get("sourceEventId"), home_found=bool(home_title), away_found=bool(away_title))
        return []

    # Pageview daily data can arrive more than 24 hours late; query a 15-day range
    # ending two days ago and use the latest date available for both articles.
    end_date = now.date() - timedelta(days=2)
    start_date = end_date - timedelta(days=14)
    home_views = fetch_pageviews(language, home_title, start_date, end_date)
    away_views = fetch_pageviews(language, away_title, start_date, end_date)
    if not home_views or not away_views:
        log("info", "Pageview history not available for both teams", event_id=event.get("sourceEventId"))
        return []

    shared_dates = set(home_views) & set(away_views)
    if not shared_dates:
        log("info", "No shared complete pageview days for fixture", event_id=event.get("sourceEventId"))
        return []
    daily_views = {
        datetime.strptime(day, "%Y%m%d").date(): home_views[day] + away_views[day]
        for day in shared_dates
    }
    records = []
    for signal_date in sorted(daily_views):
        metrics = compute_baseline(daily_views, signal_date)
        signal_at = datetime.combine(signal_date, datetime.min.time(), tzinfo=timezone.utc)
        records.append({
            "source": "wikipedia",
            "eventSourceId": str(event.get("sourceEventId")),
            "eventName": event.get("eventName") or f"{home_team} vs. {away_team}",
            "sport": sport,
            "league": event.get("league") or "Unknown",
            "countryCode": country_code,
            "language": language,
            "homeTeam": home_team,
            "awayTeam": away_team,
            "homePageTitle": home_title,
            "awayPageTitle": away_title,
            "eventStartAt": event.get("startAt"),
            "signalDate": signal_at,
            "windowStart": signal_at - timedelta(days=7),
            "windowEnd": signal_at,
            "pageviews": daily_views[signal_date],
            **metrics,
            "fetchedAt": datetime.now(timezone.utc),
        })
    return records


def main() -> int:
    load_local_env()
    mongo_uri = os.getenv("MONGODB_URI")
    if not mongo_uri:
        log("error", "MONGODB_URI is required")
        return 2

    now = datetime.now(timezone.utc)
    league_ids = [value.strip() for value in os.getenv("THESPORTSDB_LEAGUE_IDS", "4328,4335,4331,4387").split(",") if value.strip()]
    event_filter = {"startAt": {"$gte": now, "$lte": now + timedelta(days=LOOKAHEAD_DAYS)}, "leagueId": {"$in": league_ids}}
    failed_events: list[str] = []
    operations: list[UpdateOne] = []
    try:
        with MongoClient(mongo_uri, serverSelectionTimeoutMS=10_000, connectTimeoutMS=10_000, appname="arenascope-wikipedia") as client:
            client.admin.command("ping")
            database_name = unquote(urlsplit(mongo_uri).path.lstrip("/")) or "arenascope"
            database = client[database_name]
            events = list(database["calendar_events"].find(event_filter).sort("startAt", 1).limit(200))
            signals = database["audience_interest"]
            cache = database["wikipedia_entity_cache"]
            signals.create_index([("source", 1), ("eventSourceId", 1), ("signalDate", 1)], unique=True)
            signals.create_index([("countryCode", 1), ("signalDate", -1)])
            signals.create_index([("source", 1), ("signalDate", -1)])
            cache.create_index([("language", 1), ("normalizedName", 1)], unique=True)

            for event in events:
                event_id = str(event.get("sourceEventId") or "")
                try:
                    records = build_event_records(event, cache, now)
                    if not records:
                        continue
                    operations.extend(UpdateOne(
                        {"source": "wikipedia", "eventSourceId": event_id, "signalDate": record["signalDate"]},
                        {"$set": record},
                        upsert=True,
                    ) for record in records)
                    latest = records[-1]
                    log("info", "Aggregated team pageviews", event_id=event_id, country_code=latest["countryCode"], language=latest["language"], pageviews=latest["pageviews"], baseline_days=latest["baselineDays"], historical_days=len(records))
                except Exception as error:
                    failed_events.append(event_id)
                    log("error", "Wikipedia pageview collection failed", event_id=event_id, error=type(error).__name__, detail=str(error)[:180])

            if operations:
                result = signals.bulk_write(operations, ordered=False)
                log("info", "Audience interest snapshots upserted", matched=result.matched_count, modified=result.modified_count, upserted=result.upserted_count)
            else:
                log("info", "No complete Wikipedia audience-interest snapshots to store", fixtures=len(events))

            cutoff = datetime.combine(now.date() - timedelta(days=RETENTION_DAYS), datetime.min.time(), tzinfo=timezone.utc)
            deleted = signals.delete_many({"signalDate": {"$lt": cutoff}}).deleted_count
            if deleted:
                log("info", "Expired audience-interest snapshots pruned", deleted=deleted)
    except Exception as error:
        log("error", "MongoDB audience-interest write failed", error=type(error).__name__)
        return 1

    if failed_events:
        log("warn", "Wikipedia sync completed with partial failures", failed_events=failed_events)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
