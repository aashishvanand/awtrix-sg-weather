# TODO

Triaged from an external review (Nov 2026), with additional code, firmware,
security and UI findings from Dec 2026. Applies to all workflow variants
(`n8n_weather_workflow.json`, `.ulanzi-firmware.json`, and your `.local.json`).

## Open

- [ ] **Move the data.gov.sg API key out of the Config node** (deferred).
      Today it's a Set-node value, so it's in the workflow JSON and the n8n DB.
      Successful and manual executions aren't saved, but failed ones still are
      (see the README's "Where the API key ends up"). Use an n8n Header Auth
      credential (`x-api-key`) instead. Caveat: forecast and PM2.5 are
      fetched with `this.helpers.httpRequest` inside a Code node, and Code
      nodes can't use credentials. Those calls would have to move into HTTP Request nodes
      (four keyed calls in total), and the per-source stale-cache logic would
      have to follow them.
- [ ] **Generate the workflow variants from one shared source.** The AWTRIX
      and stock-TC002 JSONs duplicate most Code-node JavaScript and the large
      base64 icon tables, making fixes easy to miss in one variant. (A test
      now fails if the shared Code nodes drift apart, which covers most of
      the risk.) Keep shared logic and device-specific adapters under `src/`,
      then generate both importable JSONs with a small build script. Verify that published files
      still contain only placeholders.
- [ ] **Set a support policy for the stock TC002 variant.** Prefer AWTRIX NG on
      both clocks for consistent payloads and app expiry. If the stock variant
      remains, test it on real hardware before claiming support (the README
      already notes it is no longer live-tested), or mark it legacy. Document
      that stock firmware cannot expire cards when n8n stops.
- [ ] **Document the firmware and network deployment baseline.** Record a
      known-good AWTRIX NG version, back up clock configuration/icons before
      upgrades, and test one clock before updating both. Extend the existing
      no-port-forward warning with an IoT VLAN/SSID, inbound HTTP restricted to
      n8n where practical, and only the WAN access actually needed.
- [ ] **UI polish pass.**
  - [ ] Test 10–15 s per app on TC002 instead of 30 s; five apps currently
        make a 2½-minute rotation.
  - [ ] Distinguish `NOW` observations from `NEXT` forecast content; the
        current-weather icon is forecast-derived.
  - [ ] Keep the on-device `PM2.5` wording and avoid presenting the custom
        severity ramp as an official AQI/PSI conversion.
- [ ] **Skip pushes that haven't changed** (deferred). Each run sends ~3 apps ×
      2 clocks of mostly identical PUTs. The TC002 ones also carry inline
      base64 GIFs. Possible fix: hash each payload, keep the hash in
      `$getWorkflowStaticData`, skip unchanged payloads, and force a full
      re-push every ~30 min so a rebooted clock recovers.
  - Cost: added complexity, and a rebooted clock goes blank for up to 30 min.
  - Benefit: only LAN traffic.
  - `sunrise_sunset` and `moon_phase` must keep pushing every run because of
    their `lifetimeMs`.
  - Core apps now have a 15-min lifetime, so they must be refreshed before
    expiry; a 30-min forced re-push would be too slow.
- [ ] **Run `pre-commit install`** to enable the local gitleaks hook. CI
      already runs gitleaks, so this is only an early warning before a push.

## Rejected

- **S3, "SSRF via `CLOCK_IP`".** Anyone who can edit the workflow can
  already run arbitrary JS in the Code nodes, so validating the IP is not a
  security boundary. The API key only ever goes to fixed data.gov.sg URLs.
  (Validate Config now checks the IPs anyway, to catch typos.)
- **P2, run the temperature and humidity fetches in parallel.** n8n (v1
  execution order) runs branches one after another, and rejoining them
  would need a Merge node. Not worth it for ~40 ms on a 5-minute cron.
- **P6, micro-optimising `nearestReading`.** Noise at ~16 stations.
