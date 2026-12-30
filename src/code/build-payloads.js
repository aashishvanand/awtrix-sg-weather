// The temp/humidity readings come from a network of ~16 stations, not a
// single point - pick whichever station is physically closest to home. The
// forecast / PM2.5 / USNO data arrive already resolved to the nearest
// area/region by Resolve Slow Data; any of them can be null if that source has
// been unreachable for longer than its stale-cache window.
const cfg = $('Config (edit per location)').first().json;
const live = $('Resolve Live Readings').first().json;
const slow = $input.first().json;

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// data.gov.sg doesn't promise that readings[0] is the newest set, so pick
// the set with the latest parseable timestamp (sets without one rank last).
function newestReadingSet(readings) {
  let best = null;
  let bestAt = -Infinity;
  for (const r of readings) {
    if (!r || !Array.isArray(r.data)) continue;
    const t = Date.parse(r.timestamp);
    const at = Number.isFinite(t) ? t : -Infinity;
    if (!best || at > bestAt) { best = r; bestAt = at; }
  }
  return best;
}

// data.gov.sg can keep answering 200 with a stuck reading. A set older than
// this counts as missing, so it is never shown as the current weather. A set
// without a usable timestamp is accepted.
const MAX_READING_AGE_MS = 30 * 60 * 1000;
const staleReadings = [];

// Returns null (rather than throwing) when data.gov.sg sends an empty or an
// old reading set, so the app is skipped for this run. Stations reporting a
// non-numeric value are ignored, so the next-closest station is used.
function nearestReading(source, resp) {
  const reading = resp && Array.isArray(resp.readings) && newestReadingSet(resp.readings);
  if (!reading || !Array.isArray(resp.stations)) return null;
  const ageMs = Date.now() - Date.parse(reading.timestamp);
  if (ageMs > MAX_READING_AGE_MS) {
    staleReadings.push(`${source}: newest reading is ${Math.round(ageMs / 60000)} min old`);
    return null;
  }
  const stationsById = Object.fromEntries(resp.stations.map(s => [s.id, s.location]));
  const readings = reading.data;
  const withDist = readings
    .filter(r => r && stationsById[r.stationId] && r.value != null && Number.isFinite(Number(r.value)))
    .map(r => ({
      value: r.value,
      distanceKm: haversineKm(cfg.HOME_LAT, cfg.HOME_LON, stationsById[r.stationId].latitude, stationsById[r.stationId].longitude)
    }))
    .sort((a, b) => a.distanceKm - b.distanceKm);
  return withDist.length ? withDist[0].value : null;
}

// Two SG minutes-past-midnight values -> "5-7PM", "5:30-7:30PM",
// "11:30AM-1:30PM", "10PM-12AM" for the small clock display.
function formatWindow(startMin, endMin) {
  const part = (mins) => {
    const h = Math.floor(mins / 60);
    const mm = mins % 60;
    return { time: `${h % 12 || 12}${mm ? `:${String(mm).padStart(2, '0')}` : ''}`, ap: h < 12 ? 'AM' : 'PM' };
  };
  const a = part(startMin);
  const b = part(endMin);
  return `${a.time}${a.ap === b.ap ? '' : a.ap}-${b.time}${b.ap}`;
}

// Parses one side of a valid_period text: "5.30 pm", "Midnight", "Midday".
function textMinutes(s) {
  if (/^midnight$/i.test(s)) return 0;
  if (/^(midday|noon)$/i.test(s)) return 720;
  const m = s.match(/^(\d{1,2})(?:[.:](\d{2}))?\s*(am|pm)$/i);
  if (!m) return null;
  return ((Number(m[1]) % 12) + (m[3].toLowerCase() === 'pm' ? 12 : 0)) * 60 + Number(m[2] || 0);
}

// The forecast's window, from its start / end timestamps. The text
// ("5.30 pm to 7.30 pm") is the fallback, shown as is if it can't be parsed.
function forecastWindow({ start, end, validPeriodText }) {
  const sgMinutes = (iso) => {
    const t = Date.parse(iso);
    return Number.isFinite(t) ? Math.floor(t / 60000 + 480) % 1440 : null;
  };
  const text = String(validPeriodText || '');
  let a = sgMinutes(start);
  let b = sgMinutes(end);
  if (a == null || b == null) [a, b] = text.split(/\s+to\s+/i).map((s) => textMinutes(s.trim()));
  return a == null || b == null ? text.toUpperCase() : formatWindow(a, b);
}

// Maps data.gov.sg 2-hour forecast strings to AWTRIX icon IDs - added to
// the clock manually via its web UI (Icons -> Fetch from LaMetric gallery
// by ID -> Save to AWTRIX), not uploaded by this workflow or any script.
// See README for the full list of IDs this workflow needs. Picked to match
// https://flows.blueforcer.de/flow/QZ0sO0JQb7ut, extended to cover the
// extra conditions data.gov.sg reports that open-meteo doesn't. Singapore
// never reports snow, so unlike that flow's source there's no snow icon.
const FORECAST_ICON = {
  'Fair': '53386',
  'Fair (Day)': '53386',
  'Fair (Night)': '53386',
  'Fair and Warm': '53386',
  'Partly Cloudy': '2286',
  'Partly Cloudy (Day)': '2286',
  'Partly Cloudy (Night)': '2286',
  'Cloudy': '53384',
  'Hazy': '17055',
  'Slightly Hazy': '17055',
  'Windy': '2286',
  'Mist': '17055',
  'Fog': '17055',
  'Light Rain': '2720',
  'Moderate Rain': '49300',
  'Heavy Rain': '49300',
  'Passing Showers': '2720',
  'Light Showers': '2720',
  'Showers': '49300',
  'Heavy Showers': '49300',
  'Thundery Showers': '29839',
  'Heavy Thundery Showers': '29839',
  'Heavy Thundery Showers with Gusty Winds': '29839'
};
const DEFAULT_ICON = '36637';

// Clear sky at night shows the current moon phase instead of the sun icon
// used for daytime 'Fair'. Named phase comes from USNO (see Resolve Slow Data);
// this map covers the 8 primary/intermediate phases USNO's curphase
// returns, icon IDs from the LaMetric gallery (added to the clock
// manually, see README).
const MOON_PHASE_ICON = {
  'New Moon': '2318',
  'Waxing Crescent': '2317',
  'First Quarter': '2316',
  'Waxing Gibbous': '2315',
  'Full Moon': '2314',
  'Waning Gibbous': '2319',
  'Last Quarter': '2320',
  'Waning Crescent': '2321',
};

// Local synodic-month fallback, used only if USNO is unreachable or
// returns a phase name outside the map above.
function moonPhaseIconFallback(date) {
  const synodicMonthDays = 29.53058867;
  const knownNewMoonUtc = Date.UTC(2000, 0, 6, 18, 14, 0);
  const daysSince = (date.getTime() - knownNewMoonUtc) / 86400000;
  let phase = (daysSince % synodicMonthDays) / synodicMonthDays;
  if (phase < 0) phase += 1;
  const icons = ['2318', '2317', '2316', '2315', '2314', '2319', '2320', '2321'];
  const bucket = Math.floor(((phase + 1 / 16) % 1) * 8);
  return icons[bucket];
}

function moonPhaseIcon(astroData, date) {
  const name = astroData && astroData.curphase;
  if (name && MOON_PHASE_ICON[name]) return MOON_PHASE_ICON[name];
  return moonPhaseIconFallback(date);
}

// Night variants of the cloud conditions. data.gov.sg tags dark-hours
// forecasts with a '(Night)' suffix ('Partly Cloudy (Night)' etc.);
// keyed here on the base condition with that suffix stripped. Icon IDs
// from the LaMetric gallery, added to the clock manually (see README).
// The clock's icon partition is often full, so any value left '' just
// keeps the daytime icon rather than rendering a blank slot.
const NIGHT_ICON = {
  'Partly Cloudy': '43737', // moon + cloud; '' -> falls back to day '2286'
};
// Other night icons picked but unused: data.gov.sg only ever suffixes
// 'Fair' and 'Partly Cloudy' with '(Day)'/'(Night)', so rain / thundery
// conditions never arrive tagged as night. Add a key above (and the icon
// to the clock) only if that changes: moon + rain 43738, heavier rain
// 43739, drizzle 43747, thunderstorm 43748.

// Clear sky at night shows the actual moon phase; other '(Night)'
// conditions use NIGHT_ICON if a night icon has been added, else the
// normal (daytime) FORECAST_ICON entry.
function pickIcon(text) {
  if (/\(Night\)\s*$/i.test(text)) {
    const base = text.replace(/\s*\(Night\)\s*$/i, '').trim();
    if (base === 'Fair' || base === 'Fair and Warm') return moonPhaseIcon(slow.astro, new Date());
    if (NIGHT_ICON[base]) return NIGHT_ICON[base];
  }
  return FORECAST_ICON[text] || DEFAULT_ICON;
}

// data.gov.sg's 2hr-forecast is really "the forecast for the upcoming ~2hr
// window" - there's no finer-grained hourly forecast, and no observed
// "current conditions" feed. So the current_weather card pairs observed
// readings (temperature, humidity) with the condition icon of the forecast
// window we're in, and the weather_forecast card is labelled NEXT with that
// window's times, so a forecast never reads as a measurement.
// No forecast at all (data.gov.sg down > 2h) -> fallback icon on the
// weather app and no forecast app this run.
const forecastText = slow.forecast ? slow.forecast.forecast : null;
const forecastIcon = forecastText ? pickIcon(forecastText) : DEFAULT_ICON;

// Every core app carries a lifetime of 3 runs plus 2 min of slack. An
// unchanged card is re-sent every other run (see push-common.js), so it
// survives one missed run without expiring; when its source has
// been gone past the stale-cache window (or the workflow stops running) the
// clock removes the card instead of showing old values forever.
const CORE_LIFETIME_MS = 17 * 60 * 1000;
// The time-gated apps (sunrise_sunset, moon_phase) are re-sent every run:
// 2 runs plus 2 min also survives one missed run.
const GATED_LIFETIME_MS = 12 * 60 * 1000;

const roundOrNull = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
const temp = roundOrNull(nearestReading('temperature', live.temperature));
const hum = roundOrNull(nearestReading('humidity', live.humidity));
const weatherPayload = (temp != null || hum != null)
  ? { text: `${temp ?? '--'}°C ${hum ?? '--'}%`, icon: forecastIcon, durationMs: 8000, textCase: 'upper', lifetimeMs: CORE_LIFETIME_MS }
  : null;

// Never outlives its own window, so the clock drops it when the window ends
// even if no newer forecast arrives. The push nodes shorten the lifetime again
// to `expiresAt` right before sending, as a slow clock can hold up the run.
const forecastEndsInMs = slow.forecast ? Date.parse(slow.forecast.end) - Date.now() : NaN;
const forecastLifetimeMs = Number.isFinite(forecastEndsInMs)
  ? Math.min(CORE_LIFETIME_MS, Math.max(1000, forecastEndsInMs))
  : CORE_LIFETIME_MS;
const forecastPayload = slow.forecast
  ? { text: `NEXT ${forecastWindow(slow.forecast)}`, icon: forecastIcon, durationMs: 8000, textCase: 'upper', lifetimeMs: forecastLifetimeMs }
  : null;

// AWTRIX's "AQI" icon set - 12 severity tiers, also added manually via the
// clock's web UI (see README). Bands the raw PM2.5 reading (ug/m3) against
// each tier's icon. This is a display ramp only, not a PSI or US-EPA AQI
// conversion, so the card says "PM2.5", never "AQI" or "PSI" (the app keeps
// the name `aqi` only because renaming a pushed app strands the old one).
const AQI_ICON_BANDS = [
  { max: 25, icon: '39706' },
  { max: 40, icon: '39709' },
  { max: 60, icon: '39710' },
  { max: 90, icon: '39711' },
  { max: 110, icon: '39712' },
  { max: 140, icon: '39713' },
  { max: 160, icon: '39714' },
  { max: 190, icon: '39715' },
  { max: 210, icon: '39716' },
  { max: 290, icon: '39717' },
  { max: 310, icon: '39718' },
];
const AQI_ICON_OVER_MAX = '39719';

function aqiIconFor(pm25) {
  const band = AQI_ICON_BANDS.find(b => pm25 <= b.max);
  return band ? band.icon : AQI_ICON_OVER_MAX;
}

const pm25 = roundOrNull(slow.pm25);
const aqiPayload = pm25 != null
  ? { text: `PM2.5 ${pm25}`, icon: aqiIconFor(pm25), durationMs: 8000, textCase: 'upper', lifetimeMs: CORE_LIFETIME_MS }
  : null;

// Sunrise / sunset - times come from the same USNO response as the moon
// phase (sundata, "HH:MM" in SG time), with fixed SG fallbacks if USNO is
// unreachable (Singapore's rise/set barely move across the year). The
// `sun` app is only pushed within +/-2h of the next event; its text
// shows the exact event time from USNO, e.g. "RISE 7:01AM" / "SET
// 7:10PM". The `moon` app is only pushed at night (after sunset /
// before sunrise). Both carry a shorter `lifetimeMs` so the clock removes
// them within 12 minutes of their window closes and we stop re-pushing
// (the always-on apps use the longer CORE_LIFETIME_MS above).
// Returns null for a missing or malformed "HH:MM" so the `??` fallbacks
// below apply (a NaN would slip past `??`, which only catches null).
function sunEventMinutes(astro, phen) {
  const hit = ((astro && astro.sundata) || []).find(p => p && p.phen === phen);
  const m = hit && typeof hit.time === 'string' && hit.time.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

// Formats an SG minutes-past-midnight value as an exact 12-hour clock
// time like "7:01AM" / "7:10PM" for the small clock display.
function sunTime(mins) {
  const t = ((mins % 1440) + 1440) % 1440;
  const h24 = Math.floor(t / 60);
  const mm = t % 60;
  const ap = h24 < 12 ? 'AM' : 'PM';
  const h12 = h24 % 12 || 12;
  return `${h12}:${String(mm).padStart(2, '0')}${ap}`;
}

const sgNow = new Date(Date.now() + 8 * 60 * 60 * 1000);
const sgNowMin = sgNow.getUTCHours() * 60 + sgNow.getUTCMinutes();
const sunriseMin = sunEventMinutes(slow.astro, 'Rise') ?? 421;  // 07:01 SG fallback
const sunsetMin = sunEventMinutes(slow.astro, 'Set') ?? 1150;   // 19:10 SG fallback

// SG sunrise/sunset sit far from midnight, so a plain +/-2h check needs
// no day-wrap handling.
const SUN_GATE_MIN = 120;

let sunPayload = null;
if (Math.abs(sgNowMin - sunriseMin) <= SUN_GATE_MIN) {
  sunPayload = { text: `RISE ${sunTime(sunriseMin)}`, icon: '22588', durationMs: 8000, textCase: 'upper', lifetimeMs: GATED_LIFETIME_MS };
} else if (Math.abs(sgNowMin - sunsetMin) <= SUN_GATE_MIN) {
  sunPayload = { text: `SET ${sunTime(sunsetMin)}`, icon: '12061', durationMs: 8000, textCase: 'upper', lifetimeMs: GATED_LIFETIME_MS };
}

// Moon phase app - night only (after sunset / before sunrise). Icon is the
// current phase; text is the phase name + illuminated fraction, e.g.
// "WANING GIBBOUS 99%". (The same icon is still used as the weather icon
// on a clear night, driven by the forecast string, independently of this.)
let moonPayload = null;
if (sgNowMin >= sunsetMin || sgNowMin < sunriseMin) {
  const moonPhaseName = (slow.astro && (slow.astro.curphase || (slow.astro.closestphase && slow.astro.closestphase.phase))) || '';
  const moonIllum = (slow.astro && slow.astro.fracillum) || '';
  moonPayload = {
    text: `${moonPhaseName} ${moonIllum}`.trim() || 'MOON',
    icon: moonPhaseIcon(slow.astro, new Date()),
    durationMs: 8000,
    textCase: 'upper',
    lifetimeMs: GATED_LIFETIME_MS,
  };
}

// Push whatever could be built. Missing data skips only its own app (the
// clock keeps showing that app's last state until its lifetime runs out,
// at most CORE_LIFETIME_MS). If none of the three core apps could be built,
// the first item carries an `alert` instead of an app: Check Clock Health
// fails the run with it, so the error workflow fires. If only some are missing
// because their data is too old, it carries `stale` (see below). Throwing here would
// stop the stock-firmware TC002, which has no lifetimes, from being cleared.
const items = [];
if (weatherPayload) items.push({ json: { app: 'current_weather', payload: weatherPayload } });
if (forecastPayload) {
  const json = { app: 'weather_forecast', payload: forecastPayload };
  if (Number.isFinite(forecastEndsInMs)) json.expiresAt = Date.now() + forecastEndsInMs;
  items.push({ json });
}
if (aqiPayload) items.push({ json: { app: 'aqi', payload: aqiPayload } });
if (!items.length) {
  const liveErrors = live.errors || [];
  const why = [...liveErrors.map((e) => e.detail), ...staleReadings, ...(slow.fetchErrors || [])].join('; ');
  // "<SHORT> | <detail>": the error workflow shows only the short part on
  // the clock; the detail stays in the n8n execution.
  // A failed temperature / humidity request names the cause better.
  const keyError = liveErrors.find((e) => e.short === 'WEATHER API KEY ERR');
  const short = (keyError || liveErrors[0] || { short: 'WEATHER STALE' }).short;
  items.push({ json: { app: null, alert: `${short} | No temperature, humidity, forecast or PM2.5 data available${why ? ` (${why})` : ''}` } });
}
// Data that is too old to show takes its card (or half of it) away while the
// rest of the run succeeds: name the sources on the first item, so Check Clock
// Health can say why. A failed forecast or PM2.5 fetch only counts once the
// cached value has run out too.
const unusable = [
  ...staleReadings,
  ...(slow.fetchErrors || []).filter((e) => ['forecast', 'pm25'].some((key) => slow[key] == null && e.startsWith(`${key}: `))),
];
if (unusable.length) items[0].json.stale = unusable;
if (sunPayload) items.push({ json: { app: 'sunrise_sunset', payload: sunPayload } });
if (moonPayload) items.push({ json: { app: 'moon_phase', payload: moonPayload } });
return items;