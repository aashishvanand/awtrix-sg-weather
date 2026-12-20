// Push to Clock 2: the TC002 on AWTRIX NG, same pushed-app API as the
// TC001. Never throws; Check Clock Health, the node after it, raises the
// alerts for both clocks.
const CLOCK = 'TC002';
const HOST_FIELD = 'CLOCK2_IP';
const PAYLOAD_FIELD = 'tc002Payload';
const PASS_THROUGH = false;

function request(host, app, payload) {
  return {
    method: 'PUT',
    url: `http://${host}/api/v1/apps/pushed/${encodeURIComponent(app)}`,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  };
}

// @include push/push-common.js
