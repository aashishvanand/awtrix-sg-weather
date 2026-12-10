// Forecast / PM2.5 / USNO sun+moon data change far less often (~30-60 min)
// than the live temp/humidity readings, so they're cached in workflow static
// data and each part is only re-fetched once it's older than REFRESH_MS (cuts
// those API calls ~6x on a 5-minute schedule). Only the few values Build
// Payloads actually uses are cached - the nearest forecast area, the nearest
// PM2.5 region, and a trimmed USNO record - not the full datasets.
//
// The two data.gov.sg sources are fetched by "Fetch Forecast/PM2.5
// (data.gov.sg)", an HTTP Request node, because the API key lives in an n8n
// credential and Code nodes can't use credentials. "Plan Slow Fetches"
// decides which of them are due; this node gets their responses (or error
// items: that node continues on error) in the same order. USNO needs no key
// and is fetched here.
//
// Each part is refreshed independently: if one call fails (USNO is the
// slowest and flakiest), that part's previous value keeps being served for
// up to STALE_MS. After that it becomes null, and Build Payloads skips the
// matching app (or uses its local sun/moon fallback) instead of the whole
// run failing.
const cfg = $('Config (edit per location)').first().json;
const staticData = $getWorkflowStaticData('global');
const now = Date.now();
const REFRESH_MS = 30 * 60 * 1000; // keep in step with Plan Slow Fetches
const STALE_MS = 2 * 60 * 60 * 1000;
const TIMEOUT_MS = 10000;

delete staticData.slowWeather; // old cache format (whole datasets)
if (!staticData.slowCache) staticData.slowCache = {};
const cache = staticData.slowCache;

// Numbers, already range-checked by Validate Config.
const lat = Number(cfg.HOME_LAT);
const lon = Number(cfg.HOME_LON);

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// points: [{ latitude, longitude, value }] -> value of the closest one.
function nearest(points) {
  let best = null;
  let bestKm = Infinity;
  for (const p of points) {
    const km = haversineKm(lat, lon, p.latitude, p.longitude);
    if (km < bestKm) { bestKm = km; best = p.value; }
  }
  return best;
}

// data.gov.sg doesn't promise that items[0] is the newest, so pick the item
// with the latest parseable timestamp (items without one rank last).
function newestItem(items) {
  if (!Array.isArray(items)) return null;
  let best = null;
  let bestAt = -Infinity;
  for (const it of items) {
    if (!it) continue;
    const t = Date.parse(it.timestamp);
    const at = Number.isFinite(t) ? t : -Infinity;
    if (!best || at > bestAt) { best = it; bestAt = at; }
  }
  return best;
}

const sgDate = new Date(now + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);

const PICK = {
  // data.gov.sg 2-hour forecast, per named area -> nearest area's condition.
  forecast(resp) {
    const d = resp && resp.data;
    const item = d && newestItem(d.items);
    if (!item || !Array.isArray(item.forecasts) || !Array.isArray(d.area_metadata)) {
      throw new Error('two-hr-forecast: empty response');
    }
    const loc = Object.fromEntries(d.area_metadata.map(a => [a.name, a.label_location]));
    const forecast = nearest(item.forecasts
      .filter(f => loc[f.area])
      .map(f => ({ ...loc[f.area], value: f.forecast })));
    if (forecast == null) throw new Error('two-hr-forecast: no area matched');
    return { forecast, validPeriodText: (item.valid_period && item.valid_period.text) || '' };
  },
  // data.gov.sg PM2.5, per region (north/south/east/west/central) -> nearest.
  pm25(resp) {
    const d = resp && resp.data;
    const item = d && newestItem(d.items);
    const readings = item && item.readings && item.readings.pm25_one_hourly;
    if (!readings || !Array.isArray(d.regionMetadata)) throw new Error('pm25: empty response');
    const loc = Object.fromEntries(d.regionMetadata.map(r => [r.name, r.labelLocation]));
    const value = nearest(Object.entries(readings)
      .filter(([name]) => loc[name])
      .map(([name, v]) => ({ ...loc[name], value: v })));
    if (value == null) throw new Error('pm25: no region matched');
    return value;
  },
  // USNO (US Naval Observatory) - free, no API key - gives the current named
  // moon phase (curphase) plus today's sun rise/set times (sundata, SG local
  // time), so no local astronomical calc is needed.
  astro(resp) {
    const d = resp && resp.properties && resp.properties.data;
    if (!d) throw new Error('USNO: response has no properties.data');
    return {
      curphase: d.curphase || null,
      closestphase: d.closestphase ? { phase: d.closestphase.phase } : null,
      fracillum: d.fracillum || null,
      sundata: (d.sundata || [])
        .filter(p => p.phen === 'Rise' || p.phen === 'Set')
        .map(p => ({ phen: p.phen, time: p.time })),
    };
  },
};

// An error item from the HTTP Request node ("continue on error") is
// { error: { message, description, httpCode, ... } }; keep the HTTP status,
// so a rejected key reads "HTTP 401: ..." in the run's fetch errors.
function httpErrorText(e) {
  if (!e || typeof e !== 'object') return String(e || 'request failed');
  const status = e.httpCode || e.status || e.statusCode || (e.response && e.response.status);
  const msg = String(e.message || e.description || e.name || 'request failed').slice(0, 160);
  return status && !msg.includes(String(status)) ? `HTTP ${status}: ${msg}` : msg;
}

const outcomes = []; // [source, () => value]

// data.gov.sg: one input item per planned fetch, in plan order. With nothing
// due, the input is Plan Slow Fetches' single { fetch: false } item.
const planned = $('Plan Slow Fetches').all().map((i) => i.json).filter((p) => p && p.fetch);
const responses = $input.all().map((i) => i.json);
planned.forEach((p, i) => {
  const resp = responses[i];
  outcomes.push([p.source, () => {
    if (!resp) throw new Error('no response');
    if (resp.error && !resp.data) throw new Error(httpErrorText(resp.error));
    return PICK[p.source](resp);
  }]);
});

// USNO: due when missing, older than REFRESH_MS, or cached for a different
// SG day. lat/lon are validated numbers, so nothing can be injected into
// the query string.
const astroEntry = cache.astro;
if (!astroEntry || !(now - astroEntry.at < REFRESH_MS) || astroEntry.date !== sgDate) {
  let resp = null;
  let err = null;
  try {
    resp = await this.helpers.httpRequest({
      method: 'GET',
      url: `https://aa.usno.navy.mil/api/rstt/oneday?date=${sgDate}&coords=${lat},${lon}&tz=8`,
      json: true,
      timeout: TIMEOUT_MS,
    });
  } catch (e) {
    err = e;
  }
  outcomes.push(['astro', () => {
    if (err) throw err;
    return PICK.astro(resp);
  }]);
}

const fetchErrors = [];
for (const [key, get] of outcomes) {
  try {
    cache[key] = { at: now, value: get() };
    if (key === 'astro') cache[key].date = sgDate;
  } catch (e) {
    fetchErrors.push(`${key}: ${(e && e.message) || e}`);
  }
}

// Serve each part while it's younger than STALE_MS, else null.
const usable = (key) => (cache[key] && now - cache[key].at < STALE_MS ? cache[key].value : null);

return [{ json: {
  forecast: usable('forecast'),
  pm25: usable('pm25'),
  astro: usable('astro'),
  fetchErrors,
} }];
