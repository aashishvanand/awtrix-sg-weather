// Static checks on the workflow JSONs: they parse, the published ones hold
// only placeholders, the wiring is intact, and the variants haven't drifted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, VARIANTS, loadWorkflow, nodeCode } from './helpers.mjs';
import { buildWorkflow, outputs, CREDENTIAL_NAME } from '../scripts/build.mjs';

const jsonFiles = fs.readdirSync(ROOT).filter((f) => f.endsWith('.json'));
const PUBLISHED = ['n8n_weather_workflow.json', 'n8n_weather_workflow.ulanzi-firmware.json', 'n8n_weather_error_workflow.json'];

test('every JSON file parses', () => {
  for (const f of jsonFiles) assert.doesNotThrow(() => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8')), f);
});

test('published workflows contain only placeholder config', () => {
  for (const f of PUBLISHED) {
    const raw = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.doesNotMatch(raw, /v2:[A-Za-z0-9:_\-]{20,}/, `${f}: data.gov.sg key`);
    const wf = JSON.parse(raw);
    const cfg = wf.nodes.find((n) => n.name === 'Config (edit per location)');
    for (const a of cfg.parameters.assignments.assignments) {
      assert.match(String(a.value), /^(YOUR_[A-Z0-9_]+)?$/, `${f}: ${a.name}`);
    }
    assert.equal(wf.settings.errorWorkflow, undefined, `${f}: instance-specific errorWorkflow`);
  }
});

test('workflow wiring: push to TC001, then build + push TC002', () => {
  for (const v of VARIANTS) {
    const wf = loadWorkflow(v.file);
    const names = new Set(wf.nodes.map((n) => n.name));
    for (const [from, c] of Object.entries(wf.connections)) {
      assert.ok(names.has(from), `${v.file}: ${from}`);
      for (const out of c.main) for (const t of out) assert.ok(names.has(t.node), `${v.file}: ${from} -> ${t.node}`);
    }
    const next = (n) => wf.connections[n].main[0].map((t) => t.node);
    assert.deepEqual(next('Fetch Air Temperature (data.gov.sg)'), ['Fetch Relative Humidity (data.gov.sg)']);
    assert.deepEqual(next('Fetch Relative Humidity (data.gov.sg)'), ['Plan Live Retries']);
    assert.deepEqual(next('Plan Live Retries'), ['Anything to Retry?']);
    assert.deepEqual(wf.connections['Anything to Retry?'].main.map((out) => out.map((t) => t.node)),
      [['Retry Live Readings (data.gov.sg)'], ['Resolve Live Readings']]);
    assert.deepEqual(next('Retry Live Readings (data.gov.sg)'), ['Resolve Live Readings']);
    assert.deepEqual(next('Resolve Live Readings'), ['Plan Slow Fetches']);
    assert.deepEqual(next('Plan Slow Fetches'), ['Anything to Fetch?']);
    assert.deepEqual(wf.connections['Anything to Fetch?'].main.map((out) => out.map((t) => t.node)),
      [['Fetch Forecast/PM2.5 (data.gov.sg)'], ['Resolve Slow Data (cached 30min)']]);
    assert.deepEqual(next('Fetch Forecast/PM2.5 (data.gov.sg)'), ['Resolve Slow Data (cached 30min)']);
    assert.deepEqual(next('Resolve Slow Data (cached 30min)'), ['Build Payloads']);
    assert.deepEqual(next('Build Payloads'), ['Push to Clock']);
    assert.deepEqual(next('Push to Clock'), ['Build Payload TC002']);
    assert.deepEqual(next('Build Payload TC002'), ['Push to Clock 2 (TC002)']);
    assert.deepEqual(next('Push to Clock 2 (TC002)'), ['Check Clock Health']);
    assert.equal(wf.connections['Check Clock Health'], undefined, `${v.file}: Check Clock Health is last`);
  }
});

test('shared Code nodes are identical across variants', () => {
  const [base, ...others] = VARIANTS.map((v) => ({ ...v, wf: loadWorkflow(v.file) }));
  const codeNodes = base.wf.nodes.filter((n) => n.parameters.jsCode).map((n) => n.name);
  for (const o of others) {
    for (const name of codeNodes) {
      const deviceSpecific = /TC002/.test(name);
      if (deviceSpecific && o.firmware !== base.firmware) continue;
      assert.equal(nodeCode(o.wf, name), nodeCode(base.wf, name), `${o.file}: "${name}" differs from ${base.file}`);
    }
  }
});

test('generated workflows are up to date with src/ (npm run build)', () => {
  for (const { file, text } of outputs()) {
    assert.equal(fs.readFileSync(path.join(ROOT, file), 'utf8'), text, `${file} is stale: run npm run build`);
  }
});

test('configured values starting with "@" are kept as they are', () => {
  const login = { CLOCK_USER: '@admin', CLOCK_PASS: '@example', CLOCK2_USER: '@two', CLOCK2_PASS: '@pass' };
  for (const src of ['workflow.json', 'error-workflow.json']) {
    const wf = buildWorkflow({ src, name: 'x', tc002: 'tc002-ng', config: login });
    const cfg = wf.nodes.find((n) => n.name === 'Config (edit per location)').parameters.assignments.assignments;
    for (const [k, value] of Object.entries(login)) assert.equal(cfg.find((a) => a.name === k).value, value);
  }
});

test('the data.gov.sg key is only ever sent by the credential, and only to data.gov.sg', () => {
  for (const v of VARIANTS) {
    const wf = loadWorkflow(v.file);
    const keyed = wf.nodes.filter((n) => n.credentials);
    assert.deepEqual(keyed.map((n) => n.name).sort(), [
      'Fetch Air Temperature (data.gov.sg)', 'Fetch Forecast/PM2.5 (data.gov.sg)', 'Fetch Relative Humidity (data.gov.sg)',
      'Retry Live Readings (data.gov.sg)',
    ], v.file);
    for (const n of keyed) {
      assert.equal(n.parameters.authentication, 'genericCredentialType', `${v.file}: ${n.name}`);
      assert.equal(n.parameters.genericAuthType, 'httpHeaderAuth', `${v.file}: ${n.name}`);
      assert.equal(n.credentials.httpHeaderAuth.name, CREDENTIAL_NAME, `${v.file}: ${n.name}`);
      assert.match(n.parameters.url, /^=?https:\/\/api-open\.data\.gov\.sg\/v2\/real-time\/api\//, `${v.file}: ${n.name}`);
    }
    const raw = JSON.stringify(wf);
    assert.doesNotMatch(raw, /x-api-key"/i, `${v.file}: hand-built key header`);
    const config = wf.nodes.find((n) => n.name === 'Config (edit per location)').parameters.assignments.assignments;
    assert.ok(!config.some((a) => a.name === 'DATA_GOV_SG_API_KEY'), `${v.file}: key field in Config`);
    // Every fetch continues on error, so one failing never stops the run.
    for (const n of keyed) assert.equal(n.onError, 'continueRegularOutput', `${v.file}: ${n.name}`);
  }
});
