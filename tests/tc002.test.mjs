import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { VARIANTS, loadWorkflow, runNode, config, byApp } from './helpers.mjs';

const NODE = 'Build Payload TC002';
const ALL_APPS = ['current_weather', 'weather_forecast', 'aqi', 'sunrise_sunset', 'moon_phase'];
const upstream = [
  { app: 'current_weather', payload: { text: '30°C 70%', icon: '53384', durationMs: 8000, textCase: 'upper', lifetimeMs: 900000 } },
  { app: 'aqi', payload: { text: 'PM2.5 12', icon: '39706', durationMs: 8000, textCase: 'upper', lifetimeMs: 900000 } },
];

for (const v of VARIANTS) {
  describe(`${NODE} [${v.file}, ${v.firmware}]`, () => {
    const wf = loadWorkflow(v.file);
    const run = (input, cfg = config()) => runNode(wf, NODE, { nodes: { 'Config (edit per location)': cfg }, input });

    test('forecast windows split over two lines without losing a time', async () => {
      const lines = async (text) => {
        const p = byApp(await run([{ app: 'weather_forecast', payload: { text, icon: '53384' } }]), 'tc002Payload').weather_forecast;
        return v.firmware === 'ng' ? p.layout.regions.slice(1).map((r) => r.text) : p.text.map((t) => t.content);
      };
      const ng = v.firmware === 'ng';
      assert.deepEqual(await lines('NEXT 5-7PM'), ['NEXT', '5-7PM']);
      assert.deepEqual(await lines('NEXT 12-2AM'), ['NEXT', '12-2AM']);
      assert.deepEqual(await lines('NEXT 12-2PM'), ['NEXT', '12-2PM']);
      assert.deepEqual(await lines('NEXT 5:30-7:30PM'), ng ? ['NEXT', '5:30-7:30PM'] : ['5:30-', '7:30PM']);
      assert.deepEqual(await lines('NEXT 11:30AM-1:30PM'), ng ? ['NEXT', '11:30AM-1:30PM'] : ['11:30AM-', '1:30PM']);
    });

    test('blank or placeholder CLOCK2_IP emits one skip item', async () => {
      for (const cfg of [config({ CLOCK2_IP: '' }), config({ CLOCK2_IP: 'YOUR_CLOCK2_IP' })]) {
        const out = await run(upstream, cfg);
        assert.equal(out.length, 1);
        assert.match(out[0].json.skip, /CLOCK2_IP/);
      }
    });

    if (v.firmware === 'ng') {
      test('the forecast deadline is passed on, outside the payload', async () => {
        const [{ json }] = await run([{ ...upstream[0], app: 'weather_forecast', expiresAt: 123 }]);
        assert.equal(json.expiresAt, 123);
        assert.equal(json.tc002Payload.expiresAt, undefined);
      });

      test('52x16 layout, 15 s, lifetime copied', async () => {
        const out = byApp(await run(upstream), 'tc002Payload');
        assert.deepEqual(Object.keys(out).sort(), ['aqi', 'current_weather']);
        for (const p of Object.values(out)) {
          assert.deepEqual(Object.keys(p).sort(), ['durationMs', 'layout', 'lifetimeMs']);
          assert.equal(p.durationMs, 15000);
          assert.equal(p.lifetimeMs, 900000);
          assert.equal(p.layout.version, 1);
        }
        const regions = Object.fromEntries(out.current_weather.layout.regions.map((r) => [r.id, r]));
        assert.match(regions.icon.icon, /^data:image\/gif;base64,/);
        assert.equal(regions.line1.text, 'TMP 30°C');
        assert.equal(regions.line2.text, 'HUM 70%');
      });
    } else {
      test('ASCII text, inline image, and {} clears for every absent app', async () => {
        const out = await run(upstream);
        const payloads = byApp(out, 'tc002Payload');
        assert.deepEqual(Object.keys(payloads).sort(), [...ALL_APPS].sort());
        for (const app of ['weather_forecast', 'sunrise_sunset', 'moon_phase']) assert.deepEqual(payloads[app], {}, app);
        const cw = payloads.current_weather;
        assert.equal(cw.duration, 15);
        assert.ok(cw.text.every((t) => /^[\x20-\x7E]*$/.test(t.content)));
        assert.equal(cw.text[0].content, 'TMP 30');
        assert.match(cw.image[0].data, /^data:image\/gif;base64,/);
        assert.ok(cw.draw, 'degree ring drawn');
        assert.ok(out.every((o) => o.pairedItem && Number.isInteger(o.pairedItem.item)));
      });
    }
  });
}
