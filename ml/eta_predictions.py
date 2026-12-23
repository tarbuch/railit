from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pandas as pd

from ml.inference.predict_single import predict_single

IST = ZoneInfo("Asia/Kolkata")
DEFAULT_SPEED_KMPH = 45.0


def _number(value, default=None):
    if value is None:
        return default
    try:
        if pd.isna(value):
            return default
    except (TypeError, ValueError):
        pass
    try:
        number = float(value)
        return number if pd.notna(number) else default
    except (TypeError, ValueError):
        return default


def _normalize_status(value, is_halt=False):
    aliases = {
        "at-station": "at-station",
        "at_station": "at-station",
        "arrived": "at-station",
        "reached": "at-station",
        "halted": "at-station",
        "stopped": "at-station",
        "departed": "departed",
        "running": "departed",
        "in-transit": "departed",
        "in_transit": "departed",
        "en-route": "departed",
        "moving": "departed",
        "upcoming": "upcoming",
        "yet-to-start": "upcoming",
        "yet_to_start": "upcoming",
        "scheduled": "upcoming",
        "not-started": "upcoming",
    }
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return "at-station" if is_halt else "departed"
    text = str(value).strip().lower()
    if not text:
        return "at-station" if is_halt else "departed"
    if text == "running":
        return "at-station" if is_halt else "departed"
    return aliases.get(text, text)


def _time_features(timestamp):
    parsed = pd.to_datetime(timestamp, utc=True, errors="coerce")
    if pd.isna(parsed):
        parsed = pd.Timestamp(datetime.now(IST))
    else:
        parsed = parsed.tz_convert(IST)
    hour = int(parsed.hour)
    day_of_week = (int(parsed.weekday()) + 1) % 7
    if hour < 6:
        time_period = "night"
    elif hour < 12:
        time_period = "morning"
    elif hour < 18:
        time_period = "afternoon"
    else:
        time_period = "evening"
    return {
        "day_of_week": day_of_week,
        "hour": hour,
        "minute": int(parsed.minute),
        "month": int(parsed.month),
        "time_period": time_period,
        "is_weekend": day_of_week in (0, 6),
    }


class ETAPredictor:
    def predict_live_eta(self, train_history_df):
        """Predicts total delay for the next station using the current snapshot."""
        if train_history_df is None or train_history_df.empty:
            return []

        frame = train_history_df.copy()
        if "captured_at" in frame.columns:
            frame["_captured_sort"] = pd.to_datetime(frame["captured_at"], utc=True, errors="coerce")
            if frame["_captured_sort"].notna().any():
                latest_capture = frame["_captured_sort"].max()
                latest_rows = frame[frame["_captured_sort"] == latest_capture]
                if not latest_rows.empty:
                    frame = latest_rows

        if "station_sequence" in frame.columns:
            frame = frame.sort_values("station_sequence").reset_index(drop=True)

        current_idx = None
        if "is_current_location" in frame.columns:
            matches = frame.index[frame["is_current_location"].astype(str).str.lower().isin(["true", "1"])].tolist()
            if matches:
                current_idx = matches[-1]
        if current_idx is None and "station_status" in frame.columns:
            at_station = frame.index[frame["station_status"].astype(str).str.lower() == "at-station"].tolist()
            if at_station:
                current_idx = at_station[-1]
        if current_idx is None and "station_status" in frame.columns:
            departed = frame.index[frame["station_status"].astype(str).str.lower() == "departed"].tolist()
            if departed:
                current_idx = departed[-1]
        if current_idx is None:
            current_idx = 0

        if current_idx + 1 >= len(frame):
            return []

        current = frame.iloc[current_idx]
        target = frame.iloc[current_idx + 1]
        current_seq = _number(current.get("station_sequence"), 0) or 0
        target_seq = _number(target.get("station_sequence"), 0) or 0
        if target_seq <= current_seq:
            return []

        current_delay = max(0.0, _number(current.get("delay_minutes"), 0.0) or 0.0)
        speed = _number(current.get("speed_kmph"), None)
        speed = speed if speed is not None and speed > 0 else DEFAULT_SPEED_KMPH
        current_dist = _number(current.get("distance_from_origin_km"), 0.0) or 0.0
        target_dist = _number(target.get("distance_from_origin_km"), current_dist) or current_dist
        route_remaining = _number(current.get("distance_remaining_km"), None)
        if route_remaining is None:
            all_distances = [
                d for d in (_number(v) for v in frame.get("distance_from_origin_km", [])) if d is not None
            ]
            route_remaining = max(0.0, (max(all_distances) if all_distances else current_dist) - current_dist)

        horizon = max(0.0, (target_dist - current_dist) / max(10.0, speed) * 60.0)
        is_halt = bool(current.get("is_halt")) if pd.notna(current.get("is_halt")) else False
        station_status = _normalize_status(current.get("station_status") or current.get("running_status"), is_halt)
        running_status = _normalize_status(current.get("running_status") or station_status, is_halt)
        time_features = _time_features(current.get("captured_at"))
        station_code = str(current.get("station_code") or current.get("current_station") or "").strip().upper()
        target_code = str(target.get("station_code") or target.get("current_station") or "").strip().upper()
        train_number = int(_number(current.get("train_number"), 0) or 0)

        features = {
            "train_number": train_number,
            "station_code": station_code,
            "station_sequence": int(current_seq),
            "current_delay_minutes": round(current_delay, 2),
            "current_speed_kmph": round(max(0.0, speed), 2),
            "current_distance_from_origin_km": round(current_dist, 2),
            "current_distance_remaining_km": round(max(0.0, route_remaining), 2),
            "station_status": station_status,
            "running_status": running_status,
            "is_halt": is_halt,
            **time_features,
            "prediction_horizon_minutes": round(horizon, 2),
            "future_station_code": target_code,
            "future_station_sequence": int(target_seq),
            "route_progress": round(current_seq / target_seq if target_seq else 0.0, 6),
            "station_gap": max(0, int(target_seq - current_seq)),
            "delay_horizon_interaction": round(current_delay * horizon, 2),
            "speed_horizon_distance": round(speed * horizon / 60.0, 2),
        }

        prediction_source = "ml_model"
        domain_warnings = []
        predicted_total_delay = current_delay
        if 0 < horizon <= 60:
            result = predict_single(features)
            if result.get("status") == "success":
                predicted_total_delay = float(result["predicted_delay_minutes"])
                domain_warnings = result.get("domain_warnings") or []
            else:
                prediction_source = "heuristic_fallback"
        else:
            prediction_source = "heuristic_fallback"

        target_delay = round(max(0.0, predicted_total_delay), 1)
        delay_change = round(target_delay - current_delay, 1)
        predicted_arrival_dt = datetime.now(IST) + timedelta(minutes=horizon)
        return [{
            "history_id": current.get("history_id"),
            "station_code": current.get("station_code"),
            "current_station": current.get("station_name") or current.get("current_station"),
            "target_station_code": target.get("station_code"),
            "target_station_name": target.get("station_name") or target.get("current_station"),
            "station_sequence": int(current_seq),
            "target_station_sequence": int(target_seq),
            "current_delay_minutes": round(current_delay, 1),
            "predicted_delay_minutes": target_delay,
            "predicted_total_delay_minutes": target_delay,
            "predicted_delay_change_minutes": delay_change,
            "prediction_source": prediction_source,
            "domain_warnings": domain_warnings,
            "effective_speed_kmph": round(speed, 1),
            "distance_remaining_km": round(max(0.0, horizon * speed / 60.0), 1),
            "estimated_arrival_ist": predicted_arrival_dt.strftime("%I:%M %p"),
            "estimated_arrival_iso": predicted_arrival_dt.isoformat(),
        }]
