// CLOCK2_IP is optional: when it's blank (or still the YOUR_CLOCK2_IP
// placeholder) emit one skip item instead of no items, so the branch still
// reaches Push to Clock 2 and then Check Clock Health, which raises the
// alerts for both clocks. Push to Clock 2 skips a blank CLOCK2_IP itself.
const clock2Ip = String($('Config (edit per location)').first().json.CLOCK2_IP || '').trim();
if (!clock2Ip || /^YOUR_/i.test(clock2Ip)) return [{ json: { skip: 'CLOCK2_IP is blank' } }];

// TC002 runs AWTRIX NG (1.2.2+), so it takes the same pushed-app API as the
// TC001 (PUT /api/v1/apps/pushed/<app>), but its panel is 52x16. A plain
// text/icon payload would be drawn at double size on a 26x8 grid, so this
// builds a `layout` instead, which uses all 52x16 pixels: the 16x16 icon on
// the left, two text lines in boxes to its right. Text that does not fit
// its box scrolls through it by itself.
// Icons: the AWTRIX NG payloads above reference LaMetric icon IDs stored on
// the TC001. Rather than also uploading them to the TC002, the same icons
// travel inline as 16x16 GIF data URLs. Each is the icon's native 8x8 GIF
// (developer.lametric.com/content/apps/icon_thumbs/<id>.gif) 2x
// nearest-neighbor upscaled, flattened onto black, per-frame delays kept.
// IDs whose LaMetric icon has no animation (53386 Fair, the 39706-39719 AQI
// ramp, the 2314-2321 moon phases) stay single-frame.
// @include tc002-icons.js

// Runs in "Run Once for All Items" mode - iterate $input.all() and return
// one output item per input item.
//
// 15 s per app on the TC002 (overrides the upstream durationMs, which stays
// 8000 for the TC001): up to five apps rotate in ~75 s instead of 2.5 min
// at the old 30 s. If a long scrolling line (e.g. a moon phase name) doesn't
// finish in time, raise it. lifetimeMs is copied from upstream, so every card
// (17 min for the core apps, 12 min for sunrise_sunset / moon_phase) expires
// on its own once Build Payloads stops emitting it, same as on the TC001.
const TC002_DURATION_MS = 15000;

const ICON_BOX = [0, 0, 16, 16];
const LINE1_BOX = [18, 0, 34, 8];
const LINE2_BOX = [18, 8, 34, 8];

function buildOne(item) {
  if (!item.app) return { json: { app: null } };   // Build Payloads' alert item
  const iconId = item.payload && item.payload.icon;
  const content = String((item.payload && item.payload.text) || '').toUpperCase();
  const icon = iconId && ICON16_B64[iconId];

  let line1, line2;
  if (item.app === 'current_weather') {
    // Source text is "29°C 75%". Labelled because the two bare numbers on
    // their own are ambiguous (which is temp, which humidity).
    const m = content.match(/^(\S+)\s+(\S+)$/);
    line1 = m ? `TMP ${m[1]}` : content;
    line2 = m ? `HUM ${m[2]}` : '';
  } else {
    // Last word on line 2, the rest on line 1: "NEXT 5-7PM" ->
    // "NEXT"/"5-7PM", "PM2.5 12" -> "PM2.5"/"12", "RISE 7:01AM" ->
    // "RISE"/"7:01AM", "WANING GIBBOUS 99%" -> "WANING GIBBOUS"/"99%".
    const words = content.split(' ').filter(Boolean);
    line1 = words.length > 1 ? words.slice(0, -1).join(' ') : (words[0] || '');
    line2 = words.length > 1 ? words[words.length - 1] : '';
  }

  const regions = [];
  if (icon) {
    regions.push({ id: 'icon', box: ICON_BOX, icon: `data:image/gif;base64,${icon}` });
    regions.push({ id: 'line1', box: LINE1_BOX, text: line1, color: '#FFFFFF', align: 'start' });
    if (line2) regions.push({ id: 'line2', box: LINE2_BOX, text: line2, color: '#3EE08A', align: 'start' });
  } else {
    regions.push({ id: 'text', box: [0, 0, 52, 16], text: content, color: '#FFFFFF' });
  }

  const tc002Payload = { durationMs: TC002_DURATION_MS, layout: { version: 1, regions } };
  if (item.payload && item.payload.lifetimeMs) tc002Payload.lifetimeMs = item.payload.lifetimeMs;

  const json = { app: item.app, tc002Payload };
  if (item.expiresAt) json.expiresAt = item.expiresAt;
  return { json };
}

return $input.all().map((entry, i) => {
  const out = buildOne(entry.json);
  out.pairedItem = { item: i };
  return out;
});
