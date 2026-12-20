// Push to Clock 2: the TC002 on the stock Ulanzi firmware (legacy, see the
// README), which only has POST /api/custom?name=<app>. An empty {} payload
// clears the app. Never throws; Check Clock Health, the node after it,
// raises the alerts for both clocks.
const CLOCK = 'TC002';
const HOST_FIELD = 'CLOCK2_IP';
const PAYLOAD_FIELD = 'tc002Payload';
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
