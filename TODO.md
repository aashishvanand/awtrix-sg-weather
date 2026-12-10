# TODO

Triaged from an external review (Nov 2026), with additional code, firmware,
security and UI findings from Dec 2026. Applies to all workflow variants
(`n8n_weather_workflow.json`, `.ulanzi-firmware.json`, and your `.local.json`).

## Open

- [ ] **Alerts discard the last push node's static data.** A Code node that
      throws doesn't get its `$getWorkflowStaticData` changes saved, and the
      offline alert is thrown from the last push node. So while any clock is
      alerting, `Push to Clock 2 (TC002)`'s `pushHealth.TC002` and
      `pushCache.TC002` never persist (seen live: TC002 `lastOkAt` stuck at
      7 Dec while the TC001 was offline), and a TC002 failure during a TC001
      alert would never be reported. Fix: push nodes never throw; move the
      alert check into a final "Check Clock Health" node that always runs
      (have `Build Payload TC002` emit a skip item when `CLOCK2_IP` is blank,
      so the branch reaches it).
- [ ] **Not yet seen on the live n8n:** importing the workflow from file
      picking up the `data.gov.sg API key` credential by name (the deploy
      used its ID), and a failed forecast/PM2.5 request arriving as an
      `{ error }` item (simulated in the tests). The rest of the new
      credential and fetch chain was checked on 9 Dec.
- [ ] **Check on the TC002:** 15 s per app is long enough for the longest
      scrolling line (`WANING GIBBOUS` over `99%`); raise `TC002_DURATION_MS`
      if not.
- [ ] **Record the TC001's AWTRIX NG version** in the README's firmware table
      (`GET http://<CLOCK_IP>/api/v1/device`). The TC002's 1.3.0 is recorded;
      the TC001 didn't respond when checked.

