// CLOCK2_IP is optional: when it's blank (or still the YOUR_CLOCK2_IP
// placeholder) emit one skip item instead of no items, so the branch still
// reaches Push to Clock 2 and then Check Clock Health, which raises the
// alerts for both clocks. Push to Clock 2 skips a blank CLOCK2_IP itself.
const clock2Ip = String($('Config (edit per location)').first().json.CLOCK2_IP || '').trim();
if (!clock2Ip || /^YOUR_/i.test(clock2Ip)) return [{ json: { skip: 'CLOCK2_IP is blank' } }];

// TC002: ASCII only (no degree sign etc.), no automatic uppercasing like
// AWTRIX NG's textCase:'upper' - strip non-ASCII and uppercase ourselves.
// Icons: TC002 has no icon-by-ID system (see TC002-PUSH-NOTES.md in the
// Awtrix Feeder repo), so the same LaMetric icon IDs used by the AWTRIX NG
// payloads above are downloaded once from the LaMetric gallery and embedded
// here as a base64 lookup map so every push can inline the matching icon.
// Source is each icon's native 8x8 GIF
// (developer.lametric.com/content/apps/icon_thumbs/<id>.gif); every frame
// is 2x nearest-neighbor upscaled to 16x16 (no higher-res source exists -
// these are natively 8x8 pixel art) and flattened onto black, with the
// per-frame delays kept. Flattening onto black (rather than keeping the
// GIF's transparency) just matches how the clock's existing static icons
// look - the firmware animates transparent GIFs fine either way. IDs
// whose LaMetric icon has no animation (53386 Fair, the 39706-39719 AQI
// ramp, the 2314-2321 moon phases) stay single-frame.
// @include tc002-icons.js

// Layout: 16x16 icon fills the left column (position [0,0]), two lines of
// fontHeight:5 text sit to its right (x:18, ~34px/~8 chars per line -
// confirmed empirically on the real device, including 3-digit values like
// "TMP 100C"/"HUM 100%"). No native scroll on TC002, so long content is
// split across the two lines rather than left to clip - see
// TC002-PUSH-NOTES.md.
//
// Runs in "Run Once for All Items" mode - must iterate $input.all()
// ourselves and return one output item per input item. (Previously used
// $input.item, which in this mode always resolves to item 0 - silently
// dropped weather_forecast/aqi/sunrise_sunset/moon_phase and only ever
// pushed current_weather. Fixed here.)
//
// TC002 has no native cycling-speed setting like AWTRIX NG's
// carouselSpeed - duration is set per-app-push instead. Fixed at 15 s so
// every active app gets equal screen time and five apps rotate in ~75 s
// (overrides the upstream durationMs, which stays 8000 for the AWTRIX NG
// side).
const TC002_DURATION_SEC = 15;

function buildOne(item) {
  const iconId = item.payload && item.payload.icon;
  const rawText = (item.payload && item.payload.text) || '';
  const content = rawText.replace(/[^\x20-\x7E]/g, '').toUpperCase();
  const icon = iconId && ICON16_B64[iconId];

  let line1, line2;
  let degRingX = null; // x of the drawn degree ring (current_weather only); null = none

  if (item.app === 'current_weather') {
    // Source text is "29\u00b0C 75%"; the \u00b0 was stripped above because
    // TC002's font has no degree glyph. Rebuild it as "TMP 29" + a drawn
    // 3x3 degree ring + "C", with "HUM 75%" below. Labelled because the two
    // bare numbers on their own are ambiguous (which is temp, which humidity).
    const m = content.match(/^(\d+)C\s+(\S+)$/);
    if (m) {
      line1 = `TMP ${m[1]}`;
      line2 = `HUM ${m[2]}`;
      degRingX = 18 + Math.round(line1.length * 4.2); // ~4.2 px/char at fontHeight 5
    } else {
      const m2 = content.match(/^(\S+)\s+(\S+)$/);
      line1 = m2 ? `TMP ${m2[1]}` : content;
      line2 = m2 ? `HUM ${m2[2]}` : '';
    }
  } else {
    // Generic split: first word on line 1, last word on line 2. Works for
    // "NEXT 5-7PM" -> "NEXT"/"5-7PM", "PM2.5 12" -> "PM2.5"/"12",
    // "RISE 7:01AM" -> "RISE"/"7:01AM", and "WANING GIBBOUS 99%" ->
    // "WANING"/"99%" (middle word dropped - the icon already conveys the
    // specific phase, so the leading word + illumination is enough).
    // Exception: "NEW MOON 0%" / "FULL MOON 100%" - dropping the middle
    // word there drops the literal word "MOON", leaving just "NEW"/"0%"
    // with no indication of what's being shown. Keep "MOON" on line 1
    // for those two phases instead of dropping it.
    const words = content.split(' ').filter(Boolean);
    if (words.length === 3 && words[1] === 'MOON') {
      line1 = `${words[0]} ${words[1]}`;
      line2 = words[2];
    } else if (item.app === 'weather_forecast' && words.length === 2 && words[1].length > 8 && words[1].includes('-')) {
      // "NEXT 11:30AM-1:30PM": too long for one ~8-character line and there's
      // no scrolling, so the window takes both: "11:30AM-"/"1:30PM".
      const cut = words[1].indexOf('-') + 1;
      line1 = words[1].slice(0, cut);
      line2 = words[1].slice(cut);
    } else {
      line1 = words[0] || '';
      line2 = words.length > 1 ? words[words.length - 1] : '';
    }
  }

  let text;
  if (icon && degRingX !== null) {
    // "TMP 29" | drawn degree ring | "C"  (temp), then "HUM 75%" below.
    text = [
      { content: line1, fontHeight: 5, x: 18, y: 1, color: '#FFFFFF' },
      { content: 'C', fontHeight: 5, x: degRingX + 4, y: 1, color: '#FFFFFF' },
      { content: line2, fontHeight: 5, x: 18, y: 9, color: '#3EE08A' },
    ];
  } else if (icon) {
    text = [
      { content: line1, fontHeight: 5, x: 18, y: 1, color: '#FFFFFF' },
      { content: line2, fontHeight: 5, x: 18, y: 9, color: '#3EE08A' },
    ];
  } else {
    text = [{ content, fontHeight: 10, x: 0, y: 3, align: 'center', rect: [0, 0, 52, 16], color: '#FFFFFF' }];
  }

  const tc002Payload = { duration: TC002_DURATION_SEC, text };

  if (icon && degRingX !== null) {
    // 3x3 rectangle outline = a tiny hollow ring, sat high (y:0) so it
    // reads as a superscript degree mark between the number and "C".
    tc002Payload.draw = [{ dr: [degRingX, 0, 3, 3, '#FFFFFF'] }];
  }
  if (icon) {
    tc002Payload.image = [{ data: `data:image/gif;base64,${icon}`, position: [0, 0] }];
  }

  return { json: { app: item.app, tc002Payload } };
}

const built = $input.all().map((entry, i) => {
  const out = buildOne(entry.json);
  out.pairedItem = { item: i };
  return out;
}).filter((b) => b.json.app);   // drops Build Payloads' alert item
const present = new Set(built.map((b) => b.json.app));

// Build Payloads omits an app when it's outside its time window
// (sunrise_sunset near sunrise/sunset, moon_phase at night) or when its data
// source has been gone past the stale-cache window (current_weather,
// weather_forecast, aqi). On AWTRIX NG every app carries lifetimeMs so the
// clock auto-expires it; the stock firmware has no lifetime mechanism, so an
// app stays in /api/customList until an explicit empty {} POST removes it.
// So every absent app is actively cleared here, or a stale card lingers on
// the clock indefinitely. (If n8n itself stops, nothing clears them.)
// tc002Payload:{} -> the Push node POSTs {} -> slot cleared.
// pairedItem -> item 0 so downstream expressions (e.g. the Push node's
// $('Config...').item) still resolve for these synthetic clear rows.
const ALL_APPS = ['current_weather', 'weather_forecast', 'aqi', 'sunrise_sunset', 'moon_phase'];
for (const app of ALL_APPS) {
  if (!present.has(app)) {
    built.push({ json: { app, tc002Payload: {} }, pairedItem: { item: 0 } });
  }
}

return built;
