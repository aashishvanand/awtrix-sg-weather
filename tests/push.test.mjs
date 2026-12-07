import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { VARIANTS, loadWorkflow, runNode, mockHttp, unreachable, httpError, config } from './helpers.mjs';

const PAYLOADS = [
  { app: 'current_weather', payload: { text: 'A' }, tc002Payload: { durationMs: 1 } },
  { app: 'weather_forecast', payload: { text: 'B' }, tc002Payload: { durationMs: 2 } },
  { app: 'aqi', payload: { text: 'C' }, tc002Payload: {} },
];

for (const v of VARIANTS) {
  describe(`push nodes [${v.file}, ${v.firmware}]`, () => {
    const wf = loadWorkflow(v.file);
    const push1 = (sd, http, cfg = config()) =>
      runNode(wf, 'Push to Clock', { nodes: { 'Config (edit per location)': cfg }, input: PAYLOADS, staticData: sd, http });
    const push2 = (sd, http, cfg = config()) =>
      runNode(wf, 'Push to Clock 2 (TC002)', { nodes: { 'Config (edit per location)': cfg }, input: PAYLOADS, staticData: sd, http });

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
      assert.equal(http.calls.length, 4);
      assert.equal(sd.pushHealth.TC001.kind, 'PUSH ERR');
      assert.match(sd.pushHealth.TC001.detail, /weather_forecast: HTTP 422/);
    });

    test('success resets the streak', async () => {
      const sd = { pushHealth: { TC001: { streak: 2, kind: 'OFFLINE', detail: 'x' } } };
      await push1(sd, mockHttp(() => ({})));
      assert.equal(sd.pushHealth.TC001.streak, 0);
    });

    test('alerts after 3 failed runs; TC001 defers to the TC002 node when it is enabled', async () => {
      const dead = mockHttp(() => { throw unreachable(); });
      const ok = mockHttp(() => ({}));
      const sd = {};
      for (let run = 1; run <= 2; run++) { await push1(sd, dead); await push2(sd, ok); }
      await push1(sd, dead);                                   // 3rd failure: no throw here
      await assert.rejects(push2(sd, ok), /^Error: TC001 OFFLINE \| unreachable at 192\.168\.1\.10 .*3 runs in a row/);
      await push1(sd, ok);                                     // recovers
      await push2(sd, ok);
    });

    test('with TC002 disabled, the TC001 node alerts itself', async () => {
      const dead = mockHttp(() => { throw unreachable(); });
      const cfg = config({ CLOCK2_IP: 'YOUR_CLOCK2_IP' });
      const sd = { pushHealth: { TC002: { streak: 9, kind: 'OFFLINE', detail: 'old' } } };
      await push1(sd, dead, cfg);
      await push1(sd, dead, cfg);
      assert.equal(sd.pushHealth.TC002, undefined);            // stale TC002 state dropped
      await assert.rejects(push1(sd, dead, cfg), /^Error: TC001 OFFLINE \| /);
    });

    test('both clocks failing are reported together', async () => {
      const dead = mockHttp(() => { throw unreachable(); });
      const sd = { pushHealth: { TC001: { streak: 2 }, TC002: { streak: 2 } } };
      await push1(sd, dead);
      await assert.rejects(push2(sd, dead), (e) => /TC001 OFFLINE \|.* \|\| TC002 OFFLINE \|/.test(e.message));
    });
  });
}
