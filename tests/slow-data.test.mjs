import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { VARIANTS, loadWorkflow, runNode, mockHttp, config, HOME } from './helpers.mjs';

const NODE = 'Fetch Forecast/PM2.5 (cached 30min)';
const NOW = Date.parse('2026-12-06T12:00:00+08:00');
const MIN = 60 * 1000;

const forecastResp = (items) => ({ data: {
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
const PM25 = { data: {
  regionMetadata: [{ name: 'central', labelLocation: { latitude: HOME.lat, longitude: HOME.lon } },
                   { name: 'west', labelLocation: { latitude: 1.35, longitude: 103.7 } }],
  items: [{ timestamp: '2026-12-06T12:00:00+08:00', readings: { pm25_one_hourly: { central: 14, west: 30 } } }],
} };
const USNO = { properties: { data: {
  curphase: 'Waning Gibbous', fracillum: '80%', closestphase: { phase: 'Full Moon', extra: 1 },
  sundata: [{ phen: 'Begin Civil Twilight', time: '06:39' }, { phen: 'Rise', time: '07:01' }, { phen: 'Set', time: '19:10' }],
} } };

const handler = (fail = []) => ({ url }) => {
  const key = url.includes('two-hr') ? 'forecast' : url.includes('pm25') ? 'pm25' : 'astro';
  if (fail.includes(key)) throw new Error(`${key} down`);
  return { forecast: FORECAST, pm25: PM25, astro: USNO }[key];
};

for (const v of VARIANTS) {
  describe(`${NODE} [${v.file}]`, () => {
    const wf = loadWorkflow(v.file);
    const run = (staticData, http, now = NOW) =>
      runNode(wf, NODE, { nodes: { 'Config (edit per location)': config() }, staticData, http, now });

    test('resolves nearest area/region and trims USNO', async () => {
      const sd = {};
      const [{ json }] = await run(sd, mockHttp(handler()));
      assert.deepEqual(json.forecast, { forecast: 'Cloudy', validPeriodText: '11.30 am to 1.30 pm' });
      assert.equal(json.pm25, 14);
      assert.deepEqual(json.astro.sundata.map((p) => p.phen), ['Rise', 'Set']);
      assert.deepEqual(json.astro.closestphase, { phase: 'Full Moon' });
      assert.deepEqual(json.fetchErrors, []);
      assert.equal(sd.slowCache.astro.date, '2026-12-06');
    });

    test('picks the newest item by timestamp', async () => {
      const http = mockHttp(({ url }) => url.includes('two-hr') ? forecastResp([
        { timestamp: '2026-12-06T12:00:00+08:00', valid_period: { text: 'new' }, forecasts: [{ area: 'Home', forecast: 'Fair (Day)' }] },
        { timestamp: '2026-12-06T09:00:00+08:00', valid_period: { text: 'old' }, forecasts: [{ area: 'Home', forecast: 'Showers' }] },
      ]) : handler()({ url }));
      const [{ json }] = await run({}, http);
      assert.equal(json.forecast.forecast, 'Fair (Day)');
    });

    test('sources fail independently', async () => {
      const [{ json }] = await run({}, mockHttp(handler(['astro'])));
      assert.ok(json.forecast && json.pm25 != null);
      assert.equal(json.astro, null);
      assert.deepEqual(json.fetchErrors, ['astro: astro down']);
    });

    test('fresh cache: no requests', async () => {
      const sd = {};
      await run(sd, mockHttp(handler()));
      const http = mockHttp(handler());
      await run(sd, http, NOW + 29 * MIN);
      assert.equal(http.calls.length, 0);
    });

    test('stale cache is served when a refresh fails, until 2h', async () => {
      const sd = {};
      await run(sd, mockHttp(handler()));
      let [{ json }] = await run(sd, mockHttp(handler(['forecast', 'pm25', 'astro'])), NOW + 119 * MIN);
      assert.equal(json.forecast.forecast, 'Cloudy');
      assert.equal(json.pm25, 14);
      assert.equal(json.fetchErrors.length, 3);
      [{ json }] = await run(sd, mockHttp(handler(['forecast', 'pm25', 'astro'])), NOW + 121 * MIN);
      assert.equal(json.forecast, null);
      assert.equal(json.pm25, null);
      assert.equal(json.astro, null);
    });

    test('astro refetches when the SG date changes', async () => {
      const sd = {};
      await run(sd, mockHttp(handler()), Date.parse('2026-12-06T23:50:00+08:00'));
      const http = mockHttp(handler());
      await run(sd, http, Date.parse('2026-12-07T00:05:00+08:00'));
      assert.equal(http.calls.length, 1);
      assert.match(http.calls[0].url, /date=2026-12-07/);
    });
  });
}
