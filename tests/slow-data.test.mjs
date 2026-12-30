// Plan Slow Fetches -> Anything to Fetch? -> Fetch Forecast/PM2.5 (HTTP
// Request node, simulated here) -> Resolve Slow Data: the 30-min cache, the
// stale window and per-source failures.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { VARIANTS, loadWorkflow, runNode, mockHttp, config, HOME } from './helpers.mjs';

const PLAN = 'Plan Slow Fetches';
const RESOLVE = 'Resolve Slow Data (cached 30min)';
const NOW = Date.parse('2026-12-06T12:00:00+08:00');
const MIN = 60 * 1000;

const forecastResp = (items) => ({ code: 0, data: {
  area_metadata: [
    { name: 'Home', label_location: { latitude: HOME.lat, longitude: HOME.lon } },
    { name: 'Far', label_location: { latitude: 1.45, longitude: 103.7 } },
  ],
  items,
} });
const FORECAST = forecastResp([{
  timestamp: '2026-12-06T11:30:00+08:00', valid_period: { start: '2026-12-06T11:30:00+08:00', end: '2026-12-06T13:30:00+08:00', text: '11.30 am to 1.30 pm' },
  forecasts: [{ area: 'Far', forecast: 'Showers' }, { area: 'Home', forecast: 'Cloudy' }],
}]);
const PM25 = { code: 0, data: {
  regionMetadata: [{ name: 'central', labelLocation: { latitude: HOME.lat, longitude: HOME.lon } },
                   { name: 'west', labelLocation: { latitude: 1.35, longitude: 103.7 } }],
  items: [{ timestamp: '2026-12-06T12:00:00+08:00', readings: { pm25_one_hourly: { central: 14, west: 30 } } }],
} };
const USNO = { properties: { data: {
  curphase: 'Waning Gibbous', fracillum: '80%', closestphase: { phase: 'Full Moon', extra: 1 },
  sundata: [{ phen: 'Begin Civil Twilight', time: '06:39' }, { phen: 'Rise', time: '07:01' }, { phen: 'Set', time: '19:10' }],
} } };

// What the HTTP Request node (continue on error) emits for a failed request.
const errorItem = (httpCode, message) => ({ error: { message, description: '', httpCode: String(httpCode), name: 'NodeApiError' } });

for (const v of VARIANTS) {
  describe(`slow data [${v.file}]`, () => {
    const wf = loadWorkflow(v.file);

    // One run of the chain. dataGov: { 'two-hr-forecast': resp, pm25: resp }
    // (an { error } item stands for a failed request); usno: the USNO mock.
    async function run(sd, { dataGov = {}, usno = mockHttp(() => USNO), now = NOW } = {}) {
      const plan = (await runNode(wf, PLAN, { staticData: sd, now })).map((i) => i.json);
      const due = plan.filter((p) => p.fetch);
      const input = due.length
        ? due.map((p) => dataGov[p.endpoint] ?? { forecast: FORECAST, pm25: PM25 }[p.source])
        : plan;                                           // false branch of "Anything to Fetch?"
      const [{ json }] = await runNode(wf, RESOLVE, {
        nodes: { 'Config (edit per location)': config(), [PLAN]: plan },
        input, staticData: sd, http: usno, now,
      });
      return { json, plan, usno };
    }

    test('plans both data.gov.sg sources on an empty cache, by endpoint name only', async () => {
      const plan = (await runNode(wf, PLAN, { staticData: {}, now: NOW })).map((i) => i.json);
      assert.deepEqual(plan, [
        { fetch: true, source: 'forecast', endpoint: 'two-hr-forecast' },
        { fetch: true, source: 'pm25', endpoint: 'pm25' },
      ]);
    });

    test('resolves nearest area/region and trims USNO', async () => {
      const sd = {};
      const { json } = await run(sd);
      assert.deepEqual(json.forecast, { forecast: 'Cloudy', validPeriodText: '11.30 am to 1.30 pm',
        start: '2026-12-06T11:30:00+08:00', end: '2026-12-06T13:30:00+08:00' });
      assert.equal(json.pm25, 14);
      assert.deepEqual(json.astro.sundata.map((p) => p.phen), ['Rise', 'Set']);
      assert.deepEqual(json.astro.closestphase, { phase: 'Full Moon' });
      assert.deepEqual(json.fetchErrors, []);
      assert.equal(sd.slowCache.astro.date, '2026-12-06');
    });

    test('picks the newest item by timestamp', async () => {
      const { json } = await run({}, { dataGov: { 'two-hr-forecast': forecastResp([
        { timestamp: '2026-12-06T12:00:00+08:00', valid_period: { text: 'new' }, forecasts: [{ area: 'Home', forecast: 'Fair (Day)' }] },
        { timestamp: '2026-12-06T09:00:00+08:00', valid_period: { text: 'old' }, forecasts: [{ area: 'Home', forecast: 'Showers' }] },
      ]) } });
      assert.equal(json.forecast.forecast, 'Fair (Day)');
    });

    test('sources fail independently; HTTP errors keep their status', async () => {
      const { json } = await run({}, {
        dataGov: { pm25: errorItem(401, 'Authorization failed - please check your credentials') },
        usno: mockHttp(() => { throw new Error('astro down'); }),
      });
      assert.ok(json.forecast);
      assert.equal(json.pm25, null);
      assert.equal(json.astro, null);
      assert.deepEqual(json.fetchErrors, [
        'pm25: HTTP 401: Authorization failed - please check your credentials',
        'astro: astro down',
      ]);
    });

    test('a malformed 200 response is a fetch error, not a crash', async () => {
      const { json } = await run({}, { dataGov: { pm25: { code: 0, data: {} } } });
      assert.equal(json.pm25, null);
      assert.deepEqual(json.fetchErrors, ['pm25: pm25: empty response']);
    });

    test('fresh cache: nothing planned, no requests', async () => {
      const sd = {};
      await run(sd);
      const { plan, usno, json } = await run(sd, { now: NOW + 29 * MIN });
      assert.deepEqual(plan, [{ fetch: false }]);
      assert.equal(usno.calls.length, 0);
      assert.equal(json.forecast.forecast, 'Cloudy');
      assert.deepEqual(json.fetchErrors, []);
    });

    test('only the stale source is planned', async () => {
      const sd = {};
      await run(sd);
      sd.slowCache.pm25.at -= 31 * MIN;
      const { plan } = await run(sd, { now: NOW + 1 * MIN });
      assert.deepEqual(plan.map((p) => p.source), ['pm25']);
    });

    test('stale cache is served when a refresh fails, until the data is 2h old', async () => {
      const sd = {};
      await run(sd);
      const down = {
        dataGov: { 'two-hr-forecast': errorItem(503, 'Service unavailable'), pm25: errorItem(503, 'Service unavailable') },
        usno: mockHttp(() => { throw new Error('astro down'); }),
      };
      let { json } = await run(sd, { ...down, now: NOW + 89 * MIN });
      assert.equal(json.forecast.forecast, 'Cloudy');
      ({ json } = await run(sd, { ...down, now: NOW + 119 * MIN }));
      assert.equal(json.forecast, null);                       // window ended 1.30 pm
      assert.equal(json.pm25, 14);
      assert.equal(json.fetchErrors.length, 3);
      ({ json } = await run(sd, { ...down, now: NOW + 121 * MIN }));
      assert.equal(json.forecast, null);
      assert.equal(json.pm25, null);
      assert.equal(json.astro, null);
    });

    test('old items are refused and named; the cache is kept', async () => {
      const day = 24 * 60;
      const oldForecast = forecastResp([{ ...FORECAST.data.items[0], timestamp: '2026-12-05T11:30:00+08:00', valid_period: { text: 'x' } }]);
      const oldPm25 = { data: { ...PM25.data, items: [{ ...PM25.data.items[0], timestamp: '2026-12-05T12:00:00+08:00' }] } };
      const dataGov = { 'two-hr-forecast': oldForecast, pm25: oldPm25 };
      const { json } = await run({}, { dataGov });
      assert.equal(json.forecast, null);
      assert.equal(json.pm25, null);
      assert.deepEqual(json.fetchErrors, [
        `forecast: two-hr-forecast: newest item is ${day + 30} min old`, `pm25: pm25: newest item is ${day} min old`]);
      const sd = {};
      await run(sd);
      const later = await run(sd, { dataGov, now: NOW + 31 * MIN });
      assert.equal(later.json.pm25, 14);
    });

    test('an item without a usable timestamp is accepted and ages from the fetch', async () => {
      const dataGov = {
        'two-hr-forecast': forecastResp([{ forecasts: FORECAST.data.items[0].forecasts, valid_period: { text: 'x' } }]),
        pm25: { data: { ...PM25.data, items: [{ readings: PM25.data.items[0].readings, timestamp: 'n/a' }] } },
      };
      const sd = {};
      const { json } = await run(sd, { dataGov });
      assert.equal(json.forecast.validPeriodText, 'x');
      assert.equal(json.pm25, 14);
      const down = { 'two-hr-forecast': errorItem(503, 'x'), pm25: errorItem(503, 'x') };
      assert.equal((await run(sd, { dataGov: down, now: NOW + 119 * MIN })).json.pm25, 14);
      assert.equal((await run(sd, { dataGov: down, now: NOW + 121 * MIN })).json.pm25, null);
    });

    test('a forecast whose window is over is dropped and fetched again', async () => {
      const sd = {};
      const dataGov = { 'two-hr-forecast': forecastResp([{ ...FORECAST.data.items[0], timestamp: '2026-12-06T13:10:00+08:00' }]) };
      await run(sd, { dataGov, now: NOW + 80 * MIN });         // 1.20 pm, window ends 1.30 pm
      const { plan, json } = await run(sd, { dataGov, now: NOW + 94 * MIN });
      assert.deepEqual(plan.map((p) => p.source), ['forecast']);
      assert.equal(json.forecast, null);
      assert.deepEqual(json.fetchErrors, ['forecast: two-hr-forecast: window already over']);
    });

    test('data that turns 2h old within 30 min of its fetch is fetched again: newer data or a named error', async () => {
      const at = (ts) => ({ data: { ...PM25.data, items: [{ ...PM25.data.items[0], timestamp: ts }] } });
      const fc = (ts) => forecastResp([{ ...FORECAST.data.items[0], timestamp: ts, valid_period: { text: 'x' } }]);
      const old = { 'two-hr-forecast': fc('2026-12-06T10:05:00+08:00'), pm25: at('2026-12-06T10:05:00+08:00') };
      const newer = { 'two-hr-forecast': fc('2026-12-06T12:00:00+08:00'), pm25: at('2026-12-06T12:00:00+08:00') };
      for (const [dataGov, pm25, errors] of [
        [old, null, ['forecast: two-hr-forecast: newest item is 120 min old', 'pm25: pm25: newest item is 120 min old']],
        [newer, 14, []],
      ]) {
        const sd = {};
        assert.equal((await run(sd, { dataGov: old })).json.pm25, 14);  // 115 min old
        const { plan, json } = await run(sd, { dataGov, now: NOW + 5 * MIN });
        assert.deepEqual(plan.map((p) => p.source), ['forecast', 'pm25']);
        assert.equal(json.pm25, pm25);
        assert.equal(json.forecast === null, pm25 === null);
        assert.deepEqual(json.fetchErrors, errors);
      }
    });

    test('PM2.5: a region without a value is skipped for the next one', async () => {
      for (const central of [null, '', 'n/a']) {
        const items = [{ ...PM25.data.items[0], readings: { pm25_one_hourly: { central, west: 30 } } }];
        const { json } = await run({}, { dataGov: { pm25: { data: { ...PM25.data, items } } } });
        assert.equal(json.pm25, 30);
      }
    });

    test('USNO gets coordinates rounded to one decimal', async () => {
      const usno = mockHttp(() => USNO);
      await runNode(wf, RESOLVE, {
        nodes: { 'Config (edit per location)': config({ HOME_LAT: '1.35218', HOME_LON: '103.81984' }), [PLAN]: { fetch: false } },
        input: [{ fetch: false }], http: usno, now: NOW,
      });
      assert.match(usno.calls[0].url, /coords=1\.4,103\.8&/);
    });

    test('astro refetches when the SG date changes', async () => {
      const sd = {};
      const timestamp = '2026-12-06T23:30:00+08:00';
      const dataGov = {
        'two-hr-forecast': forecastResp([{ ...FORECAST.data.items[0], timestamp, valid_period: { text: 'x' } }]),
        pm25: { data: { ...PM25.data, items: [{ ...PM25.data.items[0], timestamp }] } },
      };
      await run(sd, { dataGov, now: Date.parse('2026-12-06T23:50:00+08:00') });
      const { usno, plan } = await run(sd, { now: Date.parse('2026-12-07T00:05:00+08:00') });
      assert.deepEqual(plan, [{ fetch: false }]);
      assert.equal(usno.calls.length, 1);
      assert.match(usno.calls[0].url, /date=2026-12-07/);
      assert.equal(usno.calls[0].headers, undefined, 'no API key sent to USNO');
    });
  });
}
