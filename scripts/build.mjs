#!/usr/bin/env node
// Generates the importable workflow JSONs from src/:
//
//   src/workflow.json        node graph, with "@..." markers filled in below
//   src/error-workflow.json  same, for the companion error workflow
//   src/code/*.js            Code-node sources shared by every variant
//   src/code/push/*.js       per-clock push adapters (+ push-common.js)
//   src/code/tc002-ng/       TC002 payload builder for AWTRIX NG
//   src/code/tc002-stock/    TC002 payload builder for the stock firmware (legacy)
//   src/code/tc002-icons.js  inline 16x16 icon table, shared by both builders
//
// A line "// @include <path>" in a source file is replaced by that file
// (relative to src/code/). Published variants get placeholder config only.
// If local.config.json exists (gitignored; see local.config.example.json),
// n8n_weather_workflow.local.json and n8n_weather_error_workflow.local.json
// are generated from it as well.
//
//   npm run build            write the files
//   npm run build -- --check fail if any file is out of date (CI, tests)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const CODE = path.join(SRC, 'code');

export const CREDENTIAL_NAME = 'data.gov.sg API key';
const CONFIG_FIELDS = ['HOME_LAT', 'HOME_LON', 'CLOCK_IP', 'CLOCK2_IP'];
// The clocks' optional web login (AWTRIX NG: System > Web server); blank = off.
const LOGIN_FIELDS = ['CLOCK_USER', 'CLOCK_PASS', 'CLOCK2_USER', 'CLOCK2_PASS'];
const PLACEHOLDER_CONFIG = Object.fromEntries(CONFIG_FIELDS.map((f) => [f, `YOUR_${f}`]));
// Markers for a Config node's fields: the error workflow needs no coordinates.
const CONFIG_MARKERS = {
  '@config': [...CONFIG_FIELDS, ...LOGIN_FIELDS],
  '@clock-config': ['CLOCK_IP', 'CLOCK2_IP', ...LOGIN_FIELDS],
};

export const PUBLISHED = [
  { out: 'n8n_weather_workflow.json', name: 'AWTRIX - Live Weather', tc002: 'tc002-ng' },
  { out: 'n8n_weather_workflow.ulanzi-firmware.json', name: 'AWTRIX - Live Weather (TC002 on Ulanzi firmware)', tc002: 'tc002-stock' },
];
const TC002_DIRS = { ng: 'tc002-ng', stock: 'tc002-stock' };
const LOCAL_CONFIG = 'local.config.json';
const LOCAL_OUT = 'n8n_weather_workflow.local.json';
const ERROR_WORKFLOW = { src: 'error-workflow.json', name: 'Ulanzi - SG Weather (errors)' };
const ERROR_OUT = 'n8n_weather_error_workflow.json';
const LOCAL_ERROR_OUT = 'n8n_weather_error_workflow.local.json';

function readCode(rel, seen = []) {
  const file = path.join(CODE, rel);
  if (seen.includes(file)) throw new Error(`include cycle: ${[...seen, file].join(' -> ')}`);
  const text = fs.readFileSync(file, 'utf8');
  return text.replace(/^[ \t]*\/\/ @include (\S+)[ \t]*$/gm, (_, inc) => readCode(inc, [...seen, file]).trimEnd());
}

export function buildWorkflow({ src = 'workflow.json', name, tc002 = '', config = PLACEHOLDER_CONFIG, credentialId = 'YOUR_CREDENTIAL_ID' }) {
  const wf = JSON.parse(fs.readFileSync(path.join(SRC, src), 'utf8'));
  // Configured values go in after the marker check: a password may start with
  // "@", and must never end up in the error message.
  const fill = [() => { wf.name = name; }];
  wf.name = '';
  for (const node of wf.nodes) {
    const p = node.parameters;
    if (typeof p.jsCode === 'string' && p.jsCode.startsWith('@code ')) {
      p.jsCode = readCode(p.jsCode.slice(6).replace('{tc002}', tc002)).trimEnd();
    }
    const fields = p.assignments && CONFIG_MARKERS[p.assignments.assignments];
    if (fields) {
      p.assignments.assignments = [];
      fill.push(() => { p.assignments.assignments = fields.map((f) => ({ name: f, type: 'string', value: String(config[f] ?? '') })); });
    }
    if (node.credentials === '@credential') {
      node.credentials = null;
      fill.push(() => { node.credentials = { httpHeaderAuth: { id: credentialId, name: CREDENTIAL_NAME } }; });
    }
  }
  const left = JSON.stringify(wf).match(/"@[a-z]+[^"]*"/);
  if (left) throw new Error(`unfilled marker ${left[0]} in src/${src}`);
  for (const f of fill) f();
  return wf;
}

export const serialize = (wf) => `${JSON.stringify(wf, null, 2)}\n`;

export function outputs() {
  const files = PUBLISHED.map((v) => ({ file: v.out, text: serialize(buildWorkflow(v)) }));
  files.push({ file: ERROR_OUT, text: serialize(buildWorkflow(ERROR_WORKFLOW)) });
  const localPath = path.join(ROOT, LOCAL_CONFIG);
  if (fs.existsSync(localPath)) {
    const local = JSON.parse(fs.readFileSync(localPath, 'utf8'));
    const tc002 = TC002_DIRS[local.variant || 'ng'];
    if (!tc002) throw new Error(`${LOCAL_CONFIG}: variant must be "ng" or "stock"`);
    for (const f of CONFIG_FIELDS) {
      if (!(f in (local.config || {}))) throw new Error(`${LOCAL_CONFIG}: config.${f} missing`);
    }
    files.push({ file: LOCAL_OUT, text: serialize(buildWorkflow({
      name: local.name || PUBLISHED[0].name,
      tc002,
      config: local.config,
      credentialId: local.credentialId || 'YOUR_CREDENTIAL_ID',
    })) });
    // The error card is an AWTRIX NG layout, so a stock-firmware TC002 is left out.
    const errorConfig = tc002 === 'tc002-stock' ? { ...local.config, CLOCK2_IP: '' } : local.config;
    files.push({ file: LOCAL_ERROR_OUT, text: serialize(buildWorkflow({ ...ERROR_WORKFLOW, config: errorConfig })) });
  }
  return files;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  let stale = 0;
  for (const { file, text } of outputs()) {
    const target = path.join(ROOT, file);
    const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
    if (current === text) continue;
    if (check) {
      console.error(`${file} is out of date: run npm run build`);
      stale++;
    } else {
      fs.writeFileSync(target, text);
      console.log(`wrote ${file}`);
    }
  }
  if (stale) process.exit(1);
}
