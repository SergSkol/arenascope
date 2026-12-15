"""Sync public holidays for configured countries or calendar countries."""

from __future__ import annotations

import json
import os
import sys
import time
from datetime import datetime, timezone
from urllib.error import HTTPError, URLError
from urllib.parse import unquote, urlsplit
from urllib.request import Request, urlopen

from pymongo import MongoClient, UpdateOne


API_ROOT = "https://date.nager.at/api/v3/PublicHolidays"
HTTP_TIMEOUT = 15
MAX_ATTEMPTS = 3


def log(level: str, message: str, **fields: object) -> None:
    print(json.dumps({"level": level, "message": message, **fields}, ensure_ascii=False))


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


def fetch_holidays(country_code: str, year: int) -> list[dict]:
    url = f"{API_ROOT}/{year}/{country_code}"
    for attempt in range(1, MAX_ATTEMPTS + 1):
        request = Request(url, headers={"Accept": "application/json", "User-Agent": "ArenaScope/0.1 holiday-ingestion"})
        try:
            with urlopen(request, timeout=HTTP_TIMEOUT) as response:
                if response.status == 204:
                    return []
                raw_payload = response.read()
                if not raw_payload:
                    return []
                payload = json.loads(raw_payload)
            if not isinstance(payload, list):
                raise ValueError("Nager.Date returned an unexpected response")
            return payload
        except HTTPError as error:
            if error.code not in (429, 500, 502, 503, 504) or attempt == MAX_ATTEMPTS:
                raise
            time.sleep(2 ** (attempt - 1))
        except (URLError, TimeoutError, json.JSONDecodeError):
            if attempt == MAX_ATTEMPTS:
                raise
            time.sleep(2 ** (attempt - 1))
    return []


def main() -> int:
    load_local_env()
    mongo_uri = os.getenv("MONGODB_URI")
    if not mongo_uri:
        log("error", "MONGODB_URI is required")
        return 2

    now = datetime.now(timezone.utc)
    this_year = now.year
    years = (this_year, this_year + 1)
    try:
        with MongoClient(mongo_uri, serverSelectionTimeoutMS=10_000, connectTimeoutMS=10_000, appname="arenascope-holidays") as client:
            client.admin.command("ping")
            database_name = unquote(urlsplit(mongo_uri).path.lstrip("/")) or "arenascope"
            database = client[database_name]
            events = database["calendar_events"]
            collection = database["public_holidays"]
            collection.create_index([("countryCode", 1), ("date", 1), ("name", 1)], unique=True)
            country_codes = sorted({code.upper() for code in events.distinct("countryCode") if isinstance(code, str) and len(code) == 2 and code.isalpha()})
            if not country_codes:
                log("info", "No ISO-2 event countries found; sync the sports calendar first")
                return 0

            fetched_at = datetime.now(timezone.utc)
            operations: list[UpdateOne] = []
            failed: list[str] = []
            for country_code in country_codes:
                for year in years:
                    try:
                        payload = fetch_holidays(country_code, year)
                        for item in payload:
                            date_value = item.get("date")
                            name = item.get("name")
                            if not date_value or not name:
                                continue
                            holiday_date = datetime.fromisoformat(date_value).replace(tzinfo=timezone.utc)
                            operations.append(UpdateOne(
                                {"countryCode": country_code, "date": holiday_date, "name": name},
                                {"$set": {
                                    "countryCode": country_code,
                                    "date": holiday_date,
                                    "name": name,
                                    "localName": item.get("localName"),
                                    "global": bool(item.get("global", False)),
                                    "counties": item.get("counties") or [],
                                    "types": item.get("types") or [],
                                    "fetchedAt": fetched_at,
                                }},
                                upsert=True,
                            ))
                        log("info", "Fetched public holidays", country_code=country_code, year=year, received=len(payload))
                    except Exception as error:
                        failed.append(f"{country_code}/{year}")
                        log("error", "Holiday fetch failed", country_code=country_code, year=year, error=type(error).__name__)

            if operations:
                result = collection.bulk_write(operations, ordered=False)
                log("info", "Public holidays upserted", matched=result.matched_count, modified=result.modified_count, upserted=result.upserted_count)
    except Exception as error:
        log("error", "MongoDB holiday write failed", error=type(error).__name__)
        return 1

    if failed:
        log("warn", "Holiday sync completed with partial failures", failed=failed)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
