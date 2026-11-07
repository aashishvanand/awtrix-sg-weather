# TODO

Triaged from an external review (Nov 2026). Applies to all workflow variants
(`n8n_weather_workflow.json`, `.ulanzi-firmware.json`, and your `.local.json`).

## Open

- [ ] **Move the data.gov.sg API key out of the Config node** (deferred).
      Today it's a Set-node value, so it's in the workflow JSON and the n8n DB.
      Execution logs no longer matter: successful runs aren't saved any more.
      Use an n8n Header Auth credential (`x-api-key`) instead. Caveat:
      forecast and PM2.5 are fetched with `this.helpers.httpRequest` inside a
      Code node, and Code nodes can't use credentials. Those calls would have
      to move into HTTP Request nodes (four keyed calls in total), and the
      per-source stale-cache logic would have to follow them.
- [ ] **Skip pushes that haven't changed** (deferred). Each run sends ~3 apps ×
      2 clocks of mostly identical PUTs. The TC002 ones also carry inline
      base64 GIFs. Possible fix: hash each payload, keep the hash in
      `$getWorkflowStaticData`, skip unchanged payloads, and force a full
      re-push every ~30 min so a rebooted clock recovers.
  - Cost: added complexity, and a rebooted clock goes blank for up to 30 min.
  - Benefit: only LAN traffic.
  - `sunrise_sunset` and `moon_phase` must keep pushing every run because of
    their `lifetimeMs`.
- [ ] **One-time manual setup** for the items done below:
  - [x] import + publish the error workflow and select it under the weather
    workflow's **Settings → Error workflow** (deployed Nov 2026);
  - [ ] run `pre-commit install` to enable the gitleaks hook.

## Done (Nov 2026)

- [x] Blank or placeholder `CLOCK2_IP` now skips the TC002 branch
      (`Build Payload TC002` returns no items).
- [x] Moderate Rain → `49300`, matching the README.
- [x] Forecast / PM2.5 / USNO are fetched independently
      (`Promise.allSettled`), each serving a stale value for up to 2 h, so
      the USNO fallbacks in `Build Payloads` are reachable now.
- [x] Empty data.gov.sg reading sets show `--` instead of throwing. The run
      fails only when none of the three core apps can be built.
- [x] Cache keeps only the resolved values (~400 B, down from ~8 KB of
      datasets).
- [x] Timeouts on all HTTP calls, one retry on the data.gov.sg fetch nodes,
      and continue-on-error on both push nodes.
- [x] Workflow settings: successful and manual executions are no longer
      saved; failed ones still are.
- [x] **Validate Config** node checks coordinates, clock hosts and the API
      key. The USNO URL is built from validated numbers.
- [x] README: never port-forward the clock (no auth, plain HTTP).
- [x] Error workflow (`n8n_weather_error_workflow.json`) that shows failures
      on the TC001 as a `weather_error` app.
- [x] gitleaks pre-commit hook plus a rule for data.gov.sg `v2:` keys.

## Rejected

- **S3, "SSRF via `CLOCK_IP`".** Anyone who can edit the workflow can
  already run arbitrary JS in the Code nodes, so validating the IP is not a
  security boundary. The API key only ever goes to fixed data.gov.sg URLs.
  (Validate Config now checks the IPs anyway, to catch typos.)
- **P2, run the temperature and humidity fetches in parallel.** n8n (v1
  execution order) runs branches one after another, and rejoining them
  would need a Merge node. Not worth it for ~40 ms on a 5-minute cron.
- **P6, micro-optimising `nearestReading`.** Noise at ~16 stations.
