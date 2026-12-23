// Shared by Plan Live Retries and Resolve Live Readings: the two readings
// fetched on every run, and how to tell a usable response from a failed one.
const LIVE = [
  { source: 'temperature', node: 'Fetch Air Temperature (data.gov.sg)', endpoint: 'air-temperature', type: 'DBT' },
  { source: 'humidity', node: 'Fetch Relative Humidity (data.gov.sg)', endpoint: 'relative-humidity', type: 'RH' },
];

// -> { data } or { error, status }. A failed request arrives as an
// { error } item (the fetch nodes continue on error); the error is an object
// or a plain string. If a node fails before sending anything (no credential
// selected), n8n can pass its input through instead, which for the humidity
// node is the temperature response: hence the readingType check.
function readLive(live, resp) {
  if (resp && resp.error && !resp.data) {
    const e = resp.error;
    const msg = String(e.message || e.description || (typeof e === 'string' ? e : 'request failed')).slice(0, 160);
    // From the text only where it is clearly a status ("401 - ...", "status
    // code 503"): "connect ECONNREFUSED 203.0.113.1:443" has none.
    const inText = msg.match(/^([45]\d\d)\b(?!\.)|\b(?:HTTP|status(?: code)?)[ :]*([45]\d\d)\b/i) || [];
    const status = Number(e.httpCode || e.status || e.statusCode || inText[1] || inText[2]) || null;
    return { error: status && !msg.includes(String(status)) ? `HTTP ${status}: ${msg}` : msg, status };
  }
  const data = resp && resp.data;
  const wrongType = data && typeof data.readingType === 'string' && !data.readingType.startsWith(live.type);
  if (wrongType || (resp && !('data' in resp) && !('code' in resp))) {
    return { error: 'request not sent, check the data.gov.sg API key credential on the node', status: null };
  }
  if (!data || typeof data !== 'object') return { error: 'unexpected response', status: null };
  return { data };
}
