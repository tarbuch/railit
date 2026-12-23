/**
 * High-Level ETA Service with ML Integration, Caching, and Supabase Persistence.
 * Orchestrates live API telemetry, Python Random Forest inference, and DB state.
 */

import config from '../config/env.js';
import { fetchWithRetry } from '../utils/apiClient.js';
import logger from '../utils/logger.js';
import { etaCache, LRUCache } from '../utils/cache.js';
import { calculateDynamicETA } from './etaEngine.js';
import { getRouteWeatherImpact } from './weatherService.js';
import { resolveCoordinates, interpolateMissingRouteCoordinates } from '../utils/stationMaster.js';
import * as trainService from './trainService.js';

const RAILRADAR_BASE_URL = 'https://railradar.in/api/v1';

/**
 * Normalizes a RailRadar live route array and resolves missing station coordinates
 * using train source/destination coords and the 8,997-station master catalog.
 * @param {object} liveData
 * @param {string} trainNumber
 * @returns {Array<object>}
 */
export function normalizeLiveRoute(liveData, trainNumber) {
  if (!liveData || !Array.isArray(liveData.route)) {
    return [];
  }

  const source = liveData.train?.source;
  const destination = liveData.train?.destination;
  const sourceCode = source?.code ? String(source.code).trim().toUpperCase() : null;
  const destCode = destination?.code ? String(destination.code).trim().toUpperCase() : null;

  const mapped = liveData.route.map((s, idx) => {
    const code = String(s.stationCode || s.station_code || '').trim();
    const upperCode = code.toUpperCase();

    let rawLat = s.latitude ?? s.lat ?? null;
    let rawLon = s.longitude ?? s.lng ?? s.lon ?? null;

    if ((rawLat == null || rawLon == null) && upperCode && upperCode === sourceCode) {
      rawLat = source.lat ?? source.latitude ?? rawLat;
      rawLon = source.lng ?? source.lon ?? source.longitude ?? rawLon;
    }
    if ((rawLat == null || rawLon == null) && upperCode && upperCode === destCode) {
      rawLat = destination.lat ?? destination.latitude ?? rawLat;
      rawLon = destination.lng ?? destination.lon ?? destination.longitude ?? rawLon;
    }

    const coords = resolveCoordinates(code, rawLat, rawLon);

    return {
      ...s,
      train_number: trainNumber,
      sequence: s.sequence || idx + 1,
      station_sequence: s.sequence || idx + 1,
      station_code: code,
      stationCode: code,
      station_name: s.stationName || s.station_name,
      stationName: s.stationName || s.station_name,
      distance: Number(s.distance ?? s.distanceFromOriginKm ?? s.distance_from_source_km ?? 0),
      distance_from_origin_km: Number(s.distance ?? s.distanceFromOriginKm ?? s.distance_from_source_km ?? 0),
      distance_from_source_km: Number(s.distance ?? s.distanceFromOriginKm ?? s.distance_from_source_km ?? 0),
      scheduled_arrival: s.scheduledArrival,
      scheduled_departure: s.scheduledDeparture,
      latitude: coords.latitude,
      longitude: coords.longitude,
      is_halt: s.isHalt,
      status: s.status,
      running_status: s.status || liveData.status || null,
      speed_to_next_station_kmph: Number(s.speedToNextStationKmph ?? 0)
    };
  });

  return interpolateMissingRouteCoordinates(mapped);
}

/**
 * Enriches raw RailRadar live payload with resolved coordinates on route and currentLocation.
 * @param {object|null} liveData
 * @param {string} trainNumber
 * @returns {object|null}
 */
export function enrichLivePayload(liveData, trainNumber) {
  if (!liveData) return null;

  const enrichedRoute = normalizeLiveRoute(liveData, trainNumber);
  const loc = liveData.currentLocation || null;
  let enrichedLoc = loc;

  if (loc) {
    const locCode = loc.stationCode || loc.station_code || '';
    const matchedStation = enrichedRoute.find(
      s =>
        (s.station_code && locCode && s.station_code.toUpperCase() === String(locCode).toUpperCase()) ||
        (loc.sequence !== undefined && Number(s.sequence) === Number(loc.sequence))
    );
    const locCoords = resolveCoordinates(
      locCode,
      loc.latitude ?? loc.lat ?? matchedStation?.latitude,
      loc.longitude ?? loc.lng ?? loc.lon ?? matchedStation?.longitude
    );
    enrichedLoc = {
      ...loc,
      latitude: locCoords.latitude,
      longitude: locCoords.longitude
    };
  }

  return {
    ...liveData,
    currentLocation: enrichedLoc,
    route: enrichedRoute
  };
}

/**
 * Fetches live telemetry data from RailRadar API.
 * @param {string} trainNumber 
 * @returns {Promise<object|null>}
 */
export async function fetchLiveTrainData(trainNumber) {
  const apiKey = config.RAILRADAR_API_KEY;
  if (!apiKey) {
    logger.debug('RAILRADAR_API_KEY not configured - skipping live external API');
    return null;
  }

  try {
    const response = await fetchWithRetry(`${RAILRADAR_BASE_URL}/trains/${trainNumber}/live`, {
      headers: {
        Authorization: `Bearer ${apiKey}`
      },
      timeout: 4000,
      retries: 2
    });
    return response.data?.data || null;
  } catch (error) {
    logger.warn(`RailRadar API unavailable for train ${trainNumber}: ${error.message}`);
    return null;
  }
}

/**
 * Predicts dynamic ETA for a specific target station or final terminus.
 * Integrates Python Random Forest ML model and persists results to Supabase.
 * 
 * @param {string} trainNumber 
 * @param {string} [journeyDate] 
 * @param {string} [targetStationCode] 
 * @param {number} [targetStationSequence] 
 * @returns {Promise<object>}
 */
export async function predictETA(trainNumber, journeyDate, targetStationCode, targetStationSequence) {
  const cleanTrainNo = String(trainNumber).trim();
  const todayStr = new Date().toISOString().split('T')[0];
  const today = journeyDate || todayStr;
  const isFuture = Boolean(journeyDate && journeyDate > todayStr);

  // 0. Future Journey Date: Return Scheduled Timetable Projection
  if (isFuture) {
    const dbRoute = await trainService.getStationsByRoute(cleanTrainNo, today);
    const route = trainService.enrichStationsWithCoordinates(dbRoute);
    const originStation = route[0] || {};
    const terminusStation = route[route.length - 1] || {};
    const totalDist = Number(terminusStation.distance_from_source_km || terminusStation.distance || 0);

    const targetStation = targetStationCode 
      ? (route.find(s => s.station_code?.toUpperCase() === targetStationCode.toUpperCase()) || terminusStation)
      : terminusStation;

    return {
      train_number: cleanTrainNo,
      journey_date: today,
      running_status: 'YET_TO_START',
      status: 'SCHEDULED',
      progress_percent: 0,
      current_station: {
        code: originStation.station_code,
        name: originStation.station_name,
        sequence: 1,
        distance_from_source_km: 0
      },
      target_station: {
        code: targetStation.station_code,
        name: targetStation.station_name,
        sequence: targetStation.sequence,
        distance_from_source_km: targetStation.distance_from_source_km || 0
      },
      current_delay_minutes: 0,
      predicted_delay_minutes: 0,
      current_speed_kmph: 0,
      effective_speed_kmph: 0,
      distance_remaining_km: totalDist,
      stations_remaining: route.length,
      travel_time_minutes: 0,
      estimated_arrival: targetStation.scheduled_arrival || '00:00',
      scheduled_arrival: targetStation.scheduled_arrival || '00:00',
      formatted_eta: targetStation.scheduled_arrival || '--:--',
      status_message: `Scheduled to depart from ${originStation.station_name || originStation.station_code} on ${originStation.scheduled_departure || 'Scheduled Time'}`,
      is_live_telemetry: false,
      is_future_schedule: true,
      confidence: 'HIGH (Timetable Projection)',
      delay_explanation: {
        root_cause: 'Scheduled Run',
        explanation: `Train is scheduled for a future run on ${today}. Official timetable schedule active.`,
        severity: 'nominal',
        summary: 'Future schedule.'
      }
    };
  }

  // 1. Check if live data is available from RailRadar API
  let liveData = await fetchLiveTrainData(cleanTrainNo);

  let route = [];
  let currentStation = null;
  let targetStation = null;
  let currentDelay = 0;
  let currentSpeed = 0;
  let isHalt = false;
  let trainGpsLocation = null;
  let runningStatus = null;
  let stationStatus = null;

  if (liveData && Array.isArray(liveData.route) && liveData.route.length > 0) {
    route = normalizeLiveRoute(liveData, cleanTrainNo);

    const loc = liveData.currentLocation || {};
    currentDelay = Number(liveData.delayMinutes ?? loc.delayMinutes ?? 0);
    isHalt = Boolean(loc.isHalt);

    if (loc.latitude && loc.longitude) {
      trainGpsLocation = { lat: Number(loc.latitude), lon: Number(loc.longitude) };
    }

    currentStation = route.find(s =>
      (s.station_code && loc.stationCode && s.station_code.toUpperCase() === String(loc.stationCode).toUpperCase()) ||
      (Number(s.sequence) === Number(loc.sequence))
    ) || route[0];

    const locSpeed = Number(loc.speedToNextStationKmph ?? 0);
    currentSpeed = Number.isFinite(locSpeed) && locSpeed > 0
      ? locSpeed
      : Number(currentStation?.speed_to_next_station_kmph || 0);

    runningStatus = liveData.status || currentStation?.running_status || null;
    stationStatus = currentStation?.status || currentStation?.station_status || null;

    // Persist live status to Supabase DB
    trainService.upsertCurrentStatus({
      train_number: cleanTrainNo,
      journey_date: today,
      current_station_code: currentStation.station_code,
      current_station_name: currentStation.station_name,
      current_station_sequence: currentStation.sequence,
      delay_minutes: currentDelay,
      speed_kmph: currentSpeed,
      latitude: loc.latitude,
      longitude: loc.longitude,
      is_halt: isHalt,
      captured_at: new Date().toISOString()
    }).catch(err => logger.debug(`Live status persist error: ${err.message}`));

  } else {
    // 2. Fallback to Supabase Database Realtime and Route Data
    const [realtimeStatus, dbRoute] = await Promise.all([
      trainService.getCurrentStatusByTrain(cleanTrainNo, today),
      trainService.getStationsByRoute(cleanTrainNo, today)
    ]);

    if (dbRoute && dbRoute.length > 0) {
      route = dbRoute.map(s => ({
        ...s,
        train_number: cleanTrainNo,
        distance_from_source_km: Number(s.distance_from_source_km ?? s.distance_from_origin_km ?? s.distance ?? 0)
      }));
      currentDelay = Number(realtimeStatus?.delay_minutes || 0);
      isHalt = Boolean(realtimeStatus?.is_halt);

      if (realtimeStatus?.latitude && realtimeStatus?.longitude) {
        trainGpsLocation = {
          lat: Number(realtimeStatus.latitude),
          lon: Number(realtimeStatus.longitude)
        };
      }

      if (realtimeStatus?.current_station_sequence) {
        currentStation = route.find(s => Number(s.sequence) === Number(realtimeStatus.current_station_sequence));
      }

      if (!currentStation && realtimeStatus?.current_station_code) {
        currentStation = route.find(s => s.station_code === realtimeStatus.current_station_code);
      }

      if (!currentStation) {
        currentStation = route.find(s => s.is_current_location) || route[0];
      }

      currentSpeed = Number(realtimeStatus?.speed_kmph || currentStation?.speed_kmph || 0);
      runningStatus = realtimeStatus?.running_status || realtimeStatus?.status || currentStation?.running_status || null;
      stationStatus = currentStation?.station_status || currentStation?.status || null;
    }
  }

  if (!route.length || !currentStation) {
    throw new Error(`No route or telemetry available for train ${cleanTrainNo}`);
  }

  // 3. Find target station or default to final terminus station
  if (targetStationCode) {
    const code = String(targetStationCode).trim().toUpperCase();
    targetStation = route.find(s => s.station_code && s.station_code.toUpperCase() === code);
  } else if (targetStationSequence !== undefined) {
    targetStation = route.find(s => Number(s.sequence) === Number(targetStationSequence));
  }

  if (!targetStation) {
    targetStation = route[route.length - 1];
  }

  // 4. In-Memory Cache Lookup
  const cacheKey = LRUCache.generateETAKey(
    cleanTrainNo,
    today,
    targetStation.station_code || targetStation.sequence,
    currentStation.station_code || currentStation.sequence,
    currentSpeed,
    currentDelay
  );

  const cachedETA = etaCache.get(cacheKey);
  if (cachedETA) {
    logger.debug(`Cache hit for ${cacheKey}`);
    return {
      ...cachedETA,
      cached: true
    };
  }

  // 5. Fetch live & arrival-hour Open-Meteo weather along route (graceful null fallback)
  const currentCoords = trainGpsLocation || resolveCoordinates(currentStation.station_code, currentStation.latitude, currentStation.longitude);
  const targetCoords = resolveCoordinates(targetStation.station_code, targetStation.latitude, targetStation.longitude);
  const approxDistKm = Math.max(
    0,
    Number(targetStation.distance_from_source_km ?? targetStation.distance_from_origin_km ?? targetStation.distance ?? 0) -
    Number(currentStation.distance_from_source_km ?? currentStation.distance_from_origin_km ?? currentStation.distance ?? 0)
  );
  const approxSpeed = currentSpeed > 0 ? currentSpeed : 75;
  const approxArrival = new Date(Date.now() + (approxDistKm / approxSpeed) * 3600000);

  const weatherImpact = await getRouteWeatherImpact({
    currentLat: currentCoords?.lat ?? currentCoords?.latitude,
    currentLon: currentCoords?.lon ?? currentCoords?.longitude,
    targetLat: targetCoords?.latitude,
    targetLon: targetCoords?.longitude,
    distanceRemainingKm: approxDistKm,
    estimatedTargetArrival: approxArrival
  });

  // 6. Compute Dynamic ETA using Physics-based Kinematic Engine + ML integration + Weather
  const etaResult = await calculateDynamicETA({
    currentStation,
    targetStation,
    routeStations: route,
    currentSpeedKmph: currentSpeed,
    currentDelayMinutes: currentDelay,
    trainGpsLocation,
    isHalt,
    trainNumber: cleanTrainNo,
    stationStatus,
    runningStatus,
    enableMl: config.ML_ENABLED,
    weatherImpact
  });

  const responsePayload = {
    train_number: cleanTrainNo,
    journey_date: today,
    is_live_telemetry: Boolean(liveData),
    cached: false,
    ...etaResult
  };

  // 7. Supabase DB Persistence for Historical Analytics
  trainService.upsertPrediction(responsePayload).catch(err => {
    logger.debug(`Supabase prediction upsert note: ${err.message}`);
  });

  // Cache computation in LRU
  etaCache.set(cacheKey, responsePayload, config.CACHE_TTL_MS);

  return responsePayload;
}

/**
 * Predicts dynamic ETA for ALL downstream stations along the route.
 * @param {string} trainNumber 
 * @param {string} [journeyDate] 
 * @returns {Promise<object>}
 */
export async function predictRouteETA(trainNumber, journeyDate) {
  const cleanTrainNo = String(trainNumber).trim();
  const today = journeyDate || new Date().toISOString().split('T')[0];

  let liveData = await fetchLiveTrainData(cleanTrainNo);
  let route = [];
  let currentStation = null;
  let currentDelay = 0;
  let currentSpeed = 0;
  let isHalt = false;
  let trainGpsLocation = null;
  let runningStatus = null;
  let stationStatus = null;

  if (liveData && Array.isArray(liveData.route) && liveData.route.length > 0) {
    route = normalizeLiveRoute(liveData, cleanTrainNo);

    const loc = liveData.currentLocation || {};
    currentDelay = Number(liveData.delayMinutes ?? loc.delayMinutes ?? 0);
    isHalt = Boolean(loc.isHalt);

    if (loc.latitude && loc.longitude) {
      trainGpsLocation = { lat: Number(loc.latitude), lon: Number(loc.longitude) };
    }

    currentStation = route.find(s =>
      (s.station_code && loc.stationCode && s.station_code.toUpperCase() === String(loc.stationCode).toUpperCase()) ||
      (Number(s.sequence) === Number(loc.sequence))
    ) || route[0];

    const locSpeed = Number(loc.speedToNextStationKmph ?? 0);
    currentSpeed = Number.isFinite(locSpeed) && locSpeed > 0
      ? locSpeed
      : Number(currentStation?.speed_to_next_station_kmph || 0);

    runningStatus = liveData.status || currentStation?.running_status || null;
    stationStatus = currentStation?.status || currentStation?.station_status || null;
  } else {
    const [realtimeStatus, dbRoute] = await Promise.all([
      trainService.getCurrentStatusByTrain(cleanTrainNo, today),
      trainService.getStationsByRoute(cleanTrainNo, today)
    ]);

    if (dbRoute && dbRoute.length > 0) {
      route = dbRoute.map(s => ({
        ...s,
        train_number: cleanTrainNo,
        distance_from_source_km: Number(s.distance_from_source_km ?? s.distance_from_origin_km ?? s.distance ?? 0)
      }));
      currentDelay = Number(realtimeStatus?.delay_minutes || 0);
      isHalt = Boolean(realtimeStatus?.is_halt);

      if (realtimeStatus?.latitude && realtimeStatus?.longitude) {
        trainGpsLocation = {
          lat: Number(realtimeStatus.latitude),
          lon: Number(realtimeStatus.longitude)
        };
      }

      if (realtimeStatus?.current_station_sequence) {
        currentStation = route.find(s => Number(s.sequence) === Number(realtimeStatus.current_station_sequence));
      }
      if (!currentStation) {
        currentStation = route.find(s => s.is_current_location) || route[0];
      }

      currentSpeed = Number(realtimeStatus?.speed_kmph || currentStation?.speed_kmph || 0);
      runningStatus = realtimeStatus?.running_status || realtimeStatus?.status || currentStation?.running_status || null;
      stationStatus = currentStation?.station_status || currentStation?.status || null;
    }
  }

  if (!route.length || !currentStation) {
    throw new Error(`No route found for train ${cleanTrainNo}`);
  }

  const currentSeq = Number(currentStation.sequence ?? currentStation.station_sequence);
  const downstreamStations = route.filter(s => Number(s.sequence ?? s.station_sequence) > currentSeq);
  const currentCoords = trainGpsLocation || resolveCoordinates(currentStation.station_code, currentStation.latitude, currentStation.longitude);
  const terminusStation = downstreamStations[downstreamStations.length - 1] || currentStation;
  const terminusCoords = resolveCoordinates(terminusStation.station_code, terminusStation.latitude, terminusStation.longitude);
  const totalRouteRemKm = Math.max(
    0,
    Number(terminusStation.distance_from_source_km ?? terminusStation.distance ?? 0) -
    Number(currentStation.distance_from_source_km ?? currentStation.distance ?? 0)
  );
  const routeWeather = await getRouteWeatherImpact({
    currentLat: currentCoords?.lat ?? currentCoords?.latitude,
    currentLon: currentCoords?.lon ?? currentCoords?.longitude,
    targetLat: terminusCoords?.latitude,
    targetLon: terminusCoords?.longitude,
    distanceRemainingKm: totalRouteRemKm
  });

  const downstreamPredictions = await Promise.all(downstreamStations.map(targetStation => {
    const hopDist = Math.max(
      0,
      Number(targetStation.distance_from_source_km ?? targetStation.distance ?? 0) -
      Number(currentStation.distance_from_source_km ?? currentStation.distance ?? 0)
    );
    const hopWeather = routeWeather
      ? {
          ...routeWeather,
          delayPenaltyMinutes: totalRouteRemKm > 0
            ? Math.round((routeWeather.delayPenaltyMinutes || 0) * Math.min(1, hopDist / totalRouteRemKm))
            : 0
        }
      : null;

    return calculateDynamicETA({
      currentStation,
      targetStation,
      routeStations: route,
      currentSpeedKmph: currentSpeed,
      currentDelayMinutes: currentDelay,
      trainGpsLocation,
      isHalt,
      trainNumber: cleanTrainNo,
      stationStatus,
      runningStatus,
      enableMl: false,
      weatherImpact: hopWeather
    });
  }));

  return {
    train_number: cleanTrainNo,
    journey_date: today,
    current_location: {
      station_code: currentStation.station_code,
      station_name: currentStation.station_name,
      sequence: currentSeq,
      current_delay_minutes: currentDelay,
      current_speed_kmph: currentSpeed,
      is_halt: isHalt
    },
    total_downstream_stations: downstreamPredictions.length,
    predictions: downstreamPredictions
  };
}

export async function getTrainLiveData(trainNumber, targetStationCode = null) {
  const rawLiveData = await fetchLiveTrainData(trainNumber);
  const liveData = enrichLivePayload(rawLiveData, String(trainNumber).trim());
  if (liveData && targetStationCode && Array.isArray(liveData.route)) {
    const target = liveData.route.find(s => (s.stationCode || s.station_code)?.toUpperCase() === targetStationCode.toUpperCase());
    return {
      ...liveData,
      selected_target_station: target || null
    };
  }
  return liveData;
}