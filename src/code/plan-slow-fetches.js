// Forecast and PM2.5 change far less often (~30-60 min) than the live
// temp/humidity readings, so Resolve Slow Data caches them in workflow
// static data. This node decides which of them are due for a refresh: it
// emits one item per due source for the HTTP Request node that follows
// (which holds the data.gov.sg API key as an n8n credential; Code nodes
// can't use credentials), or a single { fetch: false } item when the cache
// is fresh, which "Anything to Fetch?" routes straight to Resolve Slow Data.
//
// A source is due when it's missing from the cache or older than
// REFRESH_MS, or when Resolve Slow Data would no longer serve it: its data is
// STALE_MS old (it can be nearly that old when fetched), or it's a forecast
// whose window is over. The run then gets newer data, or an error to report.
// Keep REFRESH_MS and STALE_MS in step with Resolve Slow Data.
const REFRESH_MS = 30 * 60 * 1000;
const STALE_MS = 2 * 60 * 60 * 1000;
const now = Date.now();
const cache = $getWorkflowStaticData('global').slowCache || {};

// endpoint: the last path segment under
// https://api-open.data.gov.sg/v2/real-time/api/ - the HTTP Request node
// builds the URL itself, so the key can only ever go to data.gov.sg.
const SOURCES = [
  { source: 'forecast', endpoint: 'two-hr-forecast' },
  { source: 'pm25', endpoint: 'pm25' },
];

const due = SOURCES.filter(({ source }) => {
  const entry = cache[source];
  if (!entry || !(now - entry.at < REFRESH_MS)) return true;
  if (!(now - (entry.dataAt ?? entry.at) < STALE_MS)) return true;
  return source === 'forecast' && !!entry.value && Date.parse(entry.value.end) <= now;
});

if (!due.length) return [{ json: { fetch: false } }];
return due.map((s) => ({ json: { fetch: true, ...s } }));
