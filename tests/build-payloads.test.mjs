import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { VARIANTS, loadWorkflow, runNode, buildNodes, oneSet, readingsResp, slow, sgTime, byApp, ASTRO } from './helpers.mjs';

const NODE = 'Build Payloads';
const CORE = ['current_weather', 'weather_forecast', 'aqi'];
const ALLOWED_KEYS = new Set(['text', 'icon', 'durationMs', 'textCase', 'lifetimeMs']);

for (const v of VARIANTS) {
  describe(`${NODE} [${v.file}]`, () => {
    const wf = loadWorkflow(v.file);
    const run = (temp, hum, slowData = slow(), now = sgTime('12:00')) =>
      runNode(wf, NODE, { nodes: buildNodes(temp, hum), input: [slowData], now });

    test('uses the nearest station', async () => {
      const out = byApp(await run(oneSet({ S_FAR: 20, S_NEAR: 30, S_MID: 25 }), oneSet({ S_MID: 60, S_NEAR: 70 })));
      assert.equal(out.current_weather.text, '30°C 70%');
    });

    test('picks the newest reading set by timestamp, not array position', async () => {
      const temp = readingsResp([
        { timestamp: '2026-12-06T11:55:00+08:00', data: [{ stationId: 'S_NEAR', value: 20 }] },
        { timestamp: '2026-12-06T12:00:00+08:00', data: [{ stationId: 'S_NEAR', value: 31 }] },
        { timestamp: 'not a date', data: [{ stationId: 'S_NEAR', value: 99 }] },
      ]);
      const out = byApp(await run(temp, oneSet({ S_NEAR: 70 })));
      assert.equal(out.current_weather.text, '31°C 70%');
    });

    test('skips a station reporting a non-numeric value', async () => {
      const out = byApp(await run(oneSet({ S_NEAR: null, S_MID: 28 }), oneSet({ S_NEAR: 'n/a', S_FAR: 80 })));
      assert.equal(out.current_weather.text, '28°C 80%');
    });

    test('empty reading sets show -- or skip current_weather', async () => {
      let out = byApp(await run(oneSet({ S_NEAR: 30 }), readingsResp([])));
      assert.equal(out.current_weather.text, '30°C --%');
      out = byApp(await run(readingsResp([]), { data: {} }));
      assert.equal(out.current_weather, undefined);
      assert.ok(out.weather_forecast && out.aqi);
    });

    test('fails with a WEATHER STALE message when no core app can be built', async () => {
      await assert.rejects(
        run(readingsResp([]), readingsResp([]), slow({ forecast: null, pm25: null, fetchErrors: ['pm25: timeout'] })),
        /^Error: WEATHER STALE \| .*pm25: timeout/);
    });

    test('every app has a lifetime; core apps 15 min', async () => {
      const items = await run(oneSet({ S_NEAR: 30 }), oneSet({ S_NEAR: 70 }), slow(), sgTime('19:00'));
      const out = byApp(items);
      for (const app of CORE) assert.equal(out[app].lifetimeMs, 15 * 60 * 1000, app);
      for (const i of items) {
        assert.ok(i.json.payload.lifetimeMs > 0, i.json.app);
        for (const k of Object.keys(i.json.payload)) assert.ok(ALLOWED_KEYS.has(k), `${i.json.app}.${k}`);
        assert.equal(i.json.payload.textCase, 'upper');
      }
    });

    test('day/night icon selection', async () => {
      const icon = async (forecast, now) =>
        byApp(await run(oneSet({ S_NEAR: 30 }), oneSet({ S_NEAR: 70 }), slow({ forecast: { forecast, validPeriodText: '' } }), now))
          .current_weather.icon;
      assert.equal(await icon('Fair (Day)', sgTime('12:00')), '53386');
      assert.equal(await icon('Fair (Night)', sgTime('22:00')), '2314');        // USNO Full Moon
      assert.equal(await icon('Partly Cloudy (Night)', sgTime('22:00')), '43737');
      assert.equal(await icon('Thundery Showers', sgTime('22:00')), '29839');
      assert.equal(await icon('Something New', sgTime('12:00')), '36637');      // default
    });

    test('sunrise/sunset window is +/-2h of the USNO time', async () => {
      const apps = async (hhmm, astro = ASTRO) =>
        Object.keys(byApp(await run(oneSet({ S_NEAR: 30 }), oneSet({ S_NEAR: 70 }), slow({ astro }), sgTime(hhmm))));
      assert.ok((await apps('05:01')).includes('sunrise_sunset'));
      assert.ok(!(await apps('04:59')).includes('sunrise_sunset'));
      assert.ok((await apps('09:01')).includes('sunrise_sunset'));
      assert.ok(!(await apps('09:02')).includes('sunrise_sunset'));
      assert.ok(!(await apps('12:00')).includes('sunrise_sunset'));
      const sun = byApp(await run(oneSet({ S_NEAR: 30 }), oneSet({ S_NEAR: 70 }), slow(), sgTime('18:00'))).sunrise_sunset;
      assert.equal(sun.text, 'SET 7:10PM');
    });

    test('moon_phase only between sunset and sunrise', async () => {
      const has = async (hhmm) =>
        'moon_phase' in byApp(await run(oneSet({ S_NEAR: 30 }), oneSet({ S_NEAR: 70 }), slow(), sgTime(hhmm)));
      assert.equal(await has('19:09'), false);
      assert.equal(await has('19:10'), true);
      assert.equal(await has('03:00'), true);
      assert.equal(await has('07:00'), true);
      assert.equal(await has('07:01'), false);
    });

    test('malformed or missing USNO times fall back instead of NaN', async () => {
      for (const sundata of [[{ phen: 'Rise', time: 'n/a' }, { phen: 'Set', time: '25:99' }], [], undefined]) {
        const items = await run(oneSet({ S_NEAR: 30 }), oneSet({ S_NEAR: 70 }), slow({ astro: { ...ASTRO, sundata } }), sgTime('06:00'));
        assert.ok(!/NaN/.test(JSON.stringify(items)));
        assert.equal(byApp(items).sunrise_sunset.text, 'RISE 7:01AM');
      }
      const noAstro = await run(oneSet({ S_NEAR: 30 }), oneSet({ S_NEAR: 70 }), slow({ astro: null }), sgTime('20:00'));
      assert.equal(byApp(noAstro).sunrise_sunset.text, 'SET 7:10PM');
      assert.equal(byApp(noAstro).moon_phase.text, 'MOON');
    });

    test('forecast window and PM2.5 band', async () => {
      const out = byApp(await run(oneSet({ S_NEAR: 30 }), oneSet({ S_NEAR: 70 }), slow({ pm25: 45.4 })));
      assert.equal(out.weather_forecast.text, 'FORECAST 5-7PM');
      assert.equal(out.aqi.text, 'PM2.5 45');
      assert.equal(out.aqi.icon, '39710');
    });
  });
}
