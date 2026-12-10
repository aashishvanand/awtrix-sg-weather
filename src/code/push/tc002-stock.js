// Push to Clock 2: the TC002 on the stock Ulanzi firmware (legacy, see the
// README), which only has POST /api/custom?name=<app>. An empty {} payload
// clears the app. Always the last push node of a run, so it raises the
// alerts.
const CLOCK = 'TC002';
const HOST_FIELD = 'CLOCK2_IP';
const PAYLOAD_FIELD = 'tc002Payload';
const IS_LAST_PUSH_NODE = () => true;
const PASS_THROUGH = false;

function request(host, app, payload) {
  return {
    method: 'POST',
    url: `http://${host}/api/custom?name=${encodeURIComponent(app)}`,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  };
}

// @include push/push-common.js
