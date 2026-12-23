// Runs the Code nodes straight out of the workflow JSONs, with n8n's globals
// ($, $input, $getWorkflowStaticData, this.helpers) mocked, so the tests
// cover exactly what gets imported into n8n.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const ALL_VARIANTS = [
  { file: 'n8n_weather_workflow.json', firmware: 'ng', published: true },
  { file: 'n8n_weather_workflow.ulanzi-firmware.json', firmware: 'stock', published: true },
  // Your gitignored working copy: tested too when present (never in CI).
  { file: 'n8n_weather_workflow.local.json', firmware: 'ng', published: false },
];
export const VARIANTS = ALL_VARIANTS.filter((v) => fs.existsSync(path.join(ROOT, v.file)));

export function loadWorkflow(file) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
}

export function nodeCode(wf, name) {
  const node = wf.nodes.find((n) => n.name === name);
  if (!node) throw new Error(`no node "${name}"`);
  return node.parameters.jsCode;
}

// "now" for Date.now() / new Date(): fixed, or a function for a clock that
// moves during the run. Explicit dates still work.
function fakeDate(now) {
  const read = typeof now === 'function' ? now : () => now;
  return class FakeDate extends Date {
    constructor(...args) { if (args.length) super(...args); else super(read()); }
    static now() { return read(); }
  };
}

// http: (opts) => response | throws. Records calls in http.calls.
export function mockHttp(handler) {
  const calls = [];
  const fn = async (opts) => { calls.push(opts); return handler(opts); };
  fn.calls = calls;
  return fn;
}

export const unreachable = () => Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
export const httpError = (status, headers = {}) =>
  Object.assign(new Error(`Request failed with status code ${status}`), { response: { status, headers } });

export async function runNode(wf, name, { nodes = {}, input = [], staticData = {}, http, now = Date.now(), sleeps = [] } = {}) {
  const src = nodeCode(wf, name);
  const ref = (n) => {
    if (!(n in nodes)) throw new Error(`test didn't provide node "${n}"`);
    const items = [].concat(nodes[n]);
    return { first: () => ({ json: items[0] }), item: { json: items[0] }, all: () => items.map((json) => ({ json })) };
  };
  const $input = { first: () => ({ json: input[0] }), all: () => input.map((json) => ({ json })) };
  const fn = new Function('$', '$input', '$getWorkflowStaticData', 'Date', 'setTimeout',
    `return (async () => {\n${src}\n})();`);
  const instantTimeout = (cb, ms) => { sleeps.push(ms); setImmediate(cb); return 0; };
  return fn.call({ helpers: { httpRequest: http || mockHttp(() => { throw new Error('unexpected HTTP call'); }) } },
    ref, $input, () => staticData, fakeDate(now), instantTimeout);
}

// --- fixtures -------------------------------------------------------------

export const HOME = { lat: 1.35, lon: 103.85 };
export const config = (over = {}) => ({
  HOME_LAT: String(HOME.lat), HOME_LON: String(HOME.lon),
  CLOCK_IP: '192.168.1.10', CLOCK2_IP: '192.168.1.11', ...over,
});

// SG wall-clock time (UTC+8) on a fixed date -> epoch ms.
export const sgTime = (hhmm, date = '2026-12-06') => Date.parse(`${date}T${hhmm}:00+08:00`);

export const STATIONS = [
  { id: 'S_NEAR', location: { latitude: 1.351, longitude: 103.851 } },
  { id: 'S_MID', location: { latitude: 1.38, longitude: 103.80 } },
  { id: 'S_FAR', location: { latitude: 1.45, longitude: 103.70 } },
];
export const readingsResp = (readings) => ({ data: { stations: STATIONS, readings } });
export const oneSet = (values, timestamp = '2026-12-06T12:00:00+08:00') =>
  readingsResp([{ timestamp, data: Object.entries(values).map(([stationId, value]) => ({ stationId, value })) }]);

export const ASTRO = {
  curphase: 'Full Moon', closestphase: { phase: 'Full Moon' }, fracillum: '99%',
  sundata: [{ phen: 'Rise', time: '07:01' }, { phen: 'Set', time: '19:10' }],
};
export const slow = (over = {}) => ({
  forecast: { forecast: 'Cloudy', validPeriodText: '5.00 pm to 7.00 pm', start: null, end: null }, pm25: 12, astro: ASTRO, fetchErrors: [], ...over,
});

export const buildNodes = (temp, hum, errors = [], cfg = config()) => ({
  'Config (edit per location)': cfg,
  'Resolve Live Readings': { temperature: temp.data ?? null, humidity: hum.data ?? null, errors },
});

export const byApp = (items, field = 'payload') =>
  Object.fromEntries(items.map((i) => [i.json.app, i.json[field]]));
