"""Collect optional public sports, search, odds and discussion context signals."""

from __future__ import annotations

import json
import os
import sys
import time
import re
import unicodedata
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse

import feedparser
import requests
from pymongo import MongoClient, UpdateOne

TIMEOUT = 20
RETENTION_DAYS = 90
HEADERS = {"User-Agent": "ArenaScope/0.1 public-context-ingestion"}


def log(level: str, message: str, **fields: object) -> None:
    print(json.dumps({"level": level, "message": message, **fields}, ensure_ascii=False), flush=True)


def load_local_env() -> None:
    env_file = os.path.join(os.path.dirname(os.path.dirname(__file__)), ".env")
    try:
        with open(env_file, encoding="utf-8") as source:
            for line in source:
                value = line.strip()
                if value and not value.startswith("#") and "=" in value:
                    key, item = value.split("=", 1)
                    os.environ.setdefault(key.removeprefix("export ").strip(), item.strip().strip("\"'"))
    except FileNotFoundError:
        pass


def get(url: str, *, params=None, headers=None, auth=None):
    response = requests.get(url, params=params, headers={**HEADERS, **(headers or {})}, auth=auth, timeout=TIMEOUT)
    response.raise_for_status()
    return response.json()


ESPN_LEAGUES = {
    "4328": ("soccer", "eng.1"), "4335": ("soccer", "esp.1"),
    "4331": ("soccer", "ger.1"), "4334": ("soccer", "fra.1"),
    "4337": ("soccer", "ned.1"), "4338": ("soccer", "bel.1"),
    "4346": ("soccer", "usa.1"), "4356": ("soccer", "aus.1"),
    "4621": ("soccer", "aut.1"), "4406": ("soccer", "arg.1"),
    "4387": ("basketball", "nba"),
}
ESPN_ROOT = "https://site.api.espn.com/apis/site/v2/sports"


def team_key(value: str) -> str:
    text = unicodedata.normalize("NFKD", value).encode("ascii", "ignore").decode().casefold()
    text = re.sub(r"\b(fc|cf|sc|afc|club|football club)\b", "", text)
    return re.sub(r"[^a-z0-9]", "", text)


def espn_context_records(events: list[dict], now: datetime) -> list[dict]:
    """Use ESPN's public Site API for roster snapshots and recent completed games."""
    records: list[dict] = []
    grouped: dict[str, list[dict]] = {}
    for event in events:
        league = ESPN_LEAGUES.get(str(event.get("leagueId")))
        if league and event.get("homeTeam") and event.get("awayTeam"):
            grouped.setdefault(str(event["leagueId"]), []).append(event)

    for league_id, league_events in grouped.items():
        sport, league = ESPN_LEAGUES[league_id]
        root = f"{ESPN_ROOT}/{sport}/{league}"
        try:
            payload = get(f"{root}/teams", params={"limit": 100})
            teams = [item.get("team", item) for group in payload.get("sports", [{}])[0].get("leagues", [{}])[0].get("teams", [])]
            if not teams:
                teams = [item.get("team", item) for item in payload.get("teams", {}).get("items", [])]
        except Exception as error:
            log("warn", "ESPN team list failed", league_id=league_id, error=type(error).__name__)
            continue

        resolved: dict[str, dict] = {}
        for event in league_events:
            for side in ("homeTeam", "awayTeam"):
                name = event[side]
                key = team_key(name)
                candidates = [team for team in teams if key and (key in team_key(team.get("displayName", "")) or team_key(team.get("displayName", "")) in key or key in team_key(team.get("name", "")))]
                if len(candidates) == 1:
                    resolved[candidates[0].get("id", "")] = candidates[0]
        for event in league_events:
            base = {"eventSourceId": str(event.get("sourceEventId")), "eventName": event.get("eventName"), "sport": event.get("sport"),
                    "leagueId": league_id, "countryCode": event.get("countryCode"), "eventStartAt": event.get("startAt")}
            for side in ("homeTeam", "awayTeam"):
                key = team_key(event[side])
                matches = [team for team in resolved.values() if key and (key in team_key(team.get("displayName", "")) or team_key(team.get("displayName", "")) in key or key in team_key(team.get("name", "")))]
                if len(matches) != 1:
                    continue
                team = matches[0]
                team_id = str(team.get("id"))
                try:
                    roster = get(f"{root}/teams/{team_id}/roster")
                    athletes = roster.get("athletes", [])
                    if not athletes:
                        athletes = [athlete for group in roster.get("entries", []) for athlete in group.get("athletes", [])]
                    players = [{"id": str(player.get("id")), "name": player.get("fullName") or player.get("displayName"),
                                "position": (player.get("position") or {}).get("abbreviation"), "jersey": player.get("jersey")}
                               for player in athletes if player.get("id")]
                    records.append({**base, "source": "espn", "signalType": "team_roster", "sourceId": team_id,
                                    "signalAt": now, "value": len(players), "metadata": {"team": team.get("displayName"), "players": players[:80]}})
                except Exception as error:
                    log("warn", "ESPN roster request failed", league_id=league_id, team_id=team_id, error=type(error).__name__)
                try:
                    schedule = get(f"{root}/teams/{team_id}/schedule", params={"limit": 100})
                    games = []
                    for item in schedule.get("events", []):
                        competition = (item.get("competitions") or [{}])[0]
                        competitors = competition.get("competitors", [])
                        if len(competitors) != 2 or not (competition.get("status", {}).get("type", {}).get("completed") or item.get("status", {}).get("type", {}).get("completed")):
                            continue
                        games.append({"date": item.get("date"), "name": item.get("name"), "competitors": [
                            {"team": c.get("team", {}).get("displayName"), "score": c.get("score"), "winner": c.get("winner")} for c in competitors]})
                    games.sort(key=lambda game: game.get("date") or "", reverse=True)
                    records.append({**base, "source": "espn", "signalType": "recent_results", "sourceId": team_id,
                                    "signalAt": now, "value": len(games[:5]), "metadata": {"team": team.get("displayName"), "games": games[:5]}})
                except Exception as error:
                    log("warn", "ESPN schedule request failed", league_id=league_id, team_id=team_id, error=type(error).__name__)
                time.sleep(0.2)
    return records


def source_records(events: list[dict], now: datetime) -> list[dict]:
    records: list[dict] = []
    for event in events:
        home, away = event.get("homeTeam"), event.get("awayTeam")
        if not home or not away:
            continue
        query = f'"{home}" OR "{away}"'
        base = {"eventSourceId": str(event.get("sourceEventId")), "eventName": event.get("eventName"),
                "sport": event.get("sport"), "leagueId": str(event.get("leagueId")),
                "countryCode": event.get("countryCode"), "eventStartAt": event.get("startAt")}

        feeds = [u.strip() for u in os.getenv("SPORTS_RSS_FEEDS", "").split(",") if u.strip()]
        for feed_url in feeds:
            try:
                parsed = feedparser.parse(feed_url, request_headers=HEADERS)
                count = sum(1 for entry in parsed.entries[:100]
                            if home.casefold() in (entry.get("title", "") + " " + entry.get("summary", "")).casefold()
                            or away.casefold() in (entry.get("title", "") + " " + entry.get("summary", "")).casefold())
                records.append({**base, "source": "rss", "signalType": "news_volume", "sourceId": urlparse(feed_url).netloc,
                                "signalAt": now, "value": count, "metadata": {"feed": feed_url}})
            except Exception as error:
                log("warn", "RSS feed failed", host=urlparse(feed_url).netloc, error=type(error).__name__)

        if os.getenv("REDDIT_CLIENT_ID") and os.getenv("REDDIT_CLIENT_SECRET"):
            try:
                token = requests.post("https://www.reddit.com/api/v1/access_token", data={"grant_type": "client_credentials"},
                    auth=(os.environ["REDDIT_CLIENT_ID"], os.environ["REDDIT_CLIENT_SECRET"]),
                    headers=HEADERS, timeout=TIMEOUT)
                token.raise_for_status()
                subreddits = os.getenv("REDDIT_SUBREDDITS", "sports,soccer,nba,sportsbook").split(",")
                hits = 0
                for subreddit in subreddits[:10]:
                    payload = get(f"https://oauth.reddit.com/r/{subreddit.strip()}/search", params={"q": query, "sort": "new", "t": "day", "limit": 25, "restrict_sr": "on"},
                                  headers={"Authorization": f"Bearer {token.json()['access_token']}", "User-Agent": os.getenv("REDDIT_USER_AGENT", HEADERS["User-Agent"])})
                    hits += len(payload.get("data", {}).get("children", []))
                    time.sleep(0.5)
                records.append({**base, "source": "reddit", "signalType": "discussion_volume", "sourceId": "sports-subreddits",
                                "signalAt": now, "value": hits, "metadata": {"subreddits": subreddits[:10]}})
            except Exception as error:
                log("warn", "Reddit query failed", error=type(error).__name__)

        if os.getenv("SERPAPI_API_KEY"):
            try:
                payload = get("https://serpapi.com/search.json", params={"engine": "google_trends", "q": f"{home},{away}", "geo": event.get("countryCode") or "", "date": "today 1-m", "api_key": os.environ["SERPAPI_API_KEY"]})
                values = payload.get("interest_over_time", {}).get("timeline_data", [])
                if values:
                    latest = values[-1].get("values", [])
                    records.append({**base, "source": "google_trends", "signalType": "search_interest", "sourceId": "serpapi",
                                    "signalAt": now, "value": sum(item.get("extracted_value", 0) for item in latest), "metadata": {"terms": [home, away]}})
            except Exception as error:
                log("warn", "Google Trends request failed", error=type(error).__name__)
        elif os.getenv("GOOGLE_TRENDS_PROVIDER", "pytrends").lower() == "pytrends":
            try:
                from pytrends.request import TrendReq
                trends = TrendReq(hl="en-US", tz=0, timeout=(TIMEOUT, TIMEOUT))
                trends.build_payload([home, away], timeframe="today 1-m", geo=event.get("countryCode") or "")
                frame = trends.interest_over_time()
                if not frame.empty:
                    records.append({**base, "source": "google_trends", "signalType": "search_interest", "sourceId": "pytrends",
                                    "signalAt": now, "value": int(frame[[home, away]].iloc[-1].sum()), "metadata": {"terms": [home, away]}})
            except Exception as error:
                log("warn", "pytrends request failed", error=type(error).__name__)
    return records


def provider_records(events: list[dict], now: datetime) -> list[dict]:
    """Store compact availability and roster/injury counts from paid-key APIs."""
    records: list[dict] = []
    api_key = os.getenv("API_FOOTBALL_KEY", "").strip()
    if api_key:
        for event in events:
            if event.get("sport", "").casefold() not in {"football", "soccer"}:
                continue
            try:
                # API-Football fixture IDs are provider-specific; only query when one was mapped.
                fixture_id = event.get("apiFootballFixtureId")
                if not fixture_id:
                    continue
                data = get("https://v3.football.api-sports.io/injuries", params={"fixture": fixture_id}, headers={"x-apisports-key": api_key})
                injuries = data.get("response", [])
                records.append({"eventSourceId": str(event["sourceEventId"]), "eventName": event.get("eventName"), "sport": event.get("sport"),
                    "leagueId": str(event.get("leagueId")), "countryCode": event.get("countryCode"), "eventStartAt": event.get("startAt"),
                    "source": "api-football", "signalType": "injury_count", "sourceId": str(fixture_id), "signalAt": now,
                    "value": len(injuries), "metadata": {"players": [{"name": x.get("player", {}).get("name"), "type": x.get("player", {}).get("type"), "reason": x.get("player", {}).get("reason")} for x in injuries[:50]]}})
            except Exception as error:
                log("warn", "API-Football fixture query failed", error=type(error).__name__)

    bdl_key = os.getenv("BALLDONTLIE_API_KEY", "").strip()
    if bdl_key:
        try:
            data = get("https://api.balldontlie.io/v1/player_injuries", headers={"Authorization": bdl_key})
            injuries = data.get("data", [])
            records.append({"eventSourceId": "nba-current", "eventName": "NBA injury report", "sport": "Basketball", "leagueId": "4387",
                "countryCode": "US", "source": "balldontlie", "signalType": "injury_count", "sourceId": "nba", "signalAt": now,
                "value": len(injuries), "metadata": {"players": [{"name": f"{x.get('player', {}).get('first_name', '')} {x.get('player', {}).get('last_name', '')}".strip(), "status": x.get("status"), "description": x.get("description")} for x in injuries[:80]]}})
        except Exception as error:
            log("warn", "BallDontLie injury query failed", error=type(error).__name__)

    sharp_key = os.getenv("SHARPAPI_API_KEY", "").strip()
    if sharp_key:
        try:
            data = get("https://api.sharpapi.io/api/v1/odds", params={"sport": os.getenv("SHARPAPI_SPORTS", "soccer,basketball"), "view": "compact", "limit": 200}, headers={"X-API-Key": sharp_key})
            odds_rows = data.get("data", [])
            for event in events:
                home, away = event.get("homeTeam", "").casefold(), event.get("awayTeam", "").casefold()
                matched = [row for row in odds_rows if home and away and home in (row.get("home_team", "").casefold()) and away in row.get("away_team", "").casefold()]
                if matched:
                    by_region: dict[str, list[dict]] = {}
                    for row in matched:
                        by_region.setdefault(str(row.get("region") or event.get("countryCode") or "unknown"), []).append(row)
                    for region, rows in by_region.items():
                        records.append({"eventSourceId": str(event["sourceEventId"]), "eventName": event.get("eventName"), "sport": event.get("sport"),
                            "leagueId": str(event.get("leagueId")), "countryCode": event.get("countryCode"), "eventStartAt": event.get("startAt"),
                            "source": "sharpapi", "signalType": "odds_market", "sourceId": region, "signalAt": now,
                            "value": len(rows), "metadata": {"odds": [{"bookmaker": r.get("sportsbook"), "market": r.get("market_type"), "selection": r.get("selection"), "decimal": r.get("odds_decimal"), "american": r.get("odds_american"), "updatedAt": r.get("price_updated_at")} for r in rows[:100]]}})
        except Exception as error:
            log("warn", "SharpAPI odds query failed", error=type(error).__name__)
    return records


def main() -> int:
    load_local_env()
    uri = os.getenv("MONGODB_URI")
    if not uri:
        log("error", "MONGODB_URI is required")
        return 2
    now = datetime.now(timezone.utc)
    try:
        with MongoClient(uri, serverSelectionTimeoutMS=10_000, connectTimeoutMS=10_000, appname="arenascope-context") as client:
            database = client.get_default_database()
            events = list(database.calendar_events.find({"startAt": {"$gte": now, "$lte": now + timedelta(days=30)}},
                {"sourceEventId": 1, "eventName": 1, "sport": 1, "leagueId": 1, "countryCode": 1, "homeTeam": 1, "awayTeam": 1, "startAt": 1}).limit(150))
            records = source_records(events, now) + provider_records(events, now) + espn_context_records(events, now)
            collection = database["context_signals"]
            collection.create_index([("eventSourceId", 1), ("source", 1), ("signalType", 1), ("sourceId", 1), ("signalAt", 1)], unique=True)
            collection.create_index([("eventStartAt", 1), ("countryCode", 1), ("sport", 1)])
            if records:
                operations = [UpdateOne({"eventSourceId": r["eventSourceId"], "source": r["source"], "signalType": r["signalType"], "sourceId": r["sourceId"], "signalAt": r["signalAt"]}, {"$set": r}, upsert=True) for r in records]
                collection.bulk_write(operations, ordered=False)
            result = collection.delete_many({"signalAt": {"$lt": now - timedelta(days=RETENTION_DAYS)}})
            log("info", "Context sync complete", fixtures=len(events), signals=len(records), expired=result.deleted_count)
        return 0
    except Exception as error:
        log("error", "Context sync failed", error=type(error).__name__, detail=str(error)[:200])
        return 1


if __name__ == "__main__":
    sys.exit(main())
