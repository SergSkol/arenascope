"""Aggregate GDELT news coverage for upcoming fixtures by source-country GEO."""

from __future__ import annotations

import json
import math
import os
import re
import sys
import time
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, unquote, urlsplit
from urllib.request import Request, urlopen

from pymongo import MongoClient, UpdateOne


API_URL = "https://api.gdeltproject.org/api/v2/doc/doc"
HTTP_TIMEOUT = 30
MAX_ATTEMPTS = 3
MIN_REQUEST_INTERVAL = 45
LOOKAHEAD_DAYS = 30
RETENTION_DAYS = 90
GDELT_SOURCE_COUNTRY_CODES = {
    "GB": "UK", "US": "US", "DE": "GM", "ES": "SP", "CA": "CA",
    "FR": "FR", "IT": "IT", "BR": "BR", "AU": "AS", "IN": "IN",
    "JP": "JA", "NL": "NL", "PT": "PO", "TR": "TU", "MX": "MX",
}
last_request_started = 0.0


class GDELTThrottled(Exception):
    pass


class GDELTUnavailable(Exception):
    pass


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


def wait_for_request_slot() -> None:
    global last_request_started
    wait_seconds = MIN_REQUEST_INTERVAL - (time.monotonic() - last_request_started)
    if last_request_started and wait_seconds > 0:
        time.sleep(wait_seconds)
    last_request_started = time.monotonic()


def retry_delay(error: HTTPError, attempt: int) -> float:
    retry_after = error.headers.get("Retry-After")
    retry_after_seconds = 0.0
    if retry_after:
        try:
            retry_after_seconds = max(0.0, float(retry_after))
        except ValueError:
            try:
                retry_at = parsedate_to_datetime(retry_after)
                if retry_at.tzinfo is None:
                    retry_at = retry_at.replace(tzinfo=timezone.utc)
                retry_after_seconds = max(0.0, (retry_at - datetime.now(timezone.utc)).total_seconds())
            except (TypeError, ValueError):
                pass
    backoff = min(180.0, 30.0 * (2 ** (attempt - 1)))
    return max(retry_after_seconds, backoff)


def build_query(event: dict) -> tuple[str, str] | None:
    source_country = GDELT_SOURCE_COUNTRY_CODES.get((event.get("countryCode") or "").upper())
    if not source_country:
        return None

    terms = []
    for team in (event.get("homeTeam"), event.get("awayTeam")):
        if not isinstance(team, str):
            continue
        clean_team = re.sub(r"[\r\n\"]+", " ", team).strip()
        clean_team = re.sub(r"\s+", " ", clean_team)
        if len(clean_team) >= 3 and clean_team.casefold() not in {term.casefold() for term in terms}:
            terms.append(clean_team[:100])
    if not terms:
        clean_event = re.sub(r"[\r\n\"]+", " ", event.get("eventName") or "").strip()
        if len(clean_event) >= 3:
            terms.append(clean_event[:120])
    if not terms:
        return None

    entity_query = " OR ".join(f'"{term}"' for term in terms)
    return f"({entity_query}) sourcecountry:{source_country}", source_country


def fetch_article_count(query: str) -> int:
    params = urlencode({
        "query": query,
        "mode": "TimelineVolRaw",
        "timespan": "1d",
        "format": "json",
    })
    url = f"{API_URL}?{params}"
    for attempt in range(1, MAX_ATTEMPTS + 1):
        wait_for_request_slot()
        request = Request(url, headers={
            "Accept": "application/json",
            "User-Agent": "ArenaScope/0.1 (public news aggregation)",
        })
        try:
            with urlopen(request, timeout=HTTP_TIMEOUT) as response:
                payload = json.loads(response.read())
            if not isinstance(payload, dict):
                raise ValueError("GDELT returned an unexpected JSON payload")
            timeline = payload.get("timeline")
            if not isinstance(timeline, list):
                raise ValueError("GDELT returned no timeline data")
            return sum(
                max(0, int(round(float(point.get("value", 0)))))
                for series in timeline
                for point in (series.get("data") or [])
                if isinstance(point, dict)
            )
        except HTTPError as error:
            if error.code not in (429, 500, 502, 503, 504):
                raise
            if attempt == MAX_ATTEMPTS:
                if error.code == 429:
                    raise GDELTThrottled("GDELT rate limit persisted after retries") from error
                raise GDELTUnavailable(f"GDELT returned HTTP {error.code} after retries") from error
            delay = retry_delay(error, attempt)
            log("warn", "GDELT request throttled; retrying", status=error.code, attempt=attempt, delay_seconds=round(delay))
            time.sleep(delay)
        except json.JSONDecodeError as error:
            if attempt == MAX_ATTEMPTS:
                raise GDELTUnavailable("GDELT returned a non-JSON response") from error
            log("warn", "GDELT returned invalid JSON; retrying", attempt=attempt)
            time.sleep(2 ** attempt)
        except (URLError, TimeoutError, ValueError) as error:
            if attempt == MAX_ATTEMPTS:
                raise GDELTUnavailable(str(error)) from error
            time.sleep(2 ** attempt)
    return 0


def compute_baseline(collection, event_source_id: str, signal_date: datetime, article_count: int) -> dict:
    previous = list(collection.find(
        {"source": "gdelt", "eventSourceId": event_source_id, "signalDate": {"$lt": signal_date}},
        {"articleCount": 1, "_id": 0},
    ).sort("signalDate", -1).limit(7))
    previous_count = previous[0]["articleCount"] if previous else None
    article_delta = article_count - previous_count if previous_count is not None else None
    change_percent = (article_delta / previous_count * 100) if previous_count else None
    baseline_values = [float(item["articleCount"]) for item in previous]
    baseline_mean = sum(baseline_values) / len(baseline_values) if baseline_values else None
    volume_z_score = None
    if len(baseline_values) >= 7 and baseline_mean is not None:
        variance = sum((value - baseline_mean) ** 2 for value in baseline_values) / len(baseline_values)
        standard_deviation = math.sqrt(variance)
        if standard_deviation > 0:
            volume_z_score = (article_count - baseline_mean) / standard_deviation
    return {
        "previousArticleCount": previous_count,
        "articleDelta": article_delta,
        "changePercent": change_percent,
        "baselineMean": baseline_mean,
        "baselineDays": len(baseline_values),
        "volumeZScore": volume_z_score,
    }


def main() -> int:
    load_local_env()
    mongo_uri = os.getenv("MONGODB_URI")
    if not mongo_uri:
        log("error", "MONGODB_URI is required")
        return 2

    now = datetime.now(timezone.utc)
    signal_date = now.replace(hour=0, minute=0, second=0, microsecond=0)
    event_filter = {
        "startAt": {"$gte": now, "$lte": now + timedelta(days=LOOKAHEAD_DAYS)},
    }
    failed_events: list[str] = []
    throttled_events: list[str] = []
    deferred_events: list[str] = []
    skipped_events = 0

    try:
        with MongoClient(mongo_uri, serverSelectionTimeoutMS=10_000, connectTimeoutMS=10_000, appname="arenascope-news") as client:
            client.admin.command("ping")
            database_name = unquote(urlsplit(mongo_uri).path.lstrip("/")) or "arenascope"
            database = client[database_name]
            events = database["calendar_events"]
            signals = database["news_signals"]
            signals.create_index([("source", 1), ("eventSourceId", 1), ("signalDate", 1)], unique=True)
            signals.create_index([("countryCode", 1), ("signalDate", -1)])
            signals.create_index([("source", 1), ("signalDate", -1)])
            fixtures = list(events.find(event_filter).sort("startAt", 1).limit(100))
            if not fixtures:
                log("info", "No upcoming fixtures with supported GEOs to analyze")
                return 0

            eligible_fixtures = []
            fixture_ids = []
            for event in fixtures:
                event_id = str(event.get("sourceEventId") or "")
                if event_id and build_query(event):
                    eligible_fixtures.append(event)
                    fixture_ids.append(event_id)
                else:
                    skipped_events += 1
            recent_snapshots = signals.find(
                {
                    "source": "gdelt",
                    "eventSourceId": {"$in": fixture_ids},
                    "signalDate": signal_date,
                    "fetchedAt": {"$gte": now - timedelta(hours=20)},
                },
                {"eventSourceId": 1, "_id": 0},
            )
            recently_sampled = {item["eventSourceId"] for item in recent_snapshots}
            eligible_fixtures = [
                event for event in eligible_fixtures
                if str(event["sourceEventId"]) not in recently_sampled
            ]
            if not eligible_fixtures:
                log("info", "All upcoming fixtures already have recent news snapshots", fixture_count=len(fixture_ids))
                return 0

            # Spread GEO queries across six-hour workflow runs instead of querying every fixture at once.
            fixtures = eligible_fixtures[:1]
            log("info", "Selected fixture for news sampling", event_id=str(fixtures[0]["sourceEventId"]), remaining_due=len(eligible_fixtures) - 1)

            fetched_at = datetime.now(timezone.utc)
            operations: list[UpdateOne] = []
            for event in fixtures:
                query = build_query(event)
                event_id = str(event.get("sourceEventId") or "")
                if not query or not event_id:
                    skipped_events += 1
                    continue
                query_text, source_country_code = query
                try:
                    article_count = fetch_article_count(query_text)
                    baseline = compute_baseline(signals, event_id, signal_date, article_count)
                    record = {
                        "source": "gdelt",
                        "eventSourceId": event_id,
                        "eventName": event.get("eventName") or "Fixture",
                        "sport": event.get("sport") or "Unknown",
                        "league": event.get("league") or "Unknown league",
                        "country": event.get("country"),
                        "countryCode": event["countryCode"].upper(),
                        "sourceCountryCode": source_country_code,
                        "homeTeam": event.get("homeTeam"),
                        "awayTeam": event.get("awayTeam"),
                        "eventStartAt": event["startAt"],
                        "signalDate": signal_date,
                        "windowStart": fetched_at - timedelta(hours=24),
                        "windowEnd": fetched_at,
                        "windowHours": 24,
                        "articleCount": article_count,
                        **baseline,
                        "fetchedAt": fetched_at,
                    }
                    operations.append(UpdateOne(
                        {"source": "gdelt", "eventSourceId": event_id, "signalDate": signal_date},
                        {"$set": record},
                        upsert=True,
                    ))
                    log("info", "Aggregated fixture news coverage", event_id=event_id, country_code=record["countryCode"], article_count=article_count, source_country=source_country_code)
                except Exception as error:
                    failed_events.append(event_id)
                    if isinstance(error, GDELTThrottled):
                        throttled_events.append(event_id)
                        log("warn", "GDELT remains throttled; deferring fixture", event_id=event_id)
                    elif isinstance(error, GDELTUnavailable):
                        deferred_events.append(event_id)
                        log("warn", "GDELT unavailable; deferring fixture", event_id=event_id, detail=str(error))
                    else:
                        log("error", "GDELT query failed", event_id=event_id, error=type(error).__name__, detail=str(error)[:180])
                    break

            if operations:
                result = signals.bulk_write(operations, ordered=False)
                log("info", "News signals upserted", matched=result.matched_count, modified=result.modified_count, upserted=result.upserted_count)
            cutoff = signal_date - timedelta(days=RETENTION_DAYS)
            prune_result = signals.delete_many({"signalDate": {"$lt": cutoff}})
            if prune_result.deleted_count:
                log("info", "Expired news signals pruned", deleted=prune_result.deleted_count)
    except Exception as error:
        log("error", "MongoDB news signal write failed", error=type(error).__name__)
        return 1

    if skipped_events:
        log("warn", "Some fixtures lacked a supported GEO or team names", skipped=skipped_events)
    upstream_deferred = throttled_events + deferred_events
    if upstream_deferred and not [event_id for event_id in failed_events if event_id not in upstream_deferred]:
        log("info", "GDELT sync deferred due to upstream availability", deferred_events=upstream_deferred)
        return 0
    if failed_events:
        log("warn", "News sync completed with partial failures", failed_events=failed_events)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
