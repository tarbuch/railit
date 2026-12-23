import json
import math
import sys
from pathlib import Path

import joblib
import pandas as pd

MODELS_DIR = Path(__file__).resolve().parent.parent / "models"
METADATA_PATH = MODELS_DIR / "model_metadata.json"

DEFAULT_FEATURE_NAMES = [
    "train_number",
    "station_code",
    "station_sequence",
    "current_delay_minutes",
    "current_speed_kmph",
    "current_distance_from_origin_km",
    "current_distance_remaining_km",
    "station_status",
    "running_status",
    "is_halt",
    "day_of_week",
    "hour",
    "minute",
    "month",
    "time_period",
    "is_weekend",
    "prediction_horizon_minutes",
    "future_station_code",
    "future_station_sequence",
    "route_progress",
    "station_gap",
    "delay_horizon_interaction",
    "speed_horizon_distance",
]

CATEGORICAL_FEATURES = {
    "station_code",
    "station_status",
    "running_status",
    "is_halt",
    "time_period",
    "is_weekend",
    "future_station_code",
}
BOOLEAN_FEATURES = {"is_halt", "is_weekend"}
ALLOWED_STATUSES = {"at-station", "departed", "upcoming"}
MAX_HORIZON_MINUTES = 60.0


def load_metadata():
    if METADATA_PATH.exists():
        return json.loads(METADATA_PATH.read_text(encoding="utf-8"))
    return {
        "feature_names": DEFAULT_FEATURE_NAMES,
        "target": "target_delay_minutes",
        "prediction_max_delay_minutes": 180.0,
        "training_distribution": {},
    }


METADATA = load_metadata()
FEATURE_NAMES = METADATA.get("feature_names") or DEFAULT_FEATURE_NAMES
_MODEL_CACHE = None
_MODEL_PATH_CACHE = None


def load_rf_model():
    global _MODEL_CACHE, _MODEL_PATH_CACHE
    if _MODEL_CACHE is not None:
        return _MODEL_CACHE

    model_names = []
    if METADATA.get("model_file"):
        model_names.append(METADATA["model_file"])
    model_names.extend([
        "dynamic_train_eta_model.pkl",
        "dynamic_train_eta_realistic_model.pkl",
        "rf_eta_model.joblib",
    ])

    for name in dict.fromkeys(model_names):
        candidate = MODELS_DIR / name
        if candidate.exists():
            try:
                _MODEL_CACHE = joblib.load(candidate)
                _MODEL_PATH_CACHE = candidate
                return _MODEL_CACHE
            except Exception:
                continue
    return None


def _clean_categorical(value):
    return str(value).strip()


def _clean_boolean(value):
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)) and value in (0, 1):
        return bool(value)
    text = str(value).strip().lower()
    if text in {"true", "1", "yes"}:
        return True
    if text in {"false", "0", "no"}:
        return False
    raise ValueError(f"Invalid boolean value: {value!r}")


def _prepare_features(features):
    if not isinstance(features, dict):
        raise ValueError("Features payload must be a JSON object")

    missing = [name for name in FEATURE_NAMES if name not in features]
    if missing:
        raise ValueError(f"Missing required features: {', '.join(missing)}")

    row = {}
    for name in FEATURE_NAMES:
        value = features[name]
        if value is None:
            raise ValueError(f"Feature '{name}' cannot be null")
        if name in BOOLEAN_FEATURES:
            row[name] = _clean_boolean(value)
        elif name in CATEGORICAL_FEATURES:
            row[name] = _clean_categorical(value)
        else:
            number = float(value)
            if not math.isfinite(number):
                raise ValueError(f"Feature '{name}' must be finite")
            row[name] = number
    return row


def _validate_hard(row):
    errors = []
    horizon = row["prediction_horizon_minutes"]
    if horizon <= 0 or horizon > MAX_HORIZON_MINUTES:
        errors.append(f"prediction_horizon_minutes must be in (0, {MAX_HORIZON_MINUTES}]")
    if row["station_status"] not in ALLOWED_STATUSES:
        errors.append(f"Unknown station_status: {row['station_status']}")
    if row["running_status"] not in ALLOWED_STATUSES:
        errors.append(f"Unknown running_status: {row['running_status']}")
    if row["future_station_sequence"] <= row["station_sequence"]:
        errors.append("future_station_sequence must be greater than station_sequence")
    if row["current_delay_minutes"] < 0:
        errors.append("current_delay_minutes must be non-negative")
    if row["current_speed_kmph"] < 0:
        errors.append("current_speed_kmph must be non-negative")
    return errors


def _domain_warnings(row):
    distribution = METADATA.get("training_distribution") or {}
    warnings = []
    for name, bounds in (distribution.get("numeric_ranges") or {}).items():
        if name not in row or len(bounds) != 2:
            continue
        minimum, maximum = bounds
        value = row[name]
        if value < minimum or value > maximum:
            warnings.append(f"{name}={value} outside trained range [{minimum}, {maximum}]")
    for name, allowed in (distribution.get("categorical_values") or {}).items():
        if name not in row:
            continue
        if row[name] not in allowed:
            warnings.append(f"{name}={row[name]!r} not in trained categories {allowed!r}")
    return warnings


def predict_single(features):
    model = load_rf_model()
    if model is None:
        return {
            "status": "error",
            "error": "Model file not found or could not be loaded",
        }

    try:
        row = _prepare_features(features)
    except (TypeError, ValueError) as error:
        return {"status": "error", "error": str(error)}

    hard_errors = _validate_hard(row)
    if hard_errors:
        return {"status": "error", "error": "; ".join(hard_errors)}

    warnings = _domain_warnings(row)

    try:
        model_features = getattr(model, "feature_names_in_", None)
        if model_features is not None and list(model_features) != FEATURE_NAMES:
            return {
                "status": "error",
                "error": "Model feature schema does not match the canonical 23-feature contract",
            }
        X_input = pd.DataFrame([row], columns=FEATURE_NAMES)
        prediction = float(model.predict(X_input)[0])
        if not math.isfinite(prediction):
            return {"status": "error", "error": "Model returned a non-finite prediction"}
        max_prediction = float(METADATA.get("prediction_max_delay_minutes") or 180.0)
        if prediction < 0 or prediction > max_prediction:
            return {
                "status": "error",
                "error": f"Model prediction {prediction:.2f} outside sane range 0-{max_prediction:.0f}",
            }
        rounded = round(prediction, 2)
        return {
            "status": "success",
            "predicted_delay_minutes": rounded,
            "predicted_total_delay_minutes": rounded,
            "target": METADATA.get("target", "target_delay_minutes"),
            "target_semantics": METADATA.get(
                "target_semantics", "Total delay at the future target station; not added delay."
            ),
            "model": "RandomForestRegressor",
            "model_file": _MODEL_PATH_CACHE.name if _MODEL_PATH_CACHE else None,
            "feature_names": FEATURE_NAMES,
            "domain_warnings": warnings,
        }
    except Exception as error:
        return {"status": "error", "error": str(error)}


if __name__ == "__main__":
    try:
        if len(sys.argv) > 1:
            input_data = json.loads(sys.argv[1])
        else:
            raw = sys.stdin.read().strip()
            input_data = json.loads(raw) if raw else {}
        print(json.dumps(predict_single(input_data)))
    except Exception as error:
        print(json.dumps({"status": "error", "error": str(error)}))
