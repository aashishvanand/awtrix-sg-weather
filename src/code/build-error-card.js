// Turns an n8n error event into a short card on the clocks. Uses the same
// pushed-app API as the weather apps, so it needs no extra notification
// service. lifetimeMs makes the card expire on its own: every failed run
// (each 5 min while the problem lasts) re-pushes it and resets the timer,
// so it disappears within LIFETIME_MS of the weather workflow recovering.
//
// The card goes to both clocks, so "TC001 OFFLINE" still shows up on the
// TC002 and vice versa. The TC002 card is a 52x16 AWTRIX NG layout; leave
// CLOCK2_IP blank here if your TC002 runs the stock Ulanzi firmware.
//
// On-clock text is kept short; the full error stays in the n8n execution.
// Errors thrown by the weather workflow as "<SHORT> | <detail>" (joined
// with " || " when there are several) show only the <SHORT> parts. Others
// are mapped by the node that failed.
const LIFETIME_MS = 15 * 60 * 1000;

const cfg = $('Config (edit per location)').first().json;
const ev = $('Error Trigger').first().json;
const exec = ev.execution || {};
const err = exec.error || (ev.trigger && ev.trigger.error) || {};
const node = String(exec.lastNodeExecuted || (err.node && err.node.name) || '');
const message = String(err.message || '');

function shortText() {
  const tagged = message.split(' || ')
    .map((part) => part.match(/^([A-Z0-9][A-Z0-9 .]{1,30}?) \| /))
    .filter(Boolean)
    .map((m) => m[1]);
  if (tagged.length) return tagged.join(' / ');
  if (node === 'Validate Config') return 'WEATHER CONFIG ERR';
  if (/^Fetch /.test(node)) {
    // A missing, deleted or unreadable "data.gov.sg API key" credential.
    if (/credential/i.test(message)) return 'WEATHER API KEY ERR';
    const status = err.httpCode || (message.match(/\b([45]\d\d)\b/) || [])[1];
    if (status == 401 || status == 403) return 'WEATHER API KEY ERR';
    return 'WEATHER API DOWN';
  }
  return 'WEATHER ERR';
}

const text = shortText().toUpperCase();
const str = (v) => String(v == null ? '' : v).trim();
const isUnset = (v) => str(v) === '' || /^YOUR_/i.test(str(v));

// Same optional web login as the weather workflow (HTTP Basic auth).
function headers(user, pass) {
  const h = { 'Content-Type': 'application/json' };
  if (str(user)) h.Authorization = `Basic ${Buffer.from(`${str(user)}:${pass ?? ''}`).toString('base64')}`;
  return h;
}

const items = [];
if (!isUnset(cfg.CLOCK_IP)) {
  items.push({
    clock: 'TC001',
    headers: headers(cfg.CLOCK_USER, cfg.CLOCK_PASS),
    url: `http://${str(cfg.CLOCK_IP)}/api/v1/apps/pushed/weather_error`,
    body: { text, durationMs: 10000, textCase: 'upper', lifetimeMs: LIFETIME_MS },
  });
}
if (!isUnset(cfg.CLOCK2_IP)) {
  items.push({
    clock: 'TC002',
    headers: headers(cfg.CLOCK2_USER, cfg.CLOCK2_PASS),
    url: `http://${str(cfg.CLOCK2_IP)}/api/v1/apps/pushed/weather_error`,
    body: {
      durationMs: 10000,
      lifetimeMs: LIFETIME_MS,
      layout: { version: 1, regions: [{ id: 'text', box: [0, 0, 52, 16], text, color: '#FF5050' }] },
    },
  });
}
return items.map((json) => ({ json }));
