// The temperature and humidity requests continue on error, so one failing
// doesn't stop the run; but n8n's own retry never fires in that mode. This
// node emits one item per failed request for "Retry Live Readings
// (data.gov.sg)", or a single { retry: false } item, which "Anything to
// Retry?" routes straight to Resolve Live Readings.
//
// A 4xx other than 429 (a rejected key, say) would only fail again, so it
// isn't retried.
const RETRY_DELAY_MS = 2000;

// @include live-common.js

const due = LIVE.filter((live) => {
  const r = readLive(live, $(live.node).first().json);
  return r.error && !(r.status >= 400 && r.status < 500 && r.status !== 429);
});

if (!due.length) return [{ json: { retry: false } }];
await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
// Only the last path segment is passed on: the HTTP Request node builds the
// URL itself, so the key can only ever go to data.gov.sg.
return due.map(({ source, endpoint }) => ({ json: { retry: true, source, endpoint } }));
