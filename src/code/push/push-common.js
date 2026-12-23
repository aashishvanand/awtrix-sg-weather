// Pushes this clock's apps over its HTTP API and tracks whether it is
// reachable. Done in a Code node rather than an HTTP Request node because
// n8n's node-level retry never fires when "continue on error" is on (the
// node swallows its own errors), and the run needs one dead clock not to
// block the other.
//
// - A push that got no response, a 429 or a 5xx is retried once, after the
//   clock's Retry-After (a busy AWTRIX NG sends 503 with 2 s) or
//   RETRY_DELAY_MS. Other errors (401, 422) would only fail again.
// - If the clock's web login is set in Config (CLOCK_USER / CLOCK_PASS, or
//   CLOCK2_USER / CLOCK2_PASS), it's sent as HTTP Basic auth.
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
// - After ALERT_AFTER_RUNS failed runs in a row (15 min), the last node of
//   the run, Check Clock Health, fails with a short
//   "<CLOCK> OFFLINE | ..." / "<CLOCK> PUSH ERR | ..." message so the error
//   workflow shows it on whichever clock still works. These nodes never
//   throw: a Code node that throws doesn't get its static-data changes
//   saved, so throwing here would discard this clock's pushHealth/pushCache
//   (and, for the TC002 node, the other clock's, while the TC001 alert is
//   what's throwing). They only record the outcome; Check Clock Health
//   always runs after them and raises the alert.
// - A clock left unset in Config (CLOCK2_IP is optional) is not pushed to,
//   keeps no state and never alerts.
//
// Upstream data problems are reported separately: with no weather data,
// Build Payloads emits an item without an app, which is skipped here, and
// Check Clock Health raises its "WEATHER STALE | ..." alert.
const TIMEOUT_MS = 5000;
const RETRY_DELAY_MS = 1000;
const MAX_RETRY_DELAY_MS = 5000;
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
const clockEnabled = !isUnset(cfg[HOST_FIELD]);
const now = Date.now();

const loginUser = str(cfg[HOST_FIELD.replace(/_IP$/, '_USER')]);
const loginPass = String(cfg[HOST_FIELD.replace(/_IP$/, '_PASS')] ?? '');
const authHeaders = loginUser
  ? { Authorization: `Basic ${Buffer.from(`${loginUser}:${loginPass}`).toString('base64')}` }
  : {};

const statusOf = (e) => (e && ((e.response && e.response.status) || e.httpCode || e.statusCode)) || null;
const describe = (e) => {
  const status = statusOf(e);
  const msg = str((e && (e.message || e.code)) || e).slice(0, 120);
  return status ? `HTTP ${status}: ${msg}` : msg;
};
const canRetry = (e) => { const s = Number(statusOf(e)); return !s || s === 429 || s >= 500; };
function retryDelayMs(e) {
  const seconds = Number(e && e.response && e.response.headers && e.response.headers['retry-after']);
  return seconds > 0 ? Math.min(seconds * 1000, MAX_RETRY_DELAY_MS) : RETRY_DELAY_MS;
}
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
// with one spare run in hand: with the 17-min core lifetime that is every
// other run (skip at +5 min, re-send at +10), and the 12-min
// sunrise_sunset / moon_phase lifetime is never skipped.
function maxUnchangedMs(payload) {
  const lifetime = payload && Number(payload.lifetimeMs);
  if (!(lifetime > 0)) return MAX_UNCHANGED_MS;
  return lifetime - 2 * RUN_INTERVAL_MS + SKIP_SLACK_MS;
}

// `expiresAt` (epoch ms, optional): the card must be gone by then, so its
// lifetime is cut to what is left at each try, and it isn't sent once passed.
async function pushOnce(app, payload, expiresAt) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await sleep(retryDelayMs(lastErr));
    const leftMs = expiresAt ? expiresAt - Date.now() : Infinity;
    if (leftMs <= 0) {
      if (attempt) break;                      // still report the failed first try
      return { ok: true, notSent: true };
    }
    const body = leftMs < payload.lifetimeMs ? { ...payload, lifetimeMs: leftMs } : payload;
    try {
      const req = request(host, app, body);
      await this.helpers.httpRequest({ ...req, headers: { ...req.headers, ...authHeaders }, timeout: TIMEOUT_MS });
      return { ok: true };
    } catch (e) {
      lastErr = e;
      if (!canRetry(e)) break;
    }
  }
  return { ok: false, unreachable: !statusOf(lastErr), error: describe(lastErr) };
}

const staticData = $getWorkflowStaticData('global');
if (!staticData.pushCache) staticData.pushCache = {};
const input = $input.all();

// A clock that's switched off in Config must not be pushed to, keep state
// or keep alerting. (Only CLOCK2_IP can be blank; Build Payload TC002 emits
// a skip item so this node still runs and clears the old state.)
if (!clockEnabled) {
  delete staticData.pushCache[CLOCK];
  if (staticData.pushHealth) delete staticData.pushHealth[CLOCK];
  return PASS_THROUGH
    ? input.map((entry, i) => ({ json: entry.json, pairedItem: { item: i } }))
    : [{ json: { app: null, ok: true, skipped: true, error: 'clock not configured' } }];
}

let sent = staticData.pushCache[CLOCK];
if (!sent || sent.host !== host) sent = staticData.pushCache[CLOCK] = { host, apps: {} };

const results = [];
let unreachable = null;
for (const entry of input) {
  const app = entry.json.app;
  const payload = entry.json[PAYLOAD_FIELD];
  if (!app) {
    results.push({ app: null, ok: true, notSent: true });
    continue;
  }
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
  const r = await pushOnce.call(this, app, payload, entry.json.expiresAt);
  results.push({ app, ...r });
  if (r.ok && !r.notSent) sent.apps[app] = { fp, at: now };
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
const attempted = results.filter((r) => !r.unchanged && !r.notSent);
if (failed.length) {
  const reason = unreachable
    ? { kind: 'OFFLINE', detail: `unreachable at ${host} (${unreachable})` }
    : { kind: 'PUSH ERR', detail: `${failed.length} of ${attempted.length} pushes rejected (${failed.map((r) => `${r.app}: ${r.error}`).join('; ')})` };
  staticData.pushHealth[CLOCK] = { streak: (prev.streak || 0) + 1, lastOkAt: prev.lastOkAt || null, ...reason };
} else if (attempted.length) {
  staticData.pushHealth[CLOCK] = { streak: 0, lastOkAt: new Date(now).toISOString() };
}
// The alert for a streak (if any) is raised by Check Clock Health, the last
// node of the run, so this node's static-data changes are always saved.

return PASS_THROUGH
  ? input.map((entry, i) => ({ json: entry.json, pairedItem: { item: i } }))
  : results.map((r, i) => ({ json: r, pairedItem: { item: i } }));
