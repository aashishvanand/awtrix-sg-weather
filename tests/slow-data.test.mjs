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
  timestamp: '2026-12-06T11:30:00+08:00', valid_period: { text: '11.30 am to 1.30 pm' },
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
      assert.deepEqual(json.forecast, { forecast: 'Cloudy', validPeriodText: '11.30 am to 1.30 pm' });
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

    test('stale cache is served when a refresh fails, until 2h', async () => {
      const sd = {};
      await run(sd);
      const down = {
        dataGov: { 'two-hr-forecast': errorItem(503, 'Service unavailable'), pm25: errorItem(503, 'Service unavailable') },
        usno: mockHttp(() => { throw new Error('astro down'); }),
      };
      let { json } = await run(sd, { ...down, now: NOW + 119 * MIN });
      assert.equal(json.forecast.forecast, 'Cloudy');
      assert.equal(json.pm25, 14);
      assert.equal(json.fetchErrors.length, 3);
      ({ json } = await run(sd, { ...down, now: NOW + 121 * MIN }));
      assert.equal(json.forecast, null);
      assert.equal(json.pm25, null);
      assert.equal(json.astro, null);
    });

    test('astro refetches when the SG date changes', async () => {
      const sd = {};
      await run(sd, { now: Date.parse('2026-12-06T23:50:00+08:00') });
      const { usno, plan } = await run(sd, { now: Date.parse('2026-12-07T00:05:00+08:00') });
      assert.deepEqual(plan, [{ fetch: false }]);
      assert.equal(usno.calls.length, 1);
      assert.match(usno.calls[0].url, /date=2026-12-07/);
      assert.equal(usno.calls[0].headers, undefined, 'no API key sent to USNO');
    });
  });
}
