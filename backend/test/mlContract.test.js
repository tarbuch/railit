import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ML_FEATURE_NAMES,
  buildMlFeatures,
  normalizeRunningStatus,
  normalizeStationStatus,
  getModelMetadata
} from '../src/services/mlFeatureBuilder.js';
import { runMLInference } from '../src/services/mlInferenceService.js';

const ROUTE = [
  { sequence: 1, station_code: 'INDB', station_name: 'Indore Jn', distance_from_origin_km: 0, status: 'departed' },
  { sequence: 2, station_code: 'UJN', station_name: 'Ujjain Jn', distance_from_origin_km: 79, status: 'at-station' },
  { sequence: 3, station_code: 'BPL', station_name: 'Bhopal Jn', distance_from_origin_km: 127, status: 'upcoming' },
  { sequence: 4, station_code: 'NDLS', station_name: 'New Delhi', distance_from_origin_km: 965, status: 'upcoming' }
];

describe('ML feature contract and domain guard', () => {
  it('loads the metadata-backed feature order', () => {
    const metadata = getModelMetadata();
    assert.deepEqual(ML_FEATURE_NAMES, metadata.feature_names);
    assert.equal(metadata.feature_names.length, 23);
    assert.equal(metadata.prediction_max_delay_minutes, 180);
    assert.ok(metadata.target_semantics.includes('Total delay'));
  });

  it('builds the exact 23 features with terminus-relative distance', () => {
    const { features, validation } = buildMlFeatures({
      trainNumber: '12919',
      currentStation: ROUTE[1],
      targetStation: ROUTE[2],
      routeStations: ROUTE,
      currentDelayMinutes: 18,
      currentSpeedKmph: 72,
      isHalt: true,
      horizonMinutes: 40,
      now: new Date('2026-08-27T07:30:00.000Z')
    });

    assert.deepEqual(Object.keys(features), ML_FEATURE_NAMES);
    assert.equal(features.train_number, 12919);
    assert.equal(features.station_code, 'UJN');
    assert.equal(features.future_station_code, 'BPL');
    assert.equal(features.current_distance_from_origin_km, 79);
    assert.equal(features.current_distance_remaining_km, 886);
    assert.equal(features.station_gap, 1);
    assert.equal(features.hour, 13);
    assert.equal(features.day_of_week, 4);
    assert.equal(features.time_period, 'afternoon');
    assert.equal(features.prediction_horizon_minutes, 40);
    assert.equal(features.delay_horizon_interaction, 720);
    assert.equal(validation.inDomain, true);
    assert.equal(validation.matchesTrainingDistribution, false);
    assert.ok(validation.domainWarnings.some(w => w.includes('minute')));
  });

  it('guards upstream targets, horizons over 60 minutes, and unknown statuses', () => {
    const upstream = buildMlFeatures({
      trainNumber: '12919',
      currentStation: ROUTE[2],
      targetStation: ROUTE[1],
      routeStations: ROUTE,
      currentDelayMinutes: 5,
      currentSpeedKmph: 60,
      isHalt: false,
      horizonMinutes: 20
    });
    assert.equal(upstream.validation.inDomain, false);
    assert.ok(upstream.validation.domainErrors.some(e => e.includes('downstream')));

    const longHorizon = buildMlFeatures({
      trainNumber: '12919',
      currentStation: ROUTE[1],
      targetStation: ROUTE[3],
      routeStations: ROUTE,
      currentDelayMinutes: 5,
      currentSpeedKmph: 60,
      isHalt: false,
      horizonMinutes: 60.01
    });
    assert.equal(longHorizon.validation.inDomain, false);
    assert.ok(longHorizon.validation.domainErrors.some(e => e.includes('exceeds 60')));

    const badStatus = buildMlFeatures({
      trainNumber: '12919',
      currentStation: ROUTE[1],
      targetStation: ROUTE[2],
      routeStations: ROUTE,
      currentDelayMinutes: 5,
      currentSpeedKmph: 60,
      isHalt: false,
      stationStatus: 'teleported',
      horizonMinutes: 20
    });
    assert.equal(badStatus.validation.inDomain, false);
    assert.ok(badStatus.validation.domainErrors.some(e => e.includes('unknown station_status')));
  });

  it('normalizes live status aliases deterministically', () => {
    assert.equal(normalizeStationStatus('arrived').value, 'at-station');
    assert.equal(normalizeStationStatus('IN_TRANSIT').value, 'departed');
    assert.equal(normalizeStationStatus('yet_to_start').value, 'upcoming');
    assert.equal(normalizeStationStatus('running', { isHalt: true }).value, 'at-station');
    assert.equal(normalizeRunningStatus('running', { isHalt: false }).value, 'departed');
    assert.equal(normalizeRunningStatus(null, { isHalt: false }).value, 'departed');
    assert.equal(normalizeRunningStatus(null, { isHalt: true }).value, 'at-station');
  });

  it('returns ml_disabled without invoking inference when ML is turned off', async () => {
    const original = process.env.ML_ENABLED;
    process.env.ML_ENABLED = 'false';
    try {
      const result = await runMLInference({});
      assert.equal(result.success, false);
      assert.equal(result.source, 'ml_disabled');
    } finally {
      if (original === undefined) delete process.env.ML_ENABLED;
      else process.env.ML_ENABLED = original;
    }
  });
});
