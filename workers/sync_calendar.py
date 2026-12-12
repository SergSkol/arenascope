"""Fetch upcoming league fixtures from TheSportsDB and upsert compact records."""

from __future__ import annotations

import json
import os
import re
import sys
import time
from datetime import datetime, timezone
from urllib.error import HTTPError, URLError
from urllib.parse import quote, unquote, urlsplit
from urllib.request import Request, urlopen

from pymongo import MongoClient, UpdateOne
from pymongo.errors import ServerSelectionTimeoutError


API_ROOT = "https://www.thesportsdb.com/api/v1/json"
HTTP_TIMEOUT = 15
MAX_ATTEMPTS = 5
REQUEST_INTERVAL_SECONDS = 1.25
RETRYABLE_HTTP_STATUS = {429, 500, 502, 503, 504}
COUNTRY_CODES = {
    "england": "GB", "scotland": "GB", "wales": "GB", "united states": "US",
    "united states of america": "US", "united kingdom": "GB",
    "usa": "US", "canada": "CA", "spain": "ES", "germany": "DE", "france": "FR",
    "italy": "IT", "brazil": "BR", "australia": "AU", "india": "IN", "japan": "JP",
    "netherlands": "NL", "the netherlands": "NL", "portugal": "PT", "turkey": "TR",
    "mexico": "MX", "poland": "PL", "argentina": "AR", "austria": "AT",
    "belgium": "BE", "bulgaria": "BG", "china": "CN", "chile": "CL",
    "colombia": "CO", "croatia": "HR", "czech republic": "CZ", "czechia": "CZ",
    "denmark": "DK", "egypt": "EG", "finland": "FI", "greece": "GR",
    "hong kong": "HK", "hungary": "HU", "indonesia": "ID", "ireland": "IE",
    "israel": "IL", "kenya": "KE", "malaysia": "MY", "morocco": "MA",
    "nigeria": "NG", "new zealand": "NZ", "north ireland": "GB",
    "northern ireland": "GB", "norway": "NO", "paraguay": "PY",
    "peru": "PE", "philippines": "PH", "qatar": "QA", "romania": "RO",
    "russia": "RU", "saudi arabia": "SA", "serbia": "RS",
    "singapore": "SG", "south africa": "ZA", "south korea": "KR",
    "korea republic": "KR", "sweden": "SE", "switzerland": "CH",
    "taiwan": "TW", "thailand": "TH", "tunisia": "TN", "ukraine": "UA",
    "united arab emirates": "AE", "uruguay": "UY", "venezuela": "VE",
    "vietnam": "VN", "albania": "AL", "bosnia": "BA",
    "bosnia and herzegovina": "BA", "costa rica": "CR", "ecuador": "EC",
    "estonia": "EE", "georgia": "GE", "ghana": "GH", "iceland": "IS",
    "iran": "IR", "iraq": "IQ", "jordan": "JO", "latvia": "LV",
    "lithuania": "LT", "luxembourg": "LU", "montenegro": "ME",
    "moldova": "MD", "north macedonia": "MK", "slovakia": "SK",
    "slovenia": "SI", "syria": "SY", "scotland": "GB", "kosovo": "XK",
}


def country_code(country: str | None) -> str | None:
    if not country:
        return None
    normalized = country.strip()
    if re.fullmatch(r"[A-Za-z]{2}", normalized):
        return normalized.upper()
    return COUNTRY_CODES.get(normalized.casefold())


def log(level: str, message: str, **fields: object) -> None:
    print(json.dumps({"level": level, "message": message, **fields}, ensure_ascii=False))


def mongo_error_detail(error: Exception) -> str:
    detail = str(error).replace("\n", " ")[:1200]
    detail = re.sub(r"mongodb(?:\+srv)?://[^@\s]+@", "mongodb+srv://[redacted]@", detail, flags=re.IGNORECASE)
    if isinstance(error, ServerSelectionTimeoutError):
        return f"{type(error).__name__}: {detail}. Check Atlas Network Access for this runner's outbound IP and confirm the cluster hostname in MONGODB_URI."
    return f"{type(error).__name__}: {detail}"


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
                value = value.strip().strip("\"'")
                os.environ.setdefault(name, value)
    except FileNotFoundError:
        pass


def parse_start(event: dict) -> datetime | None:
    timestamp = event.get("strTimestamp")
    if timestamp:
        try:
            parsed = datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
            return parsed.replace(tzinfo=timezone.utc) if parsed.tzinfo is None else parsed.astimezone(timezone.utc)
        except ValueError:
            pass

    event_date = event.get("dateEvent")
    event_time = event.get("strTime") or "00:00:00"
    if not event_date:
        return None
    try:
        parsed = datetime.fromisoformat(f"{event_date}T{event_time}")
        return parsed.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def normalize(event: dict, league_id: str, fetched_at: datetime, fallback_badge: str | None = None) -> dict | None:
    event_id = event.get("idEvent")
    start_at = parse_start(event)
    if not event_id or not start_at:
        return None

    source_status = str(event.get("strStatus") or "").strip().lower()
    status = "ongoing" if source_status in {"live", "ongoing", "in progress"} else "scheduled"
    if source_status in {"finished", "completed", "match finished", "ft"}:
        status = "finished"
    elif source_status == "cancelled":
        status = "cancelled"

    home = event.get("strHomeTeam") or None
    away = event.get("strAwayTeam") or None
    name = event.get("strEvent") or " vs. ".join(part for part in (home, away) if part)
    if not name:
        return None

    country = event.get("strCountry") or None
    source_sport = event.get("strSport") or "Unknown"
    league_badge = (
        event.get("strLeagueBadge")
        or event.get("strLeagueLogo")
        or event.get("strBadge")
        or fallback_badge
    )
    return {
        "source": "thesportsdb",
        "sourceEventId": str(event_id),
        "eventName": name,
        "sport": "Football" if source_sport.casefold() == "soccer" else source_sport,
        "league": event.get("strLeague") or "Unknown league",
        "leagueId": str(event.get("idLeague") or league_id),
        "leagueBadge": league_badge,
        "country": country,
        "countryCode": country_code(country),
        "homeTeam": home,
        "awayTeam": away,
        "venue": event.get("strVenue") or None,
        "startAt": start_at,
        "localDate": event.get("dateEventLocal") or event.get("dateEvent") or start_at.date().isoformat(),
        "status": status,
        "sourceUpdatedAt": None,
        "fetchedAt": fetched_at,
    }


def fetch_league(league_id: str, api_key: str) -> list[dict]:
    url = f"{API_ROOT}/{quote(api_key, safe='')}/eventsnextleague.php?id={quote(league_id, safe='')}"
    for attempt in range(1, MAX_ATTEMPTS + 1):
        request = Request(url, headers={"Accept": "application/json", "User-Agent": "ArenaScope/0.1 calendar-ingestion"})
        try:
            with urlopen(request, timeout=HTTP_TIMEOUT) as response:
                payload = json.loads(response.read())
            return payload.get("events") or []
        except HTTPError as error:
            if error.code not in RETRYABLE_HTTP_STATUS or attempt == MAX_ATTEMPTS:
                raise RuntimeError(f"HTTP {error.code}: {error.reason}") from error
            retry_after = error.headers.get("Retry-After") if error.headers else None
            try:
                retry_delay = float(retry_after) if retry_after else 2 ** attempt
            except (TypeError, ValueError):
                retry_delay = 2 ** attempt
            log("warn", "League request throttled; retrying", league_id=league_id, status=error.code, attempt=attempt, delay_seconds=min(retry_delay, 60))
            time.sleep(min(retry_delay, 60))
        except (URLError, TimeoutError, json.JSONDecodeError):
            if attempt == MAX_ATTEMPTS:
                raise
            retry_delay = 2 ** attempt
            log("warn", "League request failed; retrying", league_id=league_id, attempt=attempt, delay_seconds=min(retry_delay, 60))
            time.sleep(min(retry_delay, 60))
    return []


def main() -> int:
    load_local_env()
    mongo_uri = os.getenv("MONGODB_URI")
    api_key = os.getenv("THESPORTSDB_API_KEY", "123")
    configured_ids = [
        value.strip()
        for value in os.getenv("THESPORTSDB_LEAGUE_IDS", "4328,4335,4331,4387").split(",")
        if value.strip()
    ]
    league_ids = list(dict.fromkeys(configured_ids))
    if not mongo_uri:
        log("error", "MONGODB_URI is required")
        return 2
    if not league_ids:
        log("error", "THESPORTSDB_LEAGUE_IDS must contain at least one league ID")
        return 2
    log("info", "Configured league sync", league_count=len(league_ids), league_ids=league_ids)

    fetched_at = datetime.now(timezone.utc)
    records: list[dict] = []
    failed_leagues: list[str] = []
    for league_id in league_ids:
        try:
            events = fetch_league(league_id, api_key)
            records.extend(record for event in events if (record := normalize(event, league_id, fetched_at)))
            log("info", "Fetched league fixtures", league_id=league_id, received=len(events))
        except Exception as error:  # Keep a partial batch if one league is unavailable.
            failed_leagues.append(league_id)
            log("error", "League fetch failed", league_id=league_id, error=type(error).__name__, detail=str(error)[:180])
        time.sleep(REQUEST_INTERVAL_SECONDS)

    if not records and failed_leagues:
        return 1

    operations = [
        UpdateOne(
            {"source": "thesportsdb", "sourceEventId": record["sourceEventId"]},
            {"$set": record},
            upsert=True,
        )
        for record in records
    ]

    try:
        with MongoClient(mongo_uri, serverSelectionTimeoutMS=10_000, connectTimeoutMS=10_000, appname="arenascope-calendar") as client:
            client.admin.command("ping")
            database_name = unquote(urlsplit(mongo_uri).path.lstrip("/")) or "arenascope"
            collection = client[database_name]["calendar_events"]
            collection.create_index([("source", 1), ("sourceEventId", 1)], unique=True)
            collection.create_index([("startAt", 1), ("sport", 1), ("countryCode", 1)])
            if operations:
                result = collection.bulk_write(operations, ordered=False)
                log("info", "Calendar fixtures upserted", matched=result.matched_count, modified=result.modified_count, upserted=result.upserted_count)
            else:
                log("info", "No upcoming fixtures returned", league_count=len(league_ids))
    except Exception as error:
        log("error", "MongoDB calendar write failed", error=mongo_error_detail(error))
        return 1

    if failed_leagues:
        log("warn", "Calendar sync completed with partial source failures", failed_leagues=failed_leagues)
        return 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
