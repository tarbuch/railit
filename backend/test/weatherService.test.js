import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  assessWeatherSnapshot,
  selectForecastSnapshot,
  fetchOpenMeteoForecast,
  getRouteWeatherImpact,
  describeWmoWeatherCode
} from '../src/services/weatherService.js';
import { LRUCache } from '../src/utils/cache.js';

describe('Open-Meteo Weather Service (weatherService)', () => {
  it('maps WMO weather codes cleanly', () => {
    assert.equal(describeWmoWeatherCode(0), 'Clear');
    assert.equal(describeWmoWeatherCode(45), 'Fog');
    assert.equal(describeWmoWeatherCode(65), 'Heavy Rain');
    assert.equal(describeWmoWeatherCode(95), 'Thunderstorm');
  });

  it('flags dense fog with strict speed cap when visibility < 200m', () => {
    const res = assessWeatherSnapshot({
      temperature_2m: 11.4,
      visibility: 150,
      rain: 0,
      precipitation: 0,
      wind_speed_10m: 6,
      wind_gusts_10m: 10,
      weather_code: 45
    });

    assert.equal(res.severity, 'high');
    assert.equal(res.condition, 'Dense Fog');
    assert.equal(res.maxSpeedKmph, 55);
    assert.ok(res.delayPer100Km > 0);
  });

  it('flags thunderstorm and heavy rain properly', () => {
    const storm = assessWeatherSnapshot({
      visibility: 4000,
      rain: 4,
      precipitation: 4,
      wind_speed_10m: 30,
      wind_gusts_10m: 50,
      weather_code: 95
    });
    assert.equal(storm.severity, 'high');
    assert.equal(storm.condition, 'Thunderstorm');
    assert.equal(storm.maxSpeedKmph, 75);

    const heavyRain = assessWeatherSnapshot({
      visibility: 2500,
      rain: 12,
      precipitation: 12,
      wind_speed_10m: 20,
      wind_gusts_10m: 25,
      weather_code: 65
    });
    assert.equal(heavyRain.severity, 'high');
    assert.equal(heavyRain.condition, 'Heavy Rain');
    assert.equal(heavyRain.maxSpeedKmph, 75);
  });

  it('returns nominal assessment for clear weather', () => {
    const clear = assessWeatherSnapshot({
      temperature_2m: 26,
      visibility: 24000,
      rain: 0,
      precipitation: 0,
      wind_speed_10m: 8,
      wind_gusts_10m: 12,
      weather_code: 0
    });
    assert.equal(clear.severity, 'nominal');
    assert.equal(clear.condition, 'Clear');
    assert.equal(clear.maxSpeedKmph, null);
    assert.equal(clear.delayPer100Km, 0);
  });

  it('selects nearest hourly forecast slot for target arrival time', () => {
    const payload = {
      current: { temperature_2m: 25, visibility: 10000, rain: 0, weather_code: 0 },
      hourly: {
        time: ['2026-12-23T12:00', '2026-12-23T15:00', '2026-12-23T18:00'],
        temperature_2m: [24, 18, 12],
        visibility: [10000, 3000, 120],
        rain: [0, 0, 0],
        precipitation: [0, 0, 0],
        wind_speed_10m: [8, 6, 4],
        wind_gusts_10m: [12, 9, 7],
        weather_code: [0, 1, 45]
      }
    };

    const selected = selectForecastSnapshot(payload, '2026-12-23T17:40:00Z');
    assert.equal(selected.visibility, 120);
    assert.equal(selected.weather_code, 45);
  });

  it('caches Open-Meteo responses by rounded coordinates and degrades gracefully on errors', async () => {
    let calls = 0;
    const cache = new LRUCache({ maxSize: 10, defaultTTL: 60000 });

    const mockFetch = async () => {
      calls++;
      return {
        ok: true,
        json: async () => ({
          current: { temperature_2m: 22, visibility: 8000, rain: 0, precipitation: 0, weather_code: 1, wind_speed_10m: 10, wind_gusts_10m: 15 }
        })
      };
    };

    const first = await fetchOpenMeteoForecast(28.6139, 77.2090, { fetchImpl: mockFetch, cache });
    const second = await fetchOpenMeteoForecast(28.6141, 77.2088, { fetchImpl: mockFetch, cache });
    assert.ok(first);
    assert.ok(second);
    assert.equal(calls, 1);

    const failed = await fetchOpenMeteoForecast(19.0760, 72.8777, {
      fetchImpl: async () => { throw new Error('Network unreachable'); },
      cache
    });
    assert.equal(failed, null);
  });

  it('combines current and arrival-hour target weather into route impact', async () => {
    const cache = new LRUCache({ maxSize: 10, defaultTTL: 60000 });
    const mockFetch = async (url) => {
      const isTarget = url.includes('28.64');
      return {
        ok: true,
        json: async () => isTarget
          ? {
              current: { temperature_2m: 15, visibility: 6000, rain: 0, weather_code: 1 },
              hourly: {
                time: ['2026-12-23T20:00'],
                temperature_2m: [9],
                visibility: [160],
                rain: [0],
                precipitation: [0],
                wind_speed_10m: [5],
                wind_gusts_10m: [8],
                weather_code: [45]
              }
            }
          : {
              current: { temperature_2m: 25, visibility: 15000, rain: 0, weather_code: 0 }
            }
      };
    };

    const impact = await getRouteWeatherImpact({
      currentLat: 22.72,
      currentLon: 75.86,
      targetLat: 28.64,
      targetLon: 77.22,
      distanceRemainingKm: 250,
      estimatedTargetArrival: '2026-12-23T20:15:00Z',
      fetchImpl: mockFetch,
      cache
    });

    assert.equal(impact.provider, 'open-meteo');
    assert.equal(impact.severity, 'high');
    assert.equal(impact.condition, 'Dense Fog');
    assert.equal(impact.maxSpeedKmph, 55);
    assert.ok(impact.delayPenaltyMinutes >= 15);
  });
});
