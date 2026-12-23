// Fails fast, with one clear message, if the Config node still holds a
// placeholder or a malformed value - instead of a confusing error several
// nodes later (e.g. "http:///api/v1/..."). Passes the Config item through
// unchanged.
const cfg = $input.first().json;
const problems = [];

const str = (v) => String(v == null ? '' : v).trim();
const isUnset = (v) => str(v) === '' || /^YOUR_/i.test(str(v));

// IPv4 or hostname, optional :port.
function isValidHost(v) {
  const m = str(v).match(/^([^:\s]+)(?::(\d{1,5}))?$/);
  if (!m) return false;
  const host = m[1];
  if (m[2] && Number(m[2]) > 65535) return false;
  if (/^[\d.]+$/.test(host)) {
    return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) && host.split('.').every(o => Number(o) <= 255);
  }
  return /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/.test(host);
}

function checkCoord(name, min, max) {
  const n = Number(str(cfg[name]));
  if (isUnset(cfg[name]) || !Number.isFinite(n) || n < min || n > max) {
    problems.push(`${name} must be a number between ${min} and ${max} (got "${str(cfg[name])}")`);
  }
}
checkCoord('HOME_LAT', -90, 90);
checkCoord('HOME_LON', -180, 180);

if (isUnset(cfg.CLOCK_IP) || !isValidHost(cfg.CLOCK_IP)) {
  problems.push(`CLOCK_IP must be an IPv4 address or hostname (got "${str(cfg.CLOCK_IP)}")`);
}
// CLOCK2_IP is optional: blank (or the YOUR_CLOCK2_IP placeholder) skips the
// TC002 branch. Anything else must be a valid host.
if (!isUnset(cfg.CLOCK2_IP) && !isValidHost(cfg.CLOCK2_IP)) {
  problems.push(`CLOCK2_IP must be blank or an IPv4 address / hostname (got "${str(cfg.CLOCK2_IP)}")`);
}
// The clocks' web logins are optional, but need both halves. Never put the
// values in the message: it ends up in the saved execution.
for (const clock of ['CLOCK', 'CLOCK2']) {
  const user = str(cfg[`${clock}_USER`]);
  const pass = String(cfg[`${clock}_PASS`] ?? '');
  if (!user !== !pass) problems.push(`${clock}_USER and ${clock}_PASS must both be set, or both be blank`);
  if (user.includes(':')) problems.push(`${clock}_USER must not contain a colon`);
}
// The data.gov.sg key lives in an n8n credential, not in Config: anything
// in Config is saved with the workflow and every failed execution. A key
// left here from an older version of the workflow is refused.
if (!isUnset(cfg.DATA_GOV_SG_API_KEY)) {
  problems.push('DATA_GOV_SG_API_KEY must not be in Config: put the key in the "data.gov.sg API key" credential (Header Auth, name x-api-key) and delete this field');
}

if (problems.length) {
  throw new Error(`Config (edit per location): ${problems.join('; ')}`);
}

return [{ json: cfg, pairedItem: { item: 0 } }];
