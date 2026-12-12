"""Collect decimal h2h odds snapshots for configured ArenaScope leagues."""

from __future__ import annotations

import json
import os
import re
import sys
import time
import unicodedata
from datetime import datetime, timedelta, timezone
from difflib import SequenceMatcher
from email.utils import parsedate_to_datetime
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, unquote, urlsplit
from urllib.request import Request, urlopen

from pymongo import MongoClient, UpdateOne


API_ROOT = "https://api.the-odds-api.com/v4/sports"
HTTP_TIMEOUT = 25
MAX_ATTEMPTS = 3
LOOKAHEAD_DAYS = 30
RETENTION_DAYS = 90
MARKET_KEY = "h2h"
LEAGUES = {
    "4328": {"sport_key": "soccer_epl", "region": "uk", "sport": "Football", "country_code": "GB"},
    "4335": {"sport_key": "soccer_spain_la_liga", "region": "eu", "sport": "Football", "country_code": "ES"},
    "4331": {"sport_key": "soccer_germany_bundesliga", "region": "eu", "sport": "Football", "country_code": "DE"},
    "4334": {"sport_key": "soccer_france_ligue_one", "region": "eu", "sport": "Football", "country_code": "FR"},
    "4337": {"sport_key": "soccer_netherlands_eredivisie", "region": "eu", "sport": "Football", "country_code": "NL"},
    "4338": {"sport_key": "soccer_belgium_first_div", "region": "eu", "sport": "Football", "country_code": "BE"},
    "4346": {"sport_key": "soccer_usa_mls", "region": "us", "sport": "Football", "country_code": "US"},
    "4356": {"sport_key": "soccer_australia_aleague", "region": "au", "sport": "Football", "country_code": "AU"},
    "4621": {"sport_key": "soccer_austria_bundesliga", "region": "eu", "sport": "Football", "country_code": "AT"},
    "4406": {"sport_key": "soccer_argentina_primera_division", "region": "eu", "sport": "Football", "country_code": "AR"},
    "4387": {"sport_key": "basketball_nba", "region": "us", "sport": "Basketball", "country_code": "US"},
}
TEAM_ALIASES = {
    "athleticbilbao": "athleticclub",
    "athleticclubdebilbao": "athleticclub",
    "hamburg": "hamburgersv",
}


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


def normalize_team(value: str) -> str:
    decomposed = unicodedata.normalize("NFKD", value)
    ascii_name = decomposed.encode("ascii", "ignore").decode("ascii").casefold()
    normalized = re.sub(r"[^a-z0-9]+", "", ascii_name)
    return TEAM_ALIASES.get(normalized, normalized)


def parse_datetime(value: str | datetime | None) -> datetime | None:
    if isinstance(value, datetime):
        return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return parsed.replace(tzinfo=timezone.utc) if parsed.tzinfo is None else parsed.astimezone(timezone.utc)
    except ValueError:
        return None


def match_calendar_event(odds_event: dict, calendar_events: list[dict]) -> dict | None:
    odds_start = parse_datetime(odds_event.get("commence_time"))
    odds_home = normalize_team(odds_event.get("home_team") or "")
    odds_away = normalize_team(odds_event.get("away_team") or "")
    if not odds_start or not odds_home or not odds_away:
        return None

    matches = []
    for event in calendar_events:
        event_start = parse_datetime(event.get("startAt"))
        if not event_start or abs((event_start - odds_start).total_seconds()) > 4 * 60 * 60:
            continue
        home_score = SequenceMatcher(None, odds_home, normalize_team(event.get("homeTeam") or "")).ratio()
        away_score = SequenceMatcher(None, odds_away, normalize_team(event.get("awayTeam") or "")).ratio()
        score = (home_score + away_score) / 2
        if min(home_score, away_score) >= 0.78:
            matches.append((score, event))

    if not matches:
        return None
    matches.sort(key=lambda result: result[0], reverse=True)
    if len(matches) > 1 and matches[0][0] - matches[1][0] < 0.08:
        return None
    return matches[0][1]


def retry_delay(error: HTTPError, attempt: int) -> float:
    retry_after = error.headers.get("Retry-After") if error.headers else None
    if retry_after:
        try:
            return max(0.0, float(retry_after))
        except ValueError:
            try:
                retry_at = parsedate_to_datetime(retry_after)
                if retry_at.tzinfo is None:
                    retry_at = retry_at.replace(tzinfo=timezone.utc)
                return max(0.0, (retry_at - datetime.now(timezone.utc)).total_seconds())
            except (TypeError, ValueError):
                pass
    return 30 * (2 ** (attempt - 1))


def fetch_odds(api_key: str, sport_key: str, region: str) -> tuple[list[dict], dict[str, str]]:
    params = urlencode({"regions": region, "markets": MARKET_KEY, "oddsFormat": "decimal", "dateFormat": "iso"})
    url = f"{API_ROOT}/{sport_key}/odds?{params}"
    for attempt in range(1, MAX_ATTEMPTS + 1):
        request = Request(url, headers={"Accept": "application/json", "x-api-key": api_key, "User-Agent": "ArenaScope/0.1 odds-ingestion"})
        try:
            with urlopen(request, timeout=HTTP_TIMEOUT) as response:
                payload = json.loads(response.read())
                headers = {
                    "remaining": response.headers.get("x-requests-remaining", "unknown"),
                    "used": response.headers.get("x-requests-used", "unknown"),
                    "last_cost": response.headers.get("x-requests-last", "unknown"),
                }
            if not isinstance(payload, list):
                raise ValueError("The Odds API returned an unexpected response")
            return payload, headers
        except HTTPError as error:
            if error.code not in (429, 500, 502, 503, 504) or attempt == MAX_ATTEMPTS:
                raise
            delay = retry_delay(error, attempt)
            log("warn", "Odds API request throttled; retrying", status=error.code, attempt=attempt, delay_seconds=round(delay))
            time.sleep(delay)
        except (URLError, TimeoutError, json.JSONDecodeError):
            if attempt == MAX_ATTEMPTS:
                raise
            time.sleep(2 ** attempt)
    return [], {}


def snapshot_bucket(now: datetime) -> datetime:
    hour = 0 if now.hour < 12 else 12
    return now.replace(hour=hour, minute=0, second=0, microsecond=0)


def build_operations(odds_events: list[dict], calendar_events: list[dict], league_id: str, league_config: dict,
                     snapshots, snapshot_at: datetime, fetched_at: datetime) -> tuple[list[UpdateOne], int, int]:
    operations: list[UpdateOne] = []
    matched_events = 0
    unmatched_events = 0
    league_calendar_events = [event for event in calendar_events if str(event.get("leagueId")) == league_id]

    for odds_event in odds_events:
        calendar_event = match_calendar_event(odds_event, league_calendar_events)
        if not calendar_event:
            unmatched_events += 1
            continue
        odds_event_id = odds_event.get("id")
        event_start = parse_datetime(odds_event.get("commence_time"))
        home_team = odds_event.get("home_team")
        away_team = odds_event.get("away_team")
        if not odds_event_id or not event_start or not home_team or not away_team:
            unmatched_events += 1
            continue
        matched_events += 1

        for bookmaker in odds_event.get("bookmakers") or []:
            for market in bookmaker.get("markets") or []:
                if market.get("key") != MARKET_KEY:
                    continue
                market_updated_at = parse_datetime(market.get("last_update"))
                bookmaker_key = bookmaker.get("key")
                bookmaker_title = bookmaker.get("title") or bookmaker_key
                if not bookmaker_key or not bookmaker_title:
                    continue
                for outcome in market.get("outcomes") or []:
                    outcome_name = outcome.get("name")
                    try:
                        price = float(outcome.get("price"))
                    except (TypeError, ValueError):
                        continue
                    if not outcome_name or price <= 1:
                        continue

                    previous = snapshots.find_one(
                        {
                            "source": "theoddsapi",
                            "oddsEventId": str(odds_event_id),
                            "bookmakerKey": bookmaker_key,
                            "marketKey": MARKET_KEY,
                            "outcomeName": outcome_name,
                            "snapshotAt": {"$lt": snapshot_at},
                        },
                        {"price": 1, "_id": 0},
                        sort=[("snapshotAt", -1)],
                    )
                    previous_price = float(previous["price"]) if previous else None
                    price_delta = price - previous_price if previous_price is not None else None
                    change_percent = (price_delta / previous_price * 100) if previous_price else None
                    record = {
                        "source": "theoddsapi",
                        "oddsEventId": str(odds_event_id),
                        "calendarEventSourceId": str(calendar_event.get("sourceEventId")),
                        "eventName": f"{home_team} vs. {away_team}",
                        "homeTeam": home_team,
                        "awayTeam": away_team,
                        "sport": league_config["sport"],
                        "sportKey": league_config["sport_key"],
                        "leagueId": league_id,
                        "league": calendar_event.get("league") or league_id,
                        "countryCode": league_config["country_code"],
                        "region": league_config["region"],
                        "bookmakerKey": bookmaker_key,
                        "bookmakerTitle": bookmaker_title,
                        "marketKey": MARKET_KEY,
                        "outcomeName": outcome_name,
                        "eventStartAt": event_start,
                        "snapshotAt": snapshot_at,
                        "marketUpdatedAt": market_updated_at,
                        "price": price,
                        "previousPrice": previous_price,
                        "priceDelta": price_delta,
                        "changePercent": change_percent,
                        "fetchedAt": fetched_at,
                    }
                    operations.append(UpdateOne(
                        {
                            "source": "theoddsapi",
                            "oddsEventId": str(odds_event_id),
                            "bookmakerKey": bookmaker_key,
                            "marketKey": MARKET_KEY,
                            "outcomeName": outcome_name,
                            "snapshotAt": snapshot_at,
                        },
                        {"$set": record},
                        upsert=True,
                    ))
    return operations, matched_events, unmatched_events


def main() -> int:
    load_local_env()
    mongo_uri = os.getenv("MONGODB_URI")
    api_key = os.getenv("THE_ODDS_API_KEY", "").strip()
    configured_league_ids = [
        value.strip()
        for value in os.getenv("ODDS_LEAGUE_IDS", ",".join(LEAGUES)).split(",")
        if value.strip()
    ]
    if not mongo_uri:
        log("error", "MONGODB_URI is required")
        return 2
    if not api_key:
        log("error", "THE_ODDS_API_KEY is required; add it as a local environment variable or GitHub Actions secret")
        return 2

    unknown_leagues = [league_id for league_id in configured_league_ids if league_id not in LEAGUES]
    if unknown_leagues:
        log("warn", "Some configured leagues have no Odds API mapping and will be skipped", league_ids=unknown_leagues)
    league_ids = [league_id for league_id in configured_league_ids if league_id in LEAGUES]
    if not league_ids:
        log("info", "No configured league IDs have an Odds API mapping; odds sync skipped")
        return 0

    now = datetime.now(timezone.utc)
    snapshot_at = snapshot_bucket(now)
    event_filter = {"startAt": {"$gte": now, "$lte": now + timedelta(days=LOOKAHEAD_DAYS)}}
    failed_leagues: list[str] = []
    all_operations: list[UpdateOne] = []

    try:
        with MongoClient(mongo_uri, serverSelectionTimeoutMS=10_000, connectTimeoutMS=10_000, appname="arenascope-odds") as client:
            client.admin.command("ping")
            database_name = unquote(urlsplit(mongo_uri).path.lstrip("/")) or "arenascope"
            database = client[database_name]
            events_collection = database["calendar_events"]
            snapshots = database["odds_snapshots"]
            snapshots.create_index([("source", 1), ("oddsEventId", 1), ("bookmakerKey", 1), ("marketKey", 1), ("outcomeName", 1), ("snapshotAt", 1)], unique=True)
            snapshots.create_index([("calendarEventSourceId", 1), ("snapshotAt", -1)])
            snapshots.create_index([("countryCode", 1), ("snapshotAt", -1)])
            snapshots.create_index([("snapshotAt", 1)])
            calendar_events = list(events_collection.find(event_filter).sort("startAt", 1).limit(1000))

            for league_id in league_ids:
                league_config = LEAGUES[league_id]
                league_events = [event for event in calendar_events if str(event.get("leagueId")) == league_id]
                if not league_events:
                    log("info", "No upcoming calendar fixture for odds league", league_id=league_id)
                    continue
                try:
                    odds_events, quota = fetch_odds(api_key, league_config["sport_key"], league_config["region"])
                    operations, matched, unmatched = build_operations(
                        odds_events, calendar_events, league_id, league_config, snapshots, snapshot_at, now
                    )
                    all_operations.extend(operations)
                    log("info", "Fetched league odds", league_id=league_id, returned_events=len(odds_events), matched_events=matched, unmatched_events=unmatched, snapshots=len(operations), quota_remaining=quota.get("remaining"), quota_used=quota.get("used"), request_cost=quota.get("last_cost"))
                except Exception as error:
                    failed_leagues.append(league_id)
                    log("error", "Odds API league query failed", league_id=league_id, error=type(error).__name__, detail=str(error)[:180])

            if all_operations:
                result = snapshots.bulk_write(all_operations, ordered=False)
                log("info", "Odds snapshots upserted", matched=result.matched_count, modified=result.modified_count, upserted=result.upserted_count)
            else:
                log("info", "No matched bookmaker odds to store", league_count=len(league_ids))

            cutoff = snapshot_at - timedelta(days=RETENTION_DAYS)
            prune_result = snapshots.delete_many({"snapshotAt": {"$lt": cutoff}})
            if prune_result.deleted_count:
                log("info", "Expired odds snapshots pruned", deleted=prune_result.deleted_count)
    except Exception as error:
        log("error", "MongoDB odds snapshot write failed", error=type(error).__name__)
        return 1

    if failed_leagues:
        log("warn", "Odds sync completed with partial failures", failed_leagues=failed_leagues)
        return 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
