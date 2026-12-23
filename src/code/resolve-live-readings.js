// Combines the first tries and the retries of the temperature and humidity
// requests into one item: { temperature, humidity, errors }. A reading that
// failed both times is null, and Build Payloads shows "--" for it. `errors`
// is what Check Clock Health reports once the cards have been pushed.
// @include live-common.js

const retried = $('Plan Live Retries').all().map((i) => i.json).filter((p) => p && p.retry);
const retries = $input.all().map((i) => i.json);

const out = { temperature: null, humidity: null, errors: [] };
for (const live of LIVE) {
  let r = readLive(live, $(live.node).first().json);
  const i = retried.findIndex((p) => p.source === live.source);
  if (i >= 0) r = readLive(live, retries[i]);
  if (r.data) {
    out[live.source] = r.data;
  } else {
    // 401/403, or a missing, deleted or unreadable credential.
    const key = r.status === 401 || r.status === 403 || /credential/i.test(r.error);
    out.errors.push({ short: key ? 'WEATHER API KEY ERR' : 'WEATHER API DOWN', detail: `${live.source}: ${r.error}` });
  }
}
return [{ json: out }];
