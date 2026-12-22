// Reads half-year reports and voting rights notices from the FCA's archive: one request at a time per host, a second
// apart, at most 3 attempts, and an honest User-Agent. Redirects are followed by hand so every hop is checked.
const USER_AGENT = 'RNS-Update/1.0 (watchlist filings reader)';
const LIMITS = { gapMs: 1000, backoffMs: 2000, attempts: 3 }; // object so tests can shorten the waits
const MAX_REDIRECTS = 3;

const queues = new Map(); // host -> the promise that settles when its next request may start
function inTurn(host, fn) {
  const run = (queues.get(host) || Promise.resolve()).then(fn);
  const pause = () => new Promise((resolve) => setTimeout(resolve, LIMITS.gapMs));
  queues.set(host, run.then(pause, pause));
  return run;
}

async function readBody(res, maxBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of res.body || []) {
    total += chunk.length;
    if (total > maxBytes) throw new Error(`The response is too large to read (over ${maxBytes / 1024 / 1024} MB).`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function once(url, { timeoutMs, maxBytes }) {
  let res;
  try {
    res = await fetch(url, { redirect: 'manual', headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    throw new Error(`Couldn't reach ${new URL(url).hostname}: ${err.message || err}`);
  }
  if (res.status >= 300 && res.status < 400) return { status: res.status, location: res.headers.get('location'), body: null };
  if (!res.ok) {
    await res.body?.cancel();
    return { status: res.status, retryAfter: Number(res.headers.get('retry-after')) || 0, body: null };
  }
  return { status: res.status, body: await readBody(res, maxBytes) };
}

// The body as a Buffer. `allowed(url)` is asked about the first url and again about every redirect target.
async function politeFetch(url, { allowed, timeoutMs = 30000, maxBytes = 20 * 1024 * 1024 }) {
  let target = String(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!allowed(target)) throw new Error(hop ? 'This link redirects to somewhere that is not an approved document link; it was not followed.' : 'This site is not on the approved list.');
    const host = new URL(target).hostname;
    let r;
    for (let attempt = 1; ; attempt++) {
      r = await inTurn(host, () => once(target, { timeoutMs, maxBytes }));
      if (!(r.status === 429 || r.status >= 500) || attempt >= LIMITS.attempts) break;
      await new Promise((resolve) => setTimeout(resolve, Math.max(LIMITS.backoffMs * 2 ** (attempt - 1), Math.min(r.retryAfter, 60) * 1000)));
    }
    if (r.body) return r.body;
    if (!r.location) throw new Error(`${host} returned ${r.status}.`);
    target = new URL(r.location, target).href;
  }
  throw new Error('This link redirects too many times.');
}

// "2026-07-15T09:19:28" as written on a site in `timeZone` -> the same with its UTC offset. Midnight exactly means
// the site only knows the date, so only the date is kept.
function withOffset(local, timeZone) {
  const [day, time] = local.split('T');
  if (!time || time.startsWith('00:00:00')) return day;
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, timeZoneName: 'longOffset' }).formatToParts(new Date(`${local}Z`));
  return `${local}${parts.find((p) => p.type === 'timeZoneName').value.slice(3) || 'Z'}`;
}

module.exports = { politeFetch, withOffset, LIMITS };
