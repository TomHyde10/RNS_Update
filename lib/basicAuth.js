// HTTP Basic Auth gate for server.js, checked on every request.
//
// Disabled by default: with no APP_PASSWORD set, checkBasicAuth() always
// returns true (same "optional, zero setup" pattern as the rest of this
// app's env vars) - set APP_PASSWORD to actually require a login.
const crypto = require('crypto');

const REALM = 'RNS Update';

function isAuthConfigured() {
  return Boolean(process.env.APP_PASSWORD);
}

function parseBasicAuth(header) {
  if (!header || !header.startsWith('Basic ')) return null;
  try {
    const decoded = Buffer.from(header.slice('Basic '.length).trim(), 'base64').toString('utf8');
    const sep = decoded.indexOf(':');
    if (sep === -1) return null;
    return { username: decoded.slice(0, sep), password: decoded.slice(sep + 1) };
  } catch {
    return null;
  }
}

// Constant-time comparison. Both sides are hashed first so timingSafeEqual
// always gets equal-length inputs (it throws otherwise), which also keeps
// the expected value's length from leaking through response timing.
function safeEqual(a, b) {
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function checkBasicAuth(authorizationHeader) {
  if (!isAuthConfigured()) return true;

  const creds = parseBasicAuth(authorizationHeader);
  if (!creds) return false;

  const expectedUsername = process.env.APP_USERNAME || 'admin';
  // Both checked unconditionally - no early exit on a wrong username.
  const usernameOk = safeEqual(creds.username, expectedUsername);
  const passwordOk = safeEqual(creds.password, process.env.APP_PASSWORD);
  return usernameOk && passwordOk;
}

// Brute-force throttle: after MAX_FAILURES wrong logins from one client
// within WINDOW_MS, that client gets 429 until the window has passed.
// Only attempts that actually sent credentials count, so a browser's first
// credential-less request doesn't use up the allowance.
const MAX_FAILURES = 10;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_TRACKED = 10000;
const failures = new Map(); // client -> { count, first }

// Northflank's proxy appends the caller's address to X-Forwarded-For, so the
// rightmost entry is the one a client can't forge.
// shortcut: assumes exactly one proxy in front of the app; with a CDN in
// front too, the rightmost entry is the CDN's, so clients sharing an edge
// share an allowance. Revisit if a CDN is added.
function clientKey(req) {
  const forwarded = (req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  return forwarded.length ? forwarded[forwarded.length - 1] : (req.socket && req.socket.remoteAddress) || 'unknown';
}

function entryFor(client, now) {
  const entry = failures.get(client);
  if (entry && now - entry.first >= WINDOW_MS) {
    failures.delete(client);
    return null;
  }
  return entry || null;
}

// Seconds until the client may try again, or 0 if it isn't blocked.
function retryAfterSeconds(client, now = Date.now()) {
  const entry = entryFor(client, now);
  return entry && entry.count >= MAX_FAILURES ? Math.ceil((entry.first + WINDOW_MS - now) / 1000) : 0;
}

function recordFailure(client, now = Date.now()) {
  const entry = entryFor(client, now);
  if (entry) {
    entry.count += 1;
    return;
  }
  // Bounded so a flood of distinct addresses can't grow this without limit.
  if (failures.size >= MAX_TRACKED) failures.delete(failures.keys().next().value);
  failures.set(client, { count: 1, first: now });
}

function recordSuccess(client) {
  failures.delete(client);
}

module.exports = { isAuthConfigured, checkBasicAuth, REALM, clientKey, retryAfterSeconds, recordFailure, recordSuccess, MAX_FAILURES };
