"""Load the repository's local dataset into a fresh Supabase project.

Usage:
    python scripts/seed_supabase.py --dry-run
    python scripts/seed_supabase.py

Requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the repository root .env
when uploading. The script is idempotent and uses batched upserts.
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import os
import sys
from collections import defaultdict
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HISTORY_CSV = ROOT / "data" / "processed" / "train_history_clean.csv"
STATION_CATALOG_JSON = ROOT / "data-collector" / "stationCatalog.json"
DB_STATIONS_JSON = ROOT / "data-collector" / "db_stations.json"
BATCH_SIZE = 400


def load_root_env(path: Path = ROOT / ".env") -> None:
    if not path.exists():
        return
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


def clean_value(value):
    if value is None:
        return None
    text = str(value).strip()
    if not text or text.lower() in {"nan", "none", "null"}:
        return None
    return text


def to_float(value):
    text = clean_value(value)
    if text is None:
        return None
    try:
        number = float(text)
        return number if math.isfinite(number) else None
    except ValueError:
        return None


def to_int(value):
    number = to_float(value)
    return int(number) if number is not None else None


def to_bool(value, default=False):
    text = clean_value(value)
    if text is None:
        return default
    return text.lower() in {"true", "1", "yes", "y", "t"}


def load_station_sources():
    catalog = {}
    if STATION_CATALOG_JSON.exists():
        catalog = json.loads(STATION_CATALOG_JSON.read_text(encoding="utf-8"))
    db_stations = {}
    if DB_STATIONS_JSON.exists():
        rows = json.loads(DB_STATIONS_JSON.read_text(encoding="utf-8"))
        db_stations = {row["station_code"]: row for row in rows if row.get("station_code")}
    return catalog, db_stations


def parse_iso(value):
    text = clean_value(value)
    if not text:
        return None
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None


def halt_minutes(arrival, departure):
    arr = parse_iso(arrival)
    dep = parse_iso(departure)
    if not arr or not dep:
        return None
    diff = (dep - arr).total_seconds() / 60.0
    if diff < 0:
        diff += 1440.0
    return round(diff, 2) if 0 <= diff < 600 else None


def build_seed_data():
    if not HISTORY_CSV.exists():
        raise FileNotFoundError(f"Missing history dataset: {HISTORY_CSV}")

    catalog, db_stations = load_station_sources()
    stations = {}
    trains = {}
    routes = {}
    history = []
    snapshot_rows = defaultdict(list)

    with HISTORY_CSV.open("r", encoding="utf-8", newline="") as handle:
        for row in csv.DictReader(handle):
            train_number = clean_value(row.get("train_number"))
            journey_date = clean_value(row.get("journey_date"))
            captured_at = clean_value(row.get("captured_at"))
            station_code = clean_value(row.get("station_code"))
            station_sequence = to_int(row.get("station_sequence"))
            if not all([train_number, journey_date, captured_at, station_code]) or station_sequence is None:
                continue

            station_name = clean_value(row.get("station_name")) or station_code
            catalog_row = catalog.get(station_code) or db_stations.get(station_code) or {}
            station = {
                "station_code": station_code,
                "station_name": station_name,
                "city": clean_value(catalog_row.get("city") or row.get("city")),
                "state": clean_value(catalog_row.get("state") or row.get("state")),
                "latitude": to_float(catalog_row.get("latitude") if catalog_row.get("latitude") is not None else row.get("latitude")),
                "longitude": to_float(catalog_row.get("longitude") if catalog_row.get("longitude") is not None else row.get("longitude")),
            }
            stations.setdefault(station_code, station)

            train_name = clean_value(row.get("train_name"))
            if train_number not in trains:
                trains[train_number] = {
                    "train_number": train_number,
                    "train_name": train_name,
                    "train_type": None,
                    "source_station": None,
                    "destination_station": None,
                }
            elif train_name and not trains[train_number]["train_name"]:
                trains[train_number]["train_name"] = train_name

            snapshot_key = (train_number, journey_date, captured_at)
            snapshot_rows[snapshot_key].append(row)

            history.append({
                "train_number": train_number,
                "train_name": train_name,
                "journey_date": journey_date,
                "station_sequence": station_sequence,
                "station_code": station_code,
                "station_name": station_name,
                "city": station["city"],
                "state": station["state"],
                "latitude": station["latitude"],
                "longitude": station["longitude"],
                "scheduled_arrival": clean_value(row.get("scheduled_arrival")),
                "actual_arrival": clean_value(row.get("actual_arrival")),
                "scheduled_departure": clean_value(row.get("scheduled_departure")),
                "actual_departure": clean_value(row.get("actual_departure")),
                "arrival_delay_minutes": to_float(row.get("arrival_delay_minutes")),
                "departure_delay_minutes": to_float(row.get("departure_delay_minutes")),
                "delay_minutes": to_float(row.get("delay_minutes")),
                "distance_from_origin_km": to_float(row.get("distance_from_origin_km")),
                "distance_from_last_station_km": to_float(row.get("distance_from_last_station_km")),
                "distance_remaining_km": to_float(row.get("distance_remaining_km")),
                "speed_kmph": to_float(row.get("speed_kmph")),
                "previous_station": clean_value(row.get("previous_station")),
                "current_station": station_name,
                "next_station": clean_value(row.get("next_station")),
                "next_station_code": clean_value(row.get("next_station_code")),
                "next_station_sequence": to_int(row.get("next_station_sequence")),
                "station_status": clean_value(row.get("station_status")),
                "running_status": clean_value(row.get("running_status")),
                "is_halt": to_bool(row.get("is_halt")),
                "is_current_location": False,
                "captured_at": captured_at,
                "api_updated_at": clean_value(row.get("api_updated_at")),
            })

    for snapshot_key, rows in snapshot_rows.items():
        ordered = sorted(rows, key=lambda r: to_int(r.get("station_sequence")) or 0)
        at_station = [r for r in ordered if clean_value(r.get("station_status")) == "at-station"]
        departed = [r for r in ordered if clean_value(r.get("station_status")) == "departed"]
        current_row = at_station[-1] if at_station else (departed[-1] if departed else ordered[0])
        current_seq = to_int(current_row.get("station_sequence"))
        current_captured = clean_value(current_row.get("captured_at"))
        current_station_name = clean_value(current_row.get("station_name")) or clean_value(current_row.get("station_code"))

        for item in history:
            if (
                item["train_number"] == snapshot_key[0]
                and item["journey_date"] == snapshot_key[1]
                and item["captured_at"] == snapshot_key[2]
                and item["station_sequence"] == current_seq
                and item["captured_at"] == current_captured
            ):
                item["is_current_location"] = True
                if not item["current_station"]:
                    item["current_station"] = current_station_name

    # Use the most complete, most recent snapshot per train as its route template.
    best_snapshot = {}
    for key, rows in snapshot_rows.items():
        train_number = key[0]
        score = (len(rows), key[2])
        if train_number not in best_snapshot or score > best_snapshot[train_number][0]:
            best_snapshot[train_number] = (score, key, rows)

    for train_number, (_, key, rows) in best_snapshot.items():
        ordered = sorted(rows, key=lambda r: to_int(r.get("station_sequence")) or 0)
        route_rows = []
        seen = set()
        for row in ordered:
            seq = to_int(row.get("station_sequence"))
            code = clean_value(row.get("station_code"))
            if seq is None or not code or seq in seen:
                continue
            seen.add(seq)
            name = clean_value(row.get("station_name")) or code
            dist = to_float(row.get("distance_from_origin_km"))
            route_rows.append({
                "train_number": train_number,
                "station_sequence": seq,
                "station_code": code,
                "station_name": name,
                "distance_from_source": dist,
                "distance_from_origin_km": dist,
                "scheduled_arrival": clean_value(row.get("scheduled_arrival")),
                "scheduled_departure": clean_value(row.get("scheduled_departure")),
                "halt_minutes": halt_minutes(row.get("scheduled_arrival"), row.get("scheduled_departure")),
                "is_halt": to_bool(row.get("is_halt")),
            })
        if route_rows:
            routes[train_number] = route_rows
            trains[train_number]["source_station"] = route_rows[0]["station_name"]
            trains[train_number]["destination_station"] = route_rows[-1]["station_name"]

    # Deduplicate history by the target unique key.
    deduped_history = {}
    for item in history:
        key = (item["train_number"], item["journey_date"], item["station_sequence"], item["captured_at"])
        deduped_history[key] = item
    history = list(deduped_history.values())

    all_route_rows = [row for route_rows in routes.values() for row in route_rows]
    missing_station_codes = sorted({r["station_code"] for r in all_route_rows if r["station_code"] not in stations})
    if missing_station_codes:
        raise ValueError(f"Routes reference stations missing from station seed: {missing_station_codes}")

    return {
        "trains": sorted(trains.values(), key=lambda r: r["train_number"]),
        "stations": sorted(stations.values(), key=lambda r: r["station_code"]),
        "routes": all_route_rows,
        "train_history": history,
    }


def batched(rows, size=BATCH_SIZE):
    for index in range(0, len(rows), size):
        yield rows[index:index + size]


def upload_seed(data):
    try:
        from supabase import create_client
    except ImportError as exc:
        raise SystemExit("Missing Python package 'supabase'. Install requirements first.") from exc

    url = os.getenv("SUPABASE_URL", "").strip()
    service_key = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    if not url or not service_key:
        raise SystemExit(
            "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in the repository root .env before seeding."
        )

    client = create_client(url, service_key)

    def upsert_rows(table, rows, on_conflict=None):
        count = 0
        for batch in batched(rows):
            query = client.table(table).upsert(batch, on_conflict=on_conflict)
            response = query.execute()
            count += len(response.data or [])
        print(f"  {table}: {count} rows upserted")
        return count

    print("Uploading seed data...")
    upsert_rows("trains", data["trains"], on_conflict="train_number")
    upsert_rows("stations", data["stations"], on_conflict="station_code")
    upsert_rows("routes", data["routes"], on_conflict="train_number,station_sequence")
    upsert_rows(
        "train_history",
        data["train_history"],
        on_conflict="train_number,journey_date,station_sequence,captured_at",
    )
    print("Seed complete.")


def main():
    parser = argparse.ArgumentParser(description="Seed a fresh Supabase project from local data.")
    parser.add_argument("--dry-run", action="store_true", help="Build and validate seed data without uploading.")
    args = parser.parse_args()

    load_root_env()
    data = build_seed_data()
    counts = {name: len(rows) for name, rows in data.items()}
    print("Seed summary:")
    for name, count in counts.items():
        print(f"  {name}: {count}")

    if args.dry_run:
        print("Dry run complete; no network calls made.")
        return

    upload_seed(data)


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    main()
