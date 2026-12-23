/**
 * API Service Layer for Dynamic Train ETA Platform.
 * Communicates with backend endpoints (/api/v1 and /api aliases).
 */

import { POPULAR_TRAINS } from './fallbackData.js';

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');

/**
 * Helper to perform fetch requests with timeouts and JSON parsing
 */
async function apiRequest(endpoint, options = {}) {
  const url = `${API_BASE_URL}${endpoint}`;
  const timeoutMs = options.timeout || 10000;
  
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {})
      },
      signal: controller.signal
    });

    clearTimeout(id);

    if (!response.ok) {
      let errorData;
      try {
        errorData = await response.json();
      } catch {
        errorData = { error: `Server responded with HTTP ${response.status}` };
      }
      throw new Error(errorData.error || errorData.message || `Request failed (${response.status})`);
    }

    return await response.json();
  } catch (error) {
    clearTimeout(id);
    if (error.name === 'AbortError') {
      throw new Error('API request timed out. Please check backend connection.');
    }
    throw error;
  }
}

/**
 * Check backend health status with multi-endpoint discovery (Express port 3000 & FastAPI port 8000)
 */
export async function checkBackendHealth() {
  const rawBase = import.meta.env.VITE_API_BASE_URL || import.meta.env.VITE_API_URL || '';
  const backendOrigin = rawBase.replace(/\/api\/v1\/?$/, '').replace(/\/$/, '');
  const urlsToTry = [
    backendOrigin ? `${backendOrigin}/api/health` : null,
    backendOrigin ? `${backendOrigin}/health` : null,
    'http://localhost:3000/api/health',
    'http://localhost:3000/health',
    '/api/health',
    '/health',
    'http://localhost:8000/health',
    'http://localhost:8000/api/health'
  ].filter(Boolean);

  for (const url of urlsToTry) {
    try {
      const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(2500) });
      if (res.ok) {
        const data = await res.json();
        return { isOnline: true, isConnected: true, isDemoMode: false, data, endpoint: url };
      }
    } catch {
      // Continue to next fallback
    }
  }

  return { isOnline: false, isConnected: false, isDemoMode: true };
}

/**
 * Get list of all available trains
 */
export async function getTrainsList() {
  const res = await apiRequest('/api/v1/trains');
  return Array.isArray(res?.data) ? res.data : [];
}

/**
 * Search trains by number or name with case-insensitive partial substring matching
 */
export async function searchTrains(query) {
  if (!query || !query.trim()) return [];
  const q = query.trim().toLowerCase();
  try {
    const res = await apiRequest(`/api/v1/trains/search?q=${encodeURIComponent(query.trim())}`);
    if (res?.data && Array.isArray(res.data)) {
      return res.data;
    }
  } catch (err) {
    console.warn('Backend train search failed; using curated suggestions:', err.message);
  }

  return POPULAR_TRAINS.filter(t =>
    t.trainNumber.toLowerCase().includes(q) ||
    t.trainName.toLowerCase().includes(q) ||
    t.origin.toLowerCase().includes(q) ||
    t.destination.toLowerCase().includes(q)
  ).map(t => ({
    train_number: t.trainNumber,
    train_name: t.trainName,
    source_station: t.origin,
    destination_station: t.destination,
    train_type: t.type
  }));
}

/**
 * Get real-time status for a train journey
 */
export async function getRealtimeStatus(trainNumber, journeyDate) {
  const query = journeyDate ? `?journeyDate=${encodeURIComponent(journeyDate)}` : '';
  return await apiRequest(`/api/v1/trains/realtime/${encodeURIComponent(trainNumber)}${query}`);
}

/**
 * Get historical station telemetry for a train journey
 */
export async function getTrainHistory(trainNumber, journeyDate) {
  const query = journeyDate ? `?journeyDate=${encodeURIComponent(journeyDate)}` : '';
  return await apiRequest(`/api/v1/trains/history/${encodeURIComponent(trainNumber)}${query}`);
}

/**
 * Get ordered route stations for a train journey
 */
export async function getTrainRoute(trainNumber, journeyDate) {
  const query = journeyDate ? `?journeyDate=${encodeURIComponent(journeyDate)}` : '';
  return await apiRequest(`/api/v1/trains/route/${encodeURIComponent(trainNumber)}${query}`);
}

/**
 * Predict ETA to a target station or final terminus using backend dynamic prediction API
 */
export async function predictETA({ trainNumber, journeyDate, targetStationCode, targetStationSequence }) {
  const params = new URLSearchParams();
  if (trainNumber) params.append('trainNumber', trainNumber);
  if (journeyDate) params.append('journeyDate', journeyDate);
  if (targetStationCode) params.append('targetStationCode', targetStationCode);
  if (targetStationSequence) params.append('targetStationSequence', String(targetStationSequence));

  return await apiRequest(`/api/v1/eta/predict?${params.toString()}`);
}

/**
 * Get raw live telemetry data with optional target destination station code
 */
export async function getTrainLiveData(trainNumber, targetStationCode = null) {
  const query = targetStationCode ? `?targetStationCode=${encodeURIComponent(targetStationCode)}` : '';
  return await apiRequest(`/api/v1/eta/live/${encodeURIComponent(trainNumber)}${query}`);
}

/**
 * Unified high-level function to fetch all train data, route, status, and ETA prediction
 */
export async function fetchCompleteTrainData(trainNumber, journeyDate, selectedTargetStationCode = null) {
  const cleanTrainNo = String(trainNumber).trim();

  try {
    const [liveDataRes, realtimeRes, routeRes] = await Promise.allSettled([
      getTrainLiveData(cleanTrainNo, selectedTargetStationCode),
      getRealtimeStatus(cleanTrainNo, journeyDate),
      getTrainRoute(cleanTrainNo, journeyDate)
    ]);

    const liveData = liveDataRes.status === 'fulfilled' ? liveDataRes.value?.data : null;
    const realtime = realtimeRes.status === 'fulfilled' ? realtimeRes.value?.data : null;
    const routeData = routeRes.status === 'fulfilled' ? routeRes.value?.data : null;

    if (!liveData || !Array.isArray(liveData.route)) {
      const failures = [liveDataRes, realtimeRes, routeRes]
        .filter(result => result.status === 'rejected')
        .map(result => result.reason?.message)
        .filter(Boolean);
      const detail = failures.length > 0 ? failures.join('; ') : 'No live route data available';
      throw new Error(detail);
    }

    if (!routeData && !realtime) {
      console.debug(`Route/status supplemental data unavailable for train ${cleanTrainNo}`);
    }

    const sourceMeta = liveData.train?.source || {};
    const destMeta = liveData.train?.destination || {};
    const sourceCode = sourceMeta.code ? String(sourceMeta.code).trim().toUpperCase() : null;
    const destCode = destMeta.code ? String(destMeta.code).trim().toUpperCase() : null;

    const stations = liveData.route.map((stn, idx) => {
      const code = stn.stationCode || stn.station_code || '';
      const upperCode = String(code).trim().toUpperCase();
      let lat = parseFloat(stn.latitude ?? stn.lat);
      let lon = parseFloat(stn.longitude ?? stn.lng ?? stn.lon);

      if ((!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) && upperCode && upperCode === sourceCode) {
        lat = parseFloat(sourceMeta.lat ?? sourceMeta.latitude);
        lon = parseFloat(sourceMeta.lng ?? sourceMeta.lon ?? sourceMeta.longitude);
      }

      if ((!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) && upperCode && upperCode === destCode) {
        lat = parseFloat(destMeta.lat ?? destMeta.latitude);
        lon = parseFloat(destMeta.lng ?? destMeta.lon ?? destMeta.longitude);
      }

      return {
        sequence: stn.sequence || idx + 1,
        station_code: code,
        station_name: stn.stationName || stn.station_name || code,
        distance: Number(stn.distance || stn.distanceFromOriginKm || stn.distance_from_source_km || 0),
        distance_from_source_km: Number(stn.distance || stn.distanceFromOriginKm || stn.distance_from_source_km || 0),
        latitude: Number.isFinite(lat) ? lat : null,
        longitude: Number.isFinite(lon) ? lon : null,
        scheduled_arrival: stn.scheduledArrival || stn.scheduled_arrival,
        actual_arrival: stn.actualArrival || stn.actual_arrival,
        scheduled_departure: stn.scheduledDeparture || stn.scheduled_departure,
        actual_departure: stn.actualDeparture || stn.actual_departure,
        delay_minutes: stn.delayMinutes ?? stn.delay_minutes ?? null,
        is_halt: stn.isHalt !== undefined ? Boolean(stn.isHalt) : true,
        status: stn.stationStatus || (stn.hasDeparted ? 'passed' : stn.isCurrent ? 'current' : 'upcoming')
      };
    });

    const currentLoc = liveData.currentLocation || {};
    const currentStationCode = currentLoc.stationCode || realtime?.current_station_code;
    const currentStn = stations.find(s => s.station_code === currentStationCode) || stations.find(s => s.status === 'current') || stations[0];

    const upcomingStations = stations.filter(s => s.sequence > (currentStn?.sequence || 0));
    const targetCode = selectedTargetStationCode || (upcomingStations.length > 0 ? upcomingStations[upcomingStations.length - 1].station_code : stations[stations.length - 1]?.station_code);

    let prediction = null;
    if (targetCode) {
      let predRes;
      try {
        predRes = await predictETA({
          trainNumber: cleanTrainNo,
          journeyDate,
          targetStationCode: targetCode
        });
      } catch (predErr) {
        throw new Error(`ETA prediction failed: ${predErr.message}`);
      }
      prediction = predRes?.data || null;
      if (!prediction) {
        throw new Error('ETA prediction failed: backend returned no prediction data');
      }
    }

    return {
      isLive: true,
      train_number: cleanTrainNo,
      train_name: liveData.trainName || realtime?.train_name || `Train ${cleanTrainNo}`,
      origin_code: sourceMeta.code || stations[0]?.station_code || '--',
      origin_name: sourceMeta.name || stations[0]?.station_name || 'Origin',
      destination_code: destMeta.code || stations[stations.length - 1]?.station_code || '--',
      destination_name: destMeta.name || stations[stations.length - 1]?.station_name || 'Destination',
      captured_at: liveData.updatedAt || new Date().toISOString(),
      journey_date: journeyDate,
      current_status: {
        station_code: currentStn?.station_code || '--',
        station_name: currentStn?.station_name || 'In Transit',
        station_sequence: currentStn?.sequence || 1,
        latitude: parseFloat(currentLoc.latitude) || currentStn?.latitude,
        longitude: parseFloat(currentLoc.longitude) || currentStn?.longitude,
        status: realtime?.status || 'IN_TRANSIT',
        delay_minutes: liveData.delayMinutes ?? currentLoc.delayMinutes ?? realtime?.delay_minutes ?? 0,
        speed_kmph: currentLoc.speedToNextStationKmph ?? realtime?.speed_kmph ?? 0,
        distance_from_origin_km: currentLoc.distanceFromOriginKm ?? currentStn?.distance ?? 0,
        distance_from_source_km: currentLoc.distanceFromOriginKm ?? currentStn?.distance ?? 0,
        distance_remaining_km: (stations[stations.length - 1]?.distance || 0) - (currentLoc.distanceFromOriginKm || currentStn?.distance || 0),
        running_status: liveData.runningStatusMessage || (currentStn ? `Near ${currentStn.station_name}` : 'In Transit')
      },
      stations,
      target_station_code: targetCode,
      prediction
    };
  } catch (err) {
    console.error(`Could not load live train data for ${cleanTrainNo}:`, err.message);
    throw new Error(`Unable to fetch live data for train ${cleanTrainNo}: ${err.message}`);
  }
}
