// Push to Clock: the TC001 (AWTRIX NG). Runs before the TC002 branch, so it
// raises alerts only when there is no TC002 (see push-common below).
const CLOCK = 'TC001';
const HOST_FIELD = 'CLOCK_IP';
const PAYLOAD_FIELD = 'payload';
const IS_LAST_PUSH_NODE = (clock2Enabled) => !clock2Enabled;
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
