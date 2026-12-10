// Pushes this clock's apps over its HTTP API and tracks whether it is
// reachable. Done in a Code node rather than an HTTP Request node because
// n8n's node-level retry never fires when "continue on error" is on (the
// node swallows its own errors), and the run needs one dead clock not to
// block the other.
//
// - Each push retries once after RETRY_DELAY_MS.
// - If a push gets no HTTP response at all (refused / timed out / no route)
//   on both tries, the clock is treated as unreachable and its remaining
//   apps are skipped, so a powered-off clock costs ~11 s, not ~55 s.
// - A payload identical to the last one this clock accepted is not sent
//   again while the clock's copy is safely alive (see maxUnchangedMs), so
//   most runs re-push only what changed. What was sent is kept per clock in
//   workflow static data (pushCache.<clock>); it is forgotten when a push
//   fails or the clock stops answering (it may have rebooted and lost its
//   apps), so the next run that reaches it re-sends everything.
// - The outcome is kept per clock in workflow static data
//   (pushHealth.<clock>): a run with any failed push extends that clock's
//   failure streak, a run whose pushes all succeed resets it, and a run that
//   sent nothing (all unchanged) leaves it alone.
// - After ALERT_AFTER_RUNS failed runs in a row (15 min), the workflow
//   fails with a short "<CLOCK> OFFLINE | ..." / "<CLOCK> PUSH ERR | ..."
//   message so the error workflow shows it on whichever clock still works.
//   That check runs only in the last push node of the run, so it never
//   stops the other clock from being updated.
//
// Upstream data problems are reported separately: Build Payloads fails
// with "WEATHER STALE | ..." when it has nothing to push.
const TIMEOUT_MS = 5000;
const RETRY_DELAY_MS = 1000;
const ALERT_AFTER_RUNS = 3;
// The schedule trigger's interval. An unchanged payload is re-sent early
// enough that the clock's copy outlives one missed run (see maxUnchangedMs).
const RUN_INTERVAL_MS = 5 * 60 * 1000;
const SKIP_SLACK_MS = 60 * 1000;
// Payloads without lifetimeMs (the stock-firmware TC002) are re-sent at
// least this often, so a clock that rebooted between runs recovers.
const MAX_UNCHANGED_MS = 15 * 60 * 1000;

const cfg = $('Config (edit per location)').first().json;
const str = (v) => String(v == null ? '' : v).trim();
const isUnset = (v) => str(v) === '' || /^YOUR_/i.test(str(v));
const host = str(cfg[HOST_FIELD]);
const clock2Enabled = !isUnset(cfg.CLOCK2_IP);
// Only the last push node of the run raises alerts (see above).
const CHECKS_ALERTS = IS_LAST_PUSH_NODE(clock2Enabled);
const now = Date.now();

const statusOf = (e) => (e && ((e.response && e.response.status) || e.httpCode || e.statusCode)) || null;
const describe = (e) => {
  const status = statusOf(e);
  const msg = str((e && (e.message || e.code)) || e).slice(0, 120);
  return status ? `HTTP ${status}: ${msg}` : msg;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// FNV-1a over the serialized payload (plus its length): a cheap fingerprint
// to tell "same as last time" without keeping the payload itself, which for
// the TC002 carries an inline GIF.
function fingerprint(payload) {
  const s = JSON.stringify(payload === undefined ? null : payload);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${s.length}:${h.toString(16)}`;
}

// How long an unchanged payload may go without being re-sent. The clock
// drops an app lifetimeMs after its last push, so the re-send has to land
// with one spare run in hand: with the 15-min core lifetime that is every
// other run (skip at +5 min, re-send at +10), and the ~6-min
// sunrise_sunset / moon_phase lifetime is never skipped.
function maxUnchangedMs(payload) {
  const lifetime = payload && Number(payload.lifetimeMs);
  if (!(lifetime > 0)) return MAX_UNCHANGED_MS;
  return lifetime - 2 * RUN_INTERVAL_MS + SKIP_SLACK_MS;
}

async function pushOnce(app, payload) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await sleep(RETRY_DELAY_MS);
    try {
      await this.helpers.httpRequest({ ...request(host, app, payload), timeout: TIMEOUT_MS });
      return { ok: true };
    } catch (e) {
      lastErr = e;
    }
  }
  return { ok: false, unreachable: !statusOf(lastErr), error: describe(lastErr) };
}

const staticData = $getWorkflowStaticData('global');
if (!staticData.pushCache) staticData.pushCache = {};
let sent = staticData.pushCache[CLOCK];
if (!sent || sent.host !== host) sent = staticData.pushCache[CLOCK] = { host, apps: {} };

const input = $input.all();
const results = [];
let unreachable = null;
for (const entry of input) {
  const app = entry.json.app;
  const payload = entry.json[PAYLOAD_FIELD];
  if (unreachable) {
    results.push({ app, ok: false, skipped: true, error: 'clock unreachable' });
    continue;
  }
  const fp = fingerprint(payload);
  const last = sent.apps[app];
  if (last && last.fp === fp && now - last.at < maxUnchangedMs(payload)) {
    results.push({ app, ok: true, unchanged: true });
    continue;
  }
  const r = await pushOnce.call(this, app, payload);
  results.push({ app, ...r });
  if (r.ok) sent.apps[app] = { fp, at: now };
  else delete sent.apps[app];
  if (!r.ok && r.unreachable) unreachable = r.error;
}
// Forget apps that weren't in this run, and everything if the clock stopped
// answering, so nothing is skipped on the strength of a stale record.
const present = new Set(input.map((entry) => entry.json.app));
for (const app of Object.keys(sent.apps)) if (!present.has(app)) delete sent.apps[app];
if (unreachable) sent.apps = {};

if (!staticData.pushHealth) staticData.pushHealth = {};
const prev = staticData.pushHealth[CLOCK] || { streak: 0 };
const failed = results.filter((r) => !r.ok);
const attempted = results.filter((r) => !r.unchanged);
if (failed.length) {
  const reason = unreachable
    ? { kind: 'OFFLINE', detail: `unreachable at ${host} (${unreachable})` }
    : { kind: 'PUSH ERR', detail: `${failed.length} of ${attempted.length} pushes rejected (${failed.map((r) => `${r.app}: ${r.error}`).join('; ')})` };
  staticData.pushHealth[CLOCK] = { streak: (prev.streak || 0) + 1, lastOkAt: prev.lastOkAt || null, ...reason };
} else if (attempted.length) {
  staticData.pushHealth[CLOCK] = { streak: 0, lastOkAt: new Date(now).toISOString() };
}
// A clock that's been switched off in Config must not keep alerting.
if (!clock2Enabled) {
  delete staticData.pushHealth.TC002;
  delete staticData.pushCache.TC002;
}

if (CHECKS_ALERTS) {
  const alerts = Object.entries(staticData.pushHealth)
    .filter(([, h]) => h && h.streak >= ALERT_AFTER_RUNS)
    .map(([name, h]) => `${name} ${h.kind} | ${h.detail}, ${h.streak} runs in a row`);
  if (alerts.length) throw new Error(alerts.join(' || '));
}

return PASS_THROUGH
  ? input.map((entry, i) => ({ json: entry.json, pairedItem: { item: i } }))
  : results.map((r, i) => ({ json: r, pairedItem: { item: i } }));
