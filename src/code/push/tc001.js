// Push to Clock: the TC001 (AWTRIX NG). Runs before the TC002 branch and
// never throws; the run's alerts are raised by Check Clock Health at the end.
const CLOCK = 'TC001';
const HOST_FIELD = 'CLOCK_IP';
const PAYLOAD_FIELD = 'payload';
// Pass the payloads through unchanged so the TC002 branch, which runs
// after this node, gets the same items Build Payloads produced.
const PASS_THROUGH = true;

function request(host, app, payload) {
  return {
    method: 'PUT',
    url: `http://${host}/api/v1/apps/pushed/${encodeURIComponent(app)}`,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  };
}

// @include push/push-common.js
