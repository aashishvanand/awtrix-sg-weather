# Ulanzi SG Weather — Live Weather for AWTRIX (Singapore)

An n8n workflow that replaces the native `Temperature` and `Humidity` apps on a
Ulanzi Pixel Clock (TC001 with **AWTRIX NG** firmware) with live outdoor data
for a Singapore location. It can also drive a second clock, a Ulanzi
**TC002**, preferably on AWTRIX NG (the stock Ulanzi firmware is supported
as legacy, see [Second clock (TC002)](#second-clock-tc002)). The clock's onboard sensor sits indoors next to a power
supply, so it is a poor proxy for outdoor conditions; this workflow pushes
readings from [data.gov.sg](https://data.gov.sg)'s NEA real-time APIs instead.

Everything runs on the LAN — n8n pushes directly to the clock's HTTP API. The
workflow drives up to five rotating apps: current conditions, the next forecast
window, air quality, and, at the relevant times of day, sunrise/sunset and the
moon phase.

## Architecture

```
Schedule trigger (n8n, every 5 min)
  → validate the Config values
  → data.gov.sg: air temperature, relative humidity        — fetched every run
  → data.gov.sg: 2-hour forecast, PM2.5  +  USNO: sun/moon — cached 30 min, stale-tolerant
  → nearest station / area / region to the configured coordinates
  → Build Payloads: pick icons, gate the time-of-day apps
  → PUT to AWTRIX NG's pushed-app API, once per changed app, then the optional TC002
  → check both clocks' health; alert through the error workflow if one has failed 3 runs
```

### Nearest-match

None of the data.gov.sg endpoints accept a lat/lon filter — each returns its
full dataset on every call. Temperature and humidity are reported from a network
of roughly 16 physical stations, the 2-hour forecast per named area (Ang Mo Kio,
Bedok, …), and PM2.5 per one of five regions (north / south / east / west /
central). Each dataset is reduced to whichever station, area, or region is
physically closest (haversine distance) to `HOME_LAT` / `HOME_LON`: the
forecast and PM2.5 in `Resolve Slow Data`, so only the resolved values are
cached, and the temperature and humidity stations in `Build Payloads`.

The data.gov.sg API key is sent by an n8n **credential**, never stored in the
workflow (see [Where the API key ends up](#where-the-api-key-ends-up)).

This logic is Singapore-specific. For another location, replace the `Fetch`
nodes with an API that covers your region.

## Hardware and firmware

1. Flash **AWTRIX NG** from the browser (Chrome / Edge / Opera), following
   [Install AWTRIX NG](https://blueforcer.github.io/awtrix-ng/esp32/getting-started/flashing/)
   for the TC001: connect over USB-C and press **Fresh install**. (A TC002
   uses a desktop USB installer instead, see
   [its install guide](https://blueforcer.github.io/awtrix-ng/tc002/getting-started/tc002/).)
2. On first boot the clock opens an open setup hotspot named
   `awtrixng-xxxxxx`. Join it, open `http://192.168.4.1` and enter your home
   Wi-Fi credentials.
3. Give the clock a static IP on your router. This README uses `<CLOCK_IP>` as a
   placeholder throughout.
4. The clock needs no WAN access for this workflow — every push is over the LAN.
   It only needs internet briefly when you add an icon, which the web UI fetches
   from LaMetric's gallery.
5. **Keep the clock on a trusted LAN and never port-forward it.** AWTRIX's HTTP
   API has an optional login that is **off by default**, and everything
   travels over plain HTTP, so by default anyone who can reach the clock can
   push arbitrary content to it or change its settings. See
   [Clock web login](#clock-web-login) for switching it on, and [Network baseline](#network-baseline) for how to fence it in further.

The web UI at `http://<CLOCK_IP>` is where icons, apps, and settings live.

### Firmware baseline

| | Minimum | Known good | Notes |
|---|---|---|---|
| AWTRIX NG, TC001 | 1.2.2 | 1.3.0 (Dec 2026) | Pushed-app API with `lifetimeMs`, `durationMs`, string `textCase` |
| AWTRIX NG, TC002 | 1.2.2 | 1.3.0 (Dec 2026) | Adds the 52×16 `layout` payload and `data:` icon URLs |
| Stock Ulanzi, TC002 | any (legacy) | — | `POST /api/custom` only; see [the legacy notes](#tc002-on-the-stock-ulanzi-firmware) |

1.2.2 is the oldest version this workflow is known to work with. When you
confirm a newer one, record it under **Known good**, so there's always a
version to roll back to. `GET http://<CLOCK_IP>/api/v1/device` reports the
running version (`"version"`).

**Before a firmware upgrade:**

1. **Back up each clock.** Note its settings (or screenshot the web UI's
   Settings pages) and the list of icons under **Icons**: the icon IDs in
   this README are what you'd re-fetch from the LaMetric gallery if the
   upgrade wipes the icon partition.
2. **Upgrade one clock first** and watch it through a full rotation and at
   least one workflow run (look at the execution, or `GET
   http://<CLOCK_IP>/api/v1/apps` for the `"origin":"pushed"` apps). A
   payload the new firmware rejects shows up as `PUSH ERR` in the push node's
   result, and after 3 runs as a `TC00x PUSH ERR` card on the other clock.
3. **Then upgrade the other one.** Don't update both at once: the unchanged
   clock is what shows you the error card if the new firmware breaks
   something.

### Network baseline

The clocks need very little network access, so give them very little:

- **Put them on an IoT VLAN / SSID**, separate from your computers and
  phones, if your router supports it.
- **Allow inbound HTTP (port 80) to the clocks only from the n8n host**
  (and from your own machine while you configure them), not from the whole
  LAN. Unless you turn on the [web login](#clock-web-login), whatever can
  reach port 80 can change what the clock shows.
- **Give them no WAN access**, or only what you actually use: NTP for the
  time, and the LaMetric gallery (`developer.lametric.com`) while you add
  icons. Firmware updates are flashed over USB or downloaded by your browser,
  not by the clock.
- **Never port-forward them**, and don't expose n8n to the internet either
  (it holds the data.gov.sg credential).

### Clock web login

AWTRIX NG has an HTTP Basic login for its API and web UI, on the TC001 and the
TC002, off by default. Every version this workflow supports has it (it's in
the docs of 1.0.12 already, and the minimum here is 1.2.2). To use it:

1. Fill in `CLOCK_USER` / `CLOCK_PASS` (and `CLOCK2_USER` / `CLOCK2_PASS`) in
   the Config node of **both** the weather and the error workflow, or in
   `local.config.json`, which feeds both.
2. On the clock, set the same login under **System › Web server**.

Blank fields send no login. With the login on and missing or wrong here, every
push is answered 401 and the clock is reported as `PUSH ERR`.

Two limits to know about. The login crosses the network unencrypted, so the
trusted-LAN advice above still stands. And Code nodes can't use n8n
credentials, so the password sits in the Config node: it is part of the
workflow, its exports and its saved failed executions. Use a password you use
nowhere else.

## One-time clock setup

Switch off the native sensor apps so they do not compete with the pushed ones
(also possible in the web UI's Apps view):

```bash
for app in Temperature Humidity; do
  curl -X PUT "http://<CLOCK_IP>/api/v1/apps/$app/enabled" \
    -H 'Content-Type: application/json' -d 'false'
done
```

The switch takes effect at once and is kept after a restart.

## Icons

Pushed payloads reference AWTRIX's built-in numeric icon IDs (for example
`icon: "2286"`). **Every icon must be added to the clock by hand:** open the icon
picker in the web UI, choose **Fetch from LaMetric gallery**, enter the ID, and
**Save to AWTRIX**. If a payload references an icon that is not present, the
payload still validates and nothing errors — that slot simply renders nothing.

> **Check Settings → Storage before adding icons.** The icon partition is small
> (512 KB) and fills quickly. An earlier version of this project uploaded icon
> files over the REST API directly; once the partition was full
> (512.0 / 512.0 KB, 0 B free) every write panicked the ESP32 mid-write, which
> is also why the same bytes could upload once and then fail on retry. The web
> UI's fetch-and-save path is bound by the same limit. Delete unused icons if
> the partition is near full.

### Weather condition icons

Chosen to match [this Alta Weather AWTRIX flow](https://flows.blueforcer.de/flow/QZ0sO0JQb7ut),
extended to cover conditions that data.gov.sg reports but that flow's source
(open-meteo) does not. Singapore never reports snow, so there is no snow icon.

| Condition(s) | Icon ID |
|---|---|
| Fair / Fair and Warm (day) | `53386` |
| Fair (Night) | current moon-phase icon — see [Moon phase](#moon-phase) |
| Partly Cloudy / Windy (day) | `2286` |
| Partly Cloudy (Night) | `43737` |
| Cloudy | `53384` |
| Hazy / Slightly Hazy / Mist / Fog | `17055` |
| Light Rain / Passing / Light Showers | `2720` |
| Moderate/Heavy Rain, Showers, Heavy Showers | `49300` |
| Thundery Showers (all variants) | `29839` |
| fallback | `36637` |

**Why `Partly Cloudy (Night)` is a separate entry.** data.gov.sg suffixes
dark-hours forecasts with `(Night)`. Previously every "Partly Cloudy" string
resolved to the daytime sun-and-cloud icon (`2286`), so a cloudy night still
displayed a sun. The `NIGHT_ICON` map in `Build Payloads` overrides it with a
moon-and-cloud icon (`43737`).

`NIGHT_ICON` is consulted only for conditions that data.gov.sg actually tags
with `(Night)` — in practice only `Fair` and `Partly Cloudy` — so `Partly
Cloudy` is the sole key that has any effect today. If icon `43737` has not been
added to the clock, set that key's value to `''`; the workflow then falls back
to the daytime icon rather than leaving the slot blank. The gallery also has
matching night icons for wetter conditions (`43738` rain, `43739` heavier rain,
`43747` drizzle, `43748` thunderstorm), noted in a code comment but not wired
up, because data.gov.sg does not currently tag those conditions as night.

### Moon phase

`curphase` from the USNO response maps to one of eight icons:

| Phase | Icon ID |
|---|---|
| New Moon | `2318` |
| Waxing Crescent (~25%) | `2317` |
| First Quarter (~50%) | `2316` |
| Waxing Gibbous (~75%) | `2315` |
| Full Moon | `2314` |
| Waning Gibbous (~75%) | `2319` |
| Last Quarter (~50%) | `2320` |
| Waning Crescent (~25%) | `2321` |

The named phase comes from the
[US Naval Observatory Astronomical Data API](https://aa.usno.navy.mil/data/api)
(`GET /api/rstt/oneday?date=…&coords=…&tz=8`, no key required; the coordinates
are rounded to one decimal, so your exact address isn't shared),
fetched together with the forecast and PM2.5 data on the same 30-minute cache.
The same response also carries the sunrise and sunset times. If USNO is
unreachable, or returns a phase name outside the table, `Build Payloads` falls
back to a local synodic-month calculation so the icon still resolves.

This icon is used in two places: the dedicated `moon_phase` app, and — in place
of the daytime `Fair` sun — the `current_weather` icon on a clear night. The
second case is driven by the forecast string, so it is not time-gated the way
the standalone app is.

### Sunrise and sunset icons

| Event | Icon ID |
|---|---|
| Sunrise (`Sunrise II`) | `22588` |
| Sunset | `12061` |

Times come from the USNO `sundata` field (same 30-minute cache as the moon
phase). If USNO is unavailable, fixed Singapore values (`07:01` / `19:10`) are
used — local sunrise and sunset shift only a few minutes across the year.

### AQI severity icons

A 12-tier ramp from the LaMetric gallery, banded against the raw PM2.5 reading
in µg/m³. This is a threshold walk for display purposes, not a PSI or US-EPA AQI
conversion.

| PM2.5 (µg/m³) up to | Icon ID |
|---|---|
| 25 | `39706` |
| 40 | `39709` |
| 60 | `39710` |
| 90 | `39711` |
| 110 | `39712` |
| 140 | `39713` |
| 160 | `39714` |
| 190 | `39715` |
| 210 | `39716` |
| 290 | `39717` |
| 310 | `39718` |
| over 310 | `39719` |

## The n8n workflow

`n8n_weather_workflow.json` is the importable workflow with placeholder config,
safe to publish. Don't edit it (or the other workflow JSONs) by hand: they are
generated from `src/` by `npm run build`, see
[Building the workflow files](#building-the-workflow-files).
`n8n_weather_workflow.local.json` (gitignored through the
`*_workflow.local.json` pattern) is your working copy with your real
coordinates and IPs, generated from `local.config.json` (also gitignored).
Deploy from that one so your details are never committed. The workflow never
reads `.env`: that file only holds keys for your own scripts (for example the
n8n API key used to deploy).

**1. Create the API key credential.** Get a key from
[data.gov.sg](https://guide.data.gov.sg/developer-guide/api-keys). In n8n,
**Credentials → Create credential → Header Auth**, then:

| Setting | Value |
|---|---|
| Credential name | `data.gov.sg API key` (exactly; the workflow finds it by this name) |
| Name | `x-api-key` |
| Value | your data.gov.sg key |

The three `Fetch … (data.gov.sg)` nodes and `Retry Live Readings
(data.gov.sg)` use it. If n8n doesn't pick it up on
import (the nodes show a credential warning), open each of them and select it.

**2. Import** through n8n's **Import from File**, then fill in the **Config**
node:

| Field | Description |
|---|---|
| `HOME_LAT` / `HOME_LON` | Coordinates used for the nearest station / area / region match |
| `CLOCK_IP` | The AWTRIX NG clock's static IP |
| `CLOCK2_IP` | Optional. Static IP of a second clock, a Ulanzi TC002 — see [Second clock (TC002)](#second-clock-tc002) below. Leave blank (or as the `YOUR_CLOCK2_IP` placeholder) to skip it |
| `CLOCK_USER` / `CLOCK_PASS`, `CLOCK2_USER` / `CLOCK2_PASS` | Optional. Each clock's web login, see [Clock web login](#clock-web-login). Leave blank if it's off |

The **Validate Config** node right after Config stops the run with a single
clear message if a coordinate is not a number, or a clock IP is not an IPv4
address or hostname (an optional `:port` is allowed). It also refuses a
`DATA_GOV_SG_API_KEY` field left in Config by an older version of this
workflow: move the key into the credential and delete the field.

**Upgrading from a version with the key in Config:** create the credential
(step 1), re-import or redeploy the workflow, and check that its Config node
no longer has `DATA_GOV_SG_API_KEY`. Then delete the old failed executions
(they contain the key), and consider rotating the key, since earlier exports
and backups still hold it.

### Execution flow

```
Every 5 min → Config → Validate Config
  → Fetch Air Temperature (data.gov.sg)      [every run]
  → Fetch Relative Humidity (data.gov.sg)    [every run]
  → Plan Live Retries → Anything to Retry?   [no → straight to Resolve Live Readings]
      → Retry Live Readings (data.gov.sg)    [second try for a failed reading]
  → Resolve Live Readings                    [readings, or what went wrong]
  → Plan Slow Fetches                        [which cached sources are due]
  → Anything to Fetch?                       [no → straight to Resolve Slow Data]
      → Fetch Forecast/PM2.5 (data.gov.sg)   [HTTP Request, credential, continues on error]
  → Resolve Slow Data (cached 30 min)        [cache, stale window, USNO sun/moon]
  → Build Payloads                           [nearest-match, icon and app selection]
  → Push to Clock                            [PUT /api/v1/apps/pushed/<app>, changed apps]
  → Build Payload TC002 → Push to Clock 2    [optional second clock, see below]
  → Check Clock Health                       [raises the alerts: failed or old readings, a clock down for 3 runs]
```

The TC002 steps run after the TC001 push rather than in parallel with it, so
`Check Clock Health` sees how both clocks did (see
[Failure handling](#failure-handling)).

**Why the forecast, PM2.5, and sun/moon data are cached for 30 minutes.**
Temperature and humidity change minute to minute and are fetched on every run.
The 2-hour forecast, PM2.5, and USNO data change far more slowly — the moon
phase and sunrise/sunset need only day-level precision — so polling them every
5 minutes returns no fresher data. `Resolve Slow Data` caches each of the
three parts in workflow static data (`$getWorkflowStaticData('global')`) and
a part is re-fetched only once it is older than 30 minutes (USNO also
refreshes when the SG date changes; a forecast or PM2.5 value too old to show
is re-fetched right away), reducing those API calls by roughly 6×.
Only the resolved values are cached — the nearest area's forecast, the nearest
region's PM2.5, and the handful of USNO fields used — about 400 bytes instead
of the full datasets.

**Why the slow fetch is split over four nodes.** The forecast and PM2.5 calls
need the API key, which is in an n8n credential, and Code nodes can't use
credentials. So `Plan Slow Fetches` (Code) works out which of the two are
due and emits one item per due source; `Fetch Forecast/PM2.5 (data.gov.sg)`
(HTTP Request, with the credential) fetches them, continuing on error so a
failure becomes an item instead of a failed run; `Resolve Slow Data` (Code)
turns the responses into cached values, and fetches USNO itself, since
that needs no key. When nothing is due, `Anything to Fetch?` sends the run
straight to `Resolve Slow Data`, so no request is made at all.

### Failure handling

- **Stale cache instead of a failed run.** The three cached sources are fetched
  independently. If one fails (USNO is the slowest and flakiest), its previous
  value keeps being used until that data is 2 hours old (by the source's own
  timestamp), or, for the forecast, until its window ends. After that it becomes `null`: the
  `weather_forecast` or `aqi` app is skipped for that run (the clock keeps
  showing its last state until the app's lifetime runs out, then
  removes it), and missing USNO data falls back to the fixed
  sunrise/sunset times and the local moon-phase calculation.
- **Empty readings.** If data.gov.sg returns an empty temperature or humidity
  reading set, that value shows as `--` instead of crashing the run.
- **Failed readings.** A temperature or humidity request that fails is
  retried once (not after a 4xx such as a rejected key). If it still fails,
  the rest of the run goes on without it, and the run is failed at the very
  end, in `Check Clock Health`, with `WEATHER API KEY ERR` or `WEATHER API
  DOWN`.
- **Old data counts as missing.** data.gov.sg can answer normally with a stuck
  reading. Temperature and humidity older than 30 minutes, and a forecast or
  PM2.5 item older than 2 hours, are ignored. Data without a usable timestamp
  is accepted. The other cards are still pushed, and `Check Clock Health` then
  fails the run with `WEATHER STALE`, naming each source and how old it is. A
  forecast or PM2.5 fetch that fails is reported the same way, once the cached
  value has run out.
- **Defensive parsing.** When a response holds several reading sets or items,
  the one with the latest timestamp is used rather than assuming the first is
  newest. Stations and PM2.5 regions reporting a non-numeric value are skipped in favour of the
  next-closest one, and a malformed USNO rise/set time falls back to the fixed
  times instead of producing `NaN`.
- **Fail loudly only when nothing is left.** If none of `current_weather`,
  `weather_forecast`, or `aqi` can be built, the run fails in `Check Clock
  Health`, listing the fetch errors and any readings that were too old. It
  fails there, not in `Build Payloads`, so that a TC002 on the stock firmware
  still gets its old cards cleared.
- **Timeouts and retries.** The temperature and humidity fetches time out
  after 10 s and retry once, 2 s later; the cached-source calls time out after 10 s and
  fall back to the cache instead of retrying; each clock push times out after
  5 s. A push that got no response, a 429 or a 5xx is retried once, after 1 s
  or the clock's `Retry-After` (at most 5 s).
- **One dead clock doesn't block the other.** The push nodes are Code nodes
  that catch their own errors, so a powered-off TC002 doesn't stop the TC001
  update, and the reverse. If a clock gives no HTTP response at all on both
  tries, its remaining apps are skipped for that run, so a dead clock costs
  about 11 s instead of timing out on every app.
- **Dead clocks are reported.** Each clock's push outcome is kept in workflow
  static data (`pushHealth`). After 3 failed runs in a row (15 minutes), the
  run fails with `TC001 OFFLINE` / `TC002 OFFLINE` (no response) or
  `TC00x PUSH ERR` (the clock answered with an error, such as a 422 for a
  rejected payload), and the error workflow shows that on whichever clock
  still works. One fully successful run resets the count. The check is the
  final `Check Clock Health` node, which always runs and never blocks either
  clock from being updated: the push nodes only record their outcome. They
  deliberately never throw, because a Code node that throws doesn't get its
  static-data changes saved, which used to discard the other clock's
  `pushHealth` / `pushCache` while one clock was alerting.
- **Data problems and clock problems are told apart.** Missing upstream data
  gives a `WEATHER …` message, an unreachable clock `… OFFLINE`; when both
  happen, the card shows both.
- **Executions.** The workflow is set not to save successful or manual
  executions. Failed executions are still saved for debugging; they hold
  your coordinates, clock IPs and any clock web login, but not the API key.

### Where the API key ends up

The data.gov.sg key lives only in the `data.gov.sg API key` credential. n8n
stores credentials encrypted with its `N8N_ENCRYPTION_KEY`, and they are not
part of the workflow, its exports, or its executions: the workflow JSON only
names the credential, and the four HTTP Request nodes that use it add the
`x-api-key` header themselves. None of the Code nodes ever sees the key.

The key is sent to fixed data.gov.sg URLs only (the forecast/PM2.5 and
retry nodes build their URL from a fixed `https://api-open.data.gov.sg/…` prefix), and
never to USNO or the clocks. The tests check all of that.

What's left to protect:

- **n8n itself.** Anyone who can edit the workflow can use the credential,
  and an n8n owner/admin can read it. Keep n8n off the public internet, use
  separate accounts, and give the n8n API key only to scripts that need it.
- **`N8N_ENCRYPTION_KEY` and database backups.** Together they decrypt
  every credential. Keep them apart, and treat both as secret.
- **Old copies.** Versions of this workflow before the credential kept the
  key in the Config node, so older exports, backups and saved failed
  executions may still hold it. Delete those executions, and rotate the key
  if any of them got out.

### Error workflow

`n8n_weather_error_workflow.json` is an optional companion workflow. When the
weather workflow fails, it pushes a short `weather_error` card to both clocks,
so a dead API key, a data.gov.sg outage or an offline clock is visible on the
clocks themselves. Pushing to both means `TC001 OFFLINE` still shows up on
the TC002, and the reverse. It uses the same pushed-app API with `lifetimeMs`
15 minutes: every failed run re-pushes it, and it disappears on its own about
15 minutes after the weather workflow recovers.

The card text is kept short; the full error stays in the n8n execution:

| Card | Cause |
|---|---|
| `WEATHER STALE` | Temperature, humidity, forecast or PM2.5 data was too old to show, or none of it could be used; the execution names the source |
| `WEATHER API KEY ERR` | A data.gov.sg fetch was rejected with 401 / 403, or the `data.gov.sg API key` credential is missing |
| `WEATHER API DOWN` | A data.gov.sg fetch failed some other way (timeout, 5xx) |
| `WEATHER CONFIG ERR` | Validate Config rejected the Config node |
| `TC001 OFFLINE` / `TC002 OFFLINE` | That clock hasn't responded for 3 runs |
| `TC001 PUSH ERR` / `TC002 PUSH ERR` | That clock has rejected pushes for 3 runs |
| `WEATHER ERR` | Anything else |

1. Import `n8n_weather_error_workflow.json` (or your
   `n8n_weather_error_workflow.local.json` copy) and set `CLOCK_IP` and
   `CLOCK2_IP` in its Config node. Leave `CLOCK2_IP` blank if you have no
   second clock, or if your TC002 runs the stock Ulanzi firmware: the TC002
   card is an AWTRIX NG layout. Then **publish / activate** it. Recent n8n versions refuse to
   save a workflow whose error workflow has no published version (`The
   selected error workflow has no published version`); over the REST API that
   is `POST /api/v1/workflows/<id>/activate`.
2. In the weather workflow, open **Settings → Error workflow** and pick it.
   (This is stored as the workflow ID in `settings.errorWorkflow`, which is
   different on every n8n instance, so the shipped JSON leaves it unset.)

### Apps pushed to the clock

| App | When | Content |
|---|---|---|
| `current_weather` | every run | **Now:** observed temperature and humidity from the nearest stations (e.g. `29°C 75%`). The icon is the forecast condition for the window we're in, since data.gov.sg has no observed-conditions feed |
| `weather_forecast` | every run | **Next:** the forecast's valid window (e.g. `NEXT 5-7PM`, `NEXT 5:30-7:30PM`), same icon. data.gov.sg's 2-hour forecast is effectively "conditions for the next ~2 hours" — there is no finer-grained data |
| `aqi` | every run | Nearest-region PM2.5 with a severity-band icon (e.g. `PM2.5 12`). Labelled `PM2.5` on purpose: the icon ramp is a display banding of the raw reading, not a PSI or AQI value, see [AQI severity icons](#aqi-severity-icons). UV was dropped because data.gov.sg's UV index reads `0` outside daylight hours |
| `sunrise_sunset` | within ±2 h of sunrise or sunset | The exact USNO event time, e.g. `RISE 7:01AM` / `SET 7:10PM` |
| `moon_phase` | between sunset and the next sunrise | Phase icon and illuminated fraction (e.g. `WANING GIBBOUS 99%`) |

The native **clock** (`Time`) app and the **airline** app (from the separate
[awtrix-flightwall](https://github.com/aashishvanand/awtrix-flightwall) workflow)
are outside this workflow's scope.

**Why `sunrise_sunset` and `moon_phase` are time-gated.** The moon phase is only
meaningful after dark, and a sunrise or sunset window is only interesting near
the event; pushing them all day would crowd the rotation. `sunrise_sunset`
therefore appears only in a 4-hour band centred on each event, and `moon_phase`
only at night.

**How apps expire.** A pushed app stays on the clock until it is re-pushed or
expires. `sunrise_sunset` and `moon_phase` are sent with `lifetimeMs: 720000`,
so once the workflow stops pushing them the clock removes them within 12
minutes — two 5-minute cycles and a bit, which absorbs a single missed run
without the app flickering in and out. The always-on apps (`current_weather`,
`weather_forecast`, `aqi`) carry `lifetimeMs: 1020000` (17 minutes, three
cycles and a bit; the forecast less, when its window ends sooner) and are refreshed often enough to never lapse (see below), so they
only disappear when their data source has been unavailable past the
stale-cache window or the workflow itself stops running — instead of showing
old values indefinitely.

**Unchanged apps aren't re-sent every run.** Each push node remembers a
fingerprint of the last payload each clock accepted (`pushCache` in workflow
static data) and skips an identical one while the clock's copy is safely
alive: there must still be one spare run before its `lifetimeMs` runs out.
In practice:

| Payload | Re-sent when unchanged |
|---|---|
| Core apps (17-min lifetime) | every other run (10 min) |
| `sunrise_sunset`, `moon_phase` (12-min lifetime) | every run, never skipped |
| Stock-firmware TC002 (no lifetime) | every 15 min |

A changed payload is always sent at once. A failed push, or a clock that stops
answering, clears that clock's record, so everything is re-sent the next time
it answers. The trade-off: a clock that reboots *between* two runs, without a
failed push, shows no pushed apps until its next re-send, at most 10 minutes
(15 for the stock TC002). A run that sends nothing doesn't count towards the
offline alert either, so a dead clock may take one extra run to be noticed.

**App names.** A name is the final path segment of
`PUT /api/v1/apps/pushed/<name>`, so names use underscores, not spaces. The apps
were renamed for clarity: `weather` → `current_weather`, `sun` →
`sunrise_sunset`, `moon` → `moon_phase` (`weather_forecast` and `aqi`
unchanged). A pushed app is not renamed in place, so any app pushed under an old
name stays on the clock showing its last state. Remove the stale ones once —
either by swiping them away in the Apps view, or with the delete endpoint
(`PUT` with an empty body is rejected; the firmware requires `DELETE`):

```bash
for app in weather sun moon; do
  curl -X DELETE "http://<CLOCK_IP>/api/v1/apps/$app"
done
```

`GET http://<CLOCK_IP>/api/v1/apps` lists what is currently on the clock
(`"origin":"pushed"` entries are the workflow-managed ones).

### AWTRIX NG payload schema

The pushed-app API rejects unknown keys and validates enums strictly:

- Duration is `durationMs` (milliseconds), not `duration`.
- `textCase` must be `"inherit"`, `"upper"`, or `"asTyped"`; the older numeric
  codes (`0` / `1` / `2`) are rejected.
- The push endpoint is `PUT /api/v1/apps/pushed/<name>`, not the older
  `POST /api/custom?name=<name>`. To remove an app, use
  `DELETE /api/v1/apps/<name>` — a `PUT` with an empty body is rejected.
- `lifetimeMs` (milliseconds; omitted = never expires) is accepted, and every
  app this workflow pushes sets it.

### Second clock (TC002)

Setting `CLOCK2_IP` (leave it blank to skip — `Build Payload TC002` then emits
a skip item so `Push to Clock 2 (TC002)` clears any stale TC002 state without
sending HTTP requests and the run still reaches `Check Clock Health`) also
pushes every app to a second
clock, a Ulanzi TC002 (52×16 panel), right after the TC001. There are two
versions of the workflow, one per TC002 firmware. Import the one that matches
yours; the TC001 side is identical in both.

| TC002 firmware | Support | Import | TC002 push |
|---|---|---|---|
| **AWTRIX NG** 1.2.2+ | **Recommended**, tested on real hardware | `n8n_weather_workflow.json` | `PUT /api/v1/apps/pushed/<app>` with a 52×16 `layout` |
| Stock **Ulanzi** firmware | **Legacy**: kept working in tests, not hardware-tested | `n8n_weather_workflow.ulanzi-firmware.json` | `POST /api/custom?name=<app>` |

Run AWTRIX NG on both clocks if you can: the payloads are the same, and only
AWTRIX NG can expire a card on its own when n8n stops (see below).

```
Build Payloads → Push to Clock → Build Payload TC002 → Push to Clock 2 (TC002) → Check Clock Health
```

#### TC002 on AWTRIX NG

Same API and schema as the TC001. It still has its own payload builder because
the TC002 panel is 52×16, not 32×8:

- **Layout.** A plain `text`/`icon` payload would be drawn at double size on
  a 26×8 grid, so `Build Payload TC002` sends a `layout` instead: the icon in
  a 16×16 box on the left, two text lines in `[18,0,34,8]` and `[18,8,34,8]`
  (e.g. `TMP 29°C` over `HUM 75%`, `WANING GIBBOUS` over `99%`). Text that
  doesn't fit its box scrolls through it by itself.
- **Icons.** Rather than uploading the LaMetric icons to the TC002 too, each
  one is embedded in `Build Payload TC002` as a 16×16 GIF (the 8×8 original
  2× upscaled) and sent inline as a `data:image/gif;base64,…` URL. AWTRIX NG
  1.2+ needs the `data:` prefix; bare base64 is rejected with 422.
- **Timing.** Every TC002 app gets `durationMs: 15000`, so five apps rotate
  in about 75 s (it was 30 s, a 2½-minute rotation). Raise
  `TC002_DURATION_MS` in `src/code/tc002-ng/build-payload.js` if a scrolling
  line doesn't finish in time. `lifetimeMs` is copied from the upstream
  payload, so every app expires on its own once it stops being pushed, same as
  on the TC001.

#### TC002 on the stock Ulanzi firmware

**Legacy.** This variant is still generated, and its Code nodes are covered
by the same tests as the AWTRIX NG one, but it is no longer tested on a real
clock (the author's TC002 now runs AWTRIX NG). It worked as shipped before
that; changes since (the 15 s duration, `NEXT` wording, skipped unchanged
pushes) have only been checked in tests. Fixes are welcome, but new features
target AWTRIX NG first. The error workflow's TC002 card doesn't support it.

The stock firmware has a different, smaller API, so this builder works around
several gaps.

- **Endpoint.** No `PUT /api/v1/apps/pushed/<name>` equivalent — only
  `POST /api/custom?name=<app>` with `{"duration", "text":[...], "image":[...]}`.
- **Text.** ASCII only, no scrolling and no automatic uppercasing, so
  `Build Payload TC002` uppercases and strips non-ASCII itself (the `°` in the
  temperature becomes a small drawn ring), labels the two lines (`TMP 29` /
  `HUM 75%`) and splits longer texts over two `fontHeight: 5` lines. A forecast
  window too long for one line takes both, without `NEXT` (`5:30-` / `7:30PM`).
- **Icons.** No icon-by-ID gallery. The same 16×16 GIFs travel inline in
  `image[]` on every push.
- **Timing.** `duration: 15` (seconds) per app.
- **Expiry.** No `lifetimeMs`. Whenever `Build Payloads` omits an app —
  `sunrise_sunset` / `moon_phase` outside their windows, or a core app whose
  data source has gone stale — the builder emits an empty `{}` payload for it,
  and the push node POSTs it to clear the slot.
- **Cards can't expire when n8n stops.** Clearing a card takes a push, so if
  n8n (or this workflow) stops running, nothing clears the cards: the clock
  keeps showing the last temperature, forecast and PM2.5 indefinitely, with
  nothing to say they are stale. On AWTRIX NG they disappear within 17
  minutes.

### Deploying and updating

The workflow runs on its own 5-minute schedule trigger. After importing, set it
to **Active** in n8n. Create the `data.gov.sg API key` credential first (see
[The n8n workflow](#the-n8n-workflow)); if you deploy through the n8n REST
API, put the credential's ID in `local.config.json` as `credentialId` so the
generated workflow points straight at it.

n8n's schedule trigger executes from a snapshot taken when the workflow was
activated. Editing `Build Payloads` afterwards — in the UI or through the REST
API — does **not** affect the next run until the workflow is toggled off and on
again (the Active switch, or `POST /api/v1/workflows/<id>/deactivate` followed
by `POST /api/v1/workflows/<id>/activate`).

### Building the workflow files

The workflow variants share most of their code, so they are generated from
one source instead of being edited separately:

```
src/
├── workflow.json            # node graph and settings, with markers for the parts below
├── error-workflow.json      # same, for the error workflow
└── code/
    ├── *.js                 # Code nodes shared by every variant
    ├── tc002-icons.js       # inline 16×16 icon table, shared by both TC002 builders
    ├── push/                # push-common.js + one small adapter per clock / firmware
    ├── tc002-ng/            # TC002 payload builder, AWTRIX NG
    └── tc002-stock/         # TC002 payload builder, stock firmware (legacy)
```

A line `// @include <file>` in a source file pulls in another file from
`src/code/`. Edit `src/`, then:

```bash
npm run build      # regenerate the workflow JSONs
npm test           # fails if they're out of date, then runs the tests
```

The published variants always get placeholder config. To generate your own
working copy, copy `local.config.example.json` to `local.config.json`
(gitignored), fill in your coordinates and clock IPs (and optionally
`"variant": "stock"` and the credential's ID), and `npm run build` writes
`n8n_weather_workflow.local.json` and `n8n_weather_error_workflow.local.json`
too, so the clock addresses are kept in one place. (With `"variant": "stock"`
the error workflow leaves `CLOCK2_IP` blank.)

## Repository layout

```
.
├── README.md
├── src/                                       # source of the workflow JSONs (see Building the workflow files)
├── scripts/build.mjs                          # npm run build: src/ → workflow JSONs
├── n8n_weather_workflow.json                  # generated: importable workflow (TC002 on AWTRIX NG), placeholders only
├── n8n_weather_workflow.ulanzi-firmware.json  # generated: same, for a TC002 on the stock Ulanzi firmware (legacy)
├── n8n_weather_workflow.local.json            # generated from local.config.json: your working copy (gitignored)
├── local.config.example.json                  # template for local.config.json (gitignored)
├── n8n_weather_error_workflow.json            # generated: optional error workflow (shows failures on the clock)
├── n8n_weather_error_workflow.local.json      # generated from local.config.json too (gitignored)
├── tests/                                     # fixture tests for the workflows' Code nodes (npm test)
├── package.json                               # build and test scripts, no dependencies
├── .github/workflows/ci.yml                   # CI: build check + tests + gitleaks on every push / PR
└── .pre-commit-config.yaml / .gitleaks.toml   # gitleaks secret scan on commit
```

Open work is tracked as GitHub issues (not a TODO file). Branch from an issue
(`gh issue develop <n> --checkout`) and close it from the PR with
`Fixes #<n>`.

## Before publishing this repository

- **`.env`** holds the data.gov.sg and n8n API keys for your own scripts (the
  workflow doesn't read it). It is gitignored; keep it that way.
- **The workflow JSONs** are generated with placeholder config and only name
  the credential, so they hold no key, coordinates, IPs or clock login; the
  tests check this. Your details go in `local.config.json` and the
  `*_workflow.local.json` files, all gitignored.
- **Secret scan.** `brew install pre-commit && pre-commit install` once, and
  gitleaks checks every commit. `.gitleaks.toml` adds a rule for data.gov.sg's
  `v2:…` key format, which the default ruleset doesn't recognise. To scan the
  full history: `gitleaks git --config .gitleaks.toml`. CI runs the same
  full-history scan on every push and pull request.

## Tests

```bash
npm test     # Node 20+, no dependencies
```

`npm test` first checks that the workflow JSONs match `src/` (`npm run
build -- --check`). The tests then load each workflow JSON and run its Code
nodes with n8n's globals mocked, so they test exactly what gets imported; the
HTTP Request nodes are simulated, including their continue-on-error items. They cover nearest
station / area / region selection, picking the newest reading set, empty and
malformed responses, fresh / stale / expired cache entries, day/night icons,
the sunrise/sunset and moon windows, app lifetimes, stock-firmware clears,
push retries, skipped unchanged pushes and offline alerts, Config validation,
and the error card text. They also check that the published JSONs hold only
placeholders, that only the four data.gov.sg HTTP nodes use the credential
(and only for data.gov.sg URLs), and that the Code nodes shared by the
variants are identical. Your `.local.json` copies are tested too when
present (they never are in CI).
