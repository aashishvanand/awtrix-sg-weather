// The last node of the run: fails it, with a short "<CLOCK> OFFLINE | ..." /
// "<CLOCK> PUSH ERR | ..." message for the error workflow, once any clock has
// failed ALERT_AFTER_RUNS runs in a row (15 min).
//
// The alert lives here rather than in the push nodes because a Code node that
// throws doesn't get its $getWorkflowStaticData changes saved. While one
// clock was alerting, the throwing push node's pushHealth/pushCache (and, for
// the TC002 node, whatever it had just recorded) were discarded with it, so
// the other clock's failures were never reported. The push nodes only record
// their outcome now; this node reads it back and throws.
//
// It always runs: the TC002 branch reaches it even with CLOCK2_IP blank,
// because Build Payload TC002 emits a skip item instead of nothing, and the
// push nodes never throw on their own. So the alert never stops either clock
// from being updated.
const ALERT_AFTER_RUNS = 3;

const staticData = $getWorkflowStaticData('global');
const health = staticData.pushHealth || {};

const alerts = Object.entries(health)
  .filter(([, h]) => h && h.streak >= ALERT_AFTER_RUNS)
  .map(([name, h]) => `${name} ${h.kind} | ${h.detail}, ${h.streak} runs in a row`);

// A temperature or humidity request that failed on both tries is reported
// here too, after the cards that could still be built have been pushed.
// Key errors come first: they need someone to act.
// With no weather data at all, Build Payloads' alert already includes them.
const noData = $('Build Payloads').first().json.alert;
if (noData) alerts.push(noData);
const liveErrors = noData ? [] : $('Resolve Live Readings').first().json.errors || [];
for (const short of ['WEATHER API KEY ERR', 'WEATHER API DOWN']) {
  const details = liveErrors.filter((e) => e.short === short).map((e) => e.detail);
  if (details.length) alerts.push(`${short} | ${details.join('; ')}`);
}

// Data that was too old to show, with the source and its age: the run is
// otherwise a success, and successful runs aren't saved.
const stale = noData ? [] : $('Build Payloads').first().json.stale || [];
if (stale.length) alerts.push(`WEATHER STALE | ${stale.join('; ')}`);

if (alerts.length) throw new Error(alerts.join(' || '));

// Pass the last push node's items through unchanged, so the node can be
// followed by more nodes (and the execution still shows the push results).
return $input.all();
