import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { VARIANTS, loadWorkflow, runNode, mockHttp, unreachable, httpError, config, buildNodes, oneSet, slow } from './helpers.mjs';

const PAYLOADS = [
  { app: 'current_weather', payload: { text: 'A' }, tc002Payload: { durationMs: 1 } },
  { app: 'weather_forecast', payload: { text: 'B' }, tc002Payload: { durationMs: 2 } },
  { app: 'aqi', payload: { text: 'C' }, tc002Payload: {} },
];

for (const v of VARIANTS) {
  describe(`push nodes [${v.file}, ${v.firmware}]`, () => {
    const wf = loadWorkflow(v.file);
    const push1 = (sd, http, cfg = config(), { input = PAYLOADS, now } = {}) =>
      runNode(wf, 'Push to Clock', { nodes: { 'Config (edit per location)': cfg }, input, staticData: sd, http, now });
    const push2 = (sd, http, cfg = config(), { input = PAYLOADS, now } = {}) =>
      runNode(wf, 'Push to Clock 2 (TC002)', { nodes: { 'Config (edit per location)': cfg }, input, staticData: sd, http, now });
    const check = (sd, errors = [], built = PAYLOADS) => runNode(wf, 'Check Clock Health', { nodes: { 'Resolve Live Readings': { errors }, 'Build Payloads': built }, staticData: sd });

    test('TC001: PUTs each app and passes the payloads through', async () => {
      const sd = {};
      const http = mockHttp(() => ({}));
      const out = await push1(sd, http);
      assert.deepEqual(out.map((o) => o.json), PAYLOADS);
      assert.deepEqual(out.map((o) => o.pairedItem.item), [0, 1, 2]);
      assert.deepEqual(http.calls.map((c) => [c.method, c.url]), [
        ['PUT', 'http://192.168.1.10/api/v1/apps/pushed/current_weather'],
        ['PUT', 'http://192.168.1.10/api/v1/apps/pushed/weather_forecast'],
        ['PUT', 'http://192.168.1.10/api/v1/apps/pushed/aqi'],
      ]);
      assert.equal(http.calls[0].body, JSON.stringify({ text: 'A' }));
      assert.equal(http.calls[0].timeout, 5000);
      assert.equal(sd.pushHealth.TC001.streak, 0);
    });

    test('TC002: endpoint matches the firmware', async () => {
      const http = mockHttp(() => ({}));
      const out = await push2({}, http);
      assert.deepEqual(out.map((o) => o.json.ok), [true, true, true]);
      const expected = v.firmware === 'ng'
        ? ['PUT', 'http://192.168.1.11/api/v1/apps/pushed/aqi']
        : ['POST', 'http://192.168.1.11/api/custom?name=aqi'];
      assert.deepEqual([http.calls[2].method, http.calls[2].url], expected);
      assert.equal(http.calls[2].body, '{}');
    });

    test('a transient failure is retried once', async () => {
      let n = 0;
      const http = mockHttp(() => { if (n++ === 0) throw unreachable(); return {}; });
      const sd = {};
      await push1(sd, http);
      assert.equal(http.calls.length, 4);
      assert.equal(sd.pushHealth.TC001.streak, 0);
    });

    test('unreachable clock: remaining apps skipped, streak counted', async () => {
      const http = mockHttp(() => { throw unreachable(); });
      const sd = {};
      const out = await push2(sd, http, config());
      assert.equal(http.calls.length, 2);                      // first app, two tries
      assert.deepEqual(out.map((o) => !!o.json.skipped), [false, true, true]);
      assert.equal(sd.pushHealth.TC002.streak, 1);
      assert.equal(sd.pushHealth.TC002.kind, 'OFFLINE');
    });

    test('rejected pushes are PUSH ERR, other apps still sent', async () => {
      const http = mockHttp(({ url }) => { if (url.includes('weather_forecast')) throw httpError(422); return {}; });
      const sd = {};
      await push1(sd, http, config({ CLOCK2_IP: '' }));
      assert.equal(http.calls.length, 3);                      // a 422 isn't retried
      assert.equal(sd.pushHealth.TC001.kind, 'PUSH ERR');
      assert.match(sd.pushHealth.TC001.detail, /weather_forecast: HTTP 422/);
    });

    test('only no response, 429 and 5xx are retried; Retry-After is honoured, capped', async () => {
      const tries = async (err) => {
        const sleeps = [];
        const http = mockHttp(() => { throw err; });
        await runNode(wf, 'Push to Clock', { nodes: { 'Config (edit per location)': config() }, input: PAYLOADS.slice(0, 1), http, sleeps });
        return [http.calls.length, ...sleeps];
      };
      assert.deepEqual(await tries(httpError(401)), [1]);
      assert.deepEqual(await tries(httpError(422)), [1]);
      assert.deepEqual(await tries(httpError(500)), [2, 1000]);
      assert.deepEqual(await tries(httpError(429)), [2, 1000]);
      assert.deepEqual(await tries(unreachable()), [2, 1000]);
      assert.deepEqual(await tries(httpError(503, { 'retry-after': '2' })), [2, 2000]);
      assert.deepEqual(await tries(httpError(503, { 'retry-after': '600' })), [2, 5000]);
    });

    test('web login: each clock gets its own, and none when blank', async () => {
      const auth = async (push, cfg) => {
        const http = mockHttp(() => ({}));
        await push({}, http, config(cfg));
        return http.calls[0].headers;
      };
      const basic = (s) => `Basic ${Buffer.from(s).toString('base64')}`;
      const cfg = { CLOCK_USER: 'admin', CLOCK_PASS: ' p:ss ', CLOCK2_USER: 'two', CLOCK2_PASS: 'x' };
      assert.deepEqual(await auth(push1, cfg), { 'Content-Type': 'application/json', Authorization: basic('admin: p:ss ') });
      assert.equal((await auth(push2, cfg)).Authorization, basic('two:x'));
      assert.deepEqual(await auth(push1, { CLOCK_USER: '', CLOCK_PASS: '' }), { 'Content-Type': 'application/json' });
      assert.deepEqual(await auth(push2, {}), { 'Content-Type': 'application/json' });
    });

    test('Check Clock Health reports failed readings, with any clock alert', async () => {
      const down = { short: 'WEATHER API DOWN', detail: 'temperature: timeout' };
      const key = { short: 'WEATHER API KEY ERR', detail: 'humidity: HTTP 401: x' };
      await assert.rejects(check({}, [down]), /^Error: WEATHER API DOWN \| temperature: timeout$/);
      await assert.rejects(check({ pushHealth: { TC001: { streak: 3, kind: 'OFFLINE', detail: 'x' } } }, [down, key]),
        /^Error: TC001 OFFLINE \| .* \|\| WEATHER API KEY ERR \| humidity.* \|\| WEATHER API DOWN \| temperature/);
    });

    test('Check Clock Health names old data after the other alerts, once', async () => {
      const [first, ...rest] = PAYLOADS;
      const built = [{ ...first, stale: ['temperature: newest reading is 45 min old', 'forecast: x'] }, ...rest];
      await assert.rejects(check({}, [], built), /^Error: WEATHER STALE \| temperature: newest reading is 45 min old; forecast: x$/);
      await assert.rejects(check({}, [{ short: 'WEATHER API DOWN', detail: 'humidity: timeout' }], built),
        /^Error: WEATHER API DOWN \| humidity: timeout \|\| WEATHER STALE \| temperature/);
      await check({});
    });

    test('no weather data: old cards are cleared or left to expire, then the run fails once', async () => {
      const now = Date.parse('2026-12-06T12:00:00+08:00');
      const cfg = { 'Config (edit per location)': config() };
      const errors = [{ short: 'WEATHER API DOWN', detail: 'temperature: timeout' }];
      const built = (await runNode(wf, 'Build Payloads', {
        nodes: buildNodes({}, {}, errors), input: [slow({ forecast: null, pm25: null })], now,
      })).map((i) => i.json);
      assert.deepEqual(built.map((b) => b.app), [null]);
      const sd = { pushHealth: { TC001: { streak: 2 }, TC002: { streak: 2 } } };
      const http = mockHttp(() => ({}));
      const passed = (await push1(sd, http, config(), { input: built, now })).map((i) => i.json);
      assert.equal(http.calls.length, 0);
      const input = (await runNode(wf, 'Build Payload TC002', { nodes: cfg, input: passed })).map((i) => i.json);
      const out = await push2(sd, http, config(), { input, now });
      assert.ok(out.length > 0, 'Check Clock Health must still run');
      assert.equal(http.calls.length, v.firmware === 'stock' ? 5 : 0);
      assert.ok(http.calls.every((c) => c.body === '{}'));
      assert.equal(sd.pushHealth.TC001.streak, 2);             // nothing sent: no news
      await assert.rejects(check(sd, errors, built), (e) => e.message.split('WEATHER API DOWN').length === 2);
    });

    test('a card with a deadline never outlives it, however slow the clock', async () => {
      const T0 = Date.parse('2026-12-06T13:29:55+08:00');
      const card = { text: 'F', lifetimeMs: 17 * 60000 };
      const input = [{ app: 'weather_forecast', payload: card, tc002Payload: card, expiresAt: T0 + 5000 }];
      for (const push of [push1, push2]) {
        let t = T0;
        let http = mockHttp(() => { t += 2000; if (http.calls.length === 1) throw unreachable(); return {}; });
        await push({}, http, config(), { input, now: () => t });
        assert.deepEqual(http.calls.map((c) => JSON.parse(c.body).lifetimeMs), [5000, 3000]);

        t = T0 + 5000;                                         // already over: not sent, no news
        http = mockHttp(() => ({}));
        const sd = {};
        await push(sd, http, config(), { input, now: () => t });
        assert.equal(http.calls.length, 0);
        assert.deepEqual(sd.pushHealth, {});

        t = T0;                                                // over by the retry: still a failure
        http = mockHttp(() => { t += 5000; throw unreachable(); });
        await push(sd, http, config(), { input, now: () => t });
        assert.equal(http.calls.length, 1);
        assert.equal(Object.values(sd.pushHealth)[0].streak, 1);
      }
    });

    test('success resets the streak', async () => {
      const sd = { pushHealth: { TC001: { streak: 2, kind: 'OFFLINE', detail: 'x' } } };
      await push1(sd, mockHttp(() => ({})));
      assert.equal(sd.pushHealth.TC001.streak, 0);
    });

    test('push nodes never throw; Check Clock Health alerts after 3 failed runs', async () => {
      const dead = mockHttp(() => { throw unreachable(); });
      const ok = mockHttp(() => ({}));
      const sd = {};
      for (let run = 1; run <= 2; run++) {
        await push1(sd, dead);                                 // no throw, ever
        await push2(sd, ok);
        await check(sd);
      }
      await push1(sd, dead);                                   // 3rd failure
      await push2(sd, ok);
      await assert.rejects(check(sd), /^Error: TC001 OFFLINE \| unreachable at 192\.168\.1\.10 .*3 runs in a row/);
      await push1(sd, ok);                                     // recovers
      await push2(sd, ok);
      await check(sd);
    });

    test('the TC002\'s push results persist while the TC001 is alerting', async () => {
      const dead = mockHttp(() => { throw unreachable(); });
      const sd = { pushHealth: { TC001: { streak: 2, kind: 'OFFLINE', detail: 'x' } } };
      await push1(sd, dead);                                   // 3rd TC001 failure, no throw
      await push2(sd, mockHttp(() => ({})));
      // The regression: this used to be thrown away with the TC002 node.
      assert.equal(sd.pushHealth.TC002.streak, 0);
      assert.ok(sd.pushHealth.TC002.lastOkAt);
      assert.deepEqual(Object.keys(sd.pushCache.TC002.apps).sort(), ['aqi', 'current_weather', 'weather_forecast']);
      await assert.rejects(check(sd), /TC001 OFFLINE \| /);
    });

    test('with TC002 disabled, the TC002 node clears its state and the TC001 alert still fires', async () => {
      const dead = mockHttp(() => { throw unreachable(); });
      const cfg = config({ CLOCK2_IP: 'YOUR_CLOCK2_IP' });
      const sd = {
        pushHealth: { TC002: { streak: 9, kind: 'OFFLINE', detail: 'old' } },
        pushCache: { TC002: { host: '192.168.1.11', apps: { aqi: { fp: 'x', at: 0 } } } },
      };
      const http2 = mockHttp(() => ({}));
      for (let run = 1; run <= 3; run++) {
        await push1(sd, dead, cfg);
        await push2(sd, http2, cfg);                           // skip item, no HTTP
        if (run < 3) await check(sd);
      }
      assert.equal(http2.calls.length, 0);
      assert.equal(sd.pushHealth.TC002, undefined);            // stale TC002 state dropped
      assert.equal(sd.pushCache.TC002, undefined);
      await assert.rejects(check(sd), /^Error: TC001 OFFLINE \| /);
    });

    test('both clocks failing are reported together', async () => {
      const dead = mockHttp(() => { throw unreachable(); });
      const sd = { pushHealth: { TC001: { streak: 2 }, TC002: { streak: 2 } } };
      await push1(sd, dead);
      await push2(sd, dead);
      await assert.rejects(check(sd), (e) => /TC001 OFFLINE \|.* \|\| TC002 OFFLINE \|/.test(e.message));
    });

    test('Check Clock Health stays quiet below the threshold', async () => {
      const sd = { pushHealth: { TC001: { streak: 2, kind: 'OFFLINE', detail: 'x' } } };
      await check(sd);
    });

    test('no card expires when one run is missed', async () => {
      const START = Date.parse('2026-12-06T20:00:00+08:00');   // sunset window and moon both on
      const fields = [[push1, 'payload']];
      if (v.firmware === 'ng') fields.push([push2, 'tc002Payload']);
      for (const [push, field] of fields) {
        for (let missed = 1; missed <= 6; missed++) {
          const sd = {};
          const expires = {};
          for (let run = 0; run <= 8; run++) {
            if (run === missed) continue;
            const now = START + run * 5 * 60000 + (run % 2) * 30000;  // up to 30 s of jitter
            for (const [app, at] of Object.entries(expires)) assert.ok(at > now, `${app} expired (missed run ${missed})`);
            let input = (await runNode(wf, 'Build Payloads', {
              nodes: buildNodes(oneSet({ S_NEAR: 30 }, new Date(now).toISOString()), oneSet({ S_NEAR: 70 }, new Date(now).toISOString())),
              input: [slow()], now,
            })).map((i) => i.json);
            assert.equal(input.length, 5);
            if (field === 'tc002Payload') {
              input = (await runNode(wf, 'Build Payload TC002', { nodes: { 'Config (edit per location)': config() }, input })).map((i) => i.json);
            }
            const http = mockHttp(({ url, body }) => { expires[url.split('/').pop()] = now + JSON.parse(body).lifetimeMs; return {}; });
            await push(sd, http, config(), { input, now });
          }
          assert.equal(Object.keys(expires).length, 5);
        }
      }
    });

    describe('unchanged payloads', () => {
      const T0 = Date.parse('2026-12-06T12:00:00+08:00');
      const MIN = 60 * 1000;
      const core = (text) => ({ app: 'current_weather', payload: { text, lifetimeMs: 17 * MIN }, tc002Payload: { text, lifetimeMs: 17 * MIN } });
      const short = { app: 'moon_phase', payload: { text: 'M', lifetimeMs: 12 * MIN }, tc002Payload: { text: 'M', lifetimeMs: 12 * MIN } };
      const noLifetime = { app: 'aqi', payload: { text: 'P' }, tc002Payload: {} };
      const apps = (http) => http.calls.map((c) => decodeURIComponent(c.url.match(/(?:pushed\/|name=)([^/?&]+)$/)[1]));

      test('17-min lifetime: sent every other run; 12-min lifetime: every run', async () => {
        const sd = {};
        const input = [core('A'), short];
        const sentAt = [];
        for (let run = 0; run < 5; run++) {
          const http = mockHttp(() => ({}));
          const out = await push2(sd, http, config(), { input, now: T0 + run * 5 * MIN + run * 1000 });
          sentAt.push(apps(http));
          if (run === 1) assert.deepEqual(out.map((o) => !!o.json.unchanged), [true, false]);
        }
        assert.deepEqual(sentAt, [
          ['current_weather', 'moon_phase'], ['moon_phase'], ['current_weather', 'moon_phase'],
          ['moon_phase'], ['current_weather', 'moon_phase'],
        ]);
      });

      test('a changed payload is sent at once', async () => {
        const sd = {};
        await push2(sd, mockHttp(() => ({})), config(), { input: [core('A')], now: T0 });
        const http = mockHttp(() => ({}));
        await push2(sd, http, config(), { input: [core('B')], now: T0 + 5 * MIN });
        assert.deepEqual(apps(http), ['current_weather']);
      });

      test('no lifetime: re-sent every 15 min at the latest', async () => {
        const sd = {};
        const sends = [];
        for (let run = 0; run < 4; run++) {
          const http = mockHttp(() => ({}));
          await push2(sd, http, config(), { input: [noLifetime], now: T0 + run * 5 * MIN });
          sends.push(http.calls.length);
        }
        assert.deepEqual(sends, [1, 0, 0, 1]);
      });

      test('a run that sends nothing leaves the health record alone', async () => {
        const sd = {};
        await push2(sd, mockHttp(() => ({})), config(), { input: [core('A')], now: T0 });
        const before = structuredClone(sd.pushHealth.TC002);
        const http = mockHttp(() => ({}));
        await push2(sd, http, config(), { input: [core('A')], now: T0 + 5 * MIN });
        assert.equal(http.calls.length, 0);
        assert.deepEqual(sd.pushHealth.TC002, before);
      });

      test('after the clock was unreachable, everything is re-sent', async () => {
        const sd = {};
        const input = [core('A'), { ...core('B'), app: 'weather_forecast' }];
        await push1(sd, mockHttp(() => ({})), config(), { input, now: T0 });
        await push1(sd, mockHttp(() => { throw unreachable(); }), config(),
          { input: [core('changed'), input[1]], now: T0 + 5 * MIN });   // a changed card, so the clock is contacted
        const http = mockHttp(() => ({}));
        await push1(sd, http, config(), { input, now: T0 + 6 * MIN });
        assert.equal(http.calls.length, 2);
      });

      test('a rejected app is retried next run; the others are not', async () => {
        const sd = {};
        const input = [core('A'), { ...core('B'), app: 'weather_forecast' }];
        await push1(sd, mockHttp(({ url }) => { if (url.includes('weather_forecast')) throw httpError(422); return {}; }),
          config(), { input, now: T0 });
        const http = mockHttp(() => ({}));
        await push1(sd, http, config(), { input, now: T0 + 5 * MIN });
        assert.deepEqual(apps(http), ['weather_forecast']);
      });

      test('a new clock IP starts afresh', async () => {
        const sd = {};
        await push1(sd, mockHttp(() => ({})), config(), { input: [core('A')], now: T0 });
        const http = mockHttp(() => ({}));
        await push1(sd, http, config({ CLOCK_IP: '192.168.1.99' }), { input: [core('A')], now: T0 + 5 * MIN });
        assert.equal(http.calls.length, 1);
      });
    });
  });
}
