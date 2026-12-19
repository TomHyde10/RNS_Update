// The app's only server: serves the static frontend, every /api/* route,
// and /mcp, and runs the background schedulers.
// Runs locally with `npm start` and in production on Northflank.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const crypto = require('crypto');
const zlib = require('zlib');

// Some platforms (e.g. Northflank on certain plans) only support mounting
// secret *files* into the container, not secret environment variables. For
// each of these optional config values, if a real env var isn't already
// set, fall back to reading one from a file named after it under
// SECRET_FILE_DIR (default /etc/secrets) - the file's whole trimmed content
// becomes the value. Mount your secret file at e.g. /etc/secrets/RESEND_API_KEY
// (exact name, no extension) in the platform's UI and this picks it up with
// no environment variable needed at all. A real env var, if set, always wins.
// Runs before the lib/ requires below, since lib/cacheStore.js reads
// DATABASE_URL at load time.
const SECRET_FILE_DIR = process.env.SECRET_FILE_DIR || '/etc/secrets';
for (const key of ['RESEND_API_KEY', 'NOTIFY_EMAIL_FROM', 'NOTIFY_EMAIL_TO', 'DATABASE_URL', 'DATABASE_SSL_CA', 'APP_USERNAME', 'APP_PASSWORD', 'VIEW_TOKEN_SECRET', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT', 'MCP_TOKEN']) {
  if (process.env[key]) continue;
  try {
    process.env[key] = fs.readFileSync(path.join(SECRET_FILE_DIR, key), 'utf8').trim();
  } catch {
    // No secret file for this key - leave it unset, same as not configuring it.
  }
}

const { fetchReports, LEI_RE } = require('./lib/fetchReports');
const { computeDueInfo, HALF_YEAR, ANNUAL } = require('./lib/dueDates');
const { buildRssFeed } = require('./lib/buildFeed');
const { buildIcsFeed } = require('./lib/buildIcs');
const { sendNotification } = require('./lib/sendNotification');
const watchlist = require('./config/watchlist');
const { checkBasicAuth, REALM, clientKey, retryAfterSeconds, recordFailure, recordSuccess } = require('./lib/basicAuth');
const { sealView, openView, resolveReportQuery } = require('./lib/viewToken');
const subscriptionStore = require('./lib/subscriptionStore');
const { digestSendAllowed, sendDigestForSubscription, sendTestDigest } = require('./lib/sendDigest');
const digestScheduler = require('./lib/digestScheduler');
const watchlistStore = require('./lib/watchlistStore');
const seenStore = require('./lib/seenStore');
const pushStore = require('./lib/pushStore');
const webPush = require('./lib/webPush');
const { sendPushForSubscription } = require('./lib/sendPush');
const mcpServer = require('./lib/mcpServer');

const PORT = process.env.PORT || 3000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// How far back /api/due-dates looks for Half-year/Annual filings - well
// beyond MAX_WINDOW_DAYS (see lib/fetchReports.js's `maxDays` override),
// since a company that files these only 1-2 times a year needs several
// years of history to say anything meaningful, and the filing calendar
// (app.js) wants real history for these two categories specifically, not
// just the most recent one. lib/fetchReports.js pages through NSM until it
// reaches this far back, so coverage is complete for this window.
const DUE_DATE_HISTORY_DAYS = 5 * 365;

// Validated the same way at both the POST and PUT routes below, so an
// unrecognised/malformed value from a request body can never reach
// subscriptionStore - falls back to sensible defaults rather than
// rejecting the request outright, matching how frequencyMinutes was
// coerced with `|| 0` before this schedule model existed.
const VALID_SCHEDULE_TYPES = new Set(['paused', 'daily', 'monthly', 'immediate']);
function normalizeScheduleType(value) {
  return VALID_SCHEDULE_TYPES.has(value) ? value : 'daily';
}
const SEND_TIME_UTC_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
function normalizeSendTimeUtc(value) {
  return SEND_TIME_UTC_RE.test(value) ? value : '08:00';
}

// Subscription-wide keyword filter (see lib/subscriptionStore.js /
// lib/sendDigest.js's filterDigestReports) - trimmed and capped well short
// of any real limit, same reasoning as the watchlist `group` field above.
function normalizeKeyword(value) {
  return typeof value === 'string' ? value.trim().slice(0, 200) : '';
}

const STATIC_FILES = {
  '/': { file: 'index.html', type: 'text/html' },
  '/index.html': { file: 'index.html', type: 'text/html' },
  '/style.css': { file: 'style.css', type: 'text/css' },
  '/app.js': { file: 'app.js', type: 'text/javascript' },
  // Must be served from the root (not e.g. /js/sw.js) for its default scope
  // to cover the whole site - see app.js's registerServiceWorker().
  '/sw.js': { file: 'sw.js', type: 'text/javascript' },
};

// Read, hashed and gzipped once at startup: the files only change with a
// deploy, which restarts the process. The ETag lets a browser revalidate
// with a 304 instead of downloading them again.
for (const entry of Object.values(STATIC_FILES)) {
  entry.data = fs.readFileSync(path.join(__dirname, entry.file));
  entry.gzip = zlib.gzipSync(entry.data);
  entry.etag = `"${crypto.createHash('sha1').update(entry.data).digest('hex').slice(0, 16)}"`;
}

// Sent on every response (S5 in the 2026-12-19 review). HSTS only takes
// effect over HTTPS, so it's harmless on local http.
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Strict-Transport-Security': 'max-age=31536000',
};

const MAX_BODY_BYTES = 1024 * 1024;
const GZIP_MIN_BYTES = 1024;

function acceptsGzip(req) {
  return /\bgzip\b/.test(req.headers['accept-encoding'] || '');
}

// For the responses that can be large (reports, feeds, MCP): gzipped when
// the client accepts it. /api/reports over 365 days is ~1.1 MB, ~120 KB gzipped.
function sendCompressible(req, res, status, contentType, body, extraHeaders = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const headers = { 'Content-Type': contentType, Vary: 'Accept-Encoding', ...extraHeaders };
  if (buf.length >= GZIP_MIN_BYTES && acceptsGzip(req)) {
    res.writeHead(status, { ...headers, 'Content-Encoding': 'gzip' });
    res.end(zlib.gzipSync(buf));
    return;
  }
  res.writeHead(status, headers);
  res.end(buf);
}

function sendJson(req, res, status, value) {
  sendCompressible(req, res, status, 'application/json', JSON.stringify(value));
}

function sendError(res, status, message) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: message }));
}

// Last line of defence: an error escaping any route becomes a 4xx/5xx for
// that one request instead of an unhandled rejection, which exits Node and
// takes the whole site down (S1).
function handleFailure(res, err) {
  if (err instanceof URIError) {
    sendError(res, 400, 'Malformed URL.');
    return;
  }
  console.error('Request failed:', err);
  sendError(res, 500, 'Internal error.');
}

// Public URL for links inside feeds: APP_URL when set, otherwise the scheme
// Northflank's proxy reports (the app itself only ever sees plain http).
function publicBaseUrl(req) {
  const configured = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  const proto = (req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https' ? 'https' : 'http';
  return `${proto}://${req.headers.host}`;
}

// Reads a POST's JSON body and passes it to onBody, or responds with an error
// itself. Any non-JSON Content-Type is rejected first: browsers resend cached
// Basic Auth credentials automatically, so a cross-site <form> post
// (text/plain, urlencoded, multipart - no CORS preflight) could otherwise act
// as a logged-in visitor. Requiring application/json forces a preflight,
// which never succeeds here (preflights carry no credentials, and no CORS
// headers are sent).
function readJsonBody(req, res, onBody) {
  if ((req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
    res.writeHead(415, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Content-Type must be application/json' }));
    return;
  }

  const chunks = [];
  let size = 0;
  let tooLarge = false;
  req.on('data', (chunk) => {
    if (tooLarge) return;
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      // Stop buffering; the rest of the upload is read and discarded.
      tooLarge = true;
      res.writeHead(413, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify({ error: 'Request body too large' }));
      return;
    }
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (tooLarge) return;
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid JSON body' }));
      return;
    }
    // onBody is usually async; its rejection would otherwise escape the
    // request handler's own catch and crash the process.
    Promise.resolve().then(() => onBody(body)).catch((err) => handleFailure(res, err));
  });
}

const server = http.createServer((req, res) => {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
  handleRequest(req, res).catch((err) => handleFailure(res, err));
});

async function handleRequest(req, res) {
  // MCP endpoint for Claude (lib/mcpServer.js, ADR-007). Checked before
  // Basic Auth because MCP clients can't send it. Callers must come from an
  // allowed IP (Anthropic's ranges by default) and send MCP_TOKEN in a header.
  const mcpPath = req.url.split('?')[0];
  if (mcpPath === '/mcp' || mcpPath === '/mcp/') {
    const ip = clientKey(req);
    if (!mcpServer.ipAllowed(ip)) {
      console.warn(`MCP request refused: ${ip} isn't in MCP_ALLOWED_IPS`);
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('Forbidden');
      return;
    }
    if (!mcpServer.tokenMatches(mcpServer.requestToken(req.headers))) {
      res.writeHead(401, { 'WWW-Authenticate': 'Bearer', 'Content-Type': 'text/plain' });
      res.end('Unauthorized');
      return;
    }
    if (req.method !== 'POST') {
      // Stateless server: no SSE stream (GET) and no sessions to end (DELETE).
      res.writeHead(405, { Allow: 'POST' });
      res.end();
      return;
    }
    readJsonBody(req, res, async (body) => {
      const response = await mcpServer.handleMessage(body);
      if (!response) {
        res.writeHead(202);
        res.end();
        return;
      }
      sendJson(req, res, 200, response);
    });
    return;
  }

  // Gated on every request, before any routing - protects the static
  // frontend and every /api/* route alike. No-op (always passes) when
  // APP_PASSWORD isn't set, so this doesn't affect a deployment that hasn't
  // opted in. See lib/basicAuth.js.
  const client = clientKey(req);
  const retryAfter = retryAfterSeconds(client);
  if (retryAfter > 0) {
    res.writeHead(429, { 'Retry-After': String(retryAfter), 'Content-Type': 'text/plain' });
    res.end('Too many failed logins. Try again later.');
    return;
  }
  if (!checkBasicAuth(req.headers['authorization'])) {
    if (req.headers['authorization']) recordFailure(client);
    res.writeHead(401, { 'WWW-Authenticate': `Basic realm="${REALM}"`, 'Content-Type': 'text/plain' });
    res.end('Authentication required.');
    return;
  }
  if (req.headers['authorization']) recordSuccess(client);

  const parsed = new URL(req.url, `http://${req.headers.host}`);

  if (parsed.pathname === '/api/reports') {
    const resolved = resolveReportQuery((key) => parsed.searchParams.get(key));
    const { status, body } = resolved.error
      ? { status: resolved.status, body: { error: resolved.error } }
      : await fetchReports(resolved.query);
    // The main list passes scanned=0: scannedItems (every filing in the
    // window, ~93% of the payload) is only needed by Diagnostics and the
    // per-company history, which ask for it.
    if (parsed.searchParams.get('scanned') === '0') delete body.scannedItems;
    sendJson(req, res, status, body);
    return;
  }

  // Estimated Half-year/Annual Financial Report due status for the given
  // companies - always a plain `leis` query param, never a view token
  // (see lib/viewToken.js), since this is only ever called by the app's
  // own UI for its own watchlist, not something meant to be a shareable
  // link. Deliberately fetches years further back than MAX_WINDOW_DAYS
  // (via fetchReports()'s maxDays override) regardless of whatever time
  // period the main report list is currently showing - a company that's
  // actually overdue is, by definition, unlikely to have filed within a
  // short recent window, so this needs to look back much further than
  // that to find its last filing at all. Also doubles as the filing
  // calendar's own source of historical Half-year/Annual filings (see
  // app.js's loadCalendarData()), which is why the full `reports` list is
  // returned alongside computeDueInfo()'s per-company summary, not just
  // the summary itself.
  if (parsed.pathname === '/api/due-dates') {
    const leis = parsed.searchParams.get('leis');
    const { status, body } = await fetchReports({
      leis,
      days: DUE_DATE_HISTORY_DAYS,
      maxDays: DUE_DATE_HISTORY_DAYS,
      categories: `${HALF_YEAR.category},${ANNUAL.category}`,
    });
    if (status !== 200) {
      sendJson(req, res, status, body);
      return;
    }
    sendJson(req, res, 200, { dueInfo: computeDueInfo(body.reports), reports: body.reports });
    return;
  }

  if (parsed.pathname === '/api/feed') {
    const resolved = resolveReportQuery((key) => parsed.searchParams.get(key));
    const { status, body } = resolved.error
      ? { status: resolved.status, body: { error: resolved.error } }
      : await fetchReports(resolved.query);

    if (status !== 200) {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
      return;
    }

    const siteUrl = `${publicBaseUrl(req)}/`;
    const feedUrl = `${publicBaseUrl(req)}${req.url}`;
    const xml = buildRssFeed({
      reports: body.reports,
      feedUrl,
      siteUrl,
      title: 'RNS Update',
      description: `Report disclosures for ${body.leis.length} compan${body.leis.length === 1 ? 'y' : 'ies'}, matching: ${body.categories.join(', ')}`,
    });
    sendCompressible(req, res, 200, 'application/rss+xml; charset=utf-8', xml);
    return;
  }

  // A subscribable calendar feed (.ics) - the same view (leis/days/
  // categories, `v` token or readable params) as /api/reports and
  // /api/feed above, superimposed with estimated Half-year/Annual due
  // dates the same way the in-app filing calendar overlay does (see
  // app.js's loadCalendarData()). Any calendar app polls this on its own
  // schedule, so filings and due estimates show up alongside everything
  // else in Google/Outlook/Apple Calendar instead of only in this overlay.
  if (parsed.pathname === '/api/calendar.ics') {
    const resolved = resolveReportQuery((key) => parsed.searchParams.get(key));
    if (resolved.error) {
      res.writeHead(resolved.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: resolved.error }));
      return;
    }

    const [recentResult, dueResult] = await Promise.all([
      fetchReports(resolved.query),
      fetchReports({
        leis: resolved.query.leis,
        days: DUE_DATE_HISTORY_DAYS,
        maxDays: DUE_DATE_HISTORY_DAYS,
        categories: `${HALF_YEAR.category},${ANNUAL.category}`,
      }),
    ]);

    if (recentResult.status !== 200) {
      res.writeHead(recentResult.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(recentResult.body));
      return;
    }

    // Both fetches' reports carry the same normalised `company` field
    // (see lib/fetchReports.js's normalise()) - combined here since a
    // company with no *recent* filing at all (so absent from
    // recentResult) may still have Half-year/Annual history to name it
    // from, and vice versa.
    const namesByLei = new Map();
    for (const r of [...recentResult.body.reports, ...(dueResult.status === 200 ? dueResult.body.reports : [])]) {
      if (r.lei && r.company && !namesByLei.has(r.lei)) namesByLei.set(r.lei, r.company);
    }
    const dueInfo = dueResult.status === 200 ? computeDueInfo(dueResult.body.reports) : {};

    const ics = buildIcsFeed({
      reports: recentResult.body.reports,
      dueInfo,
      namesByLei,
      calendarName: 'RNS Update',
    });
    sendCompressible(req, res, 200, 'text/calendar; charset=utf-8', ics, {
      'Content-Disposition': 'inline; filename="rns-update.ics"',
    });
    return;
  }

  if (parsed.pathname === '/api/watchlist') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ companies: watchlist }));
    return;
  }

  // The user's actual, editable watchlist (distinct from the hardcoded
  // defaults above) - shared across every visitor once DATABASE_URL is
  // set, so a rename/add/remove is permanent regardless of device or
  // browser. app.js falls back to localStorage itself when `enabled` is
  // false here, exactly like the notification subscriptions' own
  // enabled/disabled split.
  if (parsed.pathname === '/api/companies' && req.method === 'GET') {
    if (!watchlistStore.enabled) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ enabled: false, companies: [] }));
      return;
    }
    try {
      const companies = await watchlistStore.listCompanies();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ enabled: true, companies }));
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      console.error('Failed to load companies:', err);
      res.end(JSON.stringify({ error: 'Failed to load companies.' }));
    }
    return;
  }

  // Full-list replace, matching the client's own saveWatchlist(list)
  // exactly - the whole desired list is sent every time (add/rename/
  // toggle/remove/bulk-add/import all go through this one call), rather
  // than one endpoint per kind of edit.
  if (parsed.pathname === '/api/companies' && req.method === 'PUT') {
    readJsonBody(req, res, async (body) => {
      if (!watchlistStore.enabled) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'A shared watchlist needs a database on this deployment (DATABASE_URL is not set).' }));
        return;
      }
      const list = Array.isArray(body.companies) ? body.companies : [];
      const valid = list
        .filter((c) => c && typeof c.lei === 'string' && LEI_RE.test(c.lei.toUpperCase()))
        .map((c) => ({
          lei: c.lei.toUpperCase(),
          name: typeof c.name === 'string' ? c.name.trim() : '',
          enabled: c.enabled !== false,
          // Free-text sector/portfolio tag (see lib/watchlistStore.js) -
          // capped well short of any real column limit, just to stop an
          // absurdly long value from a malformed request.
          group: typeof c.group === 'string' ? c.group.trim().slice(0, 100) : '',
        }));
      try {
        const companies = await watchlistStore.replaceCompanies(valid);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ companies }));
      } catch (err) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        console.error('Failed to save companies:', err);
        res.end(JSON.stringify({ error: 'Failed to save companies.' }));
      }
    });
    return;
  }

  // Which report keys have already been shown to someone, shared across
  // every visitor once DATABASE_URL is set - the same "New" badge, but
  // reflecting what the team has seen rather than just this one browser.
  // app.js falls back to localStorage itself when `enabled` is false here.
  if (parsed.pathname === '/api/seen' && req.method === 'GET') {
    if (!seenStore.enabled) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ enabled: false, keys: [] }));
      return;
    }
    try {
      const keys = await seenStore.listSeenKeys();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ enabled: true, keys }));
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      console.error('Failed to load seen reports:', err);
      res.end(JSON.stringify({ error: 'Failed to load seen reports.' }));
    }
    return;
  }

  // Additive, not a full-list replace like /api/companies - the client
  // only ever sends the keys of whatever's currently on screen, not an
  // accumulated history (see markSeen() in lib/seenStore.js).
  if (parsed.pathname === '/api/seen' && req.method === 'POST') {
    readJsonBody(req, res, async (body) => {
      if (!seenStore.enabled) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Shared seen-report tracking needs a database on this deployment (DATABASE_URL is not set).' }));
        return;
      }
      const keys = Array.isArray(body.keys) ? body.keys.filter((k) => typeof k === 'string').slice(0, 5000) : [];
      try {
        await seenStore.markSeen(keys);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        console.error('Failed to save seen reports:', err);
        res.end(JSON.stringify({ error: 'Failed to save seen reports.' }));
      }
    });
    return;
  }

  // Whether Web Push is usable at all on this deployment (both a database
  // to store subscriptions in and a VAPID key pair configured - see
  // lib/pushStore.js/lib/webPush.js) and, if so, the public key the browser
  // needs to create a subscription (PushManager.subscribe's
  // applicationServerKey - see app.js's subscribeToPush()). The private key
  // never leaves the server.
  if (parsed.pathname === '/api/push/public-key' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ enabled: pushStore.enabled && webPush.configured, publicKey: webPush.publicKey }));
    return;
  }

  // Creates or updates this browser's push subscription - an upsert keyed
  // by the endpoint URL itself (see lib/pushStore.js), so re-subscribing
  // after the watchlist/search settings change (app.js's
  // syncPushSubscription()) just replaces its prefs rather than piling up
  // duplicate rows for the same browser.
  if (parsed.pathname === '/api/push/subscribe' && req.method === 'POST') {
    readJsonBody(req, res, async (body) => {
      if (!pushStore.enabled || !webPush.configured) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Push notifications need a database (DATABASE_URL) and VAPID keys (VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY) configured on this deployment.' }));
        return;
      }
      const sub = body.subscription;
      if (!sub || typeof sub.endpoint !== 'string' || !sub.keys || typeof sub.keys.p256dh !== 'string' || typeof sub.keys.auth !== 'string') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid push subscription.' }));
        return;
      }
      // The server later POSTs to this address, so it must be a real https
      // push service URL, never an internal or plain-http one (S6).
      let endpointUrl;
      try {
        endpointUrl = new URL(sub.endpoint);
      } catch {
        endpointUrl = null;
      }
      if (!endpointUrl || endpointUrl.protocol !== 'https:') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid push subscription.' }));
        return;
      }
      const leis = Array.isArray(body.leis) ? body.leis.map((l) => String(l).trim().toUpperCase()).filter((l) => LEI_RE.test(l)) : [];
      const categories = Array.isArray(body.categories) ? body.categories.map((c) => String(c).trim()).filter(Boolean).slice(0, 20) : [];
      const keyword = normalizeKeyword(body.keyword);
      try {
        const subscription = await pushStore.upsertPushSubscription({ endpoint: sub.endpoint, keys: sub.keys, leis, categories, keyword });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ subscription }));
        // Not awaited - see the same call after /api/subscriptions writes
        // below. A newly-enabled (or newly re-synced) push subscription
        // should tighten the scheduler's poll cadence right away, not wait
        // for the next tick to notice it exists.
        scheduleNextDigestCheck();
      } catch (err) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        console.error('Failed to save push subscription:', err);
        res.end(JSON.stringify({ error: 'Failed to save push subscription.' }));
      }
    });
    return;
  }

  // Turning push off in a browser (or the subscription having gone stale
  // client-side) removes its row entirely - unlike email subscriptions
  // there's no "paused" state to fall back to, since there's no address to
  // keep around for later; re-enabling just creates a fresh subscription.
  if (parsed.pathname === '/api/push/subscribe' && req.method === 'DELETE') {
    readJsonBody(req, res, async (body) => {
      if (!pushStore.enabled) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      const endpoint = typeof body.endpoint === 'string' ? body.endpoint : '';
      if (!endpoint) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Missing endpoint.' }));
        return;
      }
      try {
        await pushStore.deletePushSubscription(endpoint);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        scheduleNextDigestCheck();
      } catch (err) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        console.error('Failed to remove push subscription:', err);
        res.end(JSON.stringify({ error: 'Failed to remove push subscription.' }));
      }
    });
    return;
  }

  if (parsed.pathname === '/api/view' && req.method === 'GET') {
    const { view, status, error } = openView(parsed.searchParams.get('v'));
    res.writeHead(error ? status : 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(error ? { error } : view));
    return;
  }

  if (parsed.pathname === '/api/view' && req.method === 'POST') {
    readJsonBody(req, res, (body) => {
      const { token, status, error } = sealView(body);
      res.writeHead(error ? status : 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(error ? { error } : { token }));
    });
    return;
  }

  if (parsed.pathname === '/api/notify' && req.method === 'POST') {
    readJsonBody(req, res, async (body) => {
      const { status, ...result } = await sendNotification(body);
      res.writeHead(result.ok ? 200 : status || 502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    });
    return;
  }

  if (parsed.pathname === '/api/subscriptions' && req.method === 'GET') {
    if (!subscriptionStore.enabled) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ enabled: false, subscriptions: [] }));
      return;
    }
    try {
      const subscriptions = await subscriptionStore.listSubscriptions();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ enabled: true, subscriptions }));
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      console.error('Failed to load subscriptions:', err);
      res.end(JSON.stringify({ error: 'Failed to load subscriptions.' }));
    }
    return;
  }

  if (parsed.pathname === '/api/subscriptions' && req.method === 'POST') {
    readJsonBody(req, res, async (body) => {
      if (!subscriptionStore.enabled) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Automatic email digests need a database on this deployment (DATABASE_URL is not set).' }));
        return;
      }

      const email = typeof body.email === 'string' ? body.email.trim() : '';
      if (!EMAIL_RE.test(email)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: "That doesn't look like a valid email address." }));
        return;
      }
      if (!digestSendAllowed(email)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Without APP_PASSWORD, this deployment only sends to its NOTIFY_EMAIL_TO address.' }));
        return;
      }

      try {
        const subscription = await subscriptionStore.createSubscription({
          email,
          scheduleType: normalizeScheduleType(body.scheduleType),
          sendTimeUtc: normalizeSendTimeUtc(body.sendTimeUtc),
          prefs: body.prefs && typeof body.prefs === 'object' ? body.prefs : {},
          keyword: normalizeKeyword(body.keyword),
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ subscription }));
        // Not awaited - the response above shouldn't wait on this. Picks
        // up a newly-created subscription's own schedule immediately
        // rather than leaving the scheduler on whatever interval it had
        // computed before this subscription existed.
        scheduleNextDigestCheck();
      } catch (err) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        console.error('Failed to save subscription:', err);
        res.end(JSON.stringify({ error: 'Failed to save subscription.' }));
      }
    });
    return;
  }

  if (parsed.pathname.startsWith('/api/subscriptions/') && req.method === 'PUT') {
    const id = decodeURIComponent(parsed.pathname.slice('/api/subscriptions/'.length));
    readJsonBody(req, res, async (body) => {
      if (!subscriptionStore.enabled) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Automatic email digests need a database on this deployment (DATABASE_URL is not set).' }));
        return;
      }
      try {
        const subscription = await subscriptionStore.updateSubscription(id, {
          scheduleType: normalizeScheduleType(body.scheduleType),
          sendTimeUtc: normalizeSendTimeUtc(body.sendTimeUtc),
          prefs: body.prefs && typeof body.prefs === 'object' ? body.prefs : {},
          keyword: normalizeKeyword(body.keyword),
        });
        if (!subscription) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'No subscription with that id.' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ subscription }));
        // Not awaited - see the same call in the POST route above. A
        // schedule change (a new type, a new time, or pausing) should be
        // reflected in the scheduler's own check cadence right away.
        scheduleNextDigestCheck();
      } catch (err) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        console.error('Failed to save subscription:', err);
        res.end(JSON.stringify({ error: 'Failed to save subscription.' }));
      }
    });
    return;
  }

  // Manually triggers a real send for one subscription right now, using the
  // same sendDigestForSubscription()+markSent() the scheduler itself calls -
  // not a fake "test" email, an actual early send, so someone setting up a
  // digest can confirm delivery/formatting works without waiting for its
  // schedule to come due. If nothing's matched since the last send, this
  // still returns 200 with sent:false - "nothing new right now" is a normal
  // outcome, not an error.
  if (parsed.pathname.startsWith('/api/subscriptions/') && parsed.pathname.endsWith('/send-now') && req.method === 'POST') {
    const id = decodeURIComponent(parsed.pathname.slice('/api/subscriptions/'.length, -'/send-now'.length));
    if (!subscriptionStore.enabled) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Automatic email digests need a database on this deployment (DATABASE_URL is not set).' }));
      return;
    }
    try {
      const subscriptions = await subscriptionStore.listSubscriptions();
      const subscription = subscriptions.find((s) => s.id === id);
      if (!subscription) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'No subscription with that id.' }));
        return;
      }
      const result = await sendDigestForSubscription(subscription);
      const sentAt = new Date();
      await subscriptionStore.markSent(subscription.id, sentAt);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ...result, lastSentAt: sentAt.toISOString() }));
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Failed to send: ${err.message || err}` }));
    }
    return;
  }

  // Always sends a real email, regardless of whether anything is new or the
  // subscription is even active - deliberately does NOT call markSent(), so
  // testing delivery/formatting never disturbs the real recurring digest's
  // "since last send" cursor.
  if (parsed.pathname.startsWith('/api/subscriptions/') && parsed.pathname.endsWith('/send-test') && req.method === 'POST') {
    const id = decodeURIComponent(parsed.pathname.slice('/api/subscriptions/'.length, -'/send-test'.length));
    if (!subscriptionStore.enabled) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Automatic email digests need a database on this deployment (DATABASE_URL is not set).' }));
      return;
    }
    try {
      const subscriptions = await subscriptionStore.listSubscriptions();
      const subscription = subscriptions.find((s) => s.id === id);
      if (!subscription) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'No subscription with that id.' }));
        return;
      }
      const result = await sendTestDigest(subscription);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Failed to send test: ${err.message || err}` }));
    }
    return;
  }

  if (parsed.pathname.startsWith('/api/subscriptions/') && req.method === 'DELETE') {
    const id = decodeURIComponent(parsed.pathname.slice('/api/subscriptions/'.length));
    if (!subscriptionStore.enabled) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Automatic email digests need a database on this deployment (DATABASE_URL is not set).' }));
      return;
    }
    try {
      await subscriptionStore.deleteSubscription(id);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      // Not awaited - see the same call in the POST route above. Removing
      // the fastest subscriber should let the scheduler relax its cadence
      // right away too, not just next time it happens to fire.
      scheduleNextDigestCheck();
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      console.error('Failed to delete subscription:', err);
      res.end(JSON.stringify({ error: 'Failed to delete subscription.' }));
    }
    return;
  }

  const staticEntry = STATIC_FILES[parsed.pathname];
  if (!staticEntry) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
    return;
  }

  // no-cache = always revalidate, so a deploy is picked up on the next load;
  // an unchanged file costs a 304 instead of a download.
  const headers = { 'Content-Type': staticEntry.type, ETag: staticEntry.etag, 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding' };
  if (req.headers['if-none-match'] === staticEntry.etag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  if (acceptsGzip(req)) {
    res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip' });
    res.end(staticEntry.gzip);
    return;
  }
  res.writeHead(200, headers);
  res.end(staticEntry.data);
}

// Checks every subscription against its own schedule and sends any that
// are due. Runs from a self-rescheduling setTimeout rather than an
// external cron or a fixed setInterval, since this process stays alive
// between requests -
// see the "truly automatic" tradeoff noted in lib/subscriptionStore.js. A
// subscription's own due-ness is time-based (its schedule_type and
// send_time_utc against last_sent_at), so a missed or delayed tick just
// sends slightly late rather than skipping content. The actual due-check/
// send logic lives in
// lib/digestScheduler.js (unit-tested there against a fake store and
// sender) - this just supplies the real ones.
function runDueDigests() {
  return digestScheduler.runDueDigests({ subscriptionStore, sendDigestForSubscription });
}

// Same idea as runDueDigests() above, but for Web Push (lib/pushStore.js/
// lib/sendPush.js) - every push subscription is checked on every tick
// (there's no per-subscription schedule to be "due" against), so this is
// unconditional rather than filtered by isDue() the way email's is. See
// lib/digestScheduler.js's runDuePush().
function runDuePush() {
  return digestScheduler.runDuePush({ pushStore, sendPushForSubscription });
}

let digestCheckTimer = null;

// The check cadence itself isn't fixed - it's derived from the fastest
// active subscription (see digestScheduler.computePollIntervalMinutes), so
// re-run this any time the subscription set might have changed (after
// create/update/delete, not just once at startup) rather than only ever
// scheduling the next check from the previous one, which would keep using
// a since-stale interval until the next tick happens to notice.
async function scheduleNextDigestCheck() {
  if (!subscriptionStore.enabled && !pushStore.enabled) return;
  if (digestCheckTimer) clearTimeout(digestCheckTimer);

  // Independent per-store lookups, run concurrently rather than one after
  // the other - neither depends on the other's result. Push only needs a
  // yes/no (hasSubscriptions(), not a full row listing - see
  // lib/pushStore.js) since computePollIntervalMinutes() below only cares
  // whether any push subscription exists at all, not what's in them.
  const [subscriptions, hasPush] = await Promise.all([
    subscriptionStore.enabled
      ? subscriptionStore.listSubscriptions().catch((err) => {
          console.error('Failed to load subscriptions for digest scheduling:', err.message || err);
          return [];
        })
      : Promise.resolve([]),
    pushStore.enabled
      ? pushStore.hasSubscriptions().catch((err) => {
          console.error('Failed to load push subscriptions for digest scheduling:', err.message || err);
          return false;
        })
      : Promise.resolve(false),
  ]);
  const intervalMs = digestScheduler.computePollIntervalMinutes(subscriptions, hasPush) * 60 * 1000;

  // unref() so this timer alone can't keep the process alive - in normal
  // operation the still-listening HTTP server already does that; this
  // just stops it from being a second, redundant reason to stay up (and
  // from blocking a clean exit in test/subscriptionsApi.test.js, which
  // closes the server between test files but has no handle on this timer
  // to clear otherwise).
  digestCheckTimer = setTimeout(async () => {
    await runDueDigests();
    await runDuePush();
    scheduleNextDigestCheck();
  }, intervalMs).unref();
}

server.listen(PORT, () => {
  console.log(`RNS Update running at http://localhost:${PORT}`);
  if (subscriptionStore.enabled || pushStore.enabled) {
    runDueDigests(); // catch up on anything due right after a cold start
    runDuePush();
    scheduleNextDigestCheck();
  }
});

// Not used by the app itself (nothing else requires this file) - only so
// test/subscriptionsApi.test.js can await the real `listening` event
// instead of guessing with a timeout before firing requests at it.
module.exports = { server };
