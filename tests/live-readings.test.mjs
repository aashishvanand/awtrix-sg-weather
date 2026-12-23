// Fetch Air Temperature / Relative Humidity (simulated) -> Plan Live Retries
// -> Retry Live Readings (simulated) -> Resolve Live Readings, and on through
// the rest of the run.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { VARIANTS, loadWorkflow, runNode, mockHttp, config, oneSet, slow, sgTime } from './helpers.mjs';

const T = 'Fetch Air Temperature (data.gov.sg)';
const H = 'Fetch Relative Humidity (data.gov.sg)';
const now = sgTime('12:00');
const withType = (resp, readingType) => ({ code: 0, data: { ...resp.data, readingType } });
const TEMP = withType(oneSet({ S_NEAR: 30 }), 'DBT 1M F');
const HUM = withType(oneSet({ S_NEAR: 70 }), 'RH 1M F');
const failed = (httpCode, message) => ({ error: { message, httpCode: httpCode && String(httpCode) } });

for (const v of VARIANTS) {
  describe(`live readings [${v.file}]`, () => {
    const wf = loadWorkflow(v.file);
    async function readings(temp, hum, retry = {}) {
      const nodes = { [T]: temp, [H]: hum };
      const plan = (await runNode(wf, 'Plan Live Retries', { nodes })).map((i) => i.json);
      const input = plan[0].retry ? plan.map((p) => retry[p.source]) : plan;
      const [{ json }] = await runNode(wf, 'Resolve Live Readings', { nodes: { ...nodes, 'Plan Live Retries': plan }, input });
      return { plan, json };
    }

    test('both fine: no retry', async () => {
      const { plan, json } = await readings(TEMP, HUM);
      assert.deepEqual(plan, [{ retry: false }]);
      assert.deepEqual(json, { temperature: TEMP.data, humidity: HUM.data, errors: [] });
    });

    test('a failed request is retried once, by endpoint name', async () => {
      const { plan, json } = await readings(TEMP, failed(503, 'Service unavailable'), { humidity: HUM });
      assert.deepEqual(plan, [{ retry: true, source: 'humidity', endpoint: 'relative-humidity' }]);
      assert.deepEqual(json.humidity, HUM.data);
      assert.deepEqual(json.errors, []);
    });

    test('both fail: each keeps its own retry result', async () => {
      const { json } = await readings(failed(null, 'timeout'), failed(429, 'Too many'), { temperature: failed(null, 'timeout'), humidity: HUM });
      assert.equal(json.temperature, null);
      assert.deepEqual(json.humidity, HUM.data);
      assert.deepEqual(json.errors, [{ short: 'WEATHER API DOWN', detail: 'temperature: timeout' }]);
    });

    test('a port in a network error is not taken for an HTTP status', async () => {
      for (const message of ['connect ECONNREFUSED 203.0.113.1:443', 'connect ETIMEDOUT 203.0.113.1:443']) {
        const { plan, json } = await readings(failed(null, message), HUM, { temperature: TEMP });
        assert.deepEqual(plan.map((p) => p.source), ['temperature'], message);
        assert.deepEqual(json.temperature, TEMP.data);
      }
      for (const message of ['401 - {"code":1}', 'Request failed with status code 403', 'HTTP 404: x']) {
        assert.deepEqual((await readings(failed(null, message), HUM)).plan, [{ retry: false }], message);
      }
      assert.equal((await readings(failed(null, '503 - busy'), HUM, { temperature: TEMP })).plan[0].retry, true);
    });

    test('a rejected key is not retried and is named', async () => {
      const { plan, json } = await readings(failed(401, 'Authorization failed'), failed(403, 'Forbidden'));
      assert.deepEqual(plan, [{ retry: false }]);
      assert.deepEqual(json.errors.map((e) => e.short), ['WEATHER API KEY ERR', 'WEATHER API KEY ERR']);
      assert.equal(json.errors[0].detail, 'temperature: HTTP 401: Authorization failed');
    });

    test('input passed through by a node that never ran is not taken for data', async () => {
      // Humidity node without a credential: hands on the temperature response.
      let { json } = await readings(TEMP, TEMP, { humidity: TEMP });
      assert.equal(json.humidity, null);
      assert.equal(json.errors[0].short, 'WEATHER API KEY ERR');
      ({ json } = await readings(config(), config(), { temperature: config(), humidity: config() }));
      assert.deepEqual(json.errors.map((e) => e.short), ['WEATHER API KEY ERR', 'WEATHER API KEY ERR']);
    });

    test('an error given as plain text, and a non-JSON answer', async () => {
      const e = { error: 'Credential with ID "x" does not exist' };
      const { json } = await readings(e, { data: '<html>' }, { temperature: e, humidity: { data: '<html>' } });
      assert.deepEqual(json.errors.map((x) => x.short), ['WEATHER API KEY ERR', 'WEATHER API DOWN']);
    });

    test('temperature down: the other cards are pushed, clock health is checked, the API is named', async () => {
      const down = failed(503, 'Service unavailable');
      const { json: live } = await readings(down, HUM, { temperature: down });
      const nodes = { 'Config (edit per location)': config(), 'Resolve Live Readings': live };
      const input = (await runNode(wf, 'Build Payloads', { nodes, input: [slow()], now })).map((i) => i.json);
      const staticData = { pushHealth: { TC002: { streak: 3, kind: 'OFFLINE', detail: 'x' } } };
      const http = mockHttp(() => ({}));
      await runNode(wf, 'Push to Clock', { nodes, input, staticData, http, now });
      assert.deepEqual(http.calls.map((c) => c.url.split('/').pop()), ['current_weather', 'weather_forecast', 'aqi']);
      assert.equal(JSON.parse(http.calls[0].body).text, '--°C 70%');
      await assert.rejects(runNode(wf, 'Check Clock Health', { nodes: { ...nodes, 'Build Payloads': input }, staticData }),
        /^Error: TC002 OFFLINE \| x.* \|\| WEATHER API DOWN \| temperature: HTTP 503/);
    });
  });
}
