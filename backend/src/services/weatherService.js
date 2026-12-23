/**
 * Open-Meteo Forecast API Weather Service.
 * Provides zero-key live and arrival-time forecast weather assessment
 * (visibility/fog, precipitation/rain, wind) along train corridors.
 */

import config from '../config/env.js';
import logger from '../utils/logger.js';
import { LRUCache } from '../utils/cache.js';

const OPEN_METEO_BASE_URL = 'https://api.open-meteo.com/v1/forecast';

const weatherCache = new LRUCache({
  maxSize: 500,
  defaultTTL: config.WEATHER_CACHE_TTL_MS || 900000
});

const SEVERITY_RANK = {
  nominal: 0,
  low: 1,
  medium: 2,
  high: 3
};

/**
 * Maps WMO weather codes to concise railway-friendly descriptions.
 * @param {number|null|undefined} code
 * @returns {string}
 */
export function describeWmoWeatherCode(code) {
  const numeric = Number(code);
  if (!Number.isFinite(numeric)) return 'Unknown';
  if (numeric === 0) return 'Clear';
  if ([1, 2, 3].includes(numeric)) return 'Partly Cloudy';
  if ([45, 48].includes(numeric)) return 'Fog';
  if ([51, 53, 55, 56, 57].includes(numeric)) return 'Drizzle';
  if ([61, 80].includes(numeric)) return 'Light Rain';
  if ([63, 81].includes(numeric)) return 'Moderate Rain';
  if ([65, 82].includes(numeric)) return 'Heavy Rain';
  if ([66, 67].includes(numeric)) return 'Freezing Rain';
  if ([71, 73, 75, 77, 85, 86].includes(numeric)) return 'Snow';
  if ([95, 96, 99].includes(numeric)) return 'Thunderstorm';
  return 'Variable';
}

function toFiniteOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/**
 * Evaluates a single weather snapshot (current or hourly forecast slot)
 * for railway operational impact.
 * @param {object} snapshot
 * @returns {object|null}
 */
export function assessWeatherSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return null;

  const visibilityMeters = toFiniteOrNull(snapshot.visibility);
  const rainMm = toFiniteOrNull(snapshot.rain) ?? 0;
  const precipitationMm = toFiniteOrNull(snapshot.precipitation) ?? rainMm;
  const windSpeedKmph = toFiniteOrNull(snapshot.wind_speed_10m) ?? 0;
  const windGustKmph = toFiniteOrNull(snapshot.wind_gusts_10m) ?? windSpeedKmph;
  const weatherCode = toFiniteOrNull(snapshot.weather_code);
  const temperatureC = toFiniteOrNull(snapshot.temperature_2m);

  let severity = 'nominal';
  let condition = describeWmoWeatherCode(weatherCode);
  let maxSpeedKmph = null;
  let delayPer100Km = 0;
  let advisory = 'Clear corridor weather; normal sectional speeds permitted.';

  if (visibilityMeters !== null && visibilityMeters < 200) {
    severity = 'high';
    condition = 'Dense Fog';
    maxSpeedKmph = 55;
    delayPer100Km = 8;
    advisory = `Dense fog (${Math.round(visibilityMeters)} m visibility) requires fog caution speed cap (${maxSpeedKmph} km/h).`;
  } else if ([95, 96, 99].includes(weatherCode)) {
    severity = 'high';
    condition = 'Thunderstorm';
    maxSpeedKmph = 75;
    delayPer100Km = 6;
    advisory = `Thunderstorm activity along route; speed capped at ${maxSpeedKmph} km/h for OHE/track safety.`;
  } else if (rainMm >= 7.5 || precipitationMm >= 7.5 || [65, 82].includes(weatherCode)) {
    severity = 'high';
    condition = 'Heavy Rain';
    maxSpeedKmph = 75;
    delayPer100Km = 5;
    advisory = `Heavy rainfall (${Math.max(rainMm, precipitationMm).toFixed(1)} mm/h); monsoon caution speed cap (${maxSpeedKmph} km/h).`;
  } else if ((visibilityMeters !== null && visibilityMeters < 500) || weatherCode === 45 || weatherCode === 48) {
    severity = 'high';
    condition = 'Fog';
    maxSpeedKmph = 70;
    delayPer100Km = 5;
    const visText = visibilityMeters !== null ? `${Math.round(visibilityMeters)} m` : 'low';
    advisory = `Fog (${visText} visibility) ahead; signal-approach caution speed cap (${maxSpeedKmph} km/h).`;
  } else if (visibilityMeters !== null && visibilityMeters < 1000) {
    severity = 'medium';
    condition = 'Mist / Low Visibility';
    maxSpeedKmph = 85;
    delayPer100Km = 2.5;
    advisory = `Reduced visibility (${Math.round(visibilityMeters)} m); moderate caution cap (${maxSpeedKmph} km/h).`;
  } else if (windGustKmph >= 60 || windSpeedKmph >= 45) {
    severity = 'medium';
    condition = 'High Winds';
    maxSpeedKmph = 80;
    delayPer100Km = 3;
    advisory = `Strong wind gusts (${Math.round(Math.max(windGustKmph, windSpeedKmph))} km/h); caution speed cap (${maxSpeedKmph} km/h).`;
  } else if (rainMm >= 2.5 || precipitationMm >= 2.5 || [63, 81].includes(weatherCode)) {
    severity = 'medium';
    condition = 'Moderate Rain';
    maxSpeedKmph = 90;
    delayPer100Km = 2;
    advisory = `Moderate rain (${Math.max(rainMm, precipitationMm).toFixed(1)} mm/h); cautious braking margin (${maxSpeedKmph} km/h cap).`;
  } else if (rainMm > 0.2 || precipitationMm > 0.2 || [51, 53, 55, 61, 80].includes(weatherCode)) {
    severity = 'low';
    condition = 'Light Rain';
  }

  return {
    severity,
    condition,
    advisory,
    maxSpeedKmph,
    delayPer100Km,
    temperature_c: temperatureC !== null ? Number(temperatureC.toFixed(1)) : null,
    visibility_m: visibilityMeters !== null ? Math.round(visibilityMeters) : null,
    rain_mm: Number(Math.max(rainMm, precipitationMm).toFixed(1)),
    wind_speed_kmph: Number(windSpeedKmph.toFixed(1)),
    wind_gusts_kmph: Number(windGustKmph.toFixed(1)),
    weather_code: weatherCode
  };
}

/**
 * Selects the hourly Open-Meteo slot closest to targetTime from an Open-Meteo response.
 * Falls back to `current` if hourly arrays are missing.
 * @param {object} apiPayload
 * @param {Date|string|number|null} targetTime
 * @returns {object|null}
 */
export function selectForecastSnapshot(apiPayload, targetTime = null) {
  if (!apiPayload || typeof apiPayload !== 'object') return null;

  const hourly = apiPayload.hourly;
  if (targetTime && hourly && Array.isArray(hourly.time) && hourly.time.length > 0) {
    const targetMs = new Date(targetTime).getTime();
    if (Number.isFinite(targetMs)) {
      let bestIdx = -1;
      let bestDiff = Infinity;

      for (let i = 0; i < hourly.time.length; i++) {
        const rawTime = String(hourly.time[i]);
        const isoTime = rawTime.endsWith('Z') || rawTime.includes('+') ? rawTime : `${rawTime}Z`;
        const slotMs = new Date(isoTime).getTime();
        if (!Number.isFinite(slotMs)) continue;
        const diff = Math.abs(slotMs - targetMs);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestIdx = i;
        }
      }

      if (bestIdx !== -1 && bestDiff <= 3 * 3600 * 1000) {
        return {
          time: hourly.time[bestIdx],
          temperature_2m: hourly.temperature_2m?.[bestIdx],
          precipitation: hourly.precipitation?.[bestIdx],
          rain: hourly.rain?.[bestIdx],
          weather_code: hourly.weather_code?.[bestIdx],
          wind_speed_10m: hourly.wind_speed_10m?.[bestIdx],
          wind_gusts_10m: hourly.wind_gusts_10m?.[bestIdx],
          visibility: hourly.visibility?.[bestIdx]
        };
      }
    }
  }

  return apiPayload.current || null;
}

/**
 * Fetches Open-Meteo forecast for a geographic coordinate with LRU caching.
 * @param {number} lat
 * @param {number} lon
 * @param {object} [options]
 * @returns {Promise<object|null>}
 */
export async function fetchOpenMeteoForecast(lat, lon, options = {}) {
  const latitude = Number(lat);
  const longitude = Number(lon);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || (latitude === 0 && longitude === 0)) {
    return null;
  }

  const hasCustomFetch = typeof options.fetchImpl === 'function';
  if (!hasCustomFetch && (config.WEATHER_ENABLED === false || config.NODE_ENV === 'test')) {
    return null;
  }

  const cache = options.cache || weatherCache;
  const cacheKey = `weather:${latitude.toFixed(2)}:${longitude.toFixed(2)}`;
  const cached = cache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const params = new URLSearchParams({
    latitude: latitude.toFixed(4),
    longitude: longitude.toFixed(4),
    current: 'temperature_2m,precipitation,rain,weather_code,wind_speed_10m,wind_gusts_10m,visibility',
    hourly: 'temperature_2m,precipitation,rain,weather_code,wind_speed_10m,wind_gusts_10m,visibility',
    forecast_days: '2',
    timezone: 'UTC'
  });

  const url = `${OPEN_METEO_BASE_URL}?${params.toString()}`;
  const fetchFn = options.fetchImpl || fetch;
  const timeoutMs = options.timeoutMs || config.WEATHER_TIMEOUT_MS || 3000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchFn(url, {
      method: 'GET',
      signal: controller.signal
    });

    if (!response.ok) {
      logger.debug(`Open-Meteo returned HTTP ${response.status}`);
      return null;
    }

    const data = await response.json();
    if (!data || (!data.current && !data.hourly)) {
      return null;
    }

    cache.set(cacheKey, data);
    return data;
  } catch (error) {
    logger.debug(`Open-Meteo weather lookup unavailable: ${error.message}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Combines current-location and target-station Open-Meteo conditions
 * into a route weather impact object for ETA calculation & UI display.
 * @param {object} params
 * @returns {Promise<object|null>}
 */
export async function getRouteWeatherImpact({
  currentLat,
  currentLon,
  targetLat = null,
  targetLon = null,
  distanceRemainingKm = 0,
  estimatedTargetArrival = null,
  fetchImpl = null,
  cache = null
} = {}) {
  const sameGrid =
    Number.isFinite(Number(currentLat)) &&
    Number.isFinite(Number(currentLon)) &&
    Number.isFinite(Number(targetLat)) &&
    Number.isFinite(Number(targetLon)) &&
    Number(currentLat).toFixed(2) === Number(targetLat).toFixed(2) &&
    Number(currentLon).toFixed(2) === Number(targetLon).toFixed(2);

  const [currentPayload, targetPayload] = await Promise.all([
    fetchOpenMeteoForecast(currentLat, currentLon, { fetchImpl, cache }),
    sameGrid
      ? Promise.resolve(null)
      : fetchOpenMeteoForecast(targetLat, targetLon, { fetchImpl, cache })
  ]);

  const effectiveTargetPayload = sameGrid ? currentPayload : targetPayload;
  const currentAssessment = assessWeatherSnapshot(selectForecastSnapshot(currentPayload, null));
  const targetAssessment = assessWeatherSnapshot(
    selectForecastSnapshot(effectiveTargetPayload, estimatedTargetArrival)
  );

  if (!currentAssessment && !targetAssessment) {
    return null;
  }

  const candidates = [currentAssessment, targetAssessment].filter(Boolean);
  let dominant = candidates[0];
  for (const candidate of candidates) {
    if (SEVERITY_RANK[candidate.severity] > SEVERITY_RANK[dominant.severity]) {
      dominant = candidate;
    }
  }

  const speedCaps = candidates
    .map(c => c.maxSpeedKmph)
    .filter(s => Number.isFinite(s) && s > 0);
  const maxSpeedKmph = speedCaps.length > 0 ? Math.min(...speedCaps) : null;

  const maxDelayRate = Math.max(...candidates.map(c => c.delayPer100Km || 0));
  const effectiveDistance = Math.max(0, Number(distanceRemainingKm) || 0);
  let delayPenaltyMinutes = 0;
  if (maxDelayRate > 0 && effectiveDistance > 0) {
    const rawPenalty = (Math.min(effectiveDistance, 500) / 100) * maxDelayRate;
    delayPenaltyMinutes = Math.min(35, Math.max(dominant.severity === 'high' ? 3 : 2, Math.round(rawPenalty)));
  }

  return {
    provider: 'open-meteo',
    severity: dominant.severity,
    condition: dominant.condition,
    summary: dominant.advisory,
    maxSpeedKmph,
    delayPenaltyMinutes,
    current: currentAssessment,
    target: targetAssessment
  };
}

export function clearWeatherCache() {
  weatherCache.clear();
}
