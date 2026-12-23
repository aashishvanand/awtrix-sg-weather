import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, loadWorkflow, runNode } from './helpers.mjs';

const FILES = ['n8n_weather_error_workflow.json', 'n8n_weather_error_workflow.local.json']
  .filter((f) => fs.existsSync(path.join(ROOT, f)));
const CFG = { CLOCK_IP: '192.168.1.10', CLOCK2_IP: '192.168.1.11' };
const event = (lastNodeExecuted, message, extra = {}) => ({ execution: { lastNodeExecuted, error: { message, ...extra } } });

for (const file of FILES) {
  describe(`Build Error Card [${file}]`, () => {
    const wf = loadWorkflow(file);
    const card = async (ev, cfg = CFG) => runNode(wf, 'Build Error Card', {
      nodes: { 'Config (edit per location)': cfg, 'Error Trigger': ev },
    });
    const text = async (ev) => (await card(ev))[0].json.body.text;

    test('short text from "<SHORT> | detail" messages', async () => {
      assert.equal(await text(event('Check Clock Health', 'TC002 OFFLINE | unreachable at x, 3 runs in a row')), 'TC002 OFFLINE');
      assert.equal(await text(event('Check Clock Health',
        'TC001 OFFLINE | a, 3 runs in a row || TC002 PUSH ERR | b, 4 runs in a row')), 'TC001 OFFLINE / TC002 PUSH ERR');
      assert.equal(await text(event('Build Payloads', 'WEATHER STALE | No temperature ...')), 'WEATHER STALE');
    });

    test('mapped by failing node otherwise', async () => {
      assert.equal(await text(event('Fetch Air Temperature (data.gov.sg)', 'Request failed with status code 401')), 'WEATHER API KEY ERR');
      assert.equal(await text(event('Fetch Relative Humidity (data.gov.sg)', 'timeout of 10000ms exceeded')), 'WEATHER API DOWN');
      assert.equal(await text(event('Fetch Air Temperature (data.gov.sg)', 'Node does not have any credentials set')), 'WEATHER API KEY ERR');
      assert.equal(await text(event('Fetch Air Temperature (data.gov.sg)', 'Credential with ID "x" does not exist for type "httpHeaderAuth".')), 'WEATHER API KEY ERR');
      assert.equal(await text(event('Validate Config', 'Config (edit per location): CLOCK_IP must be ...')), 'WEATHER CONFIG ERR');
      assert.equal(await text({}), 'WEATHER ERR');
    });

    test('pushes to both clocks; TC002 gets a 52x16 layout', async () => {
      const out = (await card(event('Build Payloads', 'WEATHER STALE | x'))).map((o) => o.json);
      assert.deepEqual(out.map((o) => o.url), [
        'http://192.168.1.10/api/v1/apps/pushed/weather_error',
        'http://192.168.1.11/api/v1/apps/pushed/weather_error',
      ]);
      assert.equal(out[0].body.lifetimeMs, 15 * 60 * 1000);
      assert.equal(out[1].body.layout.regions[0].text, 'WEATHER STALE');
      assert.deepEqual(out[1].body.layout.regions[0].box, [0, 0, 52, 16]);
    });

    test('sends each clock its web login, if set', async () => {
      const ev = event('Build Payloads', 'WEATHER STALE | x');
      const headers = async (cfg) => (await card(ev, cfg)).map((o) => o.json.headers);
      const plain = { 'Content-Type': 'application/json' };
      assert.deepEqual(await headers({ ...CFG, CLOCK2_USER: '' }), [plain, plain]);
      assert.deepEqual(await headers({ ...CFG, CLOCK2_USER: 'admin', CLOCK2_PASS: 'pw' }),
        [plain, { ...plain, Authorization: `Basic ${Buffer.from('admin:pw').toString('base64')}` }]);
      const push = wf.nodes.find((n) => n.name === 'Push Error to Clock').parameters;
      assert.equal(push.jsonHeaders, '={{ JSON.stringify($json.headers) }}');
    });

    test('blank CLOCK2_IP pushes to the TC001 only', async () => {
      const out = await card(event('Build Payloads', 'WEATHER STALE | x'), { CLOCK_IP: '192.168.1.10', CLOCK2_IP: 'YOUR_CLOCK2_IP' });
      assert.equal(out.length, 1);
    });
  });
}
