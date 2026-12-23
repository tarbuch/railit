import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getISTTimeFeatures } from '../utils/timeUtils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const metadataPath = path.resolve(__dirname, '../../../ml/models/model_metadata.json');
const MODEL_METADATA = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));

export const ML_FEATURE_NAMES = MODEL_METADATA.feature_names;
export const ML_HORIZON_MAX_MINUTES = 60;

const STATUS_ALIASES = {
  'at-station': 'at-station',
  at_station: 'at-station',
  'at station': 'at-station',
  arrived: 'at-station',
  reached: 'at-station',
  halted: 'at-station',
  stopped: 'at-station',
  departed: 'departed',
  'in-transit': 'departed',
  in_transit: 'departed',
  'en-route': 'departed',
  en_route: 'departed',
  moving: 'departed',
  upcoming: 'upcoming',
  'yet-to-start': 'upcoming',
  yet_to_start: 'upcoming',
  scheduled: 'upcoming',
  'not-started': 'upcoming',
  not_started: 'upcoming'
};

function round(value, digits = 2) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function toFiniteNumber(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function getStationSequence(station) {
  return toFiniteNumber(station?.sequence ?? station?.station_sequence);
}

function getStationCode(station) {
  const code = station?.station_code ?? station?.stationCode ?? '';
  return String(code).trim().toUpperCase();
}

function getStationDistance(station) {
  const candidates = [
    station?.distance_from_source_km,
    station?.distance_from_origin_km,
    station?.distance
  ];
  for (const candidate of candidates) {
    const number = toFiniteNumber(candidate);
    if (number !== null) return number;
  }
  return null;
}

export function normalizeStationStatus(value, { isHalt = false, fallback = null } = {}) {
  const raw = value === null || value === undefined ? '' : String(value).trim().toLowerCase();
  if (raw) {
    if (STATUS_ALIASES[raw]) {
      return { value: STATUS_ALIASES[raw], known: true, inferred: false };
    }
    if (raw === 'running') {
      return { value: isHalt ? 'at-station' : 'departed', known: true, inferred: false };
    }
    return { value: raw, known: false, inferred: false };
  }

  if (fallback) {
    const normalizedFallback = normalizeStationStatus(fallback, { isHalt });
    if (normalizedFallback.known) {
      return { ...normalizedFallback, inferred: true };
    }
  }

  return { value: isHalt ? 'at-station' : 'departed', known: true, inferred: true };
}

export function normalizeRunningStatus(value, { isHalt = false, fallback = null } = {}) {
  const normalized = normalizeStationStatus(value, { isHalt, fallback });
  if (!normalized.known) return normalized;
  if (normalized.value === 'departed' && isHalt) {
    return { ...normalized, value: 'at-station' };
  }
  return normalized;
}

function buildDomainValidation(features, hardErrors) {
  const distribution = MODEL_METADATA.training_distribution || {};
  const domainWarnings = [];

  for (const [name, range] of Object.entries(distribution.numeric_ranges || {})) {
    const value = features[name];
    if (!Number.isFinite(value)) continue;
    const [minimum, maximum] = range;
    if (value < minimum || value > maximum) {
      domainWarnings.push(`${name}=${value} outside trained range [${minimum}, ${maximum}]`);
    }
  }

  for (const [name, allowedValues] of Object.entries(distribution.categorical_values || {})) {
    const value = features[name];
    if (!allowedValues.includes(value)) {
      domainWarnings.push(`${name}=${JSON.stringify(value)} not in trained categories ${JSON.stringify(allowedValues)}`);
    }
  }

  return {
    inDomain: hardErrors.length === 0,
    matchesTrainingDistribution: hardErrors.length === 0 && domainWarnings.length === 0,
    domainErrors: hardErrors,
    domainWarnings
  };
}

export function buildMlFeatures({
  trainNumber,
  currentStation,
  targetStation,
  routeStations = [],
  currentDelayMinutes = 0,
  currentSpeedKmph = 0,
  isHalt = false,
  stationStatus = null,
  runningStatus = null,
  horizonMinutes,
  now = new Date(),
  timeFeatures = null
} = {}) {
  const hardErrors = [];
  const currentCode = getStationCode(currentStation);
  const targetCode = getStationCode(targetStation);
  const currentSeq = getStationSequence(currentStation);
  const targetSeq = getStationSequence(targetStation);
  const numericTrainNumber = toFiniteNumber(trainNumber);

  if (numericTrainNumber === null) hardErrors.push('train_number is not numeric');
  if (!currentCode) hardErrors.push('current station_code is missing');
  if (!targetCode) hardErrors.push('future station_code is missing');
  if (currentSeq === null || currentSeq < 1) hardErrors.push('current station sequence is invalid');
  if (targetSeq === null || targetSeq < 1) hardErrors.push('future station sequence is invalid');
  if (currentSeq !== null && targetSeq !== null && targetSeq <= currentSeq) {
    hardErrors.push('target station is not downstream of current station');
  }

  const delay = toFiniteNumber(currentDelayMinutes, 0);
  const speed = toFiniteNumber(currentSpeedKmph, 0);
  if (!Number.isFinite(delay) || delay < 0) hardErrors.push('current delay must be a non-negative number');
  if (!Number.isFinite(speed) || speed < 0) hardErrors.push('current speed must be a non-negative number');

  const currentDistance = getStationDistance(currentStation);
  if (currentDistance === null) hardErrors.push('current distance from origin is invalid');
  const routeDistances = (Array.isArray(routeStations) ? routeStations : [])
    .map(getStationDistance)
    .filter((value) => value !== null);
  const terminusDistance = routeDistances.length > 0 ? Math.max(...routeDistances) : null;
  if (terminusDistance === null) hardErrors.push('route terminus distance is invalid');
  if (currentDistance !== null && terminusDistance !== null && terminusDistance < currentDistance) {
    hardErrors.push('route terminus distance is behind current position');
  }

  const rawHorizon = toFiniteNumber(horizonMinutes);
  if (rawHorizon === null || rawHorizon <= 0) hardErrors.push('prediction horizon must be positive');
  if (rawHorizon !== null && rawHorizon > ML_HORIZON_MAX_MINUTES) {
    hardErrors.push(`prediction horizon ${round(rawHorizon)} exceeds ${ML_HORIZON_MAX_MINUTES} minutes`);
  }

  const stationStatusResult = normalizeStationStatus(stationStatus, {
    isHalt,
    fallback: currentStation?.status ?? currentStation?.station_status ?? currentStation?.running_status ?? null
  });
  const runningStatusResult = normalizeRunningStatus(runningStatus, {
    isHalt,
    fallback: stationStatusResult.value
  });

  if (!stationStatusResult.known) hardErrors.push(`unknown station_status: ${stationStatusResult.value}`);
  if (!runningStatusResult.known) hardErrors.push(`unknown running_status: ${runningStatusResult.value}`);

  const ist = timeFeatures || getISTTimeFeatures(now);

  const safeCurrentSeq = currentSeq ?? 0;
  const safeTargetSeq = targetSeq ?? 0;
  const safeCurrentDistance = currentDistance ?? 0;
  const safeTerminusDistance = terminusDistance ?? safeCurrentDistance;
  const remainingToTerminus = Math.max(0, safeTerminusDistance - safeCurrentDistance);
  const horizonValue = rawHorizon === null ? 0 : Math.max(0.01, round(rawHorizon));
  const speedValue = Math.max(0, speed);
  const delayValue = Math.max(0, delay);
  const stationGap = Math.max(0, safeTargetSeq - safeCurrentSeq);
  const routeProgress = safeTargetSeq > 0 ? safeCurrentSeq / safeTargetSeq : 0;

  const features = {
    train_number: numericTrainNumber === null ? 0 : Math.trunc(numericTrainNumber),
    station_code: currentCode,
    station_sequence: Math.trunc(safeCurrentSeq),
    current_delay_minutes: round(delayValue),
    current_speed_kmph: round(speedValue),
    current_distance_from_origin_km: round(safeCurrentDistance),
    current_distance_remaining_km: round(remainingToTerminus),
    station_status: stationStatusResult.value,
    running_status: runningStatusResult.value,
    is_halt: Boolean(isHalt),
    day_of_week: ist.day_of_week,
    hour: ist.hour,
    minute: ist.minute,
    month: ist.month,
    time_period: ist.time_period,
    is_weekend: Boolean(ist.is_weekend),
    prediction_horizon_minutes: horizonValue,
    future_station_code: targetCode,
    future_station_sequence: Math.trunc(safeTargetSeq),
    route_progress: round(routeProgress, 6),
    station_gap: stationGap,
    delay_horizon_interaction: round(delayValue * horizonValue),
    speed_horizon_distance: round((speedValue * horizonValue) / 60)
  };

  const validation = buildDomainValidation(features, hardErrors);

  return {
    features,
    validation
  };
}

export function getModelMetadata() {
  return MODEL_METADATA;
}
