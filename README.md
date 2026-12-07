# Ulanzi SG Weather — Live Weather for AWTRIX (Singapore)

An n8n workflow that replaces the native `Temperature` and `Humidity` apps on a
Ulanzi Pixel Clock (TC001 with **AWTRIX NG** firmware) with live outdoor data
for a Singapore location. It can also drive a second clock, a Ulanzi
**TC002**, running either AWTRIX NG or the stock Ulanzi firmware (see
[Second clock (TC002)](#second-clock-tc002)). The clock's onboard sensor sits indoors next to a power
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
  → PUT to AWTRIX NG's pushed-app API, once per app, then the optional TC002
  → alert through the error workflow if a clock stays unreachable
```

### Nearest-match

None of the data.gov.sg endpoints accept a lat/lon filter — each returns its
full dataset on every call. Temperature and humidity are reported from a network
of roughly 16 physical stations, the 2-hour forecast per named area (Ang Mo Kio,
Bedok, …), and PM2.5 per one of five regions (north / south / east / west /
central). Each dataset is reduced to whichever station, area, or region is
physically closest (haversine distance) to `HOME_LAT` / `HOME_LON`: the
forecast and PM2.5 in `Fetch Forecast/PM2.5`, so only the resolved values are
cached, and the temperature and humidity stations in `Build Payloads`.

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
   API has no authentication and the pushes are plain HTTP, so anyone who can
   reach the clock can push arbitrary content to it or change its settings.

The web UI at `http://<CLOCK_IP>` is where icons, apps, and settings live.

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
(`GET /api/rstt/oneday?date=…&coords=HOME_LAT,HOME_LON&tz=8`, no key required),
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
safe to publish. `n8n_weather_workflow.local.json` (gitignored through the
`*_workflow.local.json` pattern) is your working copy with real coordinates, IP,
and API key — deploy from that one so secrets are never committed. The
workflow never reads `.env`: that file only holds keys for your own scripts
(for example the n8n API key used to deploy). The workflow's values live in its
Config node.

Import through n8n's **Import from File**, then fill in the **Config** node:

| Field | Description |
|---|---|
| `HOME_LAT` / `HOME_LON` | Coordinates used for the nearest station / area / region match |
| `CLOCK_IP` | The AWTRIX NG clock's static IP |
| `DATA_GOV_SG_API_KEY` | From [data.gov.sg](https://guide.data.gov.sg/developer-guide/api-keys). The endpoints work without a key, but one raises the rate limit and is more reliable |
| `CLOCK2_IP` | Optional. Static IP of a second clock, a Ulanzi TC002 — see [Second clock (TC002)](#second-clock-tc002) below. Leave blank (or as the `YOUR_CLOCK2_IP` placeholder) to skip it |

The **Validate Config** node right after Config stops the run with a single
clear message if a coordinate is not a number, a clock IP is not an IPv4
address or hostname (an optional `:port` is allowed), or the API key is still
blank or a placeholder.

### Execution flow

```
Every 5 min → Config → Validate Config
  → Fetch Air Temperature (data.gov.sg)      [every run]
  → Fetch Relative Humidity (data.gov.sg)    [every run]
  → Fetch Forecast/PM2.5 (cached 30 min)     [forecast + PM2.5 + USNO sun/moon]
  → Build Payloads                           [nearest-match, icon and app selection]
  → Push to Clock                            [PUT /api/v1/apps/pushed/<app>, once per app]
  → Build Payload TC002 → Push to Clock 2    [optional second clock, see below]
```

The TC002 steps run after the TC001 push rather than in parallel with it, so
the last push node can check how both clocks did (see
[Failure handling](#failure-handling)).

**Why the forecast, PM2.5, and sun/moon data are cached for 30 minutes.**
Temperature and humidity change minute to minute and are fetched on every run.
The 2-hour forecast, PM2.5, and USNO data change far more slowly — the moon
phase and sunrise/sunset need only day-level precision — so polling them every
5 minutes returns no fresher data. `Fetch Forecast/PM2.5` caches each of the
three parts in workflow static data (`$getWorkflowStaticData('global')`) and
re-fetches a part only once it is older than 30 minutes (USNO also refreshes
when the SG date changes), reducing those API calls by roughly 6×. Only the
resolved values are cached — the nearest area's forecast, the nearest region's
PM2.5, and the handful of USNO fields used — about 400 bytes instead of the full
datasets.

### Failure handling

- **Stale cache instead of a failed run.** The three cached sources are fetched
  independently. If one fails (USNO is the slowest and flakiest), its previous
  value keeps being used for up to 2 hours. After that it becomes `null`: the
  `weather_forecast` or `aqi` app is skipped for that run (the clock keeps
  showing its last state until the app's 15-minute lifetime runs out, then
  removes it), and missing USNO data falls back to the fixed
  sunrise/sunset times and the local moon-phase calculation.
- **Empty readings.** If data.gov.sg returns an empty temperature or humidity
  reading set, that value shows as `--` instead of crashing the run.
- **Defensive parsing.** When a response holds several reading sets or items,
  the one with the latest timestamp is used rather than assuming the first is
  newest. Stations reporting a non-numeric value are skipped in favour of the
  next-closest one, and a malformed USNO rise/set time falls back to the fixed
  times instead of producing `NaN`.
- **Fail loudly only when nothing is left.** If none of `current_weather`,
  `weather_forecast`, or `aqi` can be built, `Build Payloads` throws, listing
  the fetch errors (an expired API key ends up here).
- **Timeouts and retries.** The data.gov.sg fetches time out after 10 s and
  retry once; the cached-source calls time out after 10 s; each clock push
  times out after 5 s and retries once after 1 s.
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
  still works. One fully successful run resets the count. The check runs in
  the last push node of each run, so the alert never stops the other clock
  from being updated.
- **Data problems and clock problems are told apart.** Missing upstream data
  fails the run in `Build Payloads` with `WEATHER STALE`; an unreachable
  clock fails it in a push node with `… OFFLINE`.
- **Executions.** The workflow is set not to save successful or manual
  executions. Failed executions are still saved for debugging, and they
  contain the API key; see [Where the API key ends up](#where-the-api-key-ends-up).

### Where the API key ends up

The data.gov.sg key is a value in the Config node, so it is stored in:

- **The workflow itself**, in n8n's database and in any export of it.
- **Every saved failed execution.** n8n saves the data of each node that ran,
  including Config. A clock that stays offline fails a run every 5 minutes,
  so these add up.
- **n8n backups** of the database or of exported workflows.

To keep that exposure small:

- **Prune old executions sooner.** n8n 1.x prunes by default after 14 days
  or 10,000 executions. Shorten that with the environment variables
  `EXECUTIONS_DATA_MAX_AGE=168` (hours; 7 days) and
  `EXECUTIONS_DATA_PRUNE_MAX_COUNT=1000`, and make sure
  `EXECUTIONS_DATA_PRUNE` hasn't been set to `false`.
- **Or stop saving failed runs.** Setting the workflow's **Settings → Save
  failed production executions** to *Do not save* removes this copy
  altogether. The error workflow still gets the error message and still
  shows it on the clock; you only lose the per-node data for debugging.
- **Restrict access to n8n.** Anyone who can open the editor, the executions
  list or the n8n API can read the key. Keep n8n off the public internet,
  use separate accounts, and give the API key to scripts that need it only.
- **Treat backups as secret**, and rotate the data.gov.sg key if one leaks.

Moving the key into an n8n credential would keep it out of exports and
executions, but the forecast and PM2.5 calls run inside a Code node, which
can't use credentials (see `TODO.md`).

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
| `WEATHER STALE` | No temperature, humidity, forecast or PM2.5 data could be used |
| `WEATHER API KEY ERR` | A data.gov.sg fetch was rejected with 401 / 403 |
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
| `current_weather` | every run | Temperature and humidity; icon from the current 2-hour forecast condition |
| `weather_forecast` | every run | The forecast's valid window (e.g. `FORECAST 5-7PM`), same icon. data.gov.sg's 2-hour forecast is effectively "conditions for the next ~2 hours" — there is no finer-grained data |
| `aqi` | every run | Nearest-region PM2.5 with a severity-band icon. UV was dropped because data.gov.sg's UV index reads `0` outside daylight hours |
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
expires. `sunrise_sunset` and `moon_phase` are sent with `lifetimeMs: 360000`,
so once the workflow stops pushing them the clock removes them within about six
minutes — just over one 5-minute cycle, which absorbs a single missed run
without the app flickering in and out. The always-on apps (`current_weather`,
`weather_forecast`, `aqi`) carry `lifetimeMs: 900000` (15 minutes, three
cycles) and are refreshed on every run, so they only disappear when their data
source has been unavailable past the stale-cache window or the workflow itself
stops running — instead of showing old values indefinitely.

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
nothing and the TC002 branch ends there) also pushes every app to a second
clock, a Ulanzi TC002 (52×16 panel), right after the TC001. There are two
versions of the workflow, one per TC002 firmware. Import the one that matches
yours; the TC001 side is identical in both.

| TC002 firmware | Import | TC002 push |
|---|---|---|
| **AWTRIX NG** 1.2.2+ (recommended) | `n8n_weather_workflow.json` | `PUT /api/v1/apps/pushed/<app>` with a 52×16 `layout` |
| Stock **Ulanzi** firmware | `n8n_weather_workflow.ulanzi-firmware.json` | `POST /api/custom?name=<app>` |

```
Build Payloads → Push to Clock → Build Payload TC002 → Push to Clock 2 (TC002)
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
- **Timing.** Every TC002 app gets `durationMs: 30000`. `lifetimeMs` is
  copied from the upstream payload, so every app expires on its own once it
  stops being pushed, same as on the TC001.

#### TC002 on the stock Ulanzi firmware

The stock firmware has a different, smaller API, so this builder works around
several gaps. It is no longer tested against a live clock (the author's TC002
now runs AWTRIX NG), but it worked as shipped.

- **Endpoint.** No `PUT /api/v1/apps/pushed/<name>` equivalent — only
  `POST /api/custom?name=<app>` with `{"duration", "text":[...], "image":[...]}`.
- **Text.** ASCII only, no scrolling and no automatic uppercasing, so
  `Build Payload TC002` uppercases and strips non-ASCII itself (the `°` in the
  temperature becomes a small drawn ring), labels the two lines (`TMP 29` /
  `HUM 75%`) and splits longer texts over two `fontHeight: 5` lines.
- **Icons.** No icon-by-ID gallery. The same 16×16 GIFs travel inline in
  `image[]` on every push.
- **Expiry.** No `lifetimeMs`. Whenever `Build Payloads` omits an app —
  `sunrise_sunset` / `moon_phase` outside their windows, or a core app whose
  data source has gone stale — the builder emits an empty `{}` payload for it,
  and the push node POSTs it to clear the slot. If n8n itself stops running,
  nothing clears the cards, so they keep showing their last values.

### Deploying and updating

The workflow runs on its own 5-minute schedule trigger. After importing, set it
to **Active** in n8n.

n8n's schedule trigger executes from a snapshot taken when the workflow was
activated. Editing `Build Payloads` afterwards — in the UI or through the REST
API — does **not** affect the next run until the workflow is toggled off and on
again (the Active switch, or `POST /api/v1/workflows/<id>/deactivate` followed
by `POST /api/v1/workflows/<id>/activate`).

## Repository layout

```
.
├── README.md
├── n8n_weather_workflow.json                  # importable workflow (TC002 on AWTRIX NG), secrets scrubbed
├── n8n_weather_workflow.ulanzi-firmware.json  # same, for a TC002 on the stock Ulanzi firmware
├── n8n_weather_workflow.local.json            # working copy with real secrets (gitignored)
├── n8n_weather_error_workflow.json            # optional error workflow (shows failures on the clock)
├── n8n_weather_error_workflow.local.json      # working copy with the real clock IP (gitignored)
├── tests/                                     # fixture tests for the workflows' Code nodes (npm test)
├── package.json                               # test script only, no dependencies
├── .github/workflows/ci.yml                   # CI: tests + gitleaks on every push / PR
├── .pre-commit-config.yaml / .gitleaks.toml   # gitleaks secret scan on commit
└── TODO.md
```

## Before publishing this repository

- **`.env`** holds the data.gov.sg and n8n API keys for your own scripts (the
  workflow doesn't read it). It is gitignored; keep it that way.
- **`n8n_weather_workflow.json`** and
  **`n8n_weather_workflow.ulanzi-firmware.json`** — confirm the `Config`
  node's `DATA_GOV_SG_API_KEY` is a placeholder. Deploy from
  `n8n_weather_workflow.local.json` (gitignored) instead.
- **Secret scan.** `brew install pre-commit && pre-commit install` once, and
  gitleaks checks every commit. `.gitleaks.toml` adds a rule for data.gov.sg's
  `v2:…` key format, which the default ruleset doesn't recognise. To scan the
  full history: `gitleaks git --config .gitleaks.toml`. CI runs the same
  full-history scan on every push and pull request.

## Tests

```bash
npm test     # Node 20+, no dependencies
```

The tests load each workflow JSON and run its Code nodes with n8n's globals
mocked, so they test exactly what gets imported. They cover nearest
station / area / region selection, picking the newest reading set, empty and
malformed responses, fresh / stale / expired cache entries, day/night icons,
the sunrise/sunset and moon windows, app lifetimes, stock-firmware clears,
push retries and offline alerts, and the error card text. They also check that
the published JSONs hold only placeholders and that the Code nodes shared by
the variants are identical. Your `.local.json` copies are tested too when
present (they never are in CI).
