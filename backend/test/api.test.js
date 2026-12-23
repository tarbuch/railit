import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { app } from '../src/server.js';
import { enrichLivePayload } from '../src/services/etaService.js';

describe('API Route & Validation Integration Tests', () => {
  it('GET /health returns 200 and system health metadata', async () => {
    const res = await request(app).get('/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'ok');
    assert.ok(res.body.timestamp);
    assert.ok(res.body.realtime);
    assert.ok(res.body.cache);
  });

  it('GET /api/v1/trains/search returns 400 when search query "q" is missing', async () => {
    const res = await request(app).get('/api/v1/trains/search');
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'Validation failed on query parameters');
    assert.ok(res.body.details.q);
  });

  it('GET /api/v1/eta/predict returns 400 when trainNumber is missing or invalid', async () => {
    const res = await request(app).get('/api/v1/eta/predict?trainNumber=abc');
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'Validation failed on query parameters');
    assert.ok(res.body.details.trainNumber);
  });

  it('GET /api/v1/eta/cache/stats and POST /api/v1/eta/cache/clear operate correctly', async () => {
    const statsRes = await request(app).get('/api/v1/eta/cache/stats');
    assert.equal(statsRes.status, 200);
    assert.equal(statsRes.body.status, 'success');
    assert.ok(statsRes.body.data);

    const clearRes = await request(app).post('/api/v1/eta/cache/clear');
    assert.equal(clearRes.status, 200);
    assert.equal(clearRes.body.status, 'success');
  });

  it('returns 404 for unknown endpoints with structured JSON error', async () => {
    const res = await request(app).get('/api/v1/unknown-route-path');
    assert.equal(res.status, 404);
    assert.equal(res.body.error, 'Route not found');
    assert.ok(res.body.timestamp);
  });

  it('enrichLivePayload resolves missing origin/destination/route coordinates and interpolates intermediate gaps', () => {
    const payload = {
      trainNumber: '19015',
      train: {
        source: { code: 'DDR', name: 'Dadar', lat: 19.01888, lng: 72.84299 },
        destination: { code: 'PBR', name: 'Porbandar', lat: 21.64316, lng: 69.61455 }
      },
      currentLocation: { stationCode: 'UNKN_MID', sequence: 2 },
      route: [
        { sequence: 1, stationCode: 'DDR', stationName: 'Dadar', distance: 0 },
        { sequence: 2, stationCode: 'UNKN_MID', stationName: 'Unknown Passing Point', distance: 100 },
        { sequence: 3, stationCode: 'BRC', stationName: 'Vadodara Jn', distance: 400 },
        { sequence: 4, stationCode: 'PBR', stationName: 'Porbandar', distance: 945.8 }
      ]
    };

    const enriched = enrichLivePayload(payload, '19015');
    assert.equal(enriched.route[0].station_code, 'DDR');
    assert.equal(enriched.route[0].latitude, 19.01888);
    assert.equal(enriched.route[0].longitude, 72.84299);
    assert.equal(enriched.route[1].coords_interpolated, true);
    assert.ok(enriched.route[1].latitude > 19.01888 && enriched.route[1].latitude < 22.3072);
    assert.equal(enriched.route[3].station_code, 'PBR');
    assert.equal(enriched.route[3].latitude, 21.64316);
    assert.equal(enriched.route[3].longitude, 69.61455);
    assert.equal(enriched.currentLocation.latitude, enriched.route[1].latitude);
    assert.equal(enriched.currentLocation.longitude, enriched.route[1].longitude);
  });
});
