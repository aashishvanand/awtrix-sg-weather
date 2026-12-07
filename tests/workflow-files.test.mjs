// Static checks on the workflow JSONs: they parse, the published ones hold
// only placeholders, the wiring is intact, and the variants haven't drifted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, VARIANTS, loadWorkflow, nodeCode } from './helpers.mjs';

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
    assert.deepEqual(next('Build Payloads'), ['Push to Clock']);
    assert.deepEqual(next('Push to Clock'), ['Build Payload TC002']);
    assert.deepEqual(next('Build Payload TC002'), ['Push to Clock 2 (TC002)']);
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
