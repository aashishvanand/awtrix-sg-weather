import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { VARIANTS, loadWorkflow, runNode, buildNodes, oneSet, readingsResp, slow, sgTime, byApp, ASTRO } from './helpers.mjs';

const NODE = 'Build Payloads';
const CORE = ['current_weather', 'weather_forecast', 'aqi'];
const ALLOWED_KEYS = new Set(['text', 'icon', 'durationMs', 'textCase', 'lifetimeMs']);

for (const v of VARIANTS) {
  describe(`${NODE} [${v.file}]`, () => {
    const wf = loadWorkflow(v.file);
    // Fixture sets are stamped 12:00: move them to `now` unless a test sets its own time.
    const fresh = (r, now) => (r.data.readings ? { data: { ...r.data, readings: r.data.readings.map((s) =>
      (s.timestamp === '2026-12-06T12:00:00+08:00' ? { ...s, timestamp: new Date(now).toISOString() } : s)) } } : r);
    const run = (temp, hum, slowData = slow(), now = sgTime('12:00'), errors = []) =>
      runNode(wf, NODE, { nodes: buildNodes(fresh(temp, now), fresh(hum, now), errors), input: [slowData], now });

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

    const alertOf = async (...args) => {
      const [first, ...rest] = (await run(...args)).map((i) => i.json);
      assert.equal(first.app, null);
      assert.ok(rest.every((i) => !CORE.includes(i.app)));
      return first.alert;
    };

    test('raises a WEATHER STALE alert when no core app can be built', async () => {
      assert.match(await alertOf(readingsResp([]), readingsResp([]), slow({ forecast: null, pm25: null, fetchErrors: ['pm25: timeout'] })),
        /^WEATHER STALE \| .*pm25: timeout/);
    });

    test('every app has a lifetime; core apps 17 min', async () => {
      const items = await run(oneSet({ S_NEAR: 30 }), oneSet({ S_NEAR: 70 }), slow(), sgTime('19:00'));
      const out = byApp(items);
      for (const app of CORE) assert.equal(out[app].lifetimeMs, 17 * 60 * 1000, app);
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

    test('an old reading set counts as missing; one without a timestamp does not', async () => {
      const old = (min) => new Date(sgTime('12:00') - min * 60000).toISOString();
      let out = byApp(await run(oneSet({ S_NEAR: 30 }, old(3 * 1440)), oneSet({ S_NEAR: 70 }, old(29))));
      assert.equal(out.current_weather.text, '--°C 70%');
      out = byApp(await run(oneSet({ S_NEAR: 30 }, undefined), oneSet({ S_NEAR: 70 }, 'not a date')));
      assert.equal(out.current_weather.text, '30°C 70%');
      assert.match(await alertOf(oneSet({ S_NEAR: 30 }, old(31)), readingsResp([]), slow({ forecast: null, pm25: null })),
        /^WEATHER STALE \| .*temperature: newest reading is 31 min old/);
    });

    test('names the sources that were too old to show, on the first item only', async () => {
      const old = new Date(sgTime('12:00') - 45 * 60000).toISOString();
      const staleOf = async (...args) => {
        const [first, ...rest] = (await run(...args)).map((i) => i.json);
        assert.ok(first.app && rest.every((r) => !('stale' in r)));
        return first.stale;
      };
      const [t, h] = [oneSet({ S_NEAR: 30 }), oneSet({ S_NEAR: 70 })];
      assert.equal(await staleOf(t, h), undefined);
      assert.deepEqual(await staleOf(oneSet({ S_NEAR: 30 }, old), h), ['temperature: newest reading is 45 min old']);
      const fetchErrors = ['forecast: two-hr-forecast: newest item is 150 min old', 'pm25: timeout', 'astro: timeout'];
      assert.deepEqual(await staleOf(t, h, slow({ forecast: null, fetchErrors })), [fetchErrors[0]]);  // PM2.5 still cached
      assert.deepEqual(await staleOf(t, h, slow({ fetchErrors })), undefined);
    });

    test('a failed request still leaves the other cards; with nothing left the API problem is named', async () => {
      const none = { data: {} };
      const errors = [{ short: 'WEATHER API KEY ERR', detail: 'temperature: HTTP 401: x' }];
      const out = byApp(await run(none, oneSet({ S_NEAR: 70 }), slow(), sgTime('12:00'), errors));
      assert.equal(out.current_weather.text, '--°C 70%');
      assert.ok(out.weather_forecast && out.aqi);
      assert.match(await alertOf(none, none, slow({ forecast: null, pm25: null }), sgTime('12:00'), errors),
        /^WEATHER API KEY ERR \| .*temperature: HTTP 401/);
    });

    test('forecast window formats, from timestamps and from the text', async () => {
      const text = async (forecast) => byApp(await run(oneSet({ S_NEAR: 30 }), oneSet({ S_NEAR: 70 }),
        slow({ forecast: { forecast: 'Cloudy', validPeriodText: '', start: null, end: null, ...forecast } }))).weather_forecast.text;
      const d = (hhmm, day = '07') => `2026-12-${day}T${hhmm}:00+08:00`;
      for (const [start, end, period, want] of [
        [d('17:00'), d('19:00'), '5.00 pm to 7.00 pm', 'NEXT 5-7PM'],
        [d('17:30'), d('19:30'), '5.30 pm to 7.30 pm', 'NEXT 5:30-7:30PM'],
        [d('11:30'), d('13:30'), '11.30 am to 1.30 pm', 'NEXT 11:30AM-1:30PM'],
        [d('00:00'), d('02:00'), 'Midnight to 2.00 am', 'NEXT 12-2AM'],
        [d('12:00'), d('14:00'), 'Midday to 2.00 pm', 'NEXT 12-2PM'],
        [d('22:00'), d('00:00', '08'), '10.00 pm to Midnight', 'NEXT 10PM-12AM'],
      ]) {
        assert.equal(await text({ start, end }), want);
        assert.equal(await text({ validPeriodText: period }), want);   // fallback
      }
      assert.equal(await text({ validPeriodText: 'tonight' }), 'NEXT TONIGHT');
    });

    test('the forecast card does not outlive its window', async () => {
      const life = async (end) => byApp(await run(oneSet({ S_NEAR: 30 }), oneSet({ S_NEAR: 70 }),
        slow({ forecast: { forecast: 'Cloudy', validPeriodText: '', start: '2026-12-06T10:00:00+08:00', end } }))).weather_forecast.lifetimeMs;
      assert.equal(await life('2026-12-06T12:05:00+08:00'), 5 * 60000);
      assert.equal(await life('2026-12-06T13:00:00+08:00'), 17 * 60000);
    });

    test('forecast window and PM2.5 band', async () => {
      const out = byApp(await run(oneSet({ S_NEAR: 30 }), oneSet({ S_NEAR: 70 }), slow({ pm25: 45.4 })));
      assert.equal(out.weather_forecast.text, 'NEXT 5-7PM');
      assert.equal(out.aqi.text, 'PM2.5 45');
      assert.equal(out.aqi.icon, '39710');
    });
  });
}
