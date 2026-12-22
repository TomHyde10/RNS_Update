// The app's only server: serves the static frontend, every /api/* route,
// and /mcp, and runs the background schedulers.
// Runs locally with `npm start` and in production on Northflank.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const crypto = require('crypto');
const zlib = require('zlib');

// Secret files must load before the lib/ requires below (lib/db.js reads
// DATABASE_URL at load time).
require('./lib/secretFiles');

const { fetchReports, lookupCompanies, refreshCompany, LEI_RE } = require('./lib/fetchReports');

// Name search results by lowercased query, kept 10 minutes (ADR-011).
const LOOKUP_TTL_MS = 10 * 60 * 1000;
const lookupCache = new Map();
const integrity = require('./lib/integrity');
const { buildRssFeed } = require('./lib/buildFeed');
const watchlist = require('./config/watchlist');
const defaultTickers = require('./config/tickers');
const sectors = require('./config/sectors');
const { normaliseTicker } = require('./lib/ticker');
const { checkBasicAuth, REALM, clientKey, retryAfterSeconds, recordFailure, recordSuccess } = require('./lib/basicAuth');
const { sealView, openView, resolveReportQuery } = require('./lib/viewToken');
const subscriptionStore = require('./lib/subscriptionStore');
const { digestSendAllowed, sendDigestForSubscription, sendTestDigest } = require('./lib/sendDigest');
const digestScheduler = require('./lib/digestScheduler');
const watchlistStore = require('./lib/watchlistStore');
const figuresStore = require('./lib/figuresStore');
const statementsStore = require('./lib/statementsStore');
const seenStore = require('./lib/seenStore');
const pushStore = require('./lib/pushStore');
const webPush = require('./lib/webPush');
const { sendPushForSubscription } = require('./lib/sendPush');
const mcpServer = require('./lib/mcpServer');
const backgroundJobs = require('./lib/backgroundJobs');
const buildLogStore = require('./lib/buildLogStore');
const cacheStore = require('./lib/cacheStore');
const priceStore = require('./lib/priceStore');
const prices = require('./lib/prices');
const factorsLib = require('./lib/factors');
const factorHistory = require('./lib/factorHistory');
const delistedStore = require('./lib/delistedStore');
const portfolioStore = require('./lib/portfolioStore');
const shareCounts = require('./lib/shareCount');
const market = require('./lib/market');
const { BUILDER_VERSION, isEsefUrl } = require('./lib/esef');

const PORT = process.env.PORT || 3000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;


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

// Per-company digest choices: { [LEI]: { name, categories: [...] } }, kept to that shape so one odd entry can't
// break a digest on every check.
function normalizePrefs(value) {
  const out = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [lei, e] of Object.entries(value).slice(0, 1000)) {
    if (!LEI_RE.test(lei.toUpperCase())) continue;
    const categories = Array.isArray(e && e.categories) ? e.categories.filter((c) => typeof c === 'string').map((c) => c.slice(0, 100)).slice(0, 50) : [];
    out[lei.toUpperCase()] = { name: typeof (e && e.name) === 'string' ? e.name.slice(0, 200) : '', categories };
  }
  return out;
}

const STATIC_FILES = {
  '/': { file: 'index.html', type: 'text/html' },
  '/index.html': { file: 'index.html', type: 'text/html' },
  '/style.css': { file: 'style.css', type: 'text/css' },
  '/app.js': { file: 'app.js', type: 'text/javascript' },
  '/score.js': { file: 'score.js', type: 'text/javascript' },
  '/chart.js': { file: 'chart.js', type: 'text/javascript' },
  '/archivo.woff2': { file: 'archivo.woff2', type: 'font/woff2' },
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
    sendJson(req, res, 415, { error: 'Content-Type must be application/json' });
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
      sendJson(req, res, 400, { error: 'Invalid JSON body' });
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
    const answer = async (get) => {
      // ADR-031: served from the cache, which only the scheduled refresh brings up to date.
      const resolved = resolveReportQuery(get);
      const { status, body } = resolved.error
        ? { status: resolved.status, body: { error: resolved.error } }
        : await fetchReports(resolved.query);
      // The main list passes scanned=0: scannedItems (every filing in the
      // window, ~93% of the payload) is only needed by Diagnostics and the
      // per-company history, which ask for it.
      if (get('scanned') === '0') delete body.scannedItems;
      if (status === 200) await attachPrices(body.reports);
      sendJson(req, res, status, body);
    };
    // POST takes the same fields as a JSON body, so a big watchlist's LEIs don't make the URL too long.
    if (req.method === 'POST') {
      readJsonBody(req, res, (body) => answer((key) => {
        const v = body && body[key];
        if (v == null) return null;
        return Array.isArray(v) ? v.join(',') : String(v);
      }));
    } else {
      await answer((key) => parsed.searchParams.get(key));
    }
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
      description: `Report disclosures for ${body.leis.length} compan${body.leis.length === 1 ? 'y' : 'ies'}, matching: ${body.allTypes ? 'all report types' : body.categories.join(', ')}`,
    });
    sendCompressible(req, res, 200, 'application/rss+xml; charset=utf-8', xml);
    return;
  }

  // Key figures saved through MCP (ADR-012), for the history page and CSV.
  if (parsed.pathname === '/api/figures' && req.method === 'GET') {
    if (!figuresStore.enabled) {
      sendJson(req, res, 200, { enabled: false, figures: [] });
      return;
    }
    const leis = [...new Set((parsed.searchParams.get('leis') || '').split(',').map((s) => s.trim().toUpperCase()).filter((s) => LEI_RE.test(s)))];
    try {
      sendJson(req, res, 200, { enabled: true, figures: await figuresStore.listFigures(leis) });
    } catch (err) {
      console.error('Loading figures failed:', err.message || err);
      sendJson(req, res, 500, { error: "Couldn't load key figures." });
    }
    return;
  }

  // Statements as written, saved through MCP (ADR-024).
  if (parsed.pathname === '/api/statements' && req.method === 'GET') {
    if (!statementsStore.enabled) {
      sendJson(req, res, 200, { enabled: false, statements: [] });
      return;
    }
    const leis = [...new Set((parsed.searchParams.get('leis') || '').split(',').map((s) => s.trim().toUpperCase()).filter((s) => LEI_RE.test(s)))];
    try {
      sendJson(req, res, 200, { enabled: true, statements: await statementsStore.listStatements(leis) });
    } catch (err) {
      console.error('Loading statements failed:', err.message || err);
      sendJson(req, res, 500, { error: "Couldn't load statements." });
    }
    return;
  }

  // Latest close and day move per watched company (ADR-034), from Postgres only.
  if (parsed.pathname === '/api/prices' && req.method === 'GET') {
    if (!priceStore.enabled) { sendJson(req, res, 200, { enabled: false, prices: {} }); return; }
    try {
      const codes = await codesByLei();
      const latest = await priceStore.latest([...new Set(codes.values())]);
      const out = {};
      for (const [lei, code] of codes) if (latest.has(code)) out[lei] = latest.get(code);
      sendJson(req, res, 200, { enabled: true, prices: out });
    } catch (err) {
      console.error('Loading prices failed:', err.message || err);
      sendJson(req, res, 500, { error: "Couldn't load prices." });
    }
    return;
  }

  // The FCA filing refresh (ADR-031): the page shows its splash screen while `running` is set.
  if (parsed.pathname === '/api/refresh' && req.method === 'GET') {
    sendJson(req, res, 200, refreshState());
    return;
  }

  // Progress of the ESEF statement builds (ADR-027), for the menu's "Statement builds" panel.
  if (parsed.pathname === '/api/jobs' && req.method === 'GET') {
    const { running, last, paused } = backgroundJobs.esefStatus;
    const { failed, outdated } = await jobsDetails();
    sendJson(req, res, 200, {
      refresh: refreshState(),
      enabled: Boolean(statementsStore.enabled && esefSchedule),
      esef: {
        running, last, failed, paused, next: esefSchedule && esefSchedule.next,
        builder: { version: BUILDER_VERSION, outdated: outdated.length, oldest: outdated.length ? Math.min(...outdated.map((r) => r.builder_version)) : null },
      },
    });
    return;
  }

  // The Data integrity window (ADR-040): live checks, what is stored and what is missing.
  if (parsed.pathname === '/api/integrity' && req.method === 'GET') {
    try {
      const [report, checks, { failed }] = await Promise.all([integrityReport(), integrity.checks(watchlist), jobsDetails()]);
      const { leis, ...shown } = report;
      sendJson(req, res, 200, { ...shown, checks, statementsFailed: failed.length, running: refreshState().running, last: lastRequest });
    } catch (err) {
      console.error('Data integrity failed:', err.message || err);
      sendJson(req, res, 502, { error: "Couldn't read the stored data." });
    }
    return;
  }
  // Requests what is missing. Answers once the run has started; GET /api/refresh follows it.
  if (parsed.pathname === '/api/integrity/request' && req.method === 'POST') {
    readJsonBody(req, res, async () => {
      const [{ leis }, codes] = await Promise.all([integrityReport(), prices.enabled() ? codesByLei() : new Map()]);
      // Checked after the awaits and started in the same tick, so no other run can slip in between.
      if (refreshState().running) { sendJson(req, res, 409, { error: 'An update is running; try again when it has finished.' }); return; }
      requestMissing(leis, codes).catch((err) => console.error('Requesting missing data failed:', err.message || err));
      sendJson(req, res, 202, { started: true });
    });
    return;
  }

  // Pause or resume the ESEF builds (ADR-028): { action: 'pause' | 'resume' }.
  if (parsed.pathname === '/api/jobs/esef' && req.method === 'POST') {
    readJsonBody(req, res, async (body) => {
      jobsCache = null; // the panel shows the outcome straight away
      if (!statementsStore.enabled || !esefSchedule || !buildNight) { sendJson(req, res, 503, { error: 'Statement builds need the database (DATABASE_URL).' }); return; }
      // Saved, so a restart keeps the pause (the startup run reads it back before it starts).
      if (body.action === 'pause') { backgroundJobs.pauseEsef(); await buildLogStore.setPaused(true); }
      else if (body.action === 'resume') { backgroundJobs.resumeEsef(); await buildLogStore.setPaused(false); }
      else if (body.action === 'retry-failed' || body.action === 'rebuild-outdated') {
        // ADR-030: build exactly the filings concerned now, straight from the log and the saved rows (not via each
        // company's plan, which may no longer pick them). Refused while a run is going.
        const retry = body.action === 'retry-failed';
        const failed = await buildLogStore.listLog({ status: 'failed' });
        const outdated = retry ? [] : await statementsStore.outdated(BUILDER_VERSION);
        const targets = [
          ...failed.filter((r) => retry || (r.builder_version || 0) < BUILDER_VERSION),
          ...outdated.map((r) => ({ ...r, kind: 'annual', filed: null })),
        ].map((r) => ({ lei: r.lei, url: r.filing_url, kind: r.kind, period_end: r.period_end, filed: r.filed }));
        const all = watchlistStore.enabled ? await watchlistStore.listCompanies() : watchlist;
        const names = Object.fromEntries([...(await delistedStore.list()).companies, ...all].map((c) => [c.lei, c.name || c.lei]));
        // Checked after the awaits and started in the same tick, so no other run can slip in between.
        if (backgroundJobs.esefStatus.running) { sendJson(req, res, 409, { error: 'A build is running; try again when it has finished.' }); return; }
        if (targets.length) {
          const urls = targets.map((t) => t.url);
          runEsef(retry ? 'retry' : 'rebuild', {
            targets,
            names,
            before: async () => {
              for (const u of urls) backgroundJobs.failedFilings.delete(u);
              await buildLogStore.clearFailed({ urls });
            },
          }).catch((err) => console.error('ESEF build failed:', err.message || err));
        }
        sendJson(req, res, 202, { started: targets.length > 0, companies: new Set(targets.map((t) => t.lei)).size, filings: targets.length });
        return;
      } else { sendJson(req, res, 400, { error: 'action must be pause, resume, retry-failed or rebuild-outdated.' }); return; }
      sendJson(req, res, 200, { paused: backgroundJobs.esefStatus.paused });
    });
    return;
  }

  if (parsed.pathname === '/api/lookup' && req.method === 'GET') {
    const q = (parsed.searchParams.get('q') || '').trim();
    if (q.length < 3 || q.length > 60) {
      sendJson(req, res, 400, { error: 'Search for 3 to 60 characters.' });
      return;
    }
    const key = q.toLowerCase();
    const hit = lookupCache.get(key);
    if (hit && Date.now() - hit.at < LOOKUP_TTL_MS) {
      sendJson(req, res, 200, hit.result);
      return;
    }
    const result = await lookupCompanies(q);
    if (result.error) {
      console.error('Company lookup failed:', result.error);
      sendJson(req, res, 502, { error: "Couldn't search the FCA register just now. Paste the LEI instead." });
      return;
    }
    if (lookupCache.size >= 500) lookupCache.clear(); // bound memory; repeats are rare
    lookupCache.set(key, { at: Date.now(), result });
    sendJson(req, res, 200, result);
    return;
  }

  // ADR-052: the saved portfolio and any rebalance waiting. ?amount= sizes the proposal.
  if (parsed.pathname === '/api/portfolio' && req.method === 'GET') {
    const asked = parsed.searchParams.get('amount');
    const amount = asked ? mcpServer.portfolioAmount(asked) : undefined;
    if (amount === null) { sendJson(req, res, 400, { error: 'Enter an amount from £1,000 to £1,000,000,000.' }); return; }
    try {
      sendJson(req, res, 200, await mcpServer.portfolioNow(amount));
    } catch (err) {
      console.error('Portfolio failed:', err.message || err);
      sendJson(req, res, 503, { error: "The portfolio couldn't be worked out just now." });
    }
    return;
  }
  // { id, amount }: accepts the proposal with that id. Saved once a quarter and never changed.
  if (parsed.pathname === '/api/portfolio' && req.method === 'POST') {
    readJsonBody(req, res, async (body) => {
      if (!portfolioStore.enabled) { sendJson(req, res, 503, { error: 'Saving a portfolio needs the database (DATABASE_URL).' }); return; }
      const amount = body.amount === undefined ? undefined : mcpServer.portfolioAmount(body.amount);
      if (amount === null || typeof body.id !== 'string') { sendJson(req, res, 400, { error: 'Send the id and amount of the proposal.' }); return; }
      try {
        const { proposal, rules } = await mcpServer.portfolioNow(amount);
        if (!proposal) { sendJson(req, res, 409, { error: 'This quarter already has a portfolio.' }); return; }
        if (proposal.problem) { sendJson(req, res, 400, { error: proposal.problem }); return; }
        if (proposal.id !== body.id) { sendJson(req, res, 409, { error: 'Prices or ranks have changed since you opened this. Check the new version, then save it.' }); return; }
        const { id, quarter, price_date, ...result } = proposal;
        if (!await portfolioStore.save({ quarter, price_date, rules, result })) { sendJson(req, res, 409, { error: 'This quarter already has a portfolio.' }); return; }
        sendJson(req, res, 200, await mcpServer.portfolioNow());
      } catch (err) {
        console.error('Saving the portfolio failed:', err.message || err);
        sendJson(req, res, 502, { error: "Couldn't save the portfolio." });
      }
    });
    return;
  }

  // ADR-037: the factor table for the Screen view and the company page.
  if (parsed.pathname === '/api/factors' && req.method === 'GET') {
    try {
      const table = await mcpServer.factorTable();
      sendJson(req, res, 200, { computed_at: table.computed_at, sectors: sectors.SECTORS, factors: Object.keys(factorsLib.FACTORS), companies: table.rows });
    } catch (err) {
      console.error('Factors failed:', err.message || err);
      sendJson(req, res, 503, { error: "Factors couldn't be calculated just now." });
    }
    return;
  }

  // ADR-046: a company's factors and multiples at each past month end, then today's.
  if (parsed.pathname === '/api/factor-history' && req.method === 'GET') {
    const company = await watchedCompany(req, res, parsed);
    if (!company) return;
    try {
      const months = await factorHistory.history(company.lei);
      const { running, done, total } = factorHistory.reading;
      const today = months.length && (await mcpServer.factorTable()).rows.find((r) => r.lei === company.lei);
      if (today && today.as_of.price > months[months.length - 1].month) months.push({ ...today, month: today.as_of.price });
      sendJson(req, res, 200, { months, delisted: (await delistedStore.forHistory()).length, reading: running && total ? { done, total } : null });
    } catch (err) {
      console.error('Loading the factor history failed:', err.message || err);
      sendJson(req, res, 500, { error: "Couldn't load the history." });
    }
    return;
  }

  // ADR-038: five years of closes for the chart, on the latest share count, with the FTSE All-Share and the group's
  // average on the same dates. Without `lei`, the index itself.
  if (parsed.pathname === '/api/chart' && req.method === 'GET') {
    const company = parsed.searchParams.has('lei') ? await watchedCompany(req, res, parsed) : {};
    if (!company) return;
    if (!priceStore.enabled) { sendJson(req, res, 200, { enabled: false, dates: [], closes: [] }); return; }
    try {
      sendJson(req, res, 200, { enabled: true, ...(await chartFor(company)) });
    } catch (err) {
      console.error('Loading the chart failed:', err.message || err);
      sendJson(req, res, 500, { error: "Couldn't load the chart." });
    }
    return;
  }

  // ADR-038: the five-year table on a company's Financials tab.
  if (parsed.pathname === '/api/years' && req.method === 'GET') {
    const company = await watchedCompany(req, res, parsed);
    if (!company) return;
    if (!statementsStore.enabled) { sendJson(req, res, 200, { enabled: false, years: [] }); return; }
    try {
      const rows = await statementsStore.listStatements([company.lei]);
      const code = company.ticker && prices.eodhdCode(company.ticker);
      const splits = code ? await priceStore.splitsFor([code]) : [];
      const filed = splits.length ? await cacheStore.filedDates([company.lei]) : new Map();
      for (const r of rows) r.filed = filed.get(r.filing_url.split('/artefacts/')[1]);
      sendJson(req, res, 200, { enabled: true, years: factorsLib.yearTable(rows, splits) });
    } catch (err) {
      console.error('Loading the five-year table failed:', err.message || err);
      sendJson(req, res, 500, { error: "Couldn't load the five-year table." });
    }
    return;
  }

  if (parsed.pathname === '/api/watchlist') {
    sendJson(req, res, 200, { companies: watchlist, tickers: defaultTickers, sectors: sectors.DEFAULTS, sectorList: sectors.SECTORS });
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
      sendJson(req, res, 200, { enabled: false, companies: [] });
      return;
    }
    try {
      const companies = await watchlistStore.listCompanies();
      sendJson(req, res, 200, { enabled: true, companies });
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
      // Both lists, always: the page sends them, and a body without them must not read as "remove everything".
      if (!Array.isArray(body.companies) || !Array.isArray(body.removed)) {
        sendJson(req, res, 400, { error: 'Send companies (the list to save) and removed (LEIs to delete), both arrays.' });
        return;
      }
      if (!watchlistStore.enabled) {
        sendJson(req, res, 503, { error: 'A shared watchlist needs a database on this deployment (DATABASE_URL is not set).' });
        return;
      }
      const valid = body.companies
        .filter((c) => c && typeof c.lei === 'string' && LEI_RE.test(c.lei.toUpperCase()))
        .map((c) => ({
          lei: c.lei.toUpperCase(),
          name: typeof c.name === 'string' ? c.name.trim() : '',
          enabled: c.enabled !== false,
          // Free-text sector/portfolio tag (see lib/watchlistStore.js) -
          // capped well short of any real column limit, just to stop an
          // absurdly long value from a malformed request.
          group: typeof c.group === 'string' ? c.group.trim().slice(0, 100) : '',
          ticker: normaliseTicker(c.ticker),
          kind: c.kind === 'company' ? 'company' : 'trust', // ADR-011
          sector: sectors.SECTORS.includes(c.sector) ? c.sector : '', // ADR-037; blank falls back to config/sectors.js
          starred: c.starred === true, // the shortlist (ADR-038)
        }));
      try {
        // Upsert these, delete only `removed` (the page's own deletions), so a company added since the page loaded survives.
        const before = new Set((await watchlistStore.listCompanies()).map((c) => c.lei));
        const companies = await watchlistStore.saveCompanies(valid, body.removed.filter((l) => typeof l === 'string').map((l) => l.toUpperCase()));
        codesCache = null;
        // ADR-031: a newly added company's filings are fetched at once, not at the next scheduled refresh.
        for (const c of valid.filter((x) => !before.has(x.lei))) {
          refreshCompany(c.lei).catch((err) => console.error(`Fetching ${c.lei} failed:`, err.message || err));
        }
        sendJson(req, res, 200, { companies });
      } catch (err) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        console.error('Failed to save companies:', err);
        res.end(JSON.stringify({ error: 'Failed to save companies.' }));
      }
    });
    return;
  }

  // De-listed companies, for the factor history only (ADR-049). Each change is saved, then the past months are worked out again.
  if (parsed.pathname === '/api/delisted' && req.method === 'GET') {
    if (!delistedStore.enabled) { sendJson(req, res, 200, { enabled: false }); return; }
    try {
      sendJson(req, res, 200, { enabled: true, ...await delistedList() });
    } catch (err) {
      console.error('Loading the de-listed companies failed:', err.message || err);
      sendJson(req, res, 502, { error: "Couldn't load the de-listed companies." });
    }
    return;
  }
  // { included } (the main switch), { company: { lei, … } } (adds it or changes the fields given), { move: lei } (from the
  // watchlist, with its closes) or { remove: lei } (one that isn't in the draft).
  if (parsed.pathname === '/api/delisted' && req.method === 'POST') {
    readJsonBody(req, res, async (body) => {
      if (!delistedStore.enabled) { sendJson(req, res, 503, { error: 'De-listed companies need the database (DATABASE_URL).' }); return; }
      const { company, error } = delistedChange(body);
      if (error) { sendJson(req, res, 400, { error }); return; }
      try {
        if (typeof body.included === 'boolean') await delistedStore.setIncluded(body.included);
        else if (body.remove) await delistedStore.remove(body.remove);
        else if (body.move) {
          const c = (await mcpServer.listCompanies()).find((x) => x.lei === body.move);
          if (!c) { sendJson(req, res, 404, { error: 'That company is not on the watchlist.' }); return; }
          const ticker = normaliseTicker(c.ticker);
          const r = ticker ? await priceStore.copyCode(prices.eodhdCode(ticker), delistedStore.priceCode(c.lei)) : { closes: 0 };
          await delistedStore.save({ lei: c.lei, name: c.name, ticker, sector: c.sector, last_day: r.last || new Date().toISOString().slice(0, 10), included: true, prices: r.closes ? { ticker, ...r } : null });
          await watchlistStore.saveCompanies([], [c.lei]);
          codesCache = null;
        } else await delistedStore.save(company);
        sendJson(req, res, 200, { enabled: true, ...await delistedList() });
        // Not awaited: the closes of a new company, then the months.
        updateDelistedPrices().catch((err) => console.error('De-listed prices failed:', err.message || err)).then(() => mcpServer.refreshFactors());
      } catch (err) {
        console.error('Saving a de-listed company failed:', err.message || err);
        sendJson(req, res, 502, { error: "Couldn't save that change." });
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
      sendJson(req, res, 200, { enabled: false, keys: [] });
      return;
    }
    try {
      const keys = await seenStore.listSeenKeys();
      sendJson(req, res, 200, { enabled: true, keys });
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
        sendJson(req, res, 503, { error: 'Shared seen-report tracking needs a database on this deployment (DATABASE_URL is not set).' });
        return;
      }
      const keys = Array.isArray(body.keys) ? body.keys.filter((k) => typeof k === 'string').slice(0, 5000) : [];
      try {
        await seenStore.markSeen(keys);
        sendJson(req, res, 200, { ok: true });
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
    sendJson(req, res, 200, { enabled: pushStore.enabled && webPush.configured, publicKey: webPush.publicKey });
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
        sendJson(req, res, 503, { error: 'Push notifications need a database (DATABASE_URL) and VAPID keys (VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY) configured on this deployment.' });
        return;
      }
      const sub = body.subscription;
      if (!sub || typeof sub.endpoint !== 'string' || !sub.keys || typeof sub.keys.p256dh !== 'string' || typeof sub.keys.auth !== 'string') {
        sendJson(req, res, 400, { error: 'Invalid push subscription.' });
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
        sendJson(req, res, 400, { error: 'Invalid push subscription.' });
        return;
      }
      const leis = Array.isArray(body.leis) ? body.leis.map((l) => String(l).trim().toUpperCase()).filter((l) => LEI_RE.test(l)) : [];
      const categories = Array.isArray(body.categories) ? body.categories.map((c) => String(c).trim()).filter(Boolean).slice(0, 20) : [];
      const keyword = normalizeKeyword(body.keyword);
      try {
        const subscription = await pushStore.upsertPushSubscription({ endpoint: sub.endpoint, keys: sub.keys, leis, categories, keyword });
        sendJson(req, res, 200, { subscription });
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
        sendJson(req, res, 200, { ok: true });
        return;
      }
      const endpoint = typeof body.endpoint === 'string' ? body.endpoint : '';
      if (!endpoint) {
        sendJson(req, res, 400, { error: 'Missing endpoint.' });
        return;
      }
      try {
        await pushStore.deletePushSubscription(endpoint);
        sendJson(req, res, 200, { ok: true });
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

  if (parsed.pathname === '/api/subscriptions' && req.method === 'GET') {
    if (!subscriptionStore.enabled) {
      sendJson(req, res, 200, { enabled: false, subscriptions: [] });
      return;
    }
    try {
      const subscriptions = await subscriptionStore.listSubscriptions();
      sendJson(req, res, 200, { enabled: true, subscriptions });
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
        sendJson(req, res, 503, { error: 'Automatic email digests need a database on this deployment (DATABASE_URL is not set).' });
        return;
      }

      const email = typeof body.email === 'string' ? body.email.trim() : '';
      if (!EMAIL_RE.test(email)) {
        sendJson(req, res, 400, { error: "That doesn't look like a valid email address." });
        return;
      }
      if (!digestSendAllowed(email)) {
        sendJson(req, res, 403, { error: 'Without APP_PASSWORD, this deployment only sends to its NOTIFY_EMAIL_TO address.' });
        return;
      }

      try {
        const subscription = await subscriptionStore.createSubscription({
          email,
          scheduleType: normalizeScheduleType(body.scheduleType),
          sendTimeUtc: normalizeSendTimeUtc(body.sendTimeUtc),
          prefs: normalizePrefs(body.prefs),
          keyword: normalizeKeyword(body.keyword),
        });
        sendJson(req, res, 200, { subscription });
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
        sendJson(req, res, 503, { error: 'Automatic email digests need a database on this deployment (DATABASE_URL is not set).' });
        return;
      }
      try {
        const subscription = await subscriptionStore.updateSubscription(id, {
          scheduleType: normalizeScheduleType(body.scheduleType),
          sendTimeUtc: normalizeSendTimeUtc(body.sendTimeUtc),
          prefs: normalizePrefs(body.prefs),
          keyword: normalizeKeyword(body.keyword),
        });
        if (!subscription) {
          sendJson(req, res, 404, { error: 'No subscription with that id.' });
          return;
        }
        sendJson(req, res, 200, { subscription });
      } catch (err) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        console.error('Failed to save subscription:', err);
        res.end(JSON.stringify({ error: 'Failed to save subscription.' }));
      }
    });
    return;
  }

  // POST /api/subscriptions/:id/send-now: a real early send through the same sendDigestForSubscription() + markSent()
  // the scheduler runs; "nothing new" is 200 with sent:false. /send-test: always sends recent reports, and never moves
  // the digest's cursor. Both need a JSON content type, so a cross-site form post can't trigger a send.
  const sendRoute = req.method === 'POST' && /^\/api\/subscriptions\/([^/]+)\/(send-now|send-test)$/.exec(parsed.pathname);
  if (sendRoute) {
    const id = decodeURIComponent(sendRoute[1]);
    const test = sendRoute[2] === 'send-test';
    if ((req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') { sendJson(req, res, 415, { error: 'Content-Type must be application/json' }); return; }
    if (!subscriptionStore.enabled) { sendJson(req, res, 503, { error: 'Automatic email digests need a database on this deployment (DATABASE_URL is not set).' }); return; }
    try {
      const subscription = (await subscriptionStore.listSubscriptions()).find((s) => s.id === id);
      if (!subscription) { sendJson(req, res, 404, { error: 'No subscription with that id.' }); return; }
      if (test) { sendJson(req, res, 200, await sendTestDigest(subscription)); return; }
      const result = await sendDigestForSubscription(subscription, await mcpServer.digestHoldings());
      const sentAt = new Date();
      await subscriptionStore.markSent(subscription.id, sentAt, result.until || null, result.told);
      sendJson(req, res, 200, { ...result, lastSentAt: sentAt.toISOString() });
    } catch (err) {
      sendJson(req, res, 502, { error: `Failed to send${test ? ' test' : ''}: ${err.message || err}` });
    }
    return;
  }

  if (parsed.pathname.startsWith('/api/subscriptions/') && req.method === 'DELETE') {
    const id = decodeURIComponent(parsed.pathname.slice('/api/subscriptions/'.length));
    if (!subscriptionStore.enabled) {
      sendJson(req, res, 503, { error: 'Automatic email digests need a database on this deployment (DATABASE_URL is not set).' });
      return;
    }
    try {
      await subscriptionStore.deleteSubscription(id);
      sendJson(req, res, 200, { ok: true });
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
function runDueDigests(opts) {
  return digestScheduler.runDueDigests({ subscriptionStore, sendDigestForSubscription: async (s) => sendDigestForSubscription(s, await mcpServer.digestHoldings()), ...opts });
}

// Web Push (lib/pushStore.js/lib/sendPush.js): every push subscription is
// checked, since there's no per-subscription schedule to be "due" against.
function runDuePush() {
  return digestScheduler.runDuePush({ pushStore, sendPushForSubscription });
}

// ADR-032: new filings only arrive with a refresh, so push and "as they occur" digests run once at the end of
// each one (refreshFilings). This timer only sends the daily and monthly digests at their times.
const DIGEST_CHECK_MS = 5 * 60 * 1000;
function startDigestTimer() {
  if (!subscriptionStore.enabled) return;
  // The next check is scheduled only once this one has finished, so a slow run can't overlap the next and
  // send a digest twice. The first run catches up on anything due right after a cold start. unref() so this
  // timer alone can't keep the process alive (or block a test's clean exit).
  const tick = async () => {
    await runDueDigests({ immediate: false });
    setTimeout(tick, DIGEST_CHECK_MS).unref();
  };
  tick();
}

// ADR-031: the FCA filing refresh at startup and 07:15 and 13:15 UK on weekdays; ESEF statements built at startup
// and 02:30 UK. BACKGROUND_JOBS=0 turns both off; they never run under node --test (NODE_TEST_CONTEXT).
let esefSchedule = null;
let refreshSchedule = null;
const allCompanies = async () => (watchlistStore.enabled ? watchlistStore.listCompanies() : watchlist);
// A redeploy shortly after a refresh skips the companies fetched within the hour (they'd only be re-asked for nothing).
const STARTUP_FRESH_MS = 60 * 60 * 1000;
async function refreshFilings(trigger) {
  let leis = (await allCompanies()).map((c) => c.lei);
  if (trigger === 'startup') {
    const states = await cacheStore.getStates(leis).catch(() => new Map());
    leis = leis.filter((lei) => !(states.get(lei) && Date.now() - states.get(lei).fetchedAt < STARTUP_FRESH_MS));
  }
  // Read before the refresh so the price step starts the moment it ends: no gap for the splash to lift in.
  const codes = prices.enabled() ? await codesByLei().catch(() => new Map()) : new Map();
  const t = Date.now();
  const r = await backgroundJobs.refreshAll({ leis, refreshCompany, trigger });
  if (!r) return;
  console.log(`FCA refresh (${trigger}): ${r.companies} companies, ${r.failed} failed, ${Math.round((Date.now() - t) / 1000)}s`);
  // Not awaited: the splash still covers it (refreshState), but digests, push and the startup builds don't wait on EODHD.
  updatePrices(trigger, codes);
  await runDueDigests({ immediate: true });
  await runDuePush();
}

// ADR-034: fills every empty price date; costs nothing when they're all filled. Never throws.
async function updatePrices(trigger, codes, { fillGaps = false } = {}) {
  if (!prices.enabled() || !codes.size) return;
  try {
    const run = await prices.update({ codes: [...codes.values()], trigger, fillGaps });
    if (run && run.calls) console.log(`Prices (${trigger}): ${run.calls} API calls, ${run.saved} closes saved, ${run.backfilled} backfilled, ${run.splits} splits, ${run.errors.length} errors`);
    const gone = await updateDelistedPrices();
    const fixed = await priceStore.fixPounds();
    const fx = await prices.updateFx();
    if (fx.errors.length) console.error(`Exchange rates (${trigger}): ${fx.errors.join('; ')}`);
    const index = await prices.updateIndex();
    if (index.error) console.error(`FTSE All-Share fund (${trigger}): ${index.error}`);
    if ((run && run.saved) || gone || fixed || fx.saved || index.saved) await mcpServer.refreshFactors(); // ADR-037: only on new closes or rates
  } catch (err) {
    console.error('Price update failed:', err.message || err);
  }
}

// The list for the Edit companies window, with how many annual and half-year reports have been read for each.
async function delistedList() {
  const list = await delistedStore.list();
  const counts = await factorHistory.reportCounts(list.companies.map((c) => c.lei));
  return { ...list, companies: list.companies.map((c) => ({ ...c, reports: counts.get(c.lei) || 0 })) };
}
// Checks a POST to /api/delisted: { company } with only valid fields (undefined leaves one alone), or { error }.
function delistedChange(body) {
  if (typeof body.included === 'boolean') return {};
  const lei = body.remove || body.move || (body.company && body.company.lei);
  if (typeof lei !== 'string' || !/^[A-Z0-9]{20}$/.test(lei)) return { error: 'That is not a valid LEI.' };
  if (body.remove || body.move) return {};
  const { name, ticker, sector, last_day: day, included } = body.company;
  const today = new Date().toISOString().slice(0, 10);
  if (day !== undefined && !(typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && new Date(`${day}T00:00:00Z`).toJSON()?.startsWith(day) && day <= today)) return { error: 'Give the last trading day as a past date.' };
  if (sector !== undefined && !sectors.SECTORS.includes(sector)) return { error: 'Choose a GICS sector.' };
  if (ticker !== undefined && !normaliseTicker(ticker)) return { error: 'That is not a valid ticker.' };
  return { company: {
    lei,
    name: typeof name === 'string' && name.trim() ? name.trim().slice(0, 200) : undefined,
    ticker: ticker === undefined ? undefined : normaliseTicker(ticker),
    sector,
    last_day: day,
    included: typeof included === 'boolean' ? included : undefined,
  } };
}

// ADR-049: looks for the closes of de-listed companies not asked about yet; costs nothing once each has been. Returns how
// many were found.
async function updateDelistedPrices() {
  if (!prices.enabled()) return 0;
  const { companies } = await delistedStore.list();
  const todo = companies.filter((c) => c.included && c.last_day && c.ticker && !c.prices).map((c) => ({ ...c, code: delistedStore.priceCode(c.lei) }));
  const r = await prices.updateDelisted({ companies: todo, save: (lei, outcome) => delistedStore.save({ lei, prices: outcome }) });
  if (r.calls) console.log(`De-listed prices: ${r.calls} API calls, ${r.found} found, ${r.notFound} not found, ${r.errors.length} errors${r.errors.length ? `: ${r.errors[0]}` : ''}`);
  return r.found;
}

// ADR-040. The trigger's name keeps this run from bringing up the splash screen (app.js).
const integrityReport = async () => integrity.report({ companies: await mcpServer.listCompanies(), codes: prices.enabled() ? await codesByLei() : new Map() });
let lastRequest = null;
async function requestMissing(leis, codes) {
  const out = { started: new Date().toISOString(), filings: null, prices: null };
  if (leis.length) {
    await backgroundJobs.refreshAll({ leis, refreshCompany, trigger: integrity.TRIGGER });
    const { companies, failed, errors } = backgroundJobs.refreshStatus.last;
    out.filings = { companies, failed, errors };
  }
  await updatePrices(integrity.TRIGGER, codes, { fillGaps: true });
  const p = prices.status.last;
  if (p && p.trigger === integrity.TRIGGER && p.started >= out.started) out.prices = { saved: p.saved, unavailable: p.unavailable, calls: p.calls, errors: p.errors };
  lastRequest = { ...out, finished: new Date().toISOString() };
}

// Watched companies' EODHD codes: Map(lei -> code), companies without a ticker left out. Read on every feed page,
// so kept a minute; a save from the page clears it (an MCP add_company shows within the minute).
let codesCache = null;
function codesByLei() {
  if (!codesCache || Date.now() - codesCache.at > 60 * 1000) {
    const map = mcpServer.listCompanies().then((list) => new Map(list.filter((c) => c.ticker).map((c) => [c.lei, prices.eodhdCode(c.ticker)])));
    codesCache = { at: Date.now(), map };
    map.catch(() => { if (codesCache && codesCache.map === map) codesCache = null; });
  }
  return codesCache.map;
}

// The watched company `?lei=` names, or null once refused: 400 for a malformed LEI, 404 for one not on the watchlist.
async function watchedCompany(req, res, parsed) {
  const lei = (parsed.searchParams.get('lei') || '').trim().toUpperCase();
  if (!LEI_RE.test(lei)) { sendJson(req, res, 400, { error: 'lei must be a 20-character LEI.' }); return null; }
  const company = (await mcpServer.listCompanies()).find((c) => c.lei === lei);
  if (!company) sendJson(req, res, 404, { error: 'That company is not on the watchlist.' });
  return company || null;
}

async function chartFor(company) {
  const code = company.lei ? company.ticker && prices.eodhdCode(company.ticker) : prices.INDEX_CODE;
  if (!code) return { dates: [], closes: [] };
  const from = market.yearsBefore(new Date().toISOString().slice(0, 10), 5);
  const [closes, splits] = await Promise.all([priceStore.series([code, prices.INDEX_CODE], from), priceStore.splitsFor([code])]);
  if (!closes.has(code)) return { dates: [], closes: [] };
  const own = market.splitAdjusted(closes.get(code), splits);
  const round = (list) => list.map((v) => (v === null ? null : Math.round(v * 10000) / 10000));
  const out = { dates: own.dates, closes: round(own.closes) };
  if (!company.lei) return out;
  if (closes.has(prices.INDEX_CODE)) out.index = market.align(closes.get(prices.INDEX_CODE), own.dates);
  const group = market.groupOf(company);
  // The averages come with the factor table; the chart does without one that couldn't be worked out.
  const { averages } = await mcpServer.factorTable().catch(() => ({ averages: new Map() }));
  if (averages.has(group)) out.average = { name: group, closes: market.align(averages.get(group), own.dates) };
  return out;
}

// Each report gets `price`: the close and move on its trading day (ADR-034), when stored.
async function attachPrices(reports) {
  if (!priceStore.enabled || !reports || !reports.length) return;
  try {
    const codes = await codesByLei();
    const keyOf = (r) => { const code = codes.get(r.lei); const day = code && prices.tradingDay(r.publishedAt); return day ? `${code}|${day}` : null; };
    const pairs = reports.map(keyOf).filter(Boolean).map((k) => { const [code, day] = k.split('|'); return { code, day }; });
    const found = await priceStore.reactions(pairs);
    for (const r of reports) { const k = keyOf(r); if (k && found.has(k)) r.price = found.get(k); }
  } catch (err) {
    console.error('Attaching prices failed:', err.message || err);
  }
}
// The splash covers the price step too: while it runs, `running` is its progress, labelled.
function refreshState() {
  const p = prices.status.running;
  const running = backgroundJobs.refreshStatus.running
    || (p && { step: 'prices', trigger: p.trigger, started: p.started, companies: p.total, done: p.done, failed: p.errors.length });
  return { ...backgroundJobs.refreshStatus, running, next: refreshSchedule ? refreshSchedule.next : null };
}
// The panel polls every 3 seconds; the build log and outdated statements change only when a run
// finishes, a filing fails or the panel acts, so they are read again then, or after 30 seconds.
let jobsCache = null;
function jobsDetails() {
  const e = backgroundJobs.esefStatus;
  const key = [e.last && e.last.finished, e.running && e.running.failed, e.running && e.running.built].join('|');
  if (jobsCache && jobsCache.key === key && Date.now() - jobsCache.at < 30 * 1000) return jobsCache.value;
  const value = (async () => {
    let failed = [];
    let outdated = [];
    if (statementsStore.enabled) {
      try {
        const names = Object.fromEntries([...(await delistedStore.list()).companies, ...await enabledCompanies()].map((c) => [c.lei, c.name || c.lei]));
        failed = (await buildLogStore.listLog({ status: 'failed' })).map((r) => ({ ...r, name: names[r.lei] || r.lei, url: r.filing_url }));
      } catch (err) {
        console.error('Loading the build log failed:', err.message || err);
      }
      try { outdated = await statementsStore.outdated(BUILDER_VERSION); } catch (err) { console.error('Loading outdated statements failed:', err.message || err); }
    }
    return { failed, outdated };
  })();
  jobsCache = { key, at: Date.now(), value };
  return value;
}
let buildNight = null; // set by startBackgroundJobs when builds are on
let runEsef = null;
async function enabledCompanies() {
  return watchlistStore.enabled ? (await watchlistStore.listCompanies()).filter((c) => c.enabled) : watchlist;
}
function startBackgroundJobs() {
  if (process.env.BACKGROUND_JOBS === '0' || process.env.NODE_TEST_CONTEXT) return;
  // ADR-031: the FCA filing refresh at startup (each redeploy) and 07:15 and 13:15 on weekdays; the page is
  // locked behind its splash screen while it runs.
  refreshSchedule = backgroundJobs.scheduleAt(['07:15', '13:15'], { weekdaysOnly: true }, () => refreshFilings('scheduled'));
  const startupRefresh = refreshFilings('startup').catch((err) => console.error('FCA refresh failed:', err.message || err));
  if (!statementsStore.enabled) return;
  // Starts a run before its first await (see buildAllEsef), so a caller's running check holds.
  // `refresh: false`: the caller recalculates the factors itself once its runs are done.
  runEsef = (trigger, { refresh = true, ...opts } = {}) => {
    const t = Date.now();
    return backgroundJobs.buildAllEsef({
      plan: mcpServer.extractionPlan,
      build: mcpServer.buildEsef,
      log: buildLogStore,
      trigger,
      version: BUILDER_VERSION,
      ...opts,
    }).then((r) => {
      if (r) console.log(`ESEF build (${trigger}): ${r.companies} companies, ${r.built} filings built, ${r.failed} failed, ${Math.round((Date.now() - t) / 1000)}s`);
      if (refresh && r && r.built) mcpServer.refreshFactors(); // ADR-037: on the new statements; not awaited
      return r;
    });
  };
  // At startup and 02:30: plan every company weekly, otherwise only those with new results or never planned
  // (backgroundJobs.planLeis); then rebuild statements and failures from an older builder, leaving out what already
  // failed with this one. Each built filing is saved before the next starts (by filing link). A Rebuild cut short by
  // a restart finishes here too.
  buildNight = async (trigger = 'nightly') => {
    const watched = (await enabledCompanies()).filter((c) => c.kind === 'company' && (c.country || 'GB') === 'GB'); // ADR-041
    const have = new Set(watched.map((c) => c.lei));
    const companies = [...watched, ...(await delistedStore.list()).companies.filter((c) => c.included && !have.has(c.lei))]; // ADR-049
    const names = Object.fromEntries(companies.map((c) => [c.lei, c.name || c.lei]));
    const all = companies.map((c) => c.lei);
    await statementsStore.ensureSchema();
    const [plannedAt, checkedAt] = await Promise.all([buildLogStore.getPlannedAt(), buildLogStore.getCheckedAt()]).catch(() => [null, null]);
    const plan = backgroundJobs.planLeis({
      leis: all,
      plannedAt,
      checkedAt,
      results: plannedAt ? await cacheStore.latestResults(all) : new Map(),
      unplanned: plannedAt ? await buildLogStore.unplannedLeis(all) : new Set(),
      readable: plannedAt ? new Set([
        ...(await buildLogStore.listLog({ status: 'needs_claude' })).filter((r) => isEsefUrl(r.filing_url)).map((r) => r.lei),
        ...(await buildLogStore.listLog({ status: 'plan_failed' })).map((r) => r.lei),
      ]) : new Set(),
    });
    // Share counts first: a few minutes, and the figures from every statement rest on them.
    const counts = await shareCounts.readNew(all, { cacheStore, whilePaused: backgroundJobs.whilePaused })
      .catch((err) => console.error("Couldn't read the share counts:", err.message || err)); // the builds go on without them
    if (counts && (counts.read || counts.unclear || counts.failed)) console.log(`Share counts (${trigger}): ${counts.read} read, ${counts.unclear} unclear, ${counts.failed} not downloaded`);
    if (counts && counts.read) mcpServer.refreshFactors();
    let built = 0;
    const planned = await runEsef(trigger, { leis: plan.leis, names, refresh: false });
    if (planned) {
      built += planned.built;
      await buildLogStore.setPlannedAt({ full: plan.full }).catch((err) => console.error("Couldn't record the build plan time:", err.message || err));
    }
    const targets = backgroundJobs.rebuildTargets({
      names,
      failed: await buildLogStore.listLog({ status: 'failed' }),
      outdated: await statementsStore.outdated(BUILDER_VERSION),
      failedNow: await buildLogStore.failedUrls(BUILDER_VERSION),
      version: BUILDER_VERSION,
    });
    if (targets.length) {
      const r = await runEsef(`${trigger} rebuild`, { names, targets, refresh: false });
      if (r) built += r.built;
    }
    if (built) mcpServer.refreshFactors(); // once for the night's builds
    // ADR-046: then the half-year reports, about 2,200 the first time (an hour or so); a restart carries on from there.
    const halves = await factorHistory.readHalfYears(all, { cacheStore, whilePaused: backgroundJobs.whilePaused });
    if (halves && (halves.read || halves.unreadable || halves.failed)) console.log(`Half-year reports (${trigger}): ${halves.read} read, ${halves.unreadable} without readable statements, ${halves.failed} not downloaded`);
    if (halves && halves.read) mcpServer.refreshFactors();
  };
  // After the startup refresh, so the plans read fresh filings from the cache.
  Promise.all([startupRefresh, buildLogStore.getPaused()
    .then((paused) => { if (paused) backgroundJobs.pauseEsef(); }, (err) => console.error("Couldn't read the build pause:", err.message || err))])
    .then(() => buildNight('startup'))
    .catch((err) => console.error('ESEF build failed:', err.message || err));
  esefSchedule = backgroundJobs.scheduleAt(['02:30'], {}, () => buildNight('nightly'));
}

server.listen(PORT, () => {
  console.log(`RNS Update running at http://localhost:${PORT}`);
  // MCP_ALLOW_WRITES (ADR-012): says whether Claude is offered save_figures.
  console.log(`MCP figure saving: ${mcpServer.writesAllowed() ? 'on' : 'off'}${mcpServer.writesAllowed() && !figuresStore.enabled ? ' (but no DATABASE_URL)' : ''}`);
  startBackgroundJobs();
  startDigestTimer();
});

// Not used by the app itself (nothing else requires this file) - only so
// test/subscriptionsApi.test.js can await the real `listening` event
// instead of guessing with a timeout before firing requests at it.
module.exports = { server };
