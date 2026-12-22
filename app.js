const STORAGE_KEY = 'rns-watchlist';
const SETTINGS_KEY = 'rns-settings';
const SEEN_KEY = 'rns-seen-reports';
const THEME_KEY = 'rns-theme';
const LEI_RE = /^[A-Z0-9]{20}$/;
// Same rule as lib/ticker.js (ADR-009).
const TICKER_RE = /^[A-Z0-9.]{1,12}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DEFAULT_CATEGORIES = ['Half-year Financial Report', 'Annual Financial Report'];
// Seen keys kept in this browser when there's no database. The feed now
// loads every filing type (ADR-008), so a 90-day window for ~25 trusts can
// hold well over a thousand filings; a smaller cap would forget older ones
// and show them as new again.
const MAX_SEEN = 5000;
const THEME_OPTIONS = ['auto', 'light', 'dark'];
const DAY_OPTIONS = [1, 7, 14, 30, 90, 180, 365, 730, 1825];
const DEFAULT_DAYS = 30;
const DEFAULT_COMPANY_DAYS = 365;
// EU filings are annual and half-year reports only, so a shorter period is mostly empty.
const DEFAULT_EU_DAYS = 365;
// A company's own page loads all five years at once: its chart marks filings across them.
const COMPANY_DAYS = 1825;
// Rows drawn at a time; five years of filings is tens of thousands.
const RENDER_STEP = 300;

function periodLabel(days) {
  if (days === 1) return 'last 24 hours';
  if (days === 180) return 'last 6 months';
  if (days === 365) return 'last 12 months';
  if (days % 365 === 0) return `last ${days / 365} years`;
  return `last ${days} days`;
}

// Filing types, one list for companies and trusts (ADR-038). "Other" is everything the rest don't claim; a name not
// seen in the 2026-12-19 survey is a guess at an RNS type, and a wrong one never matches. NAV filings never arrive
// (left out by the server, ADR-003).
const TYPES = [
  { id: 'all', label: 'All types' },
  { id: 'results', label: 'Results', categories: ['Annual Financial Report', 'Half-year Financial Report', 'Final Results', 'Preliminary Results', 'Interim Results', '1st Quarter Results', '3rd Quarter Results', 'Quarterly Results', 'Notice of Results'] },
  { id: 'trading', label: 'Trading updates', categories: ['Trading Statement', 'Strategy/Company/ Operations Update', 'Interim Management Statement', 'Drilling/Production Report'] },
  { id: 'dividends', label: 'Dividends', categories: ['Dividend Declaration'] },
  { id: 'deals', label: 'Deals', categories: ['Acquisition', 'Disposal', 'Agreement', 'Offer for', 'Statement re Possible Offer', 'Scheme of Arrangement', 'Rule 2.7 Announcement', 'Form 8 (Opening Position Disclosure)', 'Form 8 (DD)'] },
  { id: 'board', label: 'Board', categories: ['Directorate change', 'Director Declaration', 'Company Secretary Change'] },
  { id: 'portfolio', label: 'Portfolio', categories: ['Portfolio Update', 'Geographical Distribution'] },
  { id: 'other', label: 'Other' },
];
const CHART_TYPES = new Set(['results', 'trading', 'dividends', 'deals', 'board']);
// Left out unless "Show routine filings" is ticked: buybacks alone are most of a big company's filings.
const ROUTINE = ['transaction in own shares', 'total voting rights', 'director/pdmr shareholding'];
const TYPE_LABELS = {
  'annual financial report': 'Annual report', 'half-year financial report': 'Half-year results', 'interim results': 'Half-year results',
  'preliminary results': 'Full-year results', 'final results': 'Full-year results', 'notice of results': 'Notice of results',
  'trading statement': 'Trading update', 'strategy/company/ operations update': 'Company update', 'dividend declaration': 'Dividend',
  'directorate change': 'Board change', 'portfolio update': 'Portfolio', 'geographical distribution': 'Portfolio',
  'director/pdmr shareholding': 'Director dealing', 'transaction in own shares': 'Buyback', 'total voting rights': 'Voting rights',
  miscellaneous: 'Other', 'doc re.': 'Document',
};
const KINDS = { trust: { one: 'trust', many: 'trusts' }, company: { one: 'company', many: 'companies' } };
const ROUTINE_KEY = 'rns-show-routine';
function kindOf(company) {
  return company && company.kind === 'company' ? 'company' : 'trust';
}
function showRoutine() {
  return localStorage.getItem(ROUTINE_KEY) === '1';
}
const isRoutine = (filing) => ROUTINE.includes((filing.category || '').toLowerCase());
const lower = (s) => String(s || '').toLowerCase();
const typeOf = (category) => (TYPES.find((t) => t.categories && t.categories.some((x) => lower(x) === lower(category))) || { id: 'other' }).id;
const typeLabel = (category) => TYPE_LABELS[lower(category)] || category || 'Filing';

// Where the watchlist actually lives: 'server' once DATABASE_URL is set on
// this deployment (shared across every visitor, survives everything - see
// lib/watchlistStore.js), or 'local' (this browser's localStorage only)
// otherwise. Decided once at startup by initWatchlist() below.
// loadWatchlist() itself stays a plain synchronous read of this in-memory
// cache regardless of backend, so the many existing call sites throughout
// this file don't need to change - only the handful of functions that
// populate or persist it do (this block, plus initWatchlist()).
let watchlistCache = [];
// LEI -> default ticker from config/tickers.js (via /api/watchlist), used
// when a company's own ticker is blank.
let defaultTickers = {};
// ADR-037: drafted GICS sectors by LEI (config/sectors.js) and the 11 sector names, from /api/watchlist.
let defaultSectors = {};
let SECTORS = [];
let watchlistBackend = 'local';

function loadWatchlist() {
  return watchlistCache;
}

// Drops entries left over from before the ISIN->LEI rename (they carry an
// `isin` field instead of `lei` and would otherwise render as
// "(undefined)" with no way to recover the LEI automatically) or any other
// entry missing a validly-formed LEI.
function cleanWatchlist(list) {
  return Array.isArray(list) ? list.filter((c) => c && typeof c.lei === 'string' && LEI_RE.test(c.lei.toUpperCase())) : [];
}

function loadWatchlistFromLocalStorage() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return cleanWatchlist(raw ? JSON.parse(raw) : []);
  } catch {
    return [];
  }
}

// Every caller loads the list, changes it and passes the whole list here; this is the only backend-aware step.
// serverLeis: the LEIs the server last had from this page. Only those the user removed are sent as `removed`,
// so a company added elsewhere since the page loaded (Claude's add_company) isn't deleted by this page's save.
let serverLeis = new Set();
let watchlistSaving = Promise.resolve();
let watchlistError = ''; // shown at the top until a save works
// Resolves to '' once saved, or what went wrong. `quiet`: the caller undoes the change and says so itself.
function saveWatchlist(list, { quiet = false } = {}) {
  watchlistCache = list;
  if (watchlistBackend === 'server') {
    // One save at a time, each sending the list as it is by then, so an older save can't land after a newer one.
    // serverLeis moves on only when a save works, so the next save sends a failed one's removals again.
    watchlistSaving = watchlistSaving.then(async () => {
      const keep = new Set(watchlistCache.map((c) => c.lei));
      const removed = [...serverLeis].filter((lei) => !keep.has(lei));
      const res = await fetch('/api/companies', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ companies: watchlistCache, removed }) });
      if (!res.ok) throw new Error((await parseJsonResponse(res)).data.error || `status ${res.status}`);
      serverLeis = keep;
      if (watchlistError) showNotice('');
      watchlistError = '';
      return '';
    }).catch((err) => {
      const reason = `${String(err.message || err).replace(/\.$/, '')}.`;
      if (!quiet) {
        watchlistError = `Watchlist not saved: ${reason} Your next change will try again.`;
        showNotice(watchlistError);
      }
      return reason;
    });
  } else {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  }
  // Keeps an active push subscription's server-side prefs (see
  // maybeSyncPushSubscription() further down) matching whichever companies
  // are actually watched - not awaited, since neither this function nor any
  // of its many callers (add/rename/toggle/remove/bulk-add/import) should
  // ever block on a push re-sync.
  maybeSyncPushSubscription();
  return watchlistBackend === 'server' ? watchlistSaving : Promise.resolve('');
}

// Decides which backend the watchlist lives in and populates the initial
// in-memory cache from it, then merges in the server's default companies
// (see mergeDefaultsIntoWatchlist below) exactly as before.
async function initWatchlist() {
  try {
    const res = await fetch('/api/companies');
    const { ok, data } = await parseJsonResponse(res);
    if (ok && data.enabled) {
      watchlistBackend = 'server';
      watchlistCache = cleanWatchlist(data.companies);
      serverLeis = new Set(watchlistCache.map((c) => c.lei));

      // First time this deployment's database is used, migrate whatever
      // this browser already had in localStorage instead of silently
      // starting the shared list empty.
      if (watchlistCache.length === 0) {
        const local = loadWatchlistFromLocalStorage();
        if (local.length > 0) saveWatchlist(local);
      }
    } else {
      watchlistBackend = 'local';
      watchlistCache = loadWatchlistFromLocalStorage();
    }
  } catch {
    watchlistBackend = 'local';
    watchlistCache = loadWatchlistFromLocalStorage();
  }

  await mergeDefaultsIntoWatchlist();
}

// Loads default tickers, and seeds an empty watchlist with the server's
// default companies (config/watchlist.js, via /api/watchlist). Only an empty
// list is seeded, so a company removed in the page stays removed. If the
// fetch fails, this just leaves the watchlist as initWatchlist() already
// found it.
async function mergeDefaultsIntoWatchlist() {
  try {
    const res = await fetch('/api/watchlist');
    if (!res.ok) return;

    const data = await res.json();
    if (data.tickers && typeof data.tickers === 'object') {
      defaultTickers = Object.fromEntries(Object.entries(data.tickers)
        .filter(([lei, t]) => LEI_RE.test(lei) && typeof t === 'string' && TICKER_RE.test(t)));
    }
    if (data.sectors && typeof data.sectors === 'object') defaultSectors = data.sectors;
    if (Array.isArray(data.sectorList)) SECTORS = data.sectorList.filter((s) => typeof s === 'string');
    const companies = Array.isArray(data.companies) ? data.companies : [];
    const defaults = companies
      .filter((c) => c && typeof c.lei === 'string' && LEI_RE.test(c.lei.toUpperCase()))
      .map((c) => ({ lei: c.lei.toUpperCase(), name: (c.name || '').trim() }));

    if (loadWatchlist().length === 0 && defaults.length) saveWatchlist(defaults);
  } catch {
    // Leave the watchlist as-is - proceed with whatever's already there.
  }
}

function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    const days = parseInt(parsed.days, 10);
    const categories = Array.isArray(parsed.categories) && parsed.categories.length ? parsed.categories : DEFAULT_CATEGORIES;
    const keyword = typeof parsed.keyword === 'string' ? parsed.keyword.trim() : '';
    return { days: parseDays(days, DEFAULT_DAYS), categories, keyword };
  } catch {
    return { days: DEFAULT_DAYS, categories: DEFAULT_CATEGORIES, keyword: '' };
  }
}

function saveSettings(settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  // Same reasoning as saveWatchlist()'s own call - a push subscription's
  // stored categories/keyword travel with it, not just the companies
  // watched.
  maybeSyncPushSubscription();
}

// Tracks which reports have already been shown, so a later load can flag
// only genuinely new ones instead of re-highlighting the whole list every
// time. Keyed by the report's own id when present, falling back to a
// composite of fields that should be stable for the same filing.
function reportKey(r) {
  return r.id || `${r.lei}|${r.title}|${r.publishedAt}`;
}

// Where "seen" state actually lives: 'server' once DATABASE_URL is set on
// this deployment (shared across every visitor, so a "New" badge reflects
// what the team has seen, not just this one browser - see
// lib/seenStore.js), or 'local' (this browser's localStorage only)
// otherwise. Decided once at startup by initSeenBackend() below, unlike
// the watchlist there's no in-memory cache to keep in sync - loadSeen()/
// saveSeen() are only ever used from the async feed loads, so
// they can just stay async themselves rather than needing that pattern.
let seenBackend = 'local';

async function initSeenBackend() {
  try {
    const res = await fetch('/api/seen');
    const { ok, data } = await parseJsonResponse(res);
    seenBackend = ok && data.enabled ? 'server' : 'local';
  } catch {
    seenBackend = 'local';
  }
}

function loadSeenFromLocalStorage() {
  try {
    const raw = localStorage.getItem(SEEN_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

async function loadSeen() {
  if (seenBackend !== 'server') return loadSeenFromLocalStorage();
  try {
    const res = await fetch('/api/seen');
    const { ok, data } = await parseJsonResponse(res);
    if (ok) return new Set(data.keys);
  } catch {
    // A transient network hiccup shouldn't make everything look "new" -
    // fall back to whatever this browser already has cached locally.
  }
  return loadSeenFromLocalStorage();
}

// `newKeys` is just the reports currently on screen, not an accumulated
// history - additive either way (server: INSERT ... ON CONFLICT DO
// NOTHING; local: merged into `previousSet`, then capped) - so the caller
// never has to compute the full merged set itself.
async function saveSeen(newKeys, previousSet) {
  if (seenBackend === 'server') {
    if (newKeys.length === 0) return;
    try {
      await fetch('/api/seen', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keys: newKeys }),
      });
    } catch (err) {
      console.error('Failed to save seen reports:', err);
    }
    return;
  }

  const merged = new Set(previousSet);
  for (const key of newKeys) merged.add(key);
  // Cap so this can't grow unbounded over months of use - Set iteration
  // preserves insertion order, so slicing from the end keeps the most
  // recently seen entries.
  localStorage.setItem(SEEN_KEY, JSON.stringify([...merged].slice(-MAX_SEEN)));
}

function loadTheme() {
  const t = localStorage.getItem(THEME_KEY);
  return THEME_OPTIONS.includes(t) ? t : 'auto';
}

function applyTheme(theme) {
  if (theme === 'auto') {
    document.documentElement.removeAttribute('data-theme');
  } else {
    document.documentElement.setAttribute('data-theme', theme);
  }
}

function initTheme() {
  const select = document.getElementById('theme-select');
  const theme = loadTheme();
  select.value = theme;
  applyTheme(theme);
  select.addEventListener('change', () => {
    localStorage.setItem(THEME_KEY, select.value);
    applyTheme(select.value);
  });
}

// Drag handle between the sidebar and the reports table - width is a CSS
// custom property on .layout (see style.css) rather than a class/inline
// width on .sidebar itself, so both the sidebar and the drag handle's own
// grid column move together from one source of truth. Persisted per
// Reads a fetch Response as JSON, but tolerates a body that isn't valid
// JSON (a plain-text 404 from a route that doesn't exist - e.g. a dev
// server running stale code - or an HTML error page from a proxy in front
// of the real deployment) instead of letting JSON.parse throw a cryptic
// "Unexpected token" SyntaxError. Callers get the HTTP status either way, so
// existing `if (!ok) ...data.error...` checks keep working unchanged.
async function parseJsonResponse(res) {
  const text = await res.text();
  try {
    return { ok: res.ok, status: res.status, data: text ? JSON.parse(text) : {} };
  } catch {
    const snippet = text.trim().slice(0, 200) || '(empty response)';
    throw new Error(`Server returned ${res.status}${res.statusText ? ` ${res.statusText}` : ''}: ${snippet}`);
  }
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

// Report URLs come from NSM data, and escapeHtml() alone doesn't stop a
// `javascript:` URL in an href from running script when clicked - so only
// http(s) links are ever rendered as links. Returns null otherwise.
function safeHref(url) {
  if (!url) return null;
  try {
    const parsed = new URL(url, window.location.href);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
}

// A company can be temporarily excluded from searches (the checkbox in
// renderEditCompanyList()) without removing it from the watchlist - useful
// for pausing a company you don't want to lose track of entirely. Absent
// `enabled` (every entry saved before this feature existed) counts as
// enabled, so existing watchlists aren't silently emptied.
function isCompanyEnabled(company) {
  return company.enabled !== false;
}

function normaliseTicker(value) {
  const t = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return TICKER_RE.test(t) ? t : '';
}

// The company's own ticker, else the default; '' if neither.
function tickerFor(lei) {
  const company = loadWatchlist().find((c) => c.lei === lei);
  return normaliseTicker(company && company.ticker) || defaultTickers[lei] || '';
}

// The editable fields of a watchlist entry, cleaned the same way from an edit or an import. `group` is a free-text
// tag (e.g. "Income trusts") for filtering, not a separate list; '' shows as "Ungrouped". Absent `enabled` stays
// absent, which counts as enabled.
function cleanFields(patch) {
  const out = {};
  if ('name' in patch) out.name = String(patch.name || '').trim();
  if ('ticker' in patch) out.ticker = normaliseTicker(patch.ticker);
  if ('group' in patch) out.group = String(patch.group || '').trim().slice(0, 100);
  if ('sector' in patch) out.sector = SECTORS.includes(patch.sector) ? patch.sector : '';
  if ('starred' in patch) out.starred = Boolean(patch.starred);
  if ('enabled' in patch && patch.enabled !== undefined) out.enabled = patch.enabled !== false;
  return out;
}

// Changes one company's fields and saves; returns the company as stored (so an input can show what was kept).
function updateCompany(lei, patch) {
  const watchlist = loadWatchlist();
  const company = watchlist.find((c) => c.lei === lei);
  if (!company) return null;
  Object.assign(company, cleanFields(patch));
  saveWatchlist(watchlist);
  return company;
}

// Every distinct non-empty group currently in use, sorted - drives both the
// Edit companies datalist (so retyping an existing group name is a matter
// of autocomplete, not remembering the exact spelling) and the report
// list's Group filter dropdown.
function getGroups() {
  const groups = new Set();
  for (const c of loadWatchlist()) {
    if (c.group && c.group.trim()) groups.add(c.group.trim());
  }
  return [...groups].sort((a, b) => a.localeCompare(b));
}

// GICS sector (ADR-037): the company's own, else the drafted default, else Financials for a trust.
function sectorOf(company) {
  if (!company) return '';
  return company.sector || defaultSectors[company.lei] || (kindOf(company) === 'company' ? '' : 'Financials');
}
// The Edit companies overlay is the only place the watchlist is shown or
// managed - one row per company with a checkbox (include/exclude from
// searches, greyed out when off), an editable name field (renaming wasn't
// possible at all before - only add/remove), the LEI for reference, and
// the history/remove actions.
function renderEditCompanyList() {
  const listEl = document.getElementById('edit-company-list');
  const filterText = document.getElementById('edit-company-filter').value.trim().toLowerCase();
  const fullWatchlist = loadWatchlist();
  const watchlist = filterText
    ? fullWatchlist.filter((c) => displayName(c.lei, c.name).toLowerCase().includes(filterText) || c.lei.toLowerCase().includes(filterText)
      || tickerFor(c.lei).toLowerCase().includes(filterText))
    : fullWatchlist;

  document.querySelector('#edit-company-tabs [data-list=active] span').textContent = fullWatchlist.length;
  listEl.innerHTML = '';
  if (fullWatchlist.length === 0) {
    listEl.innerHTML = '<li class="hint">No companies yet. Add one from the Companies page.</li>';
    return;
  }
  if (watchlist.length === 0) {
    listEl.innerHTML = '<li class="hint">No companies match your filter.</li>';
    return;
  }

  const groupOptions = getGroups();
  const groupListId = 'edit-company-group-options';
  let datalistEl = document.getElementById(groupListId);
  if (!datalistEl) {
    datalistEl = document.createElement('datalist');
    datalistEl.id = groupListId;
    document.body.appendChild(datalistEl);
  }
  datalistEl.innerHTML = groupOptions.map((g) => `<option value="${escapeHtml(g)}"></option>`).join('');

  for (const company of watchlist) {
    const enabled = isCompanyEnabled(company);
    const li = document.createElement('li');
    li.className = enabled ? 'edit-company-row' : 'edit-company-row is-disabled';
    li.innerHTML = `
      <input type="checkbox" class="edit-company-toggle" data-lei="${escapeHtml(company.lei)}" ${enabled ? 'checked' : ''} aria-label="Include in searches" title="Include in searches" />
      <input type="text" class="edit-company-name" data-lei="${escapeHtml(company.lei)}" placeholder="${escapeHtml(displayName(company.lei))}" value="${escapeHtml(company.name || '')}" aria-label="Name" title="Name - leave empty to use the FCA's" />
      <input type="text" class="edit-company-ticker" data-lei="${escapeHtml(company.lei)}" placeholder="${escapeHtml(defaultTickers[company.lei] || 'Ticker')}" aria-label="Ticker" title="LSE ticker - shown in the watchlist and matched by search" maxlength="12" value="${escapeHtml(normaliseTicker(company.ticker))}" />
      <input type="text" class="edit-company-group" data-lei="${escapeHtml(company.lei)}" list="${groupListId}" placeholder="Group…" title="Sector/portfolio group - used to filter the report list and build views" value="${escapeHtml(company.group || '')}" />
      <select class="edit-company-sector" data-lei="${escapeHtml(company.lei)}" aria-label="GICS sector" title="GICS sector - leave on Default to use the drafted one">
        <option value="">Default${sectorOf({ ...company, sector: '' }) ? `: ${escapeHtml(sectorOf({ ...company, sector: '' }))}` : ''}</option>
        ${SECTORS.map((s) => `<option value="${escapeHtml(s)}"${company.sector === s ? ' selected' : ''}>${escapeHtml(s)}</option>`).join('')}
      </select>
      <span class="lei">${escapeHtml(company.lei)}</span>
      <button type="button" class="history-company" data-lei="${escapeHtml(company.lei)}" data-name="${escapeHtml(displayName(company.lei, company.name))}" aria-label="Filing history" title="Filing history">&#128337;</button>
      ${delisted && kindOf(company) === 'company' && (company.country || 'GB') === 'GB' ? `<button type="button" class="delist-company" data-lei="${escapeHtml(company.lei)}" aria-label="Move ${escapeHtml(displayName(company.lei, company.name))} to de-listed" title="Move to de-listed">&#8615;</button>` : ''}
      <button type="button" class="remove-company" data-lei="${escapeHtml(company.lei)}" aria-label="Remove ${escapeHtml(displayName(company.lei, company.name))}" title="Remove">&times;</button>
    `;
    listEl.appendChild(li);
  }

  listEl.querySelectorAll('.edit-company-toggle').forEach((checkbox) => {
    checkbox.addEventListener('change', () => {
      updateCompany(checkbox.dataset.lei, { enabled: checkbox.checked });
      checkbox.closest('.edit-company-row').classList.toggle('is-disabled', !checkbox.checked);
      loadFeed();
    });
  });

  listEl.querySelectorAll('.edit-company-name').forEach((input) => {
    input.addEventListener('change', () => {
      updateCompany(input.dataset.lei, { name: input.value });
      renderAll();
    });
  });

  listEl.querySelectorAll('.edit-company-ticker').forEach((input) => {
    input.addEventListener('change', () => {
      input.value = (updateCompany(input.dataset.lei, { ticker: input.value }) || {}).ticker || '';
      renderAll();
    });
  });

  listEl.querySelectorAll('.edit-company-sector').forEach((select) => {
    select.addEventListener('change', () => {
      updateCompany(select.dataset.lei, { sector: select.value });
      renderAll();
    });
  });

  listEl.querySelectorAll('.edit-company-group').forEach((input) => {
    input.addEventListener('change', () => {
      updateCompany(input.dataset.lei, { group: input.value });
      renderAll();
    });
  });

  listEl.querySelectorAll('.remove-company').forEach((btn) => {
    btn.addEventListener('click', () => removeCompany(btn.dataset.lei));
  });

  listEl.querySelectorAll('.delist-company').forEach((btn) => {
    btn.addEventListener('click', () => delistCompany(btn.dataset.lei));
  });

  listEl.querySelectorAll('.history-company').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById('edit-company-overlay').hidden = true;
      navigate(pageHref({ trust: btn.dataset.lei, tab: 'filings' }));
    });
  });
}

// Companies that have left the market (ADR-049), for the factor history only: their own list from /api/delisted, null
// without a database.
let delisted = null;
let delistedShown = false; // which list Edit companies shows
async function changeDelisted(change) {
  const statusEl = document.getElementById('delisted-status');
  statusEl.hidden = true;
  let saved = false;
  try {
    const res = await fetch('/api/delisted', change && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change) });
    const { ok, data } = await parseJsonResponse(res);
    if (!ok) throw new Error(data.error || "Couldn't save that change.");
    delisted = data.enabled ? data : null;
    saved = true;
  } catch (err) {
    statusEl.textContent = friendlyError(err.message || String(err));
    statusEl.hidden = false;
  }
  renderDelisted(); // after a failure too, so the controls show what is stored
  return saved;
}

// What was found for one: what is missing first, as that is what needs a look.
function delistedNote(c) {
  if (loadWatchlist().some((w) => w.lei === c.lei)) return 'Still in the active list, so it counts there';
  if (!c.last_day) return 'Add its last trading day';
  if (!c.ticker) return 'Add its ticker';
  if (!c.prices) return c.included ? 'Prices not looked for yet' : 'Not looked for';
  if (c.prices.error) return `Not counted: ${c.prices.error}`;
  return `Prices to ${shortDate(c.prices.last)} · ${c.reports ? `${c.reports} report${c.reports === 1 ? '' : 's'} read` : 'no reports read yet'}`;
}

function renderDelisted() {
  document.getElementById('add-kind-delisted').hidden = !delisted;
  document.getElementById('edit-company-tabs').hidden = !delisted;
  const showing = Boolean(delisted) && delistedShown;
  document.getElementById('delisted').hidden = !showing;
  for (const id of ['edit-company-list', 'watchlist-io']) document.getElementById(id).hidden = showing;
  for (const b of document.querySelectorAll('#edit-company-tabs button')) b.setAttribute('aria-pressed', String((b.dataset.list === 'delisted') === showing));
  if (!delisted) return;
  const q = document.getElementById('edit-company-filter').value.trim().toLowerCase();
  const shown = delisted.companies.filter((c) => !q || [c.name, c.ticker, c.lei].some((v) => v.toLowerCase().includes(q)));
  document.getElementById('delisted-count').textContent = delisted.companies.length;
  document.getElementById('delisted-included').checked = delisted.included;
  const list = document.getElementById('delisted-list');
  const focused = list.contains(document.activeElement) && document.activeElement.dataset.field;
  const focusedLei = focused && document.activeElement.closest('li').dataset.lei;
  list.innerHTML = shown.map((c) => {
    const name = escapeHtml(c.name || c.lei);
    return `<li class="edit-company-row delisted-row${c.included ? '' : ' is-disabled'}" data-lei="${escapeHtml(c.lei)}">
      <input type="checkbox" class="edit-company-toggle" data-field="included" ${c.included ? 'checked' : ''} aria-label="Include ${name}" title="Include in the factor history" />
      <span class="delisted-name"><span>${name}</span><span class="hint${c.prices && c.prices.error ? ' delisted-missing' : ''}">${escapeHtml(delistedNote(c))}</span></span>
      <input type="text" class="edit-company-ticker" data-field="ticker" value="${escapeHtml(c.ticker)}" placeholder="Ticker" aria-label="Ticker of ${name}" title="Its London ticker when it left" maxlength="12" />
      <select class="edit-company-sector" data-field="sector" aria-label="GICS sector of ${name}">
        ${c.sector ? '' : '<option value="">Sector…</option>'}${SECTORS.map((s) => `<option${c.sector === s ? ' selected' : ''}>${escapeHtml(s)}</option>`).join('')}
      </select>
      <input type="date" class="delisted-day" data-field="last_day" value="${escapeHtml(c.last_day || '')}" aria-label="Last trading day of ${name}" title="Last trading day" />
      ${c.drafted ? '<span class="delisted-gap"></span>' : `<button type="button" class="remove-company" aria-label="Remove ${name}" title="Remove">&times;</button>`}
    </li>`;
  }).join('') || '<li class="hint">No de-listed companies match your filter.</li>';
  const back = focused && list.querySelector(`li[data-lei="${focusedLei}"] [data-field="${focused}"]`);
  if (back) back.focus();
}

document.getElementById('edit-company-tabs').addEventListener('click', (e) => {
  const button = e.target.closest('button');
  if (!button) return;
  delistedShown = button.dataset.list === 'delisted';
  document.getElementById('watchlist-io-status').hidden = true;
  renderDelisted();
});
document.getElementById('delisted-included').addEventListener('change', (e) => changeDelisted({ included: e.target.checked }));
document.getElementById('delisted-list').addEventListener('change', (e) => {
  const { field } = e.target.dataset;
  changeDelisted({ company: { lei: e.target.closest('li').dataset.lei, [field]: field === 'included' ? e.target.checked : e.target.value } });
});
document.getElementById('delisted-list').addEventListener('click', (e) => {
  if (e.target.closest('.remove-company')) changeDelisted({ remove: e.target.closest('li').dataset.lei });
});

async function delistCompany(lei) {
  const company = loadWatchlist().find((c) => c.lei === lei);
  if (!window.confirm(`Move ${displayName(lei, company.name)} to de-listed companies? It leaves your lists and alerts, and stays in the factor history up to its last trading day.`)) return;
  if (await changeDelisted({ move: lei })) removeCompany(lei);
  else window.alert(document.getElementById('delisted-status').textContent);
}

function removeCompany(lei) {
  saveWatchlist(loadWatchlist().filter((c) => c.lei !== lei));
  renderEditCompanyList();
  if (state.trust === lei) navigate(pageHref({}));
  loadFeed();
}

// Added without a ticker or date: those go in its row in Edit companies. Returns how many were new.
function addDelisted(companies) {
  const have = new Set(delisted.companies.map((c) => c.lei));
  const fresh = companies.filter((c) => !have.has(c.lei));
  (async () => { for (const c of fresh) await changeDelisted({ company: c }); })();
  return fresh.length;
}
const DELISTED_NEXT = 'give the ticker, sector and last trading day in Edit companies';

function addCompany(lei, name, kind) {
  const errorEl = document.getElementById('lei-error');
  const normalisedLei = lei.trim().toUpperCase();

  if (!LEI_RE.test(normalisedLei)) {
    errorEl.textContent = 'That doesn\'t look like a valid LEI (20 letters/digits, e.g. 549300UC0QPP7Y0W8056).';
    errorEl.hidden = false;
    return false;
  }

  if (kind === 'delisted') {
    const added = addDelisted([{ lei: normalisedLei, name: name.trim() }]) > 0;
    errorEl.textContent = 'That LEI is already in your de-listed companies.';
    errorEl.hidden = added;
    return added;
  }

  const watchlist = loadWatchlist();
  const existing = watchlist.find((c) => c.lei === normalisedLei);
  if (existing && kindOf(existing) === kind) {
    errorEl.textContent = `That LEI is already in your ${KINDS[kind].many}.`;
    errorEl.hidden = false;
    return false;
  }
  if (existing) {
    const label = existing.name || name.trim() || normalisedLei;
    if (!window.confirm(`${label} is already watched as a ${KINDS[kindOf(existing)].one}. Move it to ${KINDS[kind].many}?`)) return false;
    existing.kind = kind;
    errorEl.hidden = true;
    saveWatchlist(watchlist);
    renderEditCompanyList();
    return true;
  }

  errorEl.hidden = true;
  watchlist.push({ lei: normalisedLei, name: name.trim(), kind });
  saveWatchlist(watchlist);
  renderEditCompanyList();
  return true;
}

// Finds every 20-character LEI-shaped token in pasted text, ignoring
// anything else around it (so a pasted spreadsheet column, a comma/newline
// separated list, or free text mentioning LEIs all work the same way) -
// the \b boundaries stop this from matching the first 20 characters of a
// longer alphanumeric run.
function extractLeis(text) {
  const matches = text.toUpperCase().match(/\b[A-Z0-9]{20}\b/g) || [];
  return [...new Set(matches.filter((s) => LEI_RE.test(s)))];
}

function bulkAddCompanies(text, kind) {
  const statusEl = document.getElementById('bulk-add-status');
  const found = extractLeis(text);
  statusEl.hidden = false;

  if (found.length === 0) {
    statusEl.textContent = 'No valid LEIs found (20-character letters/digits).';
    return 0;
  }

  if (kind === 'delisted') {
    const added = addDelisted(found.map((lei) => ({ lei })));
    statusEl.textContent = added ? `Added ${added} de-listed. Now ${DELISTED_NEXT}.` : 'Already in your de-listed companies.';
    return added;
  }
  const watchlist = loadWatchlist();
  const existingLeis = new Set(watchlist.map((c) => c.lei));
  let added = 0;
  for (const lei of found) {
    if (!existingLeis.has(lei)) {
      watchlist.push({ lei, name: '', kind });
      existingLeis.add(lei);
      added++;
    }
  }

  saveWatchlist(watchlist);
  renderEditCompanyList();
  const skipped = found.length - added;
  statusEl.textContent = `Found ${found.length} LEI${found.length === 1 ? '' : 's'}, added ${added} new ${added === 1 ? KINDS[kind].one : KINDS[kind].many}${skipped ? ` (${skipped} already in your list)` : ''}.`;
  return added;
}

// Real Web Push notifications (lib/webPush.js, lib/pushStore.js,
// lib/sendPush.js, sw.js): this keeps working with the tab or even the whole browser closed, since
// delivery goes through the browser vendor's own push service and a
// service worker rather than this page's own JS. One subscription per
// browser, mirroring whatever companies (loadWatchlist()'s enabled
// entries) and categories/keyword (loadSettings()) are currently active -
// kept in sync via maybeSyncPushSubscription(), called from saveWatchlist()
// and saveSettings() above, rather than offering its own separate
// company/category picker.
//
// Deliberately no separate "is push on" flag in localStorage: whether this
// browser has push on is always re-derived from
// registration.pushManager.getSubscription() (a cheap local call, not a
// network round trip), so there's nothing here that can go stale relative
// to the browser's own real subscription state.

// Web Push's applicationServerKey wants the VAPID public key as a raw
// Uint8Array, not the base64url string /api/push/public-key returns -
// standard conversion snippet for this (there's no built-in browser API for
// it).
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function pushSupported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && typeof Notification !== 'undefined';
}

// Whether *this deployment* offers push at all (DATABASE_URL + VAPID keys
// configured - see server.js's GET /api/push/public-key), fetched once by
// initPushControl() at startup and cached here so maybeSyncPushSubscription()
// (fired on every watchlist/settings edit) can skip registering a service
// worker at all on a deployment that never offers push, instead of
// re-fetching this on every single edit.
let pushDeploymentEnabled = false;

let swRegistrationPromise = null;
function registerServiceWorker() {
  if (!pushSupported()) return Promise.resolve(null);
  if (!swRegistrationPromise) {
    swRegistrationPromise = navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.error('Service worker registration failed:', err);
      return null;
    });
  }
  return swRegistrationPromise;
}

// { enabled, publicKey } - `enabled` reflects both halves this deployment
// needs (DATABASE_URL for storage, VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY for
// sending - see server.js's GET /api/push/public-key).
async function fetchPushConfig() {
  try {
    const res = await fetch('/api/push/public-key');
    const { ok, data } = await parseJsonResponse(res);
    return ok ? { enabled: Boolean(data.enabled), publicKey: data.publicKey || null } : { enabled: false, publicKey: null };
  } catch {
    return { enabled: false, publicKey: null };
  }
}

// The prefs a push subscription is created/updated with - the current
// enabled watchlist's LEIs plus the stored categories/keyword. Those two are
// no longer editable since the feed redesign (ADR-008), so they keep
// whatever a browser last saved, else DEFAULT_CATEGORIES and no keyword.
function currentPushPrefs() {
  const leis = loadWatchlist().filter(isCompanyEnabled).map((c) => c.lei);
  const settings = loadSettings();
  return { leis, categories: settings.categories, keyword: settings.keyword };
}

// Guards against re-POSTing identical prefs on every call - compared
// against the last prefs snapshot actually sent (not persisted anywhere),
// so it's just a cheap short-circuit, never a second source of truth about
// whether push is on. `force` (used when a subscription is first created,
// in togglePush()) always sends, since there's nothing to compare against
// the very first time.
let lastSyncedPushPrefs = null;

async function syncPushSubscription(subscription, { force = false } = {}) {
  const prefs = currentPushPrefs();
  const serialized = JSON.stringify(prefs);
  if (!force && serialized === lastSyncedPushPrefs) return;
  try {
    await fetch('/api/push/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subscription: subscription.toJSON(), ...prefs }),
    });
    lastSyncedPushPrefs = serialized;
  } catch (err) {
    console.error('Failed to sync push subscription:', err);
  }
}

// Called after every watchlist/settings change (see saveWatchlist()/
// saveSettings() above) - debounced so a burst of edits (e.g. toggling
// several companies in a row in Edit companies, each of which calls
// saveWatchlist() separately) coalesces into one sync of the end state,
// not one network round trip per edit. A no-op unless this browser
// actually has a live subscription (re-checked fresh each time - see the
// note above on why there's no separate "is push on" flag to go stale).
let pushSyncTimer = null;
function maybeSyncPushSubscription() {
  if (!pushSupported() || !pushDeploymentEnabled) return;
  clearTimeout(pushSyncTimer);
  pushSyncTimer = setTimeout(async () => {
    const registration = await registerServiceWorker();
    if (!registration) return;
    const subscription = await registration.pushManager.getSubscription();
    updatePushToggleButton(Boolean(subscription)); // reflects a subscription that vanished browser-side (permission revoked, site data cleared) since this button was last updated
    if (subscription) syncPushSubscription(subscription);
  }, 500);
}

function updatePushToggleButton(enabled) {
  const btn = document.getElementById('push-toggle');
  btn.textContent = enabled ? 'Push notifications: on' : 'Push notifications: off';
  btn.classList.toggle('is-active', enabled);
  btn.title = enabled
    ? 'Push notifications are on for this browser - notifies for whatever the main list currently shows, even with this tab/browser closed. Click to turn off.'
    : 'Get a browser notification for new matching reports even when this tab (or browser) is closed.';
}

async function togglePush() {
  const btn = document.getElementById('push-toggle');
  btn.disabled = true;
  try {
    const registration = await registerServiceWorker();
    if (!registration) throw new Error('Service worker registration failed.');

    const existing = await registration.pushManager.getSubscription();
    if (existing) {
      await fetch('/api/push/subscribe', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: existing.endpoint }),
      }).catch(() => {});
      await existing.unsubscribe();
      lastSyncedPushPrefs = null;
      updatePushToggleButton(false);
      return;
    }

    if (Notification.permission === 'denied') {
      alert('Notifications are blocked for this site in your browser settings - allow them to enable push.');
      return;
    }

    const { enabled, publicKey } = await fetchPushConfig();
    if (!enabled || !publicKey) {
      alert("Push notifications aren't configured on this deployment yet.");
      return;
    }
    pushDeploymentEnabled = true;

    const permission = await Notification.requestPermission();
    if (permission !== 'granted') return;

    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
    await syncPushSubscription(subscription, { force: true });
    updatePushToggleButton(true);
  } catch (err) {
    console.error('Failed to toggle push notifications:', err);
    alert(`Couldn't change push notification settings: ${err.message || err}`);
  } finally {
    btn.disabled = false;
  }
}

// Shows/hides the header button based on both browser support and this
// deployment actually offering push (see fetchPushConfig()), and reflects
// whatever this browser's real subscription state already is - re-derived
// fresh from the browser itself (registration.pushManager.getSubscription()),
// not a locally-stored flag that could drift from it.
async function initPushControl() {
  const btn = document.getElementById('push-toggle');
  if (!pushSupported()) return;

  const { enabled } = await fetchPushConfig();
  if (!enabled) return;
  pushDeploymentEnabled = true;

  btn.hidden = false;
  btn.addEventListener('click', togglePush);

  const registration = await registerServiceWorker();
  if (!registration) return;
  const subscription = await registration.pushManager.getSubscription();
  updatePushToggleButton(Boolean(subscription));
  if (subscription) syncPushSubscription(subscription); // picks up any watchlist/settings changes made since this browser's last visit
}


function toCsvField(value) {
  let s = String(value == null ? '' : value);
  // Text that a spreadsheet would run as a formula (headlines, extra names) gets a leading quote; numbers stay numbers.
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function downloadBlob(content, mime, filename) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function exportCsv() {
  const filings = visibleFilings();
  if (filings.length === 0) return;

  const header = ['Company', 'Ticker', 'Title', 'Category', 'Published At', 'URL'];
  const rows = filings.map((r) => [
    displayName(r.lei, r.company),
    tickerFor(r.lei),
    r.title,
    r.category || '',
    r.publishedAt ? new Date(r.publishedAt).toLocaleString() : '',
    r.url || '',
  ].map(toCsvField).join(','));

  const csv = [header.join(','), ...rows].join('\n');
  downloadBlob(csv, 'text/csv;charset=utf-8', `rns-reports-${new Date().toISOString().slice(0, 10)}.csv`);
}

function exportWatchlist() {
  const watchlist = loadWatchlist();
  downloadBlob(
    JSON.stringify(watchlist, null, 2),
    'application/json',
    `rns-watchlist-${new Date().toISOString().slice(0, 10)}.json`
  );
}

async function importWatchlistFile(file) {
  const statusEl = document.getElementById('watchlist-io-status');
  statusEl.hidden = false;

  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed)) throw new Error('Expected a JSON array of {"lei", "name"} entries.');

    const valid = parsed
      .filter((c) => c && typeof c.lei === 'string' && LEI_RE.test(c.lei.toUpperCase()))
      // Everything an export carries (ticker, group, star, paused), not just the name.
      .map((c) => ({ lei: c.lei.toUpperCase(), kind: kindOf(c), ...cleanFields({ name: c.name, ticker: c.ticker, group: c.group, sector: c.sector, starred: c.starred, enabled: c.enabled }) }));

    if (valid.length === 0) {
      statusEl.textContent = 'No valid entries found in that file (expected {"lei": "...", "name": "..."} objects).';
      return;
    }

    const watchlist = loadWatchlist();
    const existingLeis = new Set(watchlist.map((c) => c.lei));
    let added = 0;
    for (const c of valid) {
      if (!existingLeis.has(c.lei)) {
        watchlist.push(c);
        existingLeis.add(c.lei);
        added++;
      }
    }

    saveWatchlist(watchlist);
    renderEditCompanyList();
    const skipped = parsed.length - valid.length;
    statusEl.textContent = `Imported ${added} new compan${added === 1 ? 'y' : 'ies'} (${valid.length - added} already in your list${skipped ? `, ${skipped} invalid entr${skipped === 1 ? 'y' : 'ies'} skipped` : ''}).`;
    if (added > 0) loadFeed();
  } catch (err) {
    statusEl.textContent = `Failed to import: ${err.message || err}`;
  }
}

// Merges companies/settings carried in the URL - a `v` token or readable
// params, from links made before the 2026-12-19 refresh
// into whatever's already saved - purely additive for companies (never
// removes or replaces an existing one), so opening someone's shared link
// can only add to your list, never silently clobber it. Settings
// (days/categories) are overwritten since that's just a view preference,
// not data, and easily changed back via the form.
function parseLeisFromParam(param) {
  return [...new Set((param || '').split(',').map((s) => s.trim().toUpperCase()).filter((s) => LEI_RE.test(s)))];
}

let urlViewError = null;

async function adoptUrlParams() {
  const params = new URLSearchParams(window.location.search);
  let leisValue = params.get('leis');
  let daysValue = params.get('days');
  let categoriesValue = params.get('categories');
  // Never part of the `v` token's payload (see withKeyword()/resolveReportQuery()),
  // so unlike the three above it's read once here and never overwritten by
  // the token branch below.
  const keywordValue = params.get('keyword');

  const token = params.get('v');
  if (token) {
    try {
      const res = await fetch(`/api/view?${new URLSearchParams({ v: token })}`);
      const { ok, status, data } = await parseJsonResponse(res);
      if (!ok) throw new Error(data.error || status);
      leisValue = data.leis.join(',');
      daysValue = String(data.days);
      categoriesValue = data.categories.join(',');
    } catch (err) {
      urlViewError = `Couldn't open this link (${err.message || err}) - showing your saved view instead.`;
      return;
    }
  }

  const urlLeis = parseLeisFromParam(leisValue);
  // A company page's period is its own, not the default for Filings.
  const daysParam = params.has('trust') ? NaN : parseInt(daysValue, 10);
  const categoriesParam = (categoriesValue || '').split(',').map((s) => s.trim()).filter(Boolean);

  if (urlLeis.length > 0) {
    const watchlist = loadWatchlist();
    const existingLeis = new Set(watchlist.map((c) => c.lei));
    let added = false;
    for (const lei of urlLeis) {
      if (!existingLeis.has(lei)) {
        watchlist.push({ lei, name: '' });
        existingLeis.add(lei);
        added = true;
      }
    }
    if (added) saveWatchlist(watchlist);
  }

  if (!Number.isNaN(daysParam) || categoriesParam.length > 0 || keywordValue != null) {
    const settings = loadSettings();
    saveSettings({
      days: Number.isNaN(daysParam) ? settings.days : daysParam,
      categories: categoriesParam.length ? categoriesParam : settings.categories,
      keyword: keywordValue != null ? keywordValue.trim() : settings.keyword,
    });
  }
}

// ---- Key figures (ADR-012) ---------------------------------------------------
// Saved by Claude through MCP save_figures; read-only here. Core order per kind
// mirrors CORE_FIGURES in lib/figures.js.
const FIGURE_GROUPS = {
  trust: [
    ['Performance', ['nav_per_share', 'net_assets', 'share_price', 'nav_total_return', 'share_price_total_return', 'benchmark_total_return']],
    ['Income', ['revenue_return_per_share', 'dividend_per_share', 'dividend_yield', 'dividend_cover', 'revenue_reserve_per_share', 'revenue_reserve_cover']],
    ['Gearing', ['gearing', 'borrowings']],
    ['Discount & buybacks', ['discount', 'shares_bought_back']],
    ['Other reported figures', ['ongoing_charge']],
  ],
  company: [
    ['Results', ['revenue', 'operating_profit', 'pre_tax_profit', 'eps']],
    ['Shareholder returns', ['dividend_per_share']],
    ['Balance sheet', ['net_debt']],
  ],
};
const FIGURE_LABELS = {
  nav_per_share: 'NAV per share', share_price: 'Share price', discount: 'Discount (−) / premium', dividend_per_share: 'Dividend per share',
  gearing: 'Gearing', ongoing_charge: 'Ongoing charge', nav_total_return: 'NAV total return', share_price_total_return: 'Share price total return',
  net_assets: 'Net assets', benchmark_total_return: 'Benchmark total return', revenue_return_per_share: 'Revenue return per share',
  dividend_yield: 'Dividend yield', dividend_cover: 'Dividend cover', revenue_reserve_per_share: 'Revenue reserve per share',
  revenue_reserve_cover: 'Revenue reserve cover', borrowings: 'Borrowings', shares_bought_back: 'Shares bought back (cost)',
  revenue: 'Revenue', operating_profit: 'Operating profit', pre_tax_profit: 'Pre-tax profit', eps: 'EPS', net_debt: 'Net debt',
};
const PERIOD_LABELS = { annual: 'Annual', 'half-year': 'Half-year', quarter: 'Quarter' };
// Amounts over a period: a half-year and a full year don't belong on one trend line.
const PERIOD_FLOWS = new Set(['dividend_per_share', 'revenue', 'operating_profit', 'pre_tax_profit', 'eps', 'nav_total_return', 'share_price_total_return',
  'benchmark_total_return', 'revenue_return_per_share', 'shares_bought_back', 'dividend_cover']);
// Calculated on the page (ADR-014), never stored; rows are newest first.
const CALC_FIGURES = {
  dividend_cover: (r) => ratio(r.figures.revenue_return_per_share, r.figures.dividend_per_share),
  revenue_reserve_cover: (r, rows) => {
    const annual = r.period_type === 'annual' ? r : rows.find((a) => a.period_type === 'annual' && a.period_end <= r.period_end);
    return ratio(r.figures.revenue_reserve_per_share, annual && annual.figures && annual.figures.dividend_per_share);
  },
};
function ratio(a, b) {
  if (!a || !b || a.unit !== b.unit || !b.value) return null;
  return { value: Math.round((a.value / b.value) * 100) / 100, unit: 'x', calc: true };
}
let figuresEnabled = false;
async function fetchFigures(leis) {
  const res = await fetch(`/api/figures?leis=${encodeURIComponent(leis.join(','))}`);
  const { ok, data } = await parseJsonResponse(res);
  if (!ok) throw new Error(data.error || 'Couldn\'t load key figures.');
  figuresEnabled = Boolean(data.enabled);
  document.getElementById('export-figures').hidden = !figuresEnabled;
  return data.figures || [];
}

// Statements as written (ADR-024), companies only.
async function fetchStatements(lei) {
  const res = await fetch(`/api/statements?leis=${encodeURIComponent(lei)}`);
  const { ok, data } = await parseJsonResponse(res);
  if (!ok) throw new Error(data.error || 'Couldn\'t load statements.');
  return data;
}

function formatFigure({ value, unit }) {
  const n = Math.abs(value) >= 1000 ? value.toLocaleString(undefined, { maximumFractionDigits: 0 }) : value.toLocaleString(undefined, { maximumFractionDigits: 2 });
  if (unit === '%' || unit === 'p' || unit === 'c' || unit === 'x') return `${n}${unit}`;
  if (unit.endsWith('m')) return `${unit[0]}${n}m`;
  return `${unit}${n}`;
}

// Newest-first { value, unit, type } -> a small trend line, oldest on the left; only values
// sharing the newest unit (and, for period amounts, the newest period type).
function sparkline(points, sameType) {
  const { unit, type } = points[0];
  const values = points.filter((p) => p.unit === unit && (!sameType || p.type === type)).map((p) => p.value).reverse();
  if (values.length < 2) return '';
  const w = 80, h = 20;
  const min = Math.min(...values), max = Math.max(...values);
  const span = max - min || 1;
  const xy = values.map((v, i) => `${Math.round((i / (values.length - 1)) * w)},${Math.round(h - 2 - ((v - min) / span) * (h - 4))}`).join(' ');
  return `<svg class="figure-trend" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="Trend over ${values.length} periods"><polyline points="${xy}" fill="none" stroke="var(--accent)" stroke-width="1.5"/></svg>`;
}

// Saved key figures as a table: groups down the side, periods across, newest first, each value linked to its filing.
function figuresTable(rows, kind) {
  const getter = (id) => (CALC_FIGURES[id] ? (r) => CALC_FIGURES[id]({ ...r, figures: r.figures || {} }, rows) : (r) => r.figures && r.figures[id]);
  const has = (id) => rows.some(getter(id));
  const extraNames = [...new Set(rows.flatMap((r) => (r.extras || []).map((e) => e.name)))].sort((a, b) => a.localeCompare(b));
  const sections = FIGURE_GROUPS[kind].map(([title, ids]) => [title, ids.filter(has).map((id) => ({ label: FIGURE_LABELS[id] || id, get: getter(id), flow: PERIOD_FLOWS.has(id) }))]);
  const extraLines = extraNames.map((name) => ({ label: name, get: (r) => (r.extras || []).find((e) => e.name === name), flow: false }));
  const other = sections.find(([title]) => title === 'Other reported figures');
  if (other) other[1].push(...extraLines); else sections.push(['Other reported figures', extraLines]);
  const shown = sections.filter(([, lines]) => lines.length);
  const head = rows.map((r) => `<th scope="col">${escapeHtml(monthYear(r.period_end))}<span class="hint">${escapeHtml(PERIOD_LABELS[r.period_type] || r.period_type)}</span></th>`).join('');
  const lineRow = (line) => {
    const points = rows.map((r) => line.get(r) && { ...line.get(r), type: r.period_type }).filter(Boolean);
    const cells = rows.map((r) => {
      const f = line.get(r);
      const href = safeHref(r.filing_url);
      if (!f) return '<td><span class="none" aria-label="No value">–</span></td>';
      if (f.calc) return `<td><span class="figures-calc" title="Calculated from the figures above">${escapeHtml(formatFigure(f))}</span></td>`;
      return `<td>${href ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener" title="Source filing">${escapeHtml(formatFigure(f))}</a>` : escapeHtml(formatFigure(f))}</td>`;
    }).join('');
    return `<tr><th scope="row">${escapeHtml(line.label)}</th><td class="figure-trend-cell">${points.length ? sparkline(points, line.flow) : ''}</td>${cells}</tr>`;
  };
  const body = shown.map(([title, lines]) => `<tbody><tr class="figures-group"><th scope="colgroup" colspan="${rows.length + 2}">${escapeHtml(title)}</th></tr>${lines.map(lineRow).join('')}</tbody>`).join('');
  return `<div class="scroll"><table class="figures-table"><thead><tr><th scope="col"><span class="visually-hidden">Figure</span></th><th scope="col" class="figure-trend-cell"><span class="visually-hidden">Trend</span></th>${head}</tr></thead>${body}</table></div>`;
}

// "2025-12-31" -> "31 Dec 2025", the app's date format.
function shortDate(iso) {
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}
// "12 months to 2025-12-31" -> "Year to 31 Dec 2025"; "At 2025-12-31" -> "At 31 Dec 2025".
function columnLabel(label) {
  return String(label || '').replace(/^12 months to /, 'Year to ').replace(/\d{4}-\d{2}-\d{2}/g, shortDate);
}
const decimalsOf = (v) => Math.min(2, (String(Math.abs(v)).split('.')[1] || '').length);

const SCALE_WORDS = { 1: '', 1000: 'thousands', 1000000: 'millions', 1000000000: 'billions' };
const CURRENCY_SIGNS = { GBP: '£', USD: '$', EUR: '€' };

// ADR-045. No words for a statement built by an older reader: it isn't graded yet.
const GRADE_WORDS = { 1: ' <span class="st-grade">Checks passed</span>', 2: ' <span class="st-grade st-check">Needs checking</span>' };
// One filing's three statements exactly as printed (ADR-024), with a picker for the filing.
function statementsTable(stmts, pick) {
  const row = stmts.find((r) => r.filing_url === pick) || stmts[0];
  const when = shortDate;
  const options = stmts.map((r) => `<option value="${escapeHtml(r.filing_url)}"${r === row ? ' selected' : ''}>${escapeHtml(`${r.period_type === 'annual' ? 'Annual' : 'Half-year'} to ${when(r.period_end)} · ${r.source === 'esef' ? `ESEF${r.builder_version ? ` v${r.builder_version}` : ''}` : 'read by Claude'}`)}</option>`).join('');
  const printed = (v, dp) => {
    if (v === null || v === undefined) return '';
    const text = Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: dp, maximumFractionDigits: 2 });
    return v < 0 ? `(${text})` : text;
  };
  const href = safeHref(row.filing_url);
  const units = `${CURRENCY_SIGNS[row.currency] || row.currency} ${SCALE_WORDS[row.scale] || `× ${row.scale}`}`.trim();
  const statement = (key, st) => {
    // Growth only between two periods; more columns split one period (before and after exceptional items, say).
    const grows = st.columns.length === 2 && st.columns[0].period_end !== st.columns[1].period_end;
    const head = st.columns.map((c) => `<th scope="col">${escapeHtml(columnLabel(c.label))}</th>`).join('') + (grows ? '<th scope="col"><span class="yg">Growth</span></th>' : '');
    const body = st.lines.map((l) => {
      if (l.kind === 'heading') return `<tr class="stmt-heading"><th scope="colgroup" colspan="${st.columns.length + 1 + grows}">${escapeHtml(l.label)}</th></tr>`;
      const cls = l.kind === 'line' ? '' : ` class="stmt-${l.kind}"`;
      // Every value in a row to the same decimals, so 3.03 and 3 line up as 3.03 and 3.00.
      const dp = Math.max(0, ...l.values.filter((v) => v !== null && v !== undefined).map(decimalsOf));
      return `<tr${cls}><th scope="row">${escapeHtml(l.label)}</th>${l.values.map((v) => `<td>${escapeHtml(printed(v, dp))}</td>`).join('')}${grows ? `<td class="none"><span class="yg">${growthText(l.values[0], l.values[1])}</span></td>` : ''}</tr>`;
    }).join('');
    return `<details class="st" data-statement="${key}"${openStatements.has(key) ? ' open' : ''}><summary>${escapeHtml(st.title || '')}${GRADE_WORDS[row.grades?.[key]?.grade] || ''}</summary>
      <div class="scroll"><table class="figures-table stmt-table"><caption class="visually-hidden">${escapeHtml(st.title || '')}</caption><thead><tr><th scope="col"><span class="visually-hidden">Line</span></th>${head}</tr></thead><tbody>${body}</tbody></table></div></details>`;
  };
  const warnings = (row.warnings || []).length ? `<ul class="stmt-warnings">${row.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul>` : '';
  return `<h2 class="sec">Financial statements</h2>
    <div class="stmt-bar">
      <label>Filing <select id="statement-filing" data-f="statement-filing">${options}</select></label>
      ${href ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener">Source filing</a>` : ''}
    </div>
    <p class="hint">As printed, in ${escapeHtml(units)} (per-share lines in their printed units). Brackets are negative.</p>
    ${warnings}
    ${['income', 'balance', 'cashflow'].filter((k) => row.statements[k]).map((k) => statement(k, row.statements[k])).join('')}`;
}
async function exportFigures() {
  const companies = loadWatchlist();
  let rows;
  try {
    // 200 LEIs a request keeps the URL short however big the watchlist is.
    const leis = companies.map((c) => c.lei);
    const chunks = [];
    for (let i = 0; i < leis.length; i += 200) chunks.push(leis.slice(i, i + 200));
    rows = (await Promise.all(chunks.map(fetchFigures))).flat().sort((a, b) => String(b.period_end).localeCompare(String(a.period_end)));
  } catch (err) {
    window.alert(err.message || String(err));
    return;
  }
  if (!rows.length) { window.alert('No key figures saved yet.'); return; }
  const header = ['Company', 'Ticker', 'LEI', 'Period end', 'Period type', 'Figure', 'Value', 'Unit', 'Filing URL', 'Saved at'];
  const lines = [];
  for (const r of rows) {
    const base = [displayName(r.lei, ''), tickerFor(r.lei), r.lei, r.period_end, r.period_type];
    const tail = [r.filing_url, r.saved_at];
    for (const [id, f] of Object.entries(r.figures || {})) lines.push([...base, FIGURE_LABELS[id] || id, f.value, f.unit, ...tail]);
    for (const e of r.extras || []) lines.push([...base, e.name, e.value, e.unit, ...tail]);
  }
  const csv = [header, ...lines].map((l) => l.map(toCsvField).join(',')).join('\n');
  downloadBlob(csv, 'text/csv;charset=utf-8', `rns-key-figures-${new Date().toISOString().slice(0, 10)}.csv`);
}
// ---------------------------------------------------------------------------
// Pages (ADR-038). The address says which page is showing; following a link inside the app changes the address and
// draws again. One feed (every company, at least 30 days) serves the company lists and the Filings page; a company's
// own page loads five years of its filings. Types, periods and groups only filter what's already loaded.
// ---------------------------------------------------------------------------

const TRUSTS = 'Investment trusts';
const SHORTLIST = 'Shortlist';
const ALL_COMPANIES = 'All companies';
const NO_SECTOR = 'No sector';
const OWN_GROUP = 'my:'; // a group of the user's own, so one named "Energy" isn't taken for the sector
const TABS = { overview: 'Overview', filings: 'Filings', financials: 'Financials', valuation: 'Valuation', factors: 'Factors' };

const state = { view: 'companies', trust: null, tab: 'overview', market: '', group: '', type: 'all', days: DEFAULT_DAYS, q: '', screen: {}, amount: '', quarter: '' };
const feedData = { filings: [], meta: null, days: 0, loaded: false, error: null, loading: false };
const historyData = { lei: null, filings: [], meta: null, loaded: false, error: null, loading: false };

let seenSet = new Set();
// FCA company strings come as e.g. "MERCHANTS TRUST PLC(THE);" - tidied to
// "Merchants Trust PLC" when they're all capitals, otherwise only trimmed.
const LOWER_WORDS = new Set(['of', 'and', 'the', 'for', 'in', '&']);
const UPPER_WORDS = new Set(['plc', 'uk', 'us', 'jpm', 'jpmorgan', 'bny', 'ii', 'iii']);
function tidyFcaName(raw) {
  let name = (raw || '').replace(/;\s*$/, '').replace(/\s*\(THE\)\s*$/i, '').trim();
  if (name && name === name.toUpperCase()) {
    name = name.toLowerCase().split(/\s+/).map((w, i) => {
      if (UPPER_WORDS.has(w)) return w === 'jpmorgan' ? 'JPMorgan' : w.toUpperCase();
      if (i > 0 && LOWER_WORDS.has(w)) return w;
      return w.charAt(0).toUpperCase() + w.slice(1);
    }).join(' ');
  }
  return name;
}

// Best FCA name seen for each LEI in anything loaded, for trusts whose
// watchlist entry has no name.
const fcaNameByLei = new Map();
function rememberFcaNames(filings) {
  for (const f of filings) if (f.lei && f.company && !fcaNameByLei.has(f.lei)) fcaNameByLei.set(f.lei, f.company);
}

// The watchlist's own name wins; then the FCA's (tidied); then the ticker; then the LEI.
function displayName(lei, fallback) {
  const company = loadWatchlist().find((c) => c.lei === lei);
  const name = company && (company.name || '').trim();
  return name || tidyFcaName(fcaNameByLei.get(lei) || fallback) || tickerFor(lei) || lei || '';
}

function parseDays(value, fallback) {
  const n = parseInt(value, 10);
  return DAY_OPTIONS.includes(n) ? n : fallback;
}

function readStateFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const trust = (params.get('trust') || '').toUpperCase();
  const view = params.get('view');
  state.trust = LEI_RE.test(trust) ? trust : null;
  state.q = params.get('q') || '';
  // Before ADR-038 the start page was the filings list, so an old link that filters it opens Filings.
  const oldFeed = !view && (params.has('type') || params.has('days') || state.q);
  state.view = state.trust ? 'company' : ['indices', 'screener', 'portfolio'].includes(view) ? view : view === 'filings' || oldFeed ? 'filings' : 'companies';
  const type = TYPES.some((t) => t.id === params.get('type')) ? params.get('type') : 'all';
  state.tab = !state.trust ? '' : TABS[params.get('tab')] ? params.get('tab') : type !== 'all' ? 'filings' : 'overview';
  state.type = state.view === 'filings' || state.tab === 'filings' ? type : 'all';
  state.group = state.view === 'companies' || state.view === 'filings' ? params.get('group') || '' : '';
  state.market = state.view === 'filings' && params.get('market') === 'eu' ? 'eu' : '';
  state.screen = readScreen(params);
  state.amount = state.view === 'portfolio' && Number(params.get('amount')) > 0 ? String(Number(params.get('amount'))) : '';
  state.quarter = state.view === 'portfolio' ? params.get('quarter') || '' : '';
  state.days = parseDays(params.get('days'), state.trust ? DEFAULT_COMPANY_DAYS : state.market ? DEFAULT_EU_DAYS : loadSettings().days);
}

function pageHref({ trust, tab, view, market, group, type, days, q, screen, amount, quarter }) {
  const params = new URLSearchParams();
  if (trust) params.set('trust', trust);
  else if (view && view !== 'companies') params.set('view', view);
  if (amount) params.set('amount', amount);
  if (quarter) params.set('quarter', quarter);
  if (screen) for (const [k, v] of Object.entries(screenParams(screen))) params.set(k, v);
  if (market && view === 'filings') params.set('market', market);
  if (trust && tab && tab !== 'overview') params.set('tab', tab);
  if (group && !trust) params.set('group', group);
  if (type && type !== 'all') params.set('type', type);
  if (days) params.set('days', String(days));
  if (q) params.set('q', q);
  const qs = params.toString();
  return `${window.location.pathname}${qs ? `?${qs}` : ''}`;
}
const navLink = (to, attrs = '') => `href="${escapeHtml(pageHref(to))}" data-nav${attrs ? ` ${attrs}` : ''}`;

function navigate(url) {
  window.history.pushState(null, '', url);
  showPage();
  window.scrollTo(0, 0);
}

// Draws the page in the address and loads what it needs.
function showPage() {
  const before = state.trust;
  readStateFromUrl();
  closeMenus();
  document.getElementById('search').value = state.view === 'filings' ? state.q : '';
  hideSearchResults();
  if (state.trust && (state.trust !== before || companyData.lei !== state.trust)) openCompany(state.trust);
  else if (feedDays() > feedData.days && feedData.loaded) loadFeed();
  loadFactors();
  if (state.view === 'indices' && !indexChart.data && !indexChart.loading) loadIndexChart();
  if (state.view === 'portfolio' && (portfolioData.amount !== state.amount || Date.now() - portfolioData.at > 5 * 60 * 1000)) loadPortfolio();
  renderAll();
}

function activeLeis() {
  return loadWatchlist().filter(isCompanyEnabled).map((c) => c.lei);
}
const watched = (lei) => loadWatchlist().find((c) => c.lei === lei);

const groupOf = (company) => (kindOf(company) === 'trust' ? TRUSTS : sectorOf(company) || NO_SECTOR);
function inGroup(company, group) {
  if (!group || group === ALL_COMPANIES) return true;
  if (group === SHORTLIST) return Boolean(company.starred);
  if (group.startsWith(OWN_GROUP)) return (company.group || '').trim() === group.slice(OWN_GROUP.length);
  return groupOf(company) === group;
}
const groupLabel = (group) => (group.startsWith(OWN_GROUP) ? group.slice(OWN_GROUP.length) : group);
// [id, how many companies] for each group with any, in the order of the left list.
function groupCounts() {
  const companies = loadWatchlist().filter(isCompanyEnabled);
  const ids = [...SECTORS, NO_SECTOR, TRUSTS, ...getGroups().map((g) => OWN_GROUP + g)];
  return ids.map((id) => [id, companies.filter((c) => inGroup(c, id)).length]).filter(([, n]) => n);
}

// Routine types the RSS feed should leave out to match the screen.
function hiddenRoutineTypes() {
  return showRoutine() ? [] : ROUTINE;
}

function feedQuery({ leis, days, rss = false }) {
  const params = new URLSearchParams({ leis: leis.join(','), days: String(days) });
  const chip = TYPES.find((t) => t.id === state.type);
  // RSS can't filter "Other" by category, so All and Other both get every type.
  if (rss && chip && chip.categories) params.set('categories', chip.categories.join(','));
  else params.set('all', '1');
  // Hidden routine types aren't sent at all (most of a big company's filings); the toggle reloads.
  if (hiddenRoutineTypes().length) params.set('exclude', hiddenRoutineTypes().join(','));
  return params.toString();
}

async function fetchFilings(leis, days) {
  // POST: the LEIs go in the body, so the request stays small however long the watchlist.
  const res = await fetch('/api/reports', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.fromEntries(new URLSearchParams(feedQuery({ leis, days })))),
  });
  const { ok, status, data } = await parseJsonResponse(res);
  if (!ok) throw new Error(data.error || `HTTP ${status}`);
  const { reports, ...meta } = data;
  const filings = (reports || []).map((r) => ({ ...r, key: reportKey(r) }));
  filings.sort((a, b) => new Date(b.publishedAt || 0) - new Date(a.publishedAt || 0));
  return { filings, meta };
}

// Only filings published after this browser started tracking can be "new".
// Set on the first visit after the 2026-12-19 refresh: before it, only the
// selected report types were ever marked seen, and history covers a year
// the feed never loaded, so without this cut-off most of both would show as
// new. A first-ever visit gets the same treatment.
const TRACKING_SINCE_KEY = 'rns-tracking-since';
let trackingSinceMs = null;
function trackingSince() {
  if (trackingSinceMs !== null) return trackingSinceMs;
  let since = Date.parse(localStorage.getItem(TRACKING_SINCE_KEY) || '');
  if (Number.isNaN(since)) {
    since = Date.now();
    localStorage.setItem(TRACKING_SINCE_KEY, new Date(since).toISOString());
  }
  trackingSinceMs = since;
  return since;
}

async function refreshSeen() {
  // Merged, not replaced: a filing marked seen while this loaded (its save still in flight) stays seen.
  for (const k of await loadSeen()) seenSet.add(k);
}

function markSeen(keys) {
  const fresh = [...new Set(keys)].filter((k) => k && !seenSet.has(k));
  if (fresh.length === 0) return;
  const before = new Set(seenSet);
  fresh.forEach((k) => seenSet.add(k));
  saveSeen(fresh, before);
  renderAll();
}

function isUnseen(filing) {
  const published = Date.parse(filing.publishedAt || '');
  return published > trackingSince() && !seenSet.has(filing.key);
}

// ---- Closing prices (ADR-034) --------------------------------------------------

let priceByLei = new Map();
async function loadPrices() {
  try {
    const { ok, data } = await parseJsonResponse(await fetch('/api/prices'));
    if (ok && data.enabled) priceByLei = new Map(Object.entries(data.prices || {}));
  } catch {
    // Prices are extra: the page works without them.
  }
}

// GBX is pence; other currencies are whole units (EODHD's labels, ADR-034).
function formatClose(p) {
  const n = (digits) => p.close.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: 2 });
  if (p.currency === 'GBX') return `${n(0)}p`;
  if (p.currency === 'USD') return `$${n(2)}`;
  if (p.currency === 'EUR') return `€${n(2)}`;
  return `${n(0)} ${p.currency || ''}`.trim();
}
function moveText(changeP) {
  return changeP == null ? '' : `${changeP > 0 ? '+' : changeP < 0 ? '−' : ''}${Math.abs(changeP).toFixed(1)}%`;
}
const priceTitle = (p) => `Close ${shortDate(p.date)}: ${formatClose(p)}${p.change_p == null ? '' : ` (${moveText(p.change_p)} on the day)`}`;

const feedDays = () => (state.view === 'filings' ? Math.max(DEFAULT_DAYS, state.days) : DEFAULT_DAYS);

let feedSeq = 0;
async function loadFeed() {
  const leis = activeLeis();
  const days = feedDays();
  const seq = ++feedSeq;
  const current = () => seq === feedSeq; // a newer load (another period or company list) wins
  feedData.loading = true;
  feedData.error = null;
  renderAll();
  if (leis.length === 0) {
    Object.assign(feedData, { filings: [], meta: null, days, loaded: true, loading: false });
    renderAll();
    return;
  }
  try {
    const pricesLoaded = loadPrices();
    const { filings, meta } = await fetchFilings(leis, days);
    await pricesLoaded;
    if (!current()) return;
    rememberFcaNames(filings);
    await refreshSeen();
    Object.assign(feedData, { filings, meta, days, loaded: true });
  } catch (err) {
    if (current()) feedData.error = err.message || String(err);
  } finally {
    if (current()) {
      feedData.loading = false;
      renderAll();
    }
  }
}

async function loadHistory(lei) {
  if (historyData.lei !== lei) Object.assign(historyData, { lei, filings: [], meta: null, loaded: false });
  Object.assign(historyData, { error: null, loading: true });
  renderAll();
  const routine = showRoutine();
  const current = () => historyData.lei === lei && routine === showRoutine(); // else a newer load wins
  try {
    const { filings, meta } = await fetchFilings([lei], COMPANY_DAYS);
    if (!current()) return;
    rememberFcaNames(filings);
    await refreshSeen();
    Object.assign(historyData, { filings, meta, loaded: true });
  } catch (err) {
    if (current()) historyData.error = err.message || String(err);
  } finally {
    if (current()) historyData.loading = false;
    renderAll();
  }
}

async function getJson(url) {
  const { ok, status, data } = await parseJsonResponse(await fetch(url));
  if (!ok) throw new Error(data.error || `HTTP ${status}`);
  return data;
}

// Loads into `part` ({ data, loading, error }), keeping the last good data if a reload fails.
async function loadPart(part, load) {
  part.loading = true;
  part.error = null;
  try {
    part.data = await load();
  } catch (err) {
    part.error = err.message || String(err);
  } finally {
    part.loading = false;
    renderAll();
  }
}

// What the open company's page shows besides its filings.
const companyData = { lei: null, chart: {}, years: {}, statements: {}, figures: {}, 'history-chart': {} };
let pickedStatement = null; // the filing_url chosen on the Financials tab
const COMPANY_PARTS = {
  // With the prices, whose currency labels the chart.
  chart: async (lei) => (await Promise.all([getJson(`/api/chart?lei=${lei}`), priceByLei.size ? null : loadPrices()]))[0],
  years: async (lei) => (await getJson(`/api/years?lei=${lei}`)).years || [],
  statements: async (lei) => (await fetchStatements(lei)).statements || [],
  figures: (lei) => fetchFigures([lei]),
  'history-chart': (lei) => getJson(`/api/factor-history?lei=${lei}`),
};
function loadCompanyPart(name) {
  const { lei } = companyData;
  loadPart(companyData[name], () => COMPANY_PARTS[name](lei));
}
function openCompany(lei) {
  if (companyData.lei !== lei) {
    Object.assign(companyData, { lei, chart: {}, years: {}, statements: {}, figures: {}, 'history-chart': {} });
    pickedStatement = null;
    pickedMonth = null;
  }
  loadHistory(lei);
  const company = watched(lei);
  loadCompanyPart('figures');
  // Charts and five-year tables need the database, and cover only the companies on its watchlist.
  const stored = company && watchlistBackend === 'server';
  if (stored) loadCompanyPart('chart');
  if (companyData['history-chart'].data) loadCompanyPart('history-chart'); // first loaded by its tabs (renderHistory)
  if (stored && kindOf(company) === 'company') loadCompanyPart('years');
  if (kindOf(company) === 'company') loadCompanyPart('statements');
}

const indexChart = { data: null, loading: false, error: null };
const loadIndexChart = () => loadPart(indexChart, () => getJson('/api/chart'));

function reloadCurrent() {
  loadFeed();
  loadFactors({ force: true });
  if (state.trust) openCompany(state.trust);
  if (state.view === 'indices') loadIndexChart(); else indexChart.data = null;
}

const factorData = { rows: [], byLei: new Map(), loaded: false, loading: false, error: null, at: 0 };
async function loadFactors({ force = false } = {}) {
  if (factorData.loading || (!force && factorData.loaded && Date.now() - factorData.at < 5 * 60 * 1000)) return;
  factorData.loading = true;
  try {
    const data = await getJson('/api/factors');
    Object.assign(factorData, { rows: data.companies || [], loaded: true, error: null, at: Date.now() });
    factorData.byLei = new Map(factorData.rows.map((r) => [r.lei, r]));
  } catch (err) {
    factorData.error = err.message || String(err);
  } finally {
    factorData.loading = false;
    renderAll();
  }
}

// ---- Filtering ----------------------------------------------------------------

function filingMatches(f, q) {
  return lower(displayName(f.lei, f.company)).includes(q) || lower(tickerFor(f.lei)).includes(q)
    || lower(f.title).includes(q) || lower(f.category).includes(q) || lower(typeLabel(f.category)).includes(q);
}

const marketOf = (f) => (f.country && f.country !== 'GB' ? 'eu' : '');
// The filings in the current view, for the page itself, the CSV and "Mark all as seen". `type` false: every type.
// The Filings page shows UK or EU filings, never both.
function visibleFilings({ type = true } = {}) {
  const since = Date.now() - state.days * 86400000;
  const q = lower(state.q.trim());
  const members = state.group ? new Set(loadWatchlist().filter((c) => inGroup(c, state.group)).map((c) => c.lei)) : null;
  return (state.trust ? historyData : feedData).filings.filter((f) => (!type || state.type === 'all' || typeOf(f.category) === state.type)
    && (state.view !== 'filings' || marketOf(f) === state.market)
    && (state.view === 'companies' || !f.publishedAt || Date.parse(f.publishedAt) >= since)
    && (!members || members.has(f.lei))
    && (!q || filingMatches(f, q)));
}

// A report and its results announcement often arrive as two filings on one day: one entry on the chart and Overview.
function distinctFilings(filings) {
  const seen = new Set();
  return filings.filter((f) => {
    const key = [f.lei, londonDay(f.publishedAt), typeLabel(f.category), typeOf(f.category) === 'results' ? '' : lower(f.title)].join('|');
    return !seen.has(key) && seen.add(key);
  });
}
const londonDay = (iso) => new Date(iso || 0).toLocaleDateString('en-CA', { timeZone: 'Europe/London' });

// Network and FCA failures in plain words; anything else as the server said it.
function friendlyError(message) {
  const m = String(message || '');
  if (/failed to fetch|networkerror|load failed/i.test(m)) return "Can't reach the server. Check your connection and try again.";
  if (/NSM|FCA/.test(m)) return "The FCA's filing service isn't responding. Try again in a few minutes.";
  return m.replace(/\.+$/, '.');
}

// ---- Drawing --------------------------------------------------------------------

// Replaces an element's contents only when they changed, and puts the keyboard focus back on the same control (data-f).
function put(id, html) {
  const el = document.getElementById(id);
  if (!el || el.drawn === html) return;
  const focused = el.contains(document.activeElement) ? document.activeElement.dataset.f : null;
  el.innerHTML = html;
  el.drawn = html;
  if (focused) el.querySelector(`[data-f="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

const DASH = '<span class="none">–</span>';
function percent(v, dp = 1) { // v: 12.3 = 12.3%
  if (v == null) return DASH;
  const text = Math.abs(v).toFixed(dp);
  if (Number(text) === 0) return `${text}%`;
  return `<span class="${v < 0 ? 'down' : 'up'}">${v > 0 ? '+' : '−'}${text}%</span>`;
}
const fraction = (v, dp = 0) => percent(v == null ? null : v * 100, dp); // v: 0.123 = 12.3%
const monthYear = (ymd) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? ymd : d.toLocaleDateString(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' });
};
const priceCell = (lei) => { const p = priceByLei.get(lei); return p ? `<span title="${escapeHtml(priceTitle(p))}">${escapeHtml(formatClose(p))}</span>` : DASH; };
const dayMove = (lei) => (priceByLei.get(lei) || {}).change_p;
const adjustedBeta = (lei) => ((factorData.byLei.get(lei) || {}).beta || {}).adjusted;
const retry = (what, error, part) => `<p class="note" role="alert">Couldn't load ${what}. ${escapeHtml(friendlyError(error))} <button type="button" class="link" data-retry="${part}">Try again</button></p>`;

function starButton(company) {
  if (!company) return '';
  const name = displayName(company.lei, company.name);
  return `<button type="button" class="star" data-star="${escapeHtml(company.lei)}" data-f="star-${escapeHtml(company.lei)}" aria-pressed="${Boolean(company.starred)}" aria-label="Shortlist ${escapeHtml(name)}" title="${company.starred ? 'Remove from' : 'Add to'} shortlist"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2.2l2.4 5 5.4.7-4 3.8 1 5.4-4.8-2.7-4.8 2.7 1-5.4-4-3.8 5.4-.7z"/></svg></button>`;
}
async function toggleStar(button) {
  const company = watched(button.dataset.star);
  if (!company) return;
  const top = button.getBoundingClientRect().top;
  const before = Boolean(company.starred);
  const nth = [...document.querySelectorAll(`[data-star="${company.lei}"]`)].indexOf(button);
  const total = document.querySelectorAll(`[data-star="${company.lei}"]`).length;
  company.starred = !before;
  const saving = saveWatchlist(loadWatchlist(), { quiet: true });
  renderAll();
  // The Shortlist above gained or lost a row: keep the clicked star where it was, and focused.
  const after = [...document.querySelectorAll(`[data-star="${company.lei}"]`)];
  const same = after[Math.max(0, nth + after.length - total)] || after[0];
  if (same) {
    window.scrollBy(0, same.getBoundingClientRect().top - top);
    same.focus({ preventScroll: true });
  }
  const error = await saving;
  if (!error) return;
  company.starred = before;
  showNotice(`The star for ${displayName(company.lei, company.name)} couldn't be saved: ${error}`);
  renderAll();
}

function showNotice(text) {
  document.getElementById('notice-text').textContent = text;
  document.getElementById('notice').hidden = !text;
}

function renderAll() {
  document.querySelectorAll('.top nav a').forEach((a) => {
    const on = a.dataset.view === (state.view === 'company' ? 'companies' : state.view);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  // Without index prices there are no betas and no Indices page.
  document.getElementById('nav-indices').hidden = !factorData.rows.some((r) => r.beta);
  document.getElementById('wrap').classList.toggle('solo', state.view !== 'companies' && state.view !== 'filings');
  ({ companies: renderCompanies, filings: renderFilings, company: renderCompany, indices: renderIndices, screener: renderScreener, portfolio: renderPortfolio })[state.view]();
  const title = { companies: groupLabel(state.group) || 'Companies', filings: 'Filings', indices: ALL_SHARE, screener: 'Screener', portfolio: 'Portfolio', company: state.trust && displayName(state.trust) }[state.view];
  document.title = `${title} – RNS Update`;
  updateFeedLink();
}

// The left list, and the same choices as a menu for phones. items: [label, href, current, count] or { heading }.
function renderRail(items, label, extra = '') {
  const links = items.filter((i) => !i.heading);
  put('rail', items.map((i) => (i.heading ? `<h2>${escapeHtml(i.heading)}</h2>`
    : `<a href="${escapeHtml(i[1])}" data-nav data-f="rail-${escapeHtml(i[0])}"${i[2] ? ' aria-current="true"' : ''}>${escapeHtml(i[0])}${i[3] == null ? '' : `<span>${i[3]}</span>`}</a>`)).join('') + extra);
  put('pick', `<select data-go aria-label="${escapeHtml(label)}">${links.map((i) => `<option value="${escapeHtml(i[1])}"${i[2] ? ' selected' : ''}>${escapeHtml(i[0])}${i[3] == null ? '' : ` (${i[3]})`}</option>`).join('')}</select>`);
  document.getElementById('rail').setAttribute('aria-label', label);
}

// ---- Companies --------------------------------------------------------------------

const MORE_KEY = 'rns-more-columns';
const moreColumns = () => localStorage.getItem(MORE_KEY) === '1';
const tableSort = { key: '', dir: 1 };
const factorRow = (c) => factorData.byLei.get(c.lei) || { metrics: {}, ranks: {} };

function rankCell(c, factor, r = factorRow(c)) {
  const v = r.ranks[factor];
  if (v == null) return DASH;
  const across = r.ranked_across && r.ranked_across[factor];
  return `<div class="rk${v >= 80 ? ' hi' : ''}"${across ? ' title="Ranked across every company: too few in this group"' : ''}><span>${v}${across ? '*' : ''}</span><i><b style="width:${v}%"></b></i></div>`;
}
const rankColumn = (factor, label) => ({ label, value: (c) => factorRow(c).ranks[factor], cell: (c) => rankCell(c, factor) });
const COLUMNS = {
  name: { label: 'Company', text: true, value: (c) => lower(c.shown), cell: (c) => companyCell(c) },
  price: { label: 'Price', value: (c) => { const p = priceByLei.get(c.lei); return p && (p.currency === 'GBX' ? p.close / 100 : p.close); }, cell: (c) => priceCell(c.lei) },
  day: { label: 'Day', value: (c) => dayMove(c.lei), cell: (c) => percent(dayMove(c.lei)) },
  value: rankColumn('value', 'Value'),
  quality: rankColumn('quality', 'Quality'),
  growth: rankColumn('growth', 'Growth'),
  momentum: rankColumn('momentum', 'Momentum'),
  earnings: rankColumn('earnings_momentum', 'Earnings momentum'),
  pb: { label: 'P/B', value: (c) => factorRow(c).metrics.pb, cell: (c) => { const v = factorRow(c).metrics.pb; return v == null ? DASH : v.toFixed(1); } },
  pe: { label: 'P/E', value: (c) => factorRow(c).metrics.pe, cell: (c) => { const v = factorRow(c).metrics.pe; return v == null ? DASH : v.toFixed(1); } },
  return_1y: { label: '1-year return', value: (c) => factorRow(c).return_1y, cell: (c) => fraction(factorRow(c).return_1y) },
  return_5y: { label: '5-year return', value: (c) => factorRow(c).return_5y, cell: (c) => fraction(factorRow(c).return_5y) },
  beta: { label: 'Adjusted beta', value: (c) => adjustedBeta(c.lei), cell: (c) => { const v = adjustedBeta(c.lei); return v == null ? DASH : v.toFixed(2); } },
  latest: { label: 'Latest filing', left: true, value: (c) => c.latest && c.latest.publishedAt, cell: (c) => latestCell(c.latest) },
};
// Which columns each kind of group shows, which "More columns" adds, and which fit on a phone.
const TABLES = {
  sector: { cols: ['name', 'price', 'day', 'value', 'quality', 'growth', 'momentum'], more: ['earnings', 'pb', 'pe', 'return_1y', 'beta', 'latest'], phone: ['name', 'value', 'quality', 'growth', 'momentum'], sort: 'momentum' },
  returns: { cols: ['name', 'price', 'day', 'return_1y'], more: ['return_5y', 'beta', 'latest'], phone: ['name', 'price', 'return_1y'], sort: 'name' },
  plain: { cols: ['name', 'price', 'day', 'latest'], more: [], phone: ['name', 'price', 'day'], sort: 'name' },
};
const tableFor = (group) => (group === TRUSTS || group === SHORTLIST ? TABLES.returns : group === ALL_COMPANIES || group.startsWith(OWN_GROUP) ? TABLES.plain : TABLES.sector);

function companyCell(c) {
  const ticker = tickerFor(c.lei);
  return `${starButton(c)}<a ${navLink({ trust: c.lei }, `data-f="co-${escapeHtml(c.lei)}"`)}><span class="nm">${escapeHtml(c.shown)}</span>${ticker && ticker !== c.shown ? ` <span class="tk">${escapeHtml(ticker)}</span>` : ''}</a>`;
}
function filingLink(f, text) {
  const href = safeHref(f.url);
  return href ? `<a class="lf" href="${escapeHtml(href)}" target="_blank" rel="noopener" data-key="${escapeHtml(f.key)}" title="${escapeHtml(f.title || '')}">${escapeHtml(text)}</a>` : escapeHtml(text);
}
const dayMonth = (iso) => { const d = new Date(iso || NaN); return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }); };
function latestCell(f) {
  if (!f) return feedData.loaded ? `<span class="none">None in ${feedData.days} days</span>` : '';
  return `${filingLink(f, typeLabel(f.category))} <span class="${isUnseen(f) ? 'fresh' : 'none'}">${isUnseen(f) ? 'New' : escapeHtml(dayMonth(f.publishedAt))}</span>`;
}

// Watched companies with their shown name and latest filing that isn't routine.
function companyRows(group) {
  const latest = new Map();
  for (const f of feedData.filings) if (!latest.has(f.lei) && !isRoutine(f)) latest.set(f.lei, f); // newest first
  return loadWatchlist().filter((c) => isCompanyEnabled(c) && inGroup(c, group))
    .map((c) => Object.assign(Object.create(c), { shown: displayName(c.lei, c.name), latest: latest.get(c.lei) }));
}
function sortRows(rows, column, dir) {
  const byName = (a, b) => a.shown.localeCompare(b.shown);
  return rows.sort((a, b) => {
    const [x, y] = [column.value(a), column.value(b)];
    if (x == null || y == null) return (x == null) - (y == null) || byName(a, b); // missing last either way
    return (column.text ? x.localeCompare(y) : x < y ? -1 : x > y ? 1 : 0) * dir || byName(a, b);
  });
}
const sortHead = (key, col, sorted, dir, cls) => `<th scope="col"${cls ? ` class="${cls}"` : ''}${sorted ? ` aria-sort="${dir < 0 ? 'descending' : 'ascending'}"` : ''}><button type="button" data-sort="${key}" data-f="sort-${key}">${col.short ? `<span class="wide">${escapeHtml(col.label)}</span><span class="slim">${escapeHtml(col.short)}</span>` : escapeHtml(col.label)}${sorted ? (dir < 0 ? '&nbsp;↓' : '&nbsp;↑') : ''}</button></th>`;

function groupTable(group) {
  const table = tableFor(group);
  const keys = [...table.cols, ...(moreColumns() ? table.more : [])];
  const key = keys.includes(tableSort.key) ? tableSort.key : table.sort;
  const dir = key === tableSort.key ? tableSort.dir : COLUMNS[key].text ? 1 : -1;
  const rows = sortRows(companyRows(group), COLUMNS[key], dir);
  if (!rows.length) return `<p class="note">${group === SHORTLIST ? 'Star a company to keep it here.' : 'No companies in this group.'}</p>`;
  const cls = (k) => [table.phone.includes(k) ? '' : 'lg', COLUMNS[k].left ? 'lfc' : ''].filter(Boolean).join(' ');
  const notes = [];
  if (table === TABLES.sector) notes.push('Ranks run from 0 to 100 within this group; 100 is the best.');
  if (rows.some((c) => Object.keys(factorRow(c).ranked_across || {}).length)) notes.push('* Ranked across every company: too few in this group.');
  if (keys.includes('return_1y')) notes.push('Returns leave out dividends.');
  if (keys.includes('beta')) notes.push('Adjusted beta is against a fund that tracks the FTSE All-Share.');
  if (factorData.error) notes.push(`Ranks and returns couldn't be loaded: ${friendlyError(factorData.error)}`);
  const paused = loadWatchlist().filter((c) => !isCompanyEnabled(c)).length;
  if (group === ALL_COMPANIES && paused) notes.push(`${paused} paused (Settings, Edit companies).`);
  return `<table class="rt"><thead><tr>${keys.map((k) => sortHead(k, COLUMNS[k], k === key, dir, cls(k))).join('')}</tr></thead>
    <tbody>${rows.map((c) => `<tr class="go" data-lei="${escapeHtml(c.lei)}">${keys.map((k) => `<td${cls(k) ? ` class="${cls(k)}"` : ''}>${COLUMNS[k].cell(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>
    ${notes.length ? `<p class="note">${escapeHtml(notes.join(' '))}</p>` : ''}`;
}

// The Overview's tables: company, price, day, a filing and its date.
function filingTable(rows) {
  return `<table class="pl"><thead><tr><th scope="col">Company</th><th scope="col">Price</th><th scope="col">Day</th><th scope="col" class="lfc">Latest filing</th><th scope="col" class="dt">Filed</th></tr></thead>
    <tbody>${rows.map((c) => `<tr class="go" data-lei="${escapeHtml(c.lei)}"><td>${companyCell(c)}</td><td>${priceCell(c.lei)}</td><td>${percent(dayMove(c.lei))}</td>${c.latest
    ? `<td class="lfc"><span class="wide">${filingLink(c.latest, c.latest.title || typeLabel(c.latest.category))}</span><span class="slim">${filingLink(c.latest, typeLabel(c.latest.category))}</span>${c.others ? ` <span class="none">and ${c.others} more</span>` : ''}</td><td class="dt"><span class="${isUnseen(c.latest) ? 'fresh' : 'none'}">${escapeHtml(dayMonth(c.latest.publishedAt))}</span></td>`
    : `<td class="lfc">${latestCell(null)}</td><td class="dt"></td>`}</tr>`).join('')}</tbody></table>`;
}

function overview() {
  const all = companyRows('');
  if (!all.length) return '<p class="note">No companies yet. Add one to see its filings, price and figures here.</p>';
  const shortlist = sortRows(companyRows(SHORTLIST), COLUMNS.name, 1);
  const unseen = new Map();
  for (const f of feedData.filings) if (!isRoutine(f) && isUnseen(f)) unseen.set(f.lei, [...(unseen.get(f.lei) || []), f]);
  const fresh = all.filter((c) => unseen.has(c.lei));
  for (const c of fresh) Object.assign(c, { latest: unseen.get(c.lei)[0], others: unseen.get(c.lei).length - 1 });
  fresh.sort((a, b) => String(b.latest.publishedAt).localeCompare(String(a.latest.publishedAt)));
  return `<section class="sect" id="shortlist"><h2 class="day"><a ${navLink({ group: SHORTLIST })}>Shortlist</a> <span class="none">${shortlist.length}</span></h2>
      ${shortlist.length ? filingTable(shortlist) : '<p class="note">Star a company to keep it here.</p>'}</section>
    <section class="sect" id="new"><h2 class="day">New <span class="none" id="new-count">${fresh.length}</span>${fresh.length ? '<button type="button" class="link" id="mark-seen">Mark all as seen</button>' : ''}</h2>
      ${feedData.error ? retry('filings', feedData.error, 'feed') : !feedData.loaded ? '<p class="note">Loading filings…</p>' : fresh.length ? filingTable(fresh) : '<p class="note">No new filings.</p>'}${failedNote()}</section>`;
}
function failedNote() {
  const failed = ((state.trust ? historyData : feedData).meta || {}).failedLeis || [];
  return failed.length ? `<p class="note">${companiesCount(failed.length)} couldn't be loaded. Settings, Diagnostics lists them.</p>` : '';
}

function renderCompanies() {
  const { group } = state;
  const starred = companyRows(SHORTLIST).length;
  const counts = groupCounts();
  const own = counts.filter(([id]) => id.startsWith(OWN_GROUP));
  const item = (id, n) => [groupLabel(id) || 'Overview', pageHref({ group: id }), id === group, n];
  renderRail([item(''), item(SHORTLIST, starred), { heading: 'Groups' }, ...counts.filter(([id]) => !id.startsWith(OWN_GROUP)).map(([id, n]) => item(id, n)),
    ...(own.length ? [{ heading: 'Your groups' }, ...own.map(([id, n]) => item(id, n))] : []),
    { heading: 'Everything' }, item(ALL_COMPANIES, activeLeis().length)], 'Group');
  const size = companyRows(group).length;
  put('head', `<h1>${escapeHtml(groupLabel(group) || 'Overview')}</h1>${group ? `<p>${size} ${group === TRUSTS ? KINDS.trust[size === 1 ? 'one' : 'many'] : KINDS.company[size === 1 ? 'one' : 'many']}</p>` : ''}${
    !group ? '<button type="button" class="tool push" data-add-company data-f="add">Add a company</button>'
      : tableFor(group).more.length && size ? `<button type="button" class="tool push lg" id="more-columns" data-f="more" aria-pressed="${moreColumns()}">${moreColumns() ? 'Fewer columns' : 'More columns'}</button>` : ''}`);
  put('body', group ? groupTable(group) : overview());
}

// ---- Filings ------------------------------------------------------------------------

function startOfDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function groupHeading(date, byMonth) {
  if (!date) return 'Undated';
  if (byMonth) return date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const days = Math.round((startOfDay(new Date()) - startOfDay(date)) / 86400000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }) });
}

function filingRow(f, byMonth) {
  const date = new Date(f.publishedAt || NaN);
  const valid = !Number.isNaN(date.getTime());
  const when = !valid ? '' : byMonth ? dayMonth(f.publishedAt) : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const href = safeHref(f.url);
  const title = escapeHtml(f.title || '(untitled)');
  const unseen = isUnseen(f);
  return `<li class="f${byMonth ? ' one' : ''}${unseen ? ' new' : ''}"><time${valid ? ` datetime="${escapeHtml(date.toISOString())}" title="${escapeHtml(date.toLocaleString())}"` : ''}>${escapeHtml(when)}</time>${
    byMonth ? '' : `<a class="co" ${navLink({ trust: f.lei })}>${escapeHtml(displayName(f.lei, f.company))}</a>`}<span class="ty" title="${escapeHtml(f.category || '')}">${escapeHtml(typeLabel(f.category))}</span>${
    href ? `<a class="hl" href="${escapeHtml(href)}" target="_blank" rel="noopener" data-key="${escapeHtml(f.key)}">${title}</a>` : `<span class="hl">${title}</span>`}${unseen ? '<span class="visually-hidden">(new)</span>' : ''}</li>`;
}

let shownView = '';
let shownCount = RENDER_STEP;
// Filings under day (or month) headings, a batch at a time.
function filingList(filings, byMonth) {
  // Back to one batch whenever the view itself changes.
  const view = `${window.location.search}|${showRoutine()}`;
  if (view !== shownView) { shownView = view; shownCount = RENDER_STEP; }
  let out = '';
  let heading = null;
  for (const f of filings.slice(0, shownCount)) {
    const d = new Date(f.publishedAt || NaN);
    const h = groupHeading(Number.isNaN(d.getTime()) ? null : d, byMonth);
    if (h !== heading) { out += `${heading === null ? '' : '</ul>'}<h2 class="day">${escapeHtml(h)}</h2><ul class="fl">`; heading = h; }
    out += filingRow(f, byMonth);
  }
  const left = filings.length - shownCount;
  return `${out}${heading === null ? '' : '</ul>'}${left > 0 ? `<p><button type="button" id="feed-more" data-f="feed-more">Show ${Math.min(left, RENDER_STEP)} more (${left} not shown)</button></p>` : ''}`;
}

const periodSelect = (to) => `<select data-go data-f="period" aria-label="Period">${DAY_OPTIONS.map((d) => `<option value="${escapeHtml(pageHref({ ...to, days: d }))}"${d === state.days ? ' selected' : ''}>${escapeHtml(capital(periodLabel(d)))}</option>`).join('')}</select>`;
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const routineBox = (f) => `<label class="routine"><input type="checkbox" data-routine data-f="${f}"${showRoutine() ? ' checked' : ''} /> Show routine filings</label>`;
const filingCount = (n) => `${n.toLocaleString()} filing${n === 1 ? '' : 's'}`;

function renderFilings() {
  const { market, group, type, days, q } = state;
  const here = { view: 'filings', market, group, type, days, q };
  const visible = visibleFilings();
  const counts = {};
  const anyType = visibleFilings({ type: false });
  for (const f of anyType) counts[typeOf(f.category)] = (counts[typeOf(f.category)] || 0) + 1;
  renderRail(TYPES.map((t) => [t.label, pageHref({ ...here, type: t.id }), t.id === type, feedData.loaded ? (t.id === 'all' ? anyType.length : counts[t.id] || 0) : null]), 'Type', routineBox('routine'));
  const unseen = visible.filter(isUnseen).length;
  const groups = [['', 'All groups'], [SHORTLIST, SHORTLIST], ...groupCounts().map(([id]) => [id, groupLabel(id)])];
  put('head', `<h1>Filings</h1><p id="status" aria-live="polite">${!feedData.loaded ? (feedData.error ? '' : 'Loading…') : `${filingCount(visible.length)}${unseen ? `, ${unseen} new` : ''}`}</p>${
    unseen ? '<button type="button" class="link" id="mark-seen">Mark all as seen</button>' : ''}
    <div class="menus"><select data-go data-f="market" aria-label="Market">${[['', 'UK filings'], ['eu', 'EU filings']].map(([id, label]) => `<option value="${escapeHtml(pageHref(id === market ? here : { view: 'filings', market: id, q }))}"${id === market ? ' selected' : ''}>${label}</option>`).join('')}</select>${periodSelect(here)}<select data-go data-f="group" aria-label="Group">${groups.map(([id, label]) => `<option value="${escapeHtml(pageHref({ ...here, group: id }))}"${id === group ? ' selected' : ''}>${escapeHtml(label)}</option>`).join('')}</select>
    <span class="phone">${routineBox('routine-phone')}</span></div>`);
  const other = market ? '' : 'eu';
  const matching = q ? `<p class="note">Matching “${escapeHtml(q)}”. <a class="more" ${navLink({ view: 'filings', market: other, q })}>Search ${other ? 'EU' : 'UK'} filings</a> <a class="more" ${navLink({ ...here, q: '' }, 'id="clear-search"')}>Clear search</a></p>` : '';
  if (feedData.error) put('body', retry('filings', feedData.error, 'feed'));
  else if (!feedData.loaded || (feedData.loading && feedData.days < feedDays())) put('body', '<p class="note">Loading filings…</p>');
  else if (!visible.length) put('body', `${matching}<p class="note">No filings match in the ${escapeHtml(periodLabel(days))}. Choose another type or a longer period.${market ? ' To add a French or Dutch company, ask Claude.' : ''}</p>`);
  else put('body', matching + filingList(visible, false) + failedNote());
}

// ---- A company ------------------------------------------------------------------------

const RETURNS_NOTE = 'Closing prices, adjusted for share splits. Dividends are not included.';
const AVERAGE_NOTE = "The group average gives every company equal weight, reset at the start of each month; a new listing joins the next month. It is built from today's watchlist, so earlier years leave out companies since removed or taken over and read a little high.";

function renderCompany() {
  const lei = state.trust;
  const company = watched(lei);
  const kind = kindOf(company);
  const { years, statements, figures } = companyData;
  const parts = [years, statements, figures];
  const hasFinancials = parts.some((p) => (p.data || []).length || p.error);
  const tabs = ['overview', 'filings', ...(hasFinancials ? ['financials'] : []), ...(company && kind === 'company' && MULTIPLES.some(([m]) => factorRow(company).metrics[m] !== undefined) ? ['valuation'] : []), ...(company && kind === 'company' && Object.keys(factorRow(company).ranks).length ? ['factors'] : [])];
  const waiting = { financials: parts.some((p) => p.loading), valuation: factorData.loading, factors: factorData.loading }[state.tab];
  const tab = tabs.includes(state.tab) || waiting ? state.tab : 'overview';
  const ticker = tickerFor(lei);
  const price = priceByLei.get(lei);
  const name = displayName(lei, historyData.filings[0] && historyData.filings[0].company);
  put('pick', '');
  put('rail', '');
  put('head', `<div class="chead"><div><h1 id="company-name" title="LEI ${escapeHtml(lei)}">${escapeHtml(name)} ${starButton(company)}</h1>
      <p class="sub">${ticker ? `${escapeHtml(ticker)}, ` : ''}${company ? `<a class="gl" ${navLink({ group: groupOf(company) })}>${escapeHtml(groupOf(company))}</a>${isCompanyEnabled(company) ? '' : ', paused'}` : 'not on your watchlist'}</p></div>
      ${price ? `<div class="price">${escapeHtml(formatClose(price))} <span>${percent(price.change_p)}</span><small>Close, ${escapeHtml(shortDate(price.date))}</small></div>` : ''}</div>
    <nav class="tabs" aria-label="Sections">${tabs.map((t) => `<a ${navLink({ trust: lei, tab: t }, `data-f="tab-${t}"`)}${t === tab ? ' aria-current="page"' : ''}>${TABS[t]}</a>`).join('')}</nav>`);
  ({ overview: renderCompanyOverview, filings: renderCompanyFilings, financials: renderFinancials, valuation: renderValuation, factors: renderFactors })[tab](company, kind);
}

function keyFigures(company, kind) {
  if (!company) return [];
  const r = factorRow(company);
  const year = (companyData.years.data || [])[0] || {};
  const beta = r.beta && [`<a class="gl" ${navLink({ view: 'indices' })}>${r.beta.adjusted.toFixed(2)}</a>${r.beta.explained < 0.2 ? '<small>rough guide</small>' : ''}`];
  const margin = year.revenue > 0 && year.operating_profit > 0 && `${((year.operating_profit / year.revenue) * 100).toFixed(1)}%`;
  return (kind === 'company'
    ? [['P/E', r.metrics.pe != null && r.metrics.pe.toFixed(1)], ['EPS growth', r.metrics.eps_growth != null && fraction(r.metrics.eps_growth)], ['Operating margin', margin], ['Adjusted beta', beta]]
    : [['1-year return', r.return_1y != null && fraction(r.return_1y)], ['5-year return', r.return_5y != null && fraction(r.return_5y)], ['Adjusted beta', beta]]).filter(([, v]) => v);
}

function renderCompanyOverview(company, kind) {
  const { chart } = companyData;
  const noChart = !company || watchlistBackend !== 'server' || (chart.data && chart.data.dates.length < 2);
  put('body', `<div class="over${noChart ? ' flat' : ''}" data-lei="${escapeHtml(state.trust)}">${noChart ? '' : '<section class="sheet" id="chart"></section>'}<div><dl class="kf" id="key-figures"></dl><section id="latest"></section></div></div>`);
  const drawn = noChart ? null : renderChart(chart, {
    key: state.trust, title: 'Share price', part: 'chart', name: displayName(state.trust),
    format: (v) => formatClose({ close: v, currency: (priceByLei.get(state.trust) || {}).currency }), about: `${RETURNS_NOTE} ${AVERAGE_NOTE}`,
  });
  if (drawn && drawn.events !== historyData.filings) {
    drawn.events = historyData.filings;
    drawn.setEvents(chartEvents(historyData.filings));
  }
  put('key-figures', keyFigures(company, kind).map(([label, v]) => `<div><dt>${label}</dt><dd>${v}</dd></div>`).join(''));
  const recent = distinctFilings(historyData.filings.filter((f) => !isRoutine(f))).slice(0, 3);
  put('latest', `<h2 class="sec">Latest filings</h2>${historyData.error ? retry('filings', historyData.error, 'history') : !historyData.loaded ? '<p class="note">Loading…</p>'
    : recent.map((f) => { const href = safeHref(f.url); return `<a class="mini"${href ? ` href="${escapeHtml(href)}" target="_blank" rel="noopener"` : ''} data-key="${escapeHtml(f.key)}" data-day="${londonDay(f.publishedAt)}" title="${escapeHtml(f.title || '')}">${escapeHtml(typeLabel(f.category))}<span>${escapeHtml(shortDate(londonDay(f.publishedAt)))}</span></a>`; }).join('')
      || '<p class="note">None in the last 5 years.</p>'}${recent.length ? `<a class="more" ${navLink({ trust: state.trust, tab: 'filings' })}>All filings</a>` : ''}`);
}

// One dot per day: the filings that can move a price, results first.
function chartEvents(filings) {
  const days = new Map();
  for (const f of distinctFilings(filings.filter((x) => x.publishedAt && CHART_TYPES.has(typeOf(x.category))))) {
    const day = londonDay(f.publishedAt);
    days.set(day, [...(days.get(day) || []), { label: typeLabel(f.category), title: f.title || '', url: f.url, key: f.key, results: typeOf(f.category) === 'results' }]);
  }
  return [...days].map(([day, items]) => ({ day, items: items.sort((a, b) => b.results - a.results) })).reverse();
}

// Draws `part` into #chart once per load, so later redraws of the page leave the chart alone. Returns the chart.
function renderChart(part, { key, title, name, format, about, part: retryName }) {
  const el = document.getElementById('chart');
  if (!part.data) {
    el.innerHTML = part.error ? retry('the chart', part.error, retryName) : '<p class="note chart-wait">Loading the chart…</p>';
    return null;
  }
  if (el.drawnFrom !== part.data) {
    el.drawnFrom = part.data;
    const { dates, closes, average, index, benchmark } = part.data;
    const comps = [average && { id: 'average', name: `${average.name} average`, values: average.closes }, index && { id: 'index', name: ALL_SHARE, values: index }, benchmark && { id: 'benchmark', name: ALL_SHARE, values: benchmark }].filter(Boolean);
    el.chart = createChart(el, { key, title, name, dates, values: closes, comps, format, about });
  }
  return el.chart;
}

function renderCompanyFilings() {
  const { trust, type, days } = state;
  const here = { trust, tab: 'filings', type, days };
  const visible = visibleFilings();
  const unseen = visible.filter(isUnseen).length;
  put('body', `<div class="head"><p id="status" aria-live="polite">${historyData.loaded ? `${filingCount(visible.length)}${unseen ? `, ${unseen} new` : ''}` : historyData.error ? '' : 'Loading…'}</p>${unseen ? '<button type="button" class="link" id="mark-seen">Mark all as seen</button>' : ''}
      <div class="menus"><select data-go data-f="type" aria-label="Type">${TYPES.map((t) => `<option value="${escapeHtml(pageHref({ ...here, type: t.id }))}"${t.id === type ? ' selected' : ''}>${escapeHtml(t.label)}</option>`).join('')}</select>${periodSelect(here)}${routineBox('routine')}</div></div>
    ${historyData.error ? retry('filings', historyData.error, 'history') : !historyData.loaded ? '<p class="note">Loading filings…</p>' : visible.length ? filingList(visible, true)
    : `<p class="note">No filings match in the ${escapeHtml(periodLabel(days))}. Choose another type or a longer period.</p>`}`);
}

// ---- Financials ---------------------------------------------------------------------------

let showGrowth = false;
const openStatements = new Set();

// Growth in percent from `was` to `now`; blank from zero or a negative base, where a percentage says nothing.
function growthText(now, was) {
  if (now == null || was == null || was <= 0) return '';
  const v = (now / was - 1) * 100;
  if (Math.abs(v) >= 1000) return '>999%';
  const text = Math.abs(v).toFixed(1);
  return `${Number(text) === 0 ? '' : v > 0 ? '+' : '−'}${text}%`;
}

function yearsTable(years) {
  const [latest] = years;
  const sign = CURRENCY_SIGNS[latest.currency] || `${latest.currency} `;
  const cents = { GBP: 'pence', USD: 'cents', EUR: 'cents' }[latest.eps_currency];
  const dp = Math.max(...['revenue', 'operating_profit', 'operating_cash_flow'].map((k) => Math.abs(latest[k] || 0))) < 100e6 ? 1 : 0;
  const number = (v, digits) => { const t = Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits }); return v < 0 ? `(${t})` : t; };
  const money = (v) => number(v / 1e6, dp);
  const cell = (text, growth) => `<td>${text || DASH}<small class="yg">${escapeHtml(growth || '')}</small></td>`;
  const amount = (label, key, show = money) => (years.some((y) => y[key] != null)
    ? `<tr><th scope="row">${label}</th>${years.map((y) => cell(y[key] == null ? '' : show(y[key]), growthText(y[key], y.was[key]))).join('')}</tr>` : '');
  // A percentage of two lines, blank where operating profit is zero or negative.
  const share = (label, top, bottom, digits) => {
    const of = (y) => (y.operating_profit > 0 && y[top] != null && y[bottom] > 0 ? (y[top] / y[bottom]) * 100 : null);
    const cells = years.map((y) => {
      const now = of(y);
      const was = of(y.was);
      const change = now == null || was == null ? null : Number((now - was).toFixed(digits));
      return [now, cell(now == null ? '' : `${now.toFixed(digits)}%`, change == null ? '' : `${change > 0 ? '+' : change < 0 ? '−' : ''}${Math.abs(change).toFixed(digits)}pp`)];
    });
    return cells.some(([now]) => now != null) ? `<tr><th scope="row">${label}</th>${cells.map(([, html]) => html).join('')}</tr>` : '';
  };
  // Banks report no revenue line, and their operating cash flow includes deposits: a conversion of it says nothing.
  const sells = years.some((y) => y.revenue != null);
  return `<section id="five-years"><h2 class="sec">Five years at a glance</h2>
    <div class="scroll"><table class="five"><thead><tr><th scope="col">${escapeHtml(sign)}m unless stated</th>${years.map((y) => `<th scope="col">${escapeHtml(monthYear(y.period_end))}${y.currency === latest.currency ? '' : ` (${escapeHtml(CURRENCY_SIGNS[y.currency] || y.currency)}m)`}</th>`).join('')}</tr></thead>
    <tbody>${amount('Revenue', 'revenue')}${amount('Operating profit', 'operating_profit')}${amount(`Basic EPS (${escapeHtml(cents || latest.eps_currency || '')})`, 'eps', (v) => number(cents ? v * 100 : v, cents ? 1 : 2))}${amount('Operating cash flow', 'operating_cash_flow')}${amount('Dividends paid', 'dividends')}${share('Operating margin', 'operating_profit', 'revenue', 1)}${sells ? share('Cash conversion', 'operating_cash_flow', 'operating_profit', 0) : ''}</tbody></table></div>
    <details class="about"><summary>About these figures</summary><p class="note">Each year is as first reported in that year's annual report. EPS is for continuing operations where the report gives it, and is restated for later share splits. Cash conversion is operating cash flow as a share of operating profit.</p>
    <p class="note">Growth compares each year with the prior-year figure in the same report, which may have been restated. It is blank from a zero or negative figure. For the two percentages, pp is the change in percentage points.</p></details></section>`;
}

function renderFinancials(company, kind) {
  const { years, statements, figures } = companyData;
  const has = (p) => (p.data || []).length > 0;
  const loading = [years, statements, figures].some((p) => p.loading && !p.data);
  put('body', `<div id="financials" class="${showGrowth ? 'yoy-on' : ''}">${has(years) || has(statements) ? `<label class="yoy"><input type="checkbox" id="yoy" data-f="yoy"${showGrowth ? ' checked' : ''} /> Show year-on-year growth</label>` : ''}
    ${years.error ? retry('the five-year table', years.error, 'years') : has(years) ? yearsTable(years.data) : ''}
    ${statements.error ? retry('the statements', statements.error, 'statements') : has(statements) ? `<section>${statementsTable(statements.data, pickedStatement)}</section>` : ''}
    ${figures.error ? retry('the key figures', figures.error, 'figures') : has(figures) ? `<section id="saved-figures"><h2 class="sec">Key figures</h2>${figuresTable(figures.data, kind)}</section>` : ''}
    ${loading ? '<p class="note">Loading…</p>' : ''}</div>`);
}

// ---- Valuation (ADR-042) --------------------------------------------------------------------

// Each multiple, its name, and the measure it's ranked by where that isn't itself.
const MULTIPLES = [['pb', 'P/B', 'book_yield'], ['pe', 'P/E'], ['ev_ebitda', 'EV/EBITDA'], ['ev_ebita', 'EV/EBITA'], ['ev_ebit', 'EV/EBIT'], ['dividend_yield', 'Dividend yield']];
const EV_MULTIPLES = ['ev_ebitda', 'ev_ebita', 'ev_ebit'];
const plainRank = (v) => (v == null ? DASH : `<div class="rk${v >= 80 ? ' hi' : ''}"><span>${v}</span><i><b style="width:${v}%"></b></i></div>`);

// ---- History on both tabs (ADR-046)

let pickedMonth = null; // null: today
const pickedMeasure = { valuation: 'pb', factors: 'rank:value' };
const multipleText = (metric, v) => (metric === 'dividend_yield' ? `${(v * 100).toFixed(1)}%` : v.toFixed(1));
// `names`: [[metric, name]] on this tab, to say which are still the annual report's after a half-year one.
function reportLine(dates, names) {
  if (!dates.statement) return '';
  const old = names.filter(([k]) => (dates.annual_metrics || []).includes(k)).map(([, label]) => label);
  return `${dates.half_year ? 'Half-year' : 'Annual'} report to ${escapeHtml(shortDate(dates.statement))}.${old.length ? ` Still from the annual report to ${escapeHtml(shortDate(dates.annual))}: ${escapeHtml(old.join('; '))}.` : ''}`;
}
const HALF_YEAR_NOTE = 'After a half-year report, profits, sales and dividends are for the twelve months to its end, and the balance sheet is its own.';

// The measures each tab can chart: [key, name, value of a month's row, how it is written, the sector's middle].
function historyMeasures(tab, financial) {
  if (tab === 'valuation') return MULTIPLES.filter(([k]) => !(financial && EV_MULTIPLES.includes(k))).map(([k, label]) => [k, label, (r) => r.metrics[k], (v) => multipleText(k, v), (r) => (r.medians || {})[k]]);
  return [...FACTOR_MEASURES.map(([f, label]) => [`rank:${f}`, `${label} rank`, (r) => r.ranks[f], (v) => String(Math.round(v))]),
    ...FACTOR_MEASURES.flatMap(([, , list]) => list).map(([k, label]) => [k, label, (r) => r.metrics[k], (v) => `${(v * 100).toFixed(1).replace('-', '−')}%`])];
}

// The chart above a tab's tables. Returns the row the tables show: the picked month's, else today's.
function renderHistory(company, tab) {
  const { lei } = company;
  put('body', `<div class="narrow" data-tab="${tab}" data-lei="${escapeHtml(lei)}"><div id="hist-bar"></div><section id="chart"></section><div id="hist-month"></div><div id="measures"></div></div>`);
  const today = factorRow(company);
  const el = document.getElementById('chart');
  const part = companyData['history-chart'];
  if (watchlistBackend !== 'server') return today;
  if (!part.data && !part.loading && !part.error) loadCompanyPart('history-chart');
  const months = (part.data && part.data.months) || [];
  const reading = part.data && part.data.reading;
  const measures = historyMeasures(tab, today.sector === 'Financials').filter(([, , of]) => months.filter((r) => of(r) != null).length > 1);
  if (!measures.length) {
    el.drawnFrom = null;
    el.innerHTML = part.error ? retry('the history', part.error, 'history-chart') : `<p class="note">${part.data ? 'The history appears here once it has been worked out.' : 'Loading the history…'}</p>`;
    put('hist-bar', '');
    put('hist-month', '');
    return today;
  }
  const [key, label, of, show, middle] = measures.find(([k]) => k === pickedMeasure[tab]) || measures[0];
  put('hist-bar', `<select id="measure" data-f="measure" aria-label="Measure to chart">${measures.map(([k, name]) => `<option value="${k}"${k === key ? ' selected' : ''}>${escapeHtml(name)}</option>`).join('')}</select>`);
  const last = months.length - 1;
  const found = months.findIndex((r) => r.month === pickedMonth);
  const at = found < 0 ? last : found;
  if (el.drawnFrom !== part.data || el.measure !== key) {
    Object.assign(el, { drawnFrom: part.data, measure: key, events: null });
    const middles = middle ? months.map((r) => middle(r) ?? null) : [];
    el.chart = createChart(el, {
      key: `${lei}-history`, title: label, name: displayName(lei), dates: months.map((r) => r.month), values: months.map((r) => of(r) ?? null),
      comps: middles.some((v) => v !== null) ? [{ id: 'median', name: `${groupOf(company)} median`, values: middles }] : [],
      format: show, range: key.startsWith('rank:') ? [0, 100] : null,
      onPick: (i) => { pickedMonth = i === last ? null : months[i].month; renderAll(); },
      about: `One point for each month end, using only the reports, prices and exchange rates out by then. Dots are results. ${HALF_YEAR_NOTE} ${part.data.delisted ? `Ranks compare the companies on your watchlist today with ${part.data.delisted} since de-listed, each up to its last trading day. Your watchlist was still chosen with hindsight, so treat this with care as a back-test.` : 'Ranks compare the companies on your watchlist today: any taken over or de-listed since are missing, which flatters the past, so don’t use this as a back-test. You can include them in Edit companies.'}`,
    });
  }
  if (el.events !== historyData.filings) {
    el.events = historyData.filings;
    el.chart.setEvents(chartEvents(historyData.filings).map((e) => ({ ...e, items: e.items.filter((x) => x.results) })).filter((e) => e.items.length));
  }
  el.chart.pick(at);
  put('hist-month', `<label>Figures at <select id="month" data-f="month">${months.map((r, i) => `<option value="${i === last ? '' : r.month}"${i === at ? ' selected' : ''}>${i === last ? 'the latest close' : escapeHtml(monthYear(r.month))}</option>`).reverse().join('')}</select></label>${reading ? `<p class="note">Half-year reports are still being read (${reading.done.toLocaleString()} of ${reading.total.toLocaleString()}), so more detail will appear.</p>` : ''}`);
  return at === last ? today : { ...today, ...months[at], ranked_across: months[at].ranked_across || {} };
}
document.addEventListener('change', (e) => {
  if (e.target.id === 'measure') pickedMeasure[state.tab] = e.target.value;
  else if (e.target.id === 'month') pickedMonth = e.target.value || null;
  else return;
  renderAll();
});

// Why today's figures aren't fit to choose the share on (lib/factors.js issuesOf); nothing for a past month.
const issuesNote = (r) => (!r.month && (r.issues || []).length ? `<p class="note" id="issues"><strong>Use these figures with care.</strong> ${escapeHtml(r.issues.join('. '))}.</p>` : '');

function renderValuation(company) {
  if (!company || !factorRow(company).as_of) { put('body', '<p class="note">Loading…</p>'); return; }
  const r = renderHistory(company, 'valuation');
  const medians = r.medians || {};
  const m = r.metrics;
  const dates = r.as_of;
  const financial = r.sector === 'Financials';
  const money = (v) => { const [n, unit] = Math.abs(v) >= 1e9 ? [v / 1e9, 'bn'] : [v / 1e6, 'm']; return `${n < 0 ? '−' : ''}${CURRENCY_SIGNS[dates.currency] || `${escapeHtml(dates.currency)} `}${Math.abs(n).toFixed(unit === 'bn' ? 2 : 0)}${unit}`; };
  const why = m.pb === null ? 'No score: equity is negative.' : 'No score: the report doesn’t give what P/B needs.';
  const rows = MULTIPLES.filter(([k]) => !(financial && EV_MULTIPLES.includes(k)));
  const notes = [
    'The score is the P/B rank alone. Ranks run from 0 to 100; 100 is the cheapest, or the highest yield.',
    (r.ranked_across || {}).value ? '* Ranked across every company: too few in this group.' : '',
    rows.some(([k]) => m[k] === null) ? 'n/m: not meaningful, because of a loss or negative equity.' : '',
    rows.some(([k]) => m[k] === undefined || medians[k] === undefined) ? 'A dash: the report doesn’t give the figures, or too few in the sector do.' : '',
    reportLine(dates, rows), dates.price ? `Close on ${escapeHtml(shortDate(dates.price))}.` : '',
    dates.shares ? `Market value uses the ${(dates.shares.count / 1e6).toLocaleString(undefined, { maximumFractionDigits: 1 })}m shares it <a class="gl" href="${escapeHtml(safeHref(dates.shares.url) || '#')}" target="_blank" rel="noopener">announced</a> on ${escapeHtml(shortDate(dates.shares.filed))}.` : m.market_value ? 'Market value uses a number of shares worked out from earnings per share.' : '',
  ];
  const method = [
    financial ? 'Enterprise value isn’t used for financial companies: borrowing is their trade.' : 'EV is market value plus borrowings, leases and minority interests, less cash. Pension deficits are left out. Profits are as reported, one-offs included.',
    r.sector === 'Real Estate' ? 'Operating profit can include changes in property values, which distorts the EV multiples.' : '',
    m.dividend_yield != null ? 'Dividend yield uses dividends paid in the year, specials included.' : '',
    HALF_YEAR_NOTE,
  ];
  put('measures', `${issuesNote(r)}<dl class="kf" id="valuation-score"><div><dt>Valuation score</dt><dd>${r.ranks.value == null ? '–' : `${r.ranks.value}${(r.ranked_across || {}).value ? '*' : ''}<small>out of 100</small>`}</dd></div>${m.market_value ? `<div><dt>Market value</dt><dd>${money(m.market_value)}</dd></div>` : ''}${m.enterprise_value ? `<div><dt>Enterprise value</dt><dd>${money(m.enterprise_value)}</dd></div>` : ''}</dl>
    ${r.ranks.value == null ? `<p class="note">${why}</p>` : ''}
    <table id="valuation"><thead><tr><th scope="col">Measure</th><th scope="col">${escapeHtml(displayName(company.lei))}</th><th scope="col">Sector median</th><th scope="col" class="lfc">Rank in ${escapeHtml(groupOf(company))}</th></tr></thead><tbody>${rows.map(([k, label, by]) => {
    return `<tr><th scope="row">${label}</th><td>${m[k] === null ? '<span class="none">n/m</span>' : m[k] === undefined ? DASH : multipleText(k, m[k])}</td><td>${medians[k] === undefined ? DASH : multipleText(k, medians[k])}</td><td class="lfc">${k === 'pb' ? rankCell(company, 'value', r) : plainRank((r.metric_ranks || {})[by || k])}</td></tr>`;
  }).join('')}</tbody></table>
    <p class="note">${notes.filter(Boolean).join(' ')}</p>
    <details class="about"><summary>How these are worked out</summary><p class="note">${method.filter(Boolean).join(' ')}</p></details>`);
}

// ---- Factors -------------------------------------------------------------------------------

const FACTOR_MEASURES = [
  ['value', 'Value', [['book_yield', 'Book value to price']]],
  ['quality', 'Quality', [['return_on_capital', 'Return on capital'], ['cash_return', 'Cash from operations to total assets'], ['equity_ratio', 'Equity to total assets'], ['return_on_equity', 'Return on equity']]],
  ['growth', 'Growth', [['eps_growth', 'EPS growth, one year'], ['revenue_growth', 'Revenue growth, one year'], ['eps_growth_3y', 'EPS growth a year, over three years']]],
  ['momentum', 'Momentum', [['return_12_1', '12-month return, less the latest month'], ['return_6m', 'Six-month return']]],
  ['earnings_momentum', 'Earnings momentum', [['eps_acceleration', 'Change in EPS growth rate'], ['results_reaction', 'Move on latest results, less the typical move']]],
];
const ROUGH_BETA = 'The index explains less than 20% of these moves, so the beta is a rough guide.';

function renderFactors(company) {
  if (!company || !Object.keys(factorRow(company).ranks).length) { put('body', '<p class="note">Loading…</p>'); return; }
  const r = renderHistory(company, 'factors');
  const group = groupOf(company);
  const beta = !r.month && r.beta; // worked out for today only
  const dates = r.as_of || {};
  put('measures', `${issuesNote(r)}<table id="factors"><thead><tr><th scope="col">Measure</th><th scope="col">${escapeHtml(displayName(company.lei))}</th><th scope="col" class="lfc">Rank in ${escapeHtml(group)}</th></tr></thead><tbody>${FACTOR_MEASURES.map(([factor, label, measures]) => {
    const got = measures.filter(([m]) => r.metrics[m] != null);
    return got.length ? `<tr class="total"><th scope="row">${label}</th><td></td><td class="lfc">${rankCell(company, factor, r)}</td></tr>${got.map(([m, name]) => `<tr><th scope="row">${name}</th><td>${(r.metrics[m] * 100).toFixed(1).replace('-', '−')}%</td><td class="lfc">${plainRank((r.metric_ranks || {})[m])}</td></tr>`).join('')}` : '';
  }).join('')}</tbody></table>
    <p class="note">Ranks run from 0 to 100; 100 is the best.${Object.keys(r.ranked_across || {}).length ? ' * Ranked across every company: too few in this group.' : ''} ${reportLine(dates, FACTOR_MEASURES.flatMap(([, , list]) => list))}${dates.price ? ` Close on ${escapeHtml(shortDate(dates.price))}.` : ''}</p>
    ${beta ? `<h2 class="sec">Beta against the <a class="gl" ${navLink({ view: 'indices' })}>${ALL_SHARE}</a></h2><dl class="kf" id="beta"><div><dt>Beta</dt><dd>${beta.raw.toFixed(2)}</dd></div><div><dt>Adjusted beta</dt><dd>${beta.adjusted.toFixed(2)}</dd></div><div><dt>Explained by index</dt><dd>${Math.round(beta.explained * 100)}%</dd></div></dl>${beta.explained < 0.2 ? `<p class="note">${ROUGH_BETA}</p>` : ''}` : ''}`);
}

// ---- Screener (ADR-051) ----------------------------------------------------------------------

const SCREEN_SIZES = [['', 'Any size'], ['250', 'Over £250m'], ['1000', 'Over £1bn'], ['5000', 'Over £5bn']]; // £m
const SCREEN_MINIMUMS = ['', '20', '30', '40', '50'];
const MAX_WEIGHT = 4;
const NO_RANK = { value: 'No value rank: it has no positive book value', quality: 'No quality rank: figures missing from its annual report', momentum: 'No momentum rank: too short a price history', growth: 'No growth rank: no earlier profit or sales to compare with' };
const pounds = (v) => (v == null ? DASH : v >= 1e9 ? `£${(v / 1e9).toFixed(1)}bn` : `£${Math.round(v / 1e6)}m`);
const SCREEN_COLUMNS = {
  place: { label: 'No.', lg: true, value: (c) => c.place, cell: (c) => `<span class="none">${c.place}</span>` },
  name: { label: 'Company', text: true, left: true, value: (c) => lower(c.shown), cell: companyCell },
  score: { label: 'Score', value: (c) => -c.place, cell: (c) => `<strong>${c.score}</strong>` },
  value: { ...COLUMNS.value, short: 'Val' },
  quality: { ...COLUMNS.quality, short: 'Qual' },
  momentum: { ...COLUMNS.momentum, short: 'Mom' },
  growth: { ...COLUMNS.growth, short: 'Gro' },
  sector: { label: 'Sector', text: true, left: true, lg: true, value: (c) => c.r.sector || '', cell: (c) => escapeHtml(c.r.sector || NO_SECTOR) },
  size: { label: 'Market value', lg: true, value: (c) => c.r.market_value_gbp, cell: (c) => pounds(c.r.market_value_gbp) },
  pb: { ...COLUMNS.pb, lg: true },
  pe: { ...COLUMNS.pe, lg: true },
  return_1y: { ...COLUMNS.return_1y, lg: true },
};
const screenSort = (sort) => ({ key: sort.replace(/^-/, ''), dir: sort.startsWith('-') ? -1 : 1 });

// The screen's settings live in the address; anything not understood there is the default.
function readScreen(params) {
  const pick = (key, allowed) => (allowed.includes(params.get(key)) ? params.get(key) : '');
  const asked = (params.get('weights') || '').split(',').map(Number);
  const valid = asked.length === SCORED.length && asked.every((w) => Number.isInteger(w) && w >= 0 && w <= MAX_WEIGHT) && asked.some(Boolean);
  const sort = params.get('sort') || '';
  return {
    sector: pick('sector', SECTORS), size: pick('size', SCREEN_SIZES.map(([id]) => id)), min: pick('min', SCREEN_MINIMUMS),
    weights: valid ? asked : SCORED.map(() => 1), sort: Object.hasOwn(SCREEN_COLUMNS, screenSort(sort).key) ? sort : 'place', show: pick('show', ['excluded']),
  };
}
function screenParams({ sector, size, min, weights, sort, show }) {
  const even = weights.every((w) => w === weights[0]);
  return Object.fromEntries(Object.entries({ sector, size, min, weights: even ? '' : weights.join(','), sort: sort === 'place' ? '' : sort, show }).filter(([, v]) => v));
}

// Every operating company the server ranks, scored with the weights in the address, and those the filters leave.
function screenRows() {
  const { sector, size, min, weights } = state.screen;
  const scores = scoreCompanies(factorData.rows, Object.fromEntries(SCORED.map((f, i) => [f, weights[i]])));
  const used = SCORED.filter((f, i) => weights[i]);
  const all = factorData.rows.filter((r) => r.kind === 'company').map((r) => Object.assign(Object.create(watched(r.lei) || { lei: r.lei, name: r.name }), { shown: displayName(r.lei, r.name), r, ...scores.get(r.lei) }));
  const inSector = (c) => !sector || c.r.sector === sector;
  const scored = all.filter((c) => c.place);
  return {
    scored,
    shown: scored.filter((c) => inSector(c) && (!size || c.r.market_value_gbp >= size * 1e6) && (!min || used.every((f) => c.r.ranks[f] >= min))),
    excluded: all.filter((c) => !c.place && inSector(c)).map((c) => Object.assign(c, { why: c.r.issues && c.r.issues.length ? c.r.issues.join('. ') : used.filter((f) => c.r.ranks[f] == null).map((f) => NO_RANK[f]).join('. ') })),
  };
}
const sortedScreen = (rows) => { const { key, dir } = screenSort(state.screen.sort); return sortRows(rows, SCREEN_COLUMNS[key], dir); };

function renderScreener() {
  const { screen } = state;
  const { sector, size, min, weights, show } = screen;
  put('pick', '');
  put('rail', '');
  const to = (change) => escapeHtml(pageHref({ view: 'screener', screen: { ...screen, ...change } }));
  const menu = (key, label, options) => `<select data-go data-f="screen-${key}" aria-label="${escapeHtml(label)}">${options.map(([change, text, on]) => `<option value="${to(change)}"${on ? ' selected' : ''}>${escapeHtml(text)}</option>`).join('')}</select>`;
  const weightMenu = (f, i) => {
    const name = f[0].toUpperCase() + f.slice(1);
    return menu(f, `${name} weight`, Array.from({ length: MAX_WEIGHT + 1 }, (_, w) => [{ weights: weights.map((x, k) => (k === i ? w : x)) }, w ? `${name} × ${w}` : `${name} off`, w === weights[i]])
      .filter(([change]) => change.weights.some(Boolean)));
  };
  const { scored, shown, excluded } = screenRows();
  const changed = Object.keys(screenParams({ ...screen, sort: 'place', show: '' })).length;
  put('head', `<h1>Screener</h1>${factorData.loaded ? `<p>${show ? `${excluded.length} left out` : shown.length === scored.length ? `${scored.length} companies` : `${shown.length} of ${scored.length} companies`}</p>` : ''}
    <div class="menus screen" role="group" aria-label="Filters">${menu('sector', 'Sector', ['', ...SECTORS].map((s) => [{ sector: s }, s || 'All sectors', s === sector]))}${show ? '' : `${menu('size', 'Market value', SCREEN_SIZES.map(([id, text]) => [{ size: id }, text, id === size]))}${menu('min', 'Lowest rank allowed', SCREEN_MINIMUMS.map((v) => [{ min: v }, v ? `Every rank ${v} or more` : 'Any ranks', v === min]))}`}</div>
    ${show ? '' : `<div class="menus screen" role="group" aria-label="Weights">${SCORED.map(weightMenu).join('')}</div>`}
    <div class="menus screen"><a class="more" href="${to({ show: show ? '' : 'excluded' })}" data-nav data-f="screen-show">${show ? 'Back to the ranking' : `${excluded.length} left out, and why`}</a>${changed ? `<a class="more" ${navLink({ view: 'screener' }, 'data-f="screen-reset"')}>Reset</a>` : ''}${!show && shown.length ? '<button type="button" class="tool" id="screen-csv" data-f="screen-csv">Download CSV</button>' : ''}</div>`);
  if (!factorData.loaded) { put('body', factorData.error ? retry('the ranks', factorData.error, 'factors') : '<p class="note">Loading…</p>'); return; }
  if (show) {
    put('body', excluded.length ? `<table class="left-out"><thead><tr><th scope="col">Company</th><th scope="col" class="lfc">Why it has no score</th></tr></thead><tbody>${sortRows(excluded, SCREEN_COLUMNS.name, 1).map((c) => `<tr class="go" data-lei="${escapeHtml(c.lei)}"><td>${companyCell(c)}</td><td class="lfc">${escapeHtml(c.why)}</td></tr>`).join('')}</tbody></table>` : '<p class="note">None left out.</p>');
    return;
  }
  if (!shown.length) { put('body', '<p class="note">No companies match these filters.</p>'); return; }
  const { key, dir } = screenSort(screen.sort);
  const columns = Object.entries(SCREEN_COLUMNS);
  const cls = (c) => [c.lg ? 'lg' : '', c.left ? 'lfc' : ''].filter(Boolean).join(' ');
  put('body', `<div class="scroll"><table class="rt" id="screen"><thead><tr>${columns.map(([k, c]) => sortHead(k, c, k === key, dir, cls(c))).join('')}</tr></thead>
    <tbody>${sortedScreen(shown).map((c) => `<tr class="go" data-lei="${escapeHtml(c.lei)}">${columns.map(([, col]) => `<td${cls(col) ? ` class="${cls(col)}"` : ''}>${col.cell(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
    <p class="note">The score puts every eligible company in order of its average rank, best at 100. Each rank compares a company with its own sector. A weight of × 2 counts twice as much as × 1.${shown.some((c) => Object.keys(c.r.ranked_across || {}).length) ? ' * Ranked across every company: too few in its sector.' : ''}</p>
    <p class="note">No P/E means a loss, or earnings the app can’t read. Growth may then rest on sales alone. Returns leave out dividends.</p>`);
}

function exportScreen() {
  const csv = [['Place', 'Company', 'Ticker', 'LEI', 'Score', ...SCORED.map((f) => `${f[0].toUpperCase()}${f.slice(1)} rank`), 'Sector', 'Market value (GBP)', 'P/B', 'P/E', '1-year return', 'Accounts to', 'Price date'],
    ...sortedScreen(screenRows().shown).map((c) => [c.place, c.shown, tickerFor(c.lei), c.lei, c.score, ...SCORED.map((f) => c.r.ranks[f]), c.r.sector, c.r.market_value_gbp, c.r.metrics.pb, c.r.metrics.pe, c.r.return_1y, (c.r.as_of || {}).statement, (c.r.as_of || {}).price])];
  downloadBlob(csv.map((l) => l.map((v) => toCsvField(v ?? '')).join(',')).join('\n'), 'text/csv;charset=utf-8', `screener-${new Date().toISOString().slice(0, 10)}.csv`);
}

// ADR-054: what stands in for the index, by the name the pages use.
const ALL_SHARE = 'FTSE All-Share fund';

// ---- Portfolio (ADR-052) ----------------------------------------------------------------------

const portfolioData = { data: null, amount: null, error: null, saving: false, at: 0 };
async function loadPortfolio() {
  const { amount } = state;
  Object.assign(portfolioData, { amount, data: null, error: null, at: Date.now() });
  try {
    const { ok, status, data } = await parseJsonResponse(await fetch(`/api/portfolio${amount ? `?amount=${encodeURIComponent(amount)}` : ''}`));
    if (portfolioData.amount !== amount) return; // another amount was asked for while this one loaded
    if (!ok) throw new Error(data.error || `HTTP ${status}`);
    portfolioData.data = data;
  } catch (err) {
    if (portfolioData.amount !== amount) return;
    portfolioData.error = err.message || String(err);
  }
  renderAll();
}
// What the page shows: the quarter in the address, else the rebalance waiting, else the latest saved.
function shownPortfolio() {
  const { saved, proposal } = portfolioData.data;
  return saved.find((p) => p.quarter === state.quarter) || proposal || saved[0] || null;
}
async function savePortfolio() {
  const { proposal } = portfolioData.data;
  if (portfolioData.saving || !window.confirm(`Save this as the portfolio for ${quarterName(proposal.quarter)}? It can't be changed afterwards. The app doesn't place any trades.`)) return;
  portfolioData.saving = true;
  renderAll();
  try {
    const res = await fetch('/api/portfolio', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: proposal.id, ...(state.amount ? { amount: Number(state.amount) } : {}) }) });
    const { ok, status, data } = await parseJsonResponse(res);
    if (!ok) { showNotice(data.error || `HTTP ${status}`); if (status === 409) loadPortfolio(); return; }
    portfolioData.data = data;
  } catch (err) {
    showNotice(`The portfolio couldn't be saved. ${friendlyError(err.message || err)}`);
  } finally {
    portfolioData.saving = false;
    renderAll();
  }
}

const quarterName = (q) => q.replace(/^(\d+)-Q(\d)$/, 'quarter $2 of $1');
const inPounds = (v) => `£${Math.round(v).toLocaleString('en-GB')}`;
const pencePrice = (v) => (v >= 100 ? `£${v.toFixed(2)}` : `${(v * 100).toFixed(1)}p`);

function renderPortfolio() {
  put('pick', '');
  put('rail', '');
  const { data, error, saving } = portfolioData;
  if (!data) {
    put('head', '<h1>Portfolio</h1>');
    put('body', error ? retry('the portfolio', error, 'portfolio') : '<p class="note">Loading…</p>');
    return;
  }
  const { saved, proposal, rules, next, enabled } = data;
  const p = shownPortfolio();
  if (!p) { put('head', '<h1>Portfolio</h1>'); put('body', '<p class="note">There are no share prices to build a portfolio from yet.</p>'); return; }
  const waiting = p === proposal;
  const month = next && new Date(`${next}-01T00:00:00Z`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const quarters = [...(proposal ? [['', 'Proposed now']] : []), ...saved.map((s) => [s.quarter, `Saved, ${quarterName(s.quarter)}`])];
  const options = quarters.map(([q, text]) => `<option value="${escapeHtml(pageHref({ view: 'portfolio', amount: state.amount, quarter: q }))}"${(waiting ? '' : p.quarter) === q ? ' selected' : ''}>${escapeHtml(text)}</option>`).join('');
  put('head', `<h1>Portfolio</h1><p>${waiting ? `${saved.length ? 'A new rebalance is ready' : 'A first portfolio is ready'}. Nothing is saved until you accept it.` : `Saved for ${quarterName(p.quarter)}.${proposal ? ' A new rebalance is ready.' : ` The next rebalance is ready after the first trading day of ${escapeHtml(month)}.`}`}</p>
    ${quarters.length > 1 ? `<div class="menus screen"><select data-go data-f="portfolio-quarter" aria-label="Portfolio">${options}</select></div>` : ''}
    ${waiting ? `<form class="menus screen amount" id="amount-form"><label for="amount">Amount to invest, £</label><input type="number" id="amount" name="amount" data-f="amount" min="1000" max="1000000000" step="any" required value="${escapeHtml(state.amount || String(Math.round(p.amount || 100000)))}" /><button type="submit" data-f="amount-go">Work out shares</button></form>` : ''}
    ${p.problem ? '' : `<div class="menus screen">${waiting && enabled ? `<button type="button" id="portfolio-save" data-f="portfolio-save"${saving ? ' disabled' : ''}>${saving ? 'Saving…' : 'Accept and save'}</button>` : ''}<button type="button" class="tool" id="portfolio-csv" data-f="portfolio-csv">Download CSV</button></div>`}`);
  if (p.problem) { put('body', `<p class="note" role="alert">${escapeHtml(p.problem)}</p>`); return; }
  const company = (c) => `<a ${navLink({ trust: c.lei })}><span class="nm">${escapeHtml(displayName(c.lei, c.name))}</span>${c.ticker ? ` <span class="tk">${escapeHtml(c.ticker)}</span>` : ''}</a>`;
  const first = p.turnover === null;
  const bySector = new Map();
  for (const h of p.holdings) { const s = bySector.get(h.sector) || { n: 0, value: 0 }; bySector.set(h.sector, { n: s.n + 1, value: s.value + h.value }); }
  const share = (v) => `${((v / p.amount) * 100).toFixed(1)}%`;
  const used = waiting ? rules : p.rules;
  const line = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;
  const track = p === saved[0] ? data.track : null;
  put('body', `<div id="portfolio">${track ? `${trackSection(track, company)}<h2 class="sec">Rebalance on ${escapeHtml(shortDate(p.price_date))}</h2>` : ''}
    <dl class="kf">${line('Portfolio', inPounds(p.amount))}${line('To buy', inPounds(p.bought))}${first ? '' : line('To sell', inPounds(p.sold)) + line('Turnover', `${(p.turnover * 100).toFixed(0)}%`)}${line('Estimated costs', inPounds(p.cost))}${line('Left in cash', inPounds(p.cash))}</dl>
    ${p.holdings.length < used.holdings ? `<p class="note" role="alert">Only ${p.holdings.length} companies could be held, so the rest stays in cash.</p>` : ''}
    ${first ? '' : `<h2 class="sec">Trades</h2>${p.trades.length ? `<table class="rt" id="trades"><thead><tr><th scope="col">Company</th><th scope="col" class="lfc">Trade</th><th scope="col">Shares</th><th scope="col">Value</th></tr></thead><tbody>${p.trades.map((t) => `<tr><td>${company(t)}<span class="why">${escapeHtml(t.why)}</span></td><td class="lfc">${t.side === 'buy' ? 'Buy' : 'Sell'}</td><td>${t.shares.toLocaleString('en-GB')}</td><td>${inPounds(t.value)}</td></tr>`).join('')}</tbody></table>` : '<p class="note">None needed.</p>'}`}
    <h2 class="sec">${p.holdings.length} holdings</h2>
    <table class="rt" id="holdings"><thead><tr><th scope="col">Company</th><th scope="col" class="lg lfc">Sector</th><th scope="col" class="lg">Score</th><th scope="col">Price</th><th scope="col">Shares</th><th scope="col">Value</th><th scope="col" class="lg">Weight</th></tr></thead>
    <tbody>${p.holdings.map((h) => `<tr class="go" data-lei="${escapeHtml(h.lei)}"><td>${company(h)}<span class="why">${escapeHtml(h.why)}</span></td><td class="lg lfc">${escapeHtml(h.sector)}</td><td class="lg">${h.score}</td><td>${pencePrice(h.price_gbp)}</td><td>${h.shares.toLocaleString('en-GB')}</td><td>${inPounds(h.value)}</td><td class="lg">${share(h.value)}</td></tr>`).join('')}</tbody></table>
    ${p.passed.length ? `<p class="note">Passed over because their sector was full: ${escapeHtml(p.passed.map((c) => `${displayName(c.lei, c.name)} (number ${c.place})`).join(', '))}.</p>` : ''}
    <h2 class="sec">Sectors</h2>
    <table id="sectors"><thead><tr><th scope="col">Sector</th><th scope="col">Holdings</th><th scope="col">Weight</th></tr></thead><tbody>${[...bySector].sort((a, b) => b[1].value - a[1].value).map(([s, v]) => `<tr><th scope="row">${escapeHtml(s)}</th><td>${v.n}</td><td>${share(v.value)}</td></tr>`).join('')}</tbody></table>
    <p class="note">Up to ${used.holdings} companies in equal parts, at most ${used.perSector} from one sector. A holding stays while it is in the top ${used.keepTo} of the <a class="gl" ${navLink({ view: 'screener' })}>Screener</a>. Prices are the latest closes up to ${escapeHtml(shortDate(p.price_date))}, in pounds. Costs assume ${used.stampDuty * 100}% stamp duty on purchases and ${used.spread * 100}% a trade for the spread; broker fees aren't included, and some shares are free of stamp duty.</p>
    <p class="note">This is a model that follows fixed rules, not advice. The app never places trades.</p></div>`);
  if (track && track.dates.length > 1) {
    track.chart ||= { data: { dates: track.dates, closes: track.levels, benchmark: track.index_return === null ? null : track.index } };
    renderChart(track.chart, { key: 'portfolio', title: 'Portfolio and All-Share fund', part: 'portfolio', name: 'Portfolio', format: (v) => v.toFixed(1), about: 'Both start at 100, before the cost of the first purchases. Dividends are included for the fund, not for the portfolio.' });
  }
}

// The record since the first saved portfolio (ADR-053). company(c): its link.
function trackSection(t, company) {
  const line = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;
  const gain = (v) => { const n = Math.round(Math.abs(v)); return n ? `<span class="${v < 0 ? 'down' : 'up'}">${v < 0 ? '−' : '+'}${inPounds(n)}</span>` : '£0'; };
  const table = (id, label, rows) => `<table class="rt" id="${id}"><thead><tr><th scope="col">${label}</th><th scope="col">Added or lost</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
  const started = t.dates.length > 1;
  return `<h2 class="sec">Track record</h2>
    <dl class="kf" id="record">${line(`Value, ${escapeHtml(shortDate(t.to))}`, inPounds(t.value))}${line('Gain or loss after costs', gain(t.gain))}${line('Portfolio return', percent(t.return * 100))}${t.index_return === null ? '' : line(`${ALL_SHARE}, dividends included`, percent(t.index_return * 100))}${line('Estimated costs so far', inPounds(t.costs))}${Math.abs(t.added) >= 1 ? line('Money added or taken out', gain(t.added)) : ''}</dl>
    ${started ? '<section class="sheet" id="chart"></section>' : '<p class="note">The chart starts with the next closing prices.</p>'}
    <p class="note">Since ${escapeHtml(shortDate(t.from))}. The portfolio counts share price moves only. The fund (SPDR FTSE UK All Share, FTAL) reinvests its dividends, so the comparison favours it by about the market's dividend yield each year. No dealing costs are taken off the fund.${t.index_return === null ? ' There are no prices for the fund yet, so there is no comparison. Settings, Data integrity shows why if the last update failed.' : ''}</p>
    ${started ? `<div class="two"><div><h2 class="sec">By sector</h2>${table('sector-gains', 'Sector', t.sectors.map((x) => `<tr><td>${escapeHtml(x.sector)}</td><td>${gain(x.gain)}</td></tr>`))}</div>
    <div><h2 class="sec">By holding</h2>${table('holding-gains', 'Company', t.holdings.map((h) => `<tr class="go" data-lei="${escapeHtml(h.lei)}"><td>${company(h)}${h.held ? '' : '<span class="why">Sold</span>'}</td><td>${gain(h.gain)}</td></tr>`))}</div></div>
    <p class="note">What each sector and holding added or lost, before costs.</p>` : ''}`;
}

function exportPortfolio() {
  const p = shownPortfolio();
  const trades = new Map(p.trades.map((t) => [t.lei, t]));
  const held = new Set(p.holdings.map((h) => h.lei));
  const row = (c, shares) => { const t = trades.get(c.lei); return [displayName(c.lei, c.name), c.ticker, c.lei, c.sector, c.place, c.score, c.price_gbp, shares, shares ? c.value : 0, t ? t.side : '', t ? t.shares : '', t ? t.value : '', c.why]; };
  const csv = [['Company', 'Ticker', 'LEI', 'Sector', 'Place', 'Score', 'Price (GBP)', 'Shares held', 'Value (GBP)', 'Trade', 'Shares traded', 'Trade value (GBP)', 'Why'],
    ...p.holdings.map((h) => row(h, h.shares)), ...p.trades.filter((t) => !held.has(t.lei)).map((t) => row(t, 0))];
  downloadBlob(csv.map((l) => l.map((v) => toCsvField(v ?? '')).join(',')).join('\n'), 'text/csv;charset=utf-8', `portfolio-${p.price_date}.csv`);
}

// ---- Indices --------------------------------------------------------------------------------

let allBetas = false;
const betaSort = { key: 'adjusted', dir: -1 };
const BETA_COLUMNS = {
  name: { label: 'Company', text: true, value: (c) => lower(c.shown), cell: companyCell },
  group: { label: 'Group', text: true, value: (c) => groupOf(c), cell: (c) => escapeHtml(groupOf(c)), cls: 'lg lfc' },
  raw: { label: 'Beta', value: (c) => c.beta.raw, cell: (c) => c.beta.raw.toFixed(2), cls: 'lg' },
  explained: { label: 'Explained by index', value: (c) => c.beta.explained, cell: (c) => `${Math.round(c.beta.explained * 100)}%`, cls: 'lg' },
  adjusted: { label: 'Adjusted beta', value: (c) => c.beta.adjusted, cell: (c) => c.beta.adjusted.toFixed(2) },
};

function renderIndices() {
  put('pick', '');
  put('rail', '');
  const { data } = indexChart;
  const level = (v) => v.toLocaleString(undefined, { maximumFractionDigits: 1 });
  const n = data ? data.closes.length - 1 : -1;
  put('head', `<div class="chead"><h1>${ALL_SHARE}</h1>${n > 0 ? `<div class="price">${level(data.closes[n])} <span>${percent((data.closes[n] / data.closes[n - 1] - 1) * 100, 2)}</span><small>Close, ${escapeHtml(shortDate(data.dates[n]))}</small></div>` : ''}</div>`);
  if (data && n < 1) {
    put('body', '<p class="note">There are no prices for the FTSE All-Share fund yet. Settings, Data integrity shows why if the last update failed.</p>');
    return;
  }
  put('body', '<section class="sheet" id="chart"></section><section id="betas"></section>');
  renderChart(indexChart, { key: 'index', title: 'Fund price', part: 'index', name: ALL_SHARE, format: level, about: 'Closing prices of the SPDR FTSE UK All Share fund (FTAL), which tracks the index. It reinvests its dividends, so they are included.' });
  const rows = companyRows('').filter((c) => factorRow(c).beta);
  for (const c of rows) c.beta = factorRow(c).beta;
  if (!rows.length) { put('betas', factorData.error ? retry('the betas', factorData.error, 'factors') : factorData.loaded ? '' : '<p class="note">Loading the betas…</p>'); return; }
  const ranked = sortRows([...rows], BETA_COLUMNS.adjusted, -1);
  const short = (label, list) => `<table><thead><tr><th scope="col">${label}</th><th scope="col">Adjusted beta</th></tr></thead><tbody>${list.map((c) => `<tr class="go" data-lei="${escapeHtml(c.lei)}"><td><a ${navLink({ trust: c.lei })}>${escapeHtml(c.shown)}</a></td><td>${c.beta.adjusted.toFixed(2)}</td></tr>`).join('')}</tbody></table>`;
  const { key, dir } = betaSort;
  put('betas', `<div class="head"><h2 class="sec">Company betas</h2><button type="button" class="tool push" id="all-betas" data-f="all-betas">${allBetas ? 'Show fewer' : `Show all ${rows.length}`}</button></div>
    ${allBetas ? `<table class="rt"><thead><tr>${Object.entries(BETA_COLUMNS).map(([k, c]) => sortHead(k, c, k === key, dir, c.cls)).join('')}</tr></thead><tbody>${sortRows(rows, BETA_COLUMNS[key], dir).map((c) => `<tr class="go" data-lei="${escapeHtml(c.lei)}">${Object.values(BETA_COLUMNS).map((col) => `<td${col.cls ? ` class="${col.cls}"` : ''}>${col.cell(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`
    : `<div class="two">${short('Highest', ranked.slice(0, 5))}${short('Lowest', ranked.slice(-5).reverse())}</div>`}
    <details class="about"><summary>How beta is worked out</summary><p class="note">From weekly share price moves over the latest two years, or since listing if at least a year. Above 1, a share has tended to move more than the index; below 1, less. Adjusted beta is 0.67 times the measured beta plus 0.33, because betas tend to drift towards 1. Where the index explains less than 20% of the moves, the beta is a rough guide. Shares priced in dollars or euros use their own currency, so their betas include currency moves.</p></details>`);
}

// ---- Search ----------------------------------------------------------------------------------

function hideSearchResults() {
  document.getElementById('search-results').hidden = true;
}
function renderSearchResults() {
  const typed = document.getElementById('search').value.trim();
  const q = lower(typed);
  if (!q) { hideSearchResults(); return; }
  const score = (c) => { const [name, ticker] = [lower(c.shown), lower(tickerFor(c.lei))]; return ticker === q ? 0 : name.startsWith(q) ? 1 : ticker.startsWith(q) ? 2 : name.includes(q) || ticker.includes(q) ? 3 : 9; };
  const found = loadWatchlist().map((c) => ({ lei: c.lei, shown: displayName(c.lei, c.name) })).map((c) => ({ ...c, score: score(c) })).filter((c) => c.score < 9)
    .sort((a, b) => a.score - b.score || a.shown.localeCompare(b.shown)).slice(0, 8);
  const filings = feedData.filings.filter((f) => filingMatches(f, q)).length;
  document.getElementById('search-results').innerHTML = `${found.map((c) => `<a ${navLink({ trust: c.lei })}>${escapeHtml(c.shown)} <span class="tk">${escapeHtml(tickerFor(c.lei))}</span></a>`).join('')}
    <a class="all" ${navLink({ view: 'filings', q: typed })}>Filings matching “${escapeHtml(typed)}” <span class="tk">${feedData.loaded ? `${filings} in ${feedData.days} days` : ''}</span></a>`;
  document.getElementById('search-results').hidden = false;
}

function initSearch() {
  const input = document.getElementById('search');
  const results = document.getElementById('search-results');
  let timer; // waits for a pause in typing, as each look goes through every filing
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(renderSearchResults, 150); });
  input.addEventListener('focus', () => { if (state.view !== 'filings' || input.value !== state.q) renderSearchResults(); });
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    clearTimeout(timer);
    renderSearchResults();
    const first = !results.hidden && results.querySelector('a');
    if (first) navigate(first.getAttribute('href'));
    else if (state.q) navigate(pageHref({ ...state, q: '' })); // emptied: back to every filing
    input.blur();
  });
  document.querySelector('.search-wrap').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const links = [input, ...results.querySelectorAll('a')];
    const to = links[links.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1)];
    if (!results.hidden && to) { e.preventDefault(); to.focus(); }
  });
}

// With VIEW_TOKEN_SECRET set, the RSS link carries one encrypted `v` token
// (lib/viewToken.js) instead of readable LEIs; `all` stays a plain param.
// A null token means no secret is configured, so stop asking.
let viewTokensAvailable = true;
const viewTokenCache = new Map();
async function updateFeedLink() {
  const link = document.getElementById('feed-link');
  const leis = state.trust ? [state.trust] : activeLeis().filter((lei) => inGroup(watched(lei), state.group));
  if (leis.length === 0) { link.removeAttribute('href'); return; }
  const readable = new URLSearchParams(feedQuery({ leis, days: state.days, rss: true }));
  link.href = `/api/feed?${readable}`;
  if (!viewTokensAvailable) return;
  const view = JSON.stringify({ leis: readable.get('leis'), days: readable.get('days'), categories: readable.get('categories') || '' });
  try {
    if (!viewTokenCache.has(view)) {
      const res = await fetch('/api/view', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: view });
      const { ok, data } = await parseJsonResponse(res);
      if (!ok) return; // the readable link still works
      if (!data.token) { viewTokensAvailable = false; return; }
      viewTokenCache.set(view, data.token);
    }
    const sealed = new URLSearchParams({ v: viewTokenCache.get(view) });
    if (readable.get('all')) sealed.set('all', '1');
    if (readable.get('exclude')) sealed.set('exclude', readable.get('exclude'));
    // A later call may have moved the view on while this one waited.
    if (link.href.endsWith(`/api/feed?${readable}`)) link.href = `/api/feed?${sealed}`;
  } catch (err) {
    // Network trouble: keep the readable link.
  }
}

// ---- Clicks and keys -------------------------------------------------------------------------

const RETRIES = { feed: () => loadFeed(), history: () => loadHistory(state.trust), factors: () => loadFactors({ force: true }), index: loadIndexChart, portfolio: () => loadPortfolio() };

function onAppClick(e) {
  if (e.defaultPrevented) return;
  const hit = (sel) => e.target.closest(sel);
  // Opening a filing (left or middle button, or the keyboard) marks it seen.
  const filing = hit('a[data-key]');
  if (filing) { markSeen([filing.dataset.key]); return; }
  if (e.type !== 'click') return;
  const link = hit('a[data-nav]');
  if (link) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // a new tab or window, as any link
    e.preventDefault();
    navigate(link.getAttribute('href'));
    return;
  }
  const star = hit('[data-star]');
  if (star) { toggleStar(star); return; }
  const again = hit('[data-retry]');
  if (again) { (RETRIES[again.dataset.retry] || (() => loadCompanyPart(again.dataset.retry)))(); renderAll(); return; }
  const sort = hit('[data-sort]');
  if (sort && state.view === 'screener') {
    const { key, dir } = screenSort(state.screen.sort);
    const next = sort.dataset.sort;
    const down = key === next ? dir > 0 : !SCREEN_COLUMNS[next].text && next !== 'place';
    navigate(pageHref({ view: 'screener', screen: { ...state.screen, sort: `${down ? '-' : ''}${next}` } }));
    return;
  }
  if (sort) {
    const [now, columns] = state.view === 'indices' ? [betaSort, BETA_COLUMNS] : [tableSort, COLUMNS];
    const sorted = sort.closest('th').getAttribute('aria-sort');
    Object.assign(now, { key: sort.dataset.sort, dir: sorted ? (sorted === 'ascending' ? -1 : 1) : columns[sort.dataset.sort].text ? 1 : -1 });
    renderAll();
    return;
  }
  if (hit('#more-columns')) { localStorage.setItem(MORE_KEY, moreColumns() ? '0' : '1'); renderAll(); return; }
  if (hit('#portfolio-csv')) { exportPortfolio(); return; }
  if (hit('#portfolio-save')) { savePortfolio(); return; }
  if (hit('#screen-csv')) { exportScreen(); return; }
  if (hit('#all-betas')) { allBetas = !allBetas; renderAll(); return; }
  if (hit('#feed-more')) { shownCount += RENDER_STEP; renderAll(); return; }
  if (hit('#mark-seen')) { markSeen(visibleFilings().filter(isUnseen).map((f) => f.key)); return; }
  if (hit('[data-add-company]')) { openAddCompany(); return; }
  const row = hit('tr.go');
  if (row && !hit('a, button') && !String(window.getSelection())) navigate(pageHref({ trust: row.dataset.lei }));
}

function initControls() {
  document.addEventListener('click', onAppClick);
  document.addEventListener('auxclick', onAppClick);
  const main = document.getElementById('wrap');
  main.addEventListener('change', (e) => {
    const { target } = e;
    if (target.matches('[data-go]')) {
      if (state.view === 'filings' && !state.market && target.dataset.f === 'period') saveSettings({ ...loadSettings(), days: Number(new URLSearchParams(target.value.split('?')[1]).get('days')) });
      navigate(target.value);
    } else if (target.matches('[data-routine]')) {
      localStorage.setItem(ROUTINE_KEY, target.checked ? '1' : '0');
      routineChanged();
    } else if (target.id === 'yoy') {
      showGrowth = target.checked;
      document.getElementById('financials').classList.toggle('yoy-on', showGrowth);
    } else if (target.id === 'statement-filing') {
      pickedStatement = target.value;
      renderAll();
    }
  });
  main.addEventListener('submit', (e) => {
    if (e.target.id !== 'amount-form') return;
    e.preventDefault();
    navigate(pageHref({ view: 'portfolio', amount: e.target.elements.amount.value }));
  });
  // Which statements are open, kept when the filing changes. `toggle` doesn't bubble.
  main.addEventListener('toggle', (e) => {
    const key = e.target.dataset && e.target.dataset.statement;
    if (key) openStatements[e.target.open ? 'add' : 'delete'](key);
  }, true);
  // Pointing at a latest filing shows its dot on the chart.
  const point = (e) => {
    const mini = e.target.closest('.mini');
    const chart = document.getElementById('chart');
    if (mini && chart && chart.chart) chart.chart.highlight(e.type === 'mouseover' ? mini.dataset.day : null);
  };
  main.addEventListener('mouseover', point);
  main.addEventListener('mouseout', point);

  const routineChanged = () => { loadFeed(); if (state.trust) loadHistory(state.trust); };
  // Another tab changed it: follow, so this tab's in-flight load (now stale) is replaced rather than left loading.
  window.addEventListener('storage', (e) => { if (e.key === ROUTINE_KEY) routineChanged(); });
  window.addEventListener('popstate', showPage);
  document.getElementById('notice-close').addEventListener('click', () => showNotice(''));
  document.getElementById('export-csv').addEventListener('click', () => { closeMenus(); exportCsv(); });
  document.getElementById('export-figures').addEventListener('click', () => { closeMenus(); exportFigures(); });
}

// ---- Menus --------------------------------------------------------------------

function closeMenus(except) {
  document.querySelectorAll('.menu-wrap').forEach((wrap) => {
    if (wrap === except) return;
    wrap.querySelector('.menu').hidden = true;
    wrap.querySelector('.menu-button').setAttribute('aria-expanded', 'false');
  });
  document.querySelectorAll('details.pop[open]').forEach((d) => { if (d !== except) d.open = false; });
}

function initMenus() {
  document.querySelectorAll('.menu-wrap').forEach((wrap) => {
    const button = wrap.querySelector('.menu-button');
    const menu = wrap.querySelector('.menu');
    button.addEventListener('click', () => {
      menu.hidden = !menu.hidden;
      button.setAttribute('aria-expanded', String(!menu.hidden));
      if (!menu.hidden) menu.querySelector('button:not([hidden]), a, select').focus();
    });
    // Items that open a window close the menu first.
    menu.querySelectorAll('[data-closes-menu]').forEach((el) => el.addEventListener('click', () => closeMenus()));
  });
  document.addEventListener('click', (e) => {
    closeMenus(e.target.closest('.menu-wrap, details.pop'));
    if (!e.target.closest('.search-wrap')) hideSearchResults();
  });
}

function initKeyboard() {
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const menu = document.activeElement?.closest?.('.menu-wrap');
      closeMenus();
      if (menu) menu.querySelector('.menu-button').focus();
      hideSearchResults();
      document.querySelectorAll('.overlay:not([hidden])').forEach((o) => { o.hidden = true; });
      return;
    }
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
    if (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      document.getElementById('search').focus();
    }
  });
}

// ---- Diagnostics --------------------------------------------------------------

document.getElementById('debug-button').addEventListener('click', () => {
  const data = state.trust ? historyData : feedData;
  document.getElementById('debug').textContent = JSON.stringify({
    view: state.trust ? `company ${state.trust}` : 'all companies',
    loadedFilings: data.filings.length,
    error: data.error,
    ...(data.meta || {}),
  }, null, 2);
  document.getElementById('debug-overlay').hidden = false;
});

document.getElementById('debug-close').addEventListener('click', () => {
  document.getElementById('debug-overlay').hidden = true;
});

// ---- Statement builds (ADR-027) -----------------------------------------------

let jobsTimer = null;
const jobTime = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const companiesCount = (n) => `${n} ${n === 1 ? 'company' : 'companies'}`;

// What Background jobs and Data integrity share (ADR-043): a state, a list that is folded until asked for, and a redraw that keeps folds open and focus in place.
const stateMark = (tone, word) => `<span class="state state-${tone}">${word}</span>`;
function fold(id, title, body) {
  const old = document.getElementById(id);
  return `<details class="fold" id="${id}"${old && old.open ? ' open' : ''}><summary id="${id}-summary">${title}</summary>${body}</details>`;
}
function redraw(el, html) {
  const { id } = document.activeElement;
  el.innerHTML = html;
  const focused = id && document.getElementById(id);
  if (focused) focused.focus({ preventScroll: true });
}
const progressBar = (done, total, label) => `<progress class="jobs-progress" max="${Math.max(1, total)}" value="${done}" aria-label="${label}"></progress>`;

// One job: its state, then one line (progress, or when it last ran and runs next) with at most one button.
function jobCard(title, state, line, { bar = '', button = '', list = '' } = {}) {
  return `<section class="job"><div class="job-head"><h3>${title}</h3>${state}</div>${bar}
    <div class="job-line"><p>${line}</p>${button}</div>${list}</section>`;
}
const runTimes = (last, next) => [last && `Last run ${jobTime(last.started)}`, next && `${last ? 'next' : 'Next run'} ${jobTime(next)}`].filter(Boolean).map(escapeHtml).join(' · ') || 'No run is planned';

// The FCA filing refresh (ADR-031).
function refreshCard({ running: r, last, next }) {
  const title = 'FCA filing refresh';
  if (r) {
    return jobCard(title, stateMark('busy', 'Running'), r.step === 'prices' ? `Prices: ${r.done} of ${r.companies} requests` : `${r.done} of ${companiesCount(r.companies)}`,
      { bar: progressBar(r.done, r.companies, r.step === 'prices' ? 'Price requests done' : 'Companies refreshed') });
  }
  const state = !last ? stateMark('idle', next ? 'Waiting' : 'Off') : last.failed ? stateMark('bad', `${last.failed} failed`) : stateMark('ok', 'Up to date');
  // Why companies failed, most common reason first.
  const reasons = Object.entries((last && last.errors) || {}).sort((a, b) => b[1] - a[1]);
  return jobCard(title, state, runTimes(last, next), {
    list: reasons.length ? fold('refresh-failed', `Why ${companiesCount(last.failed)} failed`, `<ul class="jobs-failed">${reasons.map(([reason, n]) => `<li>${companiesCount(n)}: ${escapeHtml(reason)}</li>`).join('')}</ul>`) : '',
  });
}

// Failed reports under each reason, most common first.
function failedReports(failed) {
  const byError = new Map();
  for (const f of failed) (byError.get(f.error) || byError.set(f.error, []).get(f.error)).push(f);
  return [...byError].sort((a, b) => b[1].length - a[1].length).map(([error, list]) => `<h4>${escapeHtml(error)} (${list.length})</h4><ul class="jobs-failed">${list.map((f) => {
    const href = safeHref(f.url);
    return `<li>${escapeHtml(f.name)}${f.period_end ? `, annual to ${escapeHtml(shortDate(f.period_end))}` : ''}${href ? ` · <a class="link" href="${escapeHtml(href)}" target="_blank" rel="noopener">Filing</a>` : ''}</li>`;
  }).join('')}</ul>`).join('');
}

// The ESEF statement builds (ADR-027). Retry and rebuild start a run, so they are offered only when none is going (ADR-030).
function buildsCard({ enabled, esef }) {
  const title = 'Statement builds';
  if (!enabled) return jobCard(title, stateMark('idle', 'Off'), 'Needs the database (DATABASE_URL)');
  const { running: r, last, next, failed, paused, builder } = esef;
  const outdated = builder ? builder.outdated : 0;
  const button = (id, action, label, cls = '') => `<button type="button" id="${id}"${cls} data-action="${action}">${label}</button>`;
  const name = r && r.current ? escapeHtml(r.current.name) : '';
  let state;
  let line = r ? `${r.done} of ${companiesCount(r.companies)}` : runTimes(last, next);
  let action = '';
  if (paused) {
    state = stateMark('warn', r && r.busy ? 'Pausing' : 'Paused');
    if (r && r.busy) line += ` · finishing ${name}`;
    if (!r) line = 'The next run waits until you resume';
    action = button('jobs-pause', 'resume', 'Resume', ' class="primary"');
  } else if (r) {
    state = stateMark('busy', 'Running');
    if (name) line += ` · ${name}`;
    action = button('jobs-pause', 'pause', 'Pause');
  } else if (outdated) {
    state = stateMark('warn', 'Rebuild needed');
    line = `${outdated.toLocaleString()} statement${outdated === 1 ? '' : 's'} from an older version`;
    action = button('jobs-rebuild', 'rebuild-outdated', 'Rebuild');
  } else {
    state = failed.length ? stateMark('bad', `${failed.length} failed`) : stateMark('ok', 'Up to date');
  }
  return jobCard(title, state, line, {
    bar: r ? progressBar(r.done, r.companies, 'Companies done') : '',
    button: action,
    list: failed.length ? fold('jobs-failed', `${failed.length} report${failed.length === 1 ? '' : 's'} couldn't be built`,
      `${r ? '' : button('jobs-retry', 'retry-failed', 'Retry all')}${failedReports(failed)}`) : '',
  });
}

function renderJobs(data) {
  redraw(document.getElementById('jobs'), refreshCard(data.refresh) + buildsCard(data));
}

// Data integrity (ADR-040): live checks, how complete the stored data is, and a button that requests what is missing.
const REQUEST_TRIGGER = 'missing data'; // lib/integrity.js: this run doesn't bring up the splash screen
const listNames = (names) => escapeHtml(names.slice(0, 10).join(', ')) + (names.length > 10 ? ` and ${names.length - 10} more` : '');
// One check: what it is and its state; the detail only when something is wrong.
function integrityRow(label, ok, detail, bad = 'Problem') {
  const state = ok === null ? stateMark('idle', 'Off') : ok ? stateMark('ok', 'OK') : stateMark(bad === 'Incomplete' ? 'warn' : 'bad', bad);
  return `<div class="side-row"><div><strong>${label}</strong>${ok ? '' : `<p>${detail}</p>`}</div>${state}</div>`;
}
function requestProgress(r) {
  return `<p>${r.step === 'prices' ? `Requesting prices: ${r.done} of ${r.companies} requests` : `Refreshing filings: ${r.done} of ${companiesCount(r.companies)}`}</p>
    ${progressBar(r.done, r.companies, 'Requests done')}`;
}
function lastRequestText(last) {
  if (!last) return '';
  const f = last.filings;
  const p = last.prices;
  const errors = [...Object.keys((f && f.errors) || {}), ...((p && p.errors) || [])];
  return `<p class="hint">Last request ${escapeHtml(jobTime(last.started))}${f ? ` · filings refreshed for ${f.companies - f.failed} of ${companiesCount(f.companies)}` : ''}${
    p ? ` · ${p.saved.toLocaleString()} close${p.saved === 1 ? '' : 's'} saved · ${p.unavailable.toLocaleString()} not available` : ''}</p>${
    errors.length ? `<ul class="jobs-failed">${errors.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul>` : ''}`;
}
// The answer first (is anything missing, and the button for it), then each check, then the lists behind them.
function renderIntegrity({ checks, filings, prices, statementsFailed, running, last }) {
  const pricesOk = !prices || !(prices.missing || prices.unfetched.length || prices.notListed.length || prices.noTicker.length);
  const allOk = checks.fca.ok && (!checks.prices || checks.prices.ok) && !filings.missing.length && pricesOk && !statementsFailed && !(prices && prices.indexError);
  const needed = filings.missing.length || (prices && prices.calls);
  let verdict;
  if (running) {
    verdict = `<h3>${running.trigger === REQUEST_TRIGGER ? 'Requesting missing data' : 'An update is running'}</h3><div id="integrity-progress">${requestProgress(running)}</div>`;
  } else if (needed) {
    verdict = `<h3>Some data is missing</h3>
      <p class="integrity-ask"><button type="button" class="primary" id="integrity-request">Request missing data</button>${prices && prices.calls ? ` <span class="hint">Uses about ${prices.calls.toLocaleString()} EODHD calls</span>` : ''}</p>`;
  } else {
    verdict = `<h3>${allOk ? 'Everything is up to date' : 'Nothing to request'}</h3>`;
  }
  const rows = [
    integrityRow('Filings stored', !filings.missing.length, `${filings.companies - filings.missing.length} of ${companiesCount(filings.companies)} up to date`, 'Incomplete'),
  ];
  if (prices) {
    rows.push(integrityRow('Prices stored', pricesOk, prices.pct === null ? 'None yet'
      : `${prices.pct}% of closing prices since ${escapeHtml(shortDate(prices.from))}`, 'Incomplete'));
  }
  rows.push(
    integrityRow('Statement builds', !statementsFailed, 'Settings, Background jobs lists them', `${statementsFailed} failed`),
    integrityRow('FCA connection', checks.fca.ok, escapeHtml(checks.fca.error || '')),
    integrityRow('Price feed connection', checks.prices ? checks.prices.ok : null, checks.prices ? escapeHtml(checks.prices.error || '') : 'Needs EODHD_API_KEY and the database'),
  );
  if (prices && prices.indexError) rows.push(integrityRow(ALL_SHARE, false, escapeHtml(prices.indexError)));

  const lists = [];
  const section = (title, body) => `<h4>${title}</h4>${body}`;
  if (filings.missing.length) {
    lists.push(section(`Filings to refresh (${filings.missing.length})`, `<ul class="jobs-failed">${filings.missing.map((c) => `<li>${escapeHtml(c.name)}: ${escapeHtml(c.reason)}</li>`).join('')}</ul>`));
  }
  if (prices) {
    if (prices.gaps.length) {
      lists.push(section(`Price gaps by company (${prices.gaps.length})`, `<table class="integrity-gaps"><thead><tr><th scope="col">Company</th><th scope="col">Missing</th><th scope="col">Between</th></tr></thead><tbody>${
        prices.gaps.map((g) => `<tr><td>${escapeHtml(g.name)}</td><td>${g.missing.toLocaleString()}</td><td>${escapeHtml(g.from === g.to ? shortDate(g.from) : `${shortDate(g.from)} and ${shortDate(g.to)}`)}</td></tr>`).join('')}</tbody></table>`));
    }
    if (prices.unfetched.length) lists.push(section(`Price history not fetched yet (${prices.unfetched.length})`, `<p>${escapeHtml(prices.unfetched.join(', '))}</p>`));
    const cant = [
      prices.notListed.length && `<li>Not on EODHD's London list (check the ticker): ${listNames(prices.notListed)}</li>`,
      prices.unusual.length && `<li>Matched a listing that isn't a share (check the ticker): ${listNames(prices.unusual)}</li>`,
      prices.noTicker.length && `<li>No ticker, so no prices: ${listNames(prices.noTicker)}</li>`,
      prices.noData.length && `<li>No prices on EODHD: ${listNames(prices.noData)}</li>`,
      prices.unavailable && `<li>${prices.unavailable.toLocaleString()} closes EODHD doesn't have, such as days a share was suspended. They count against the percentage.</li>`,
    ].filter(Boolean);
    if (cant.length) lists.push(section("What a request can't fix", `<ul class="jobs-failed">${cant.join('')}</ul>`));
  }
  redraw(document.getElementById('integrity'), `<section class="verdict">${verdict}${lastRequestText(last)}</section>${rows.join('')}${lists.length ? fold('integrity-details', 'Companies affected', lists.join('')) : ''}`);
}

// While an update runs, its progress is read from /api/refresh; the full report is read again when it ends.
const integrityOpen = () => !document.getElementById('integrity-overlay').hidden;
let integrityRun = 0; // a reopened window drops the older loop
async function loadIntegrity() {
  const run = ++integrityRun;
  const el = document.getElementById('integrity');
  const current = () => run === integrityRun && integrityOpen();
  try {
    for (;;) {
      const { ok, data } = await parseJsonResponse(await fetch('/api/integrity'));
      if (!ok) throw new Error(data.error || "Couldn't load the data checks.");
      if (!current()) return;
      renderIntegrity(data);
      if (!data.running) return;
      for (let r = data.running; r;) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        if (!current()) return;
        const state = await getRefreshState();
        r = state && state.running;
        if (r) el.querySelector('#integrity-progress').innerHTML = requestProgress(r);
      }
      reloadCurrent(); // the page behind shows what was saved
    }
  } catch (err) {
    if (current()) el.innerHTML = `<p class="error">${escapeHtml(err.message || String(err))}</p>`;
  }
}
document.getElementById('integrity-button').addEventListener('click', () => {
  document.getElementById('integrity-overlay').hidden = false;
  document.getElementById('integrity').innerHTML = '<p>Checking…</p>';
  loadIntegrity();
});
document.getElementById('integrity-close').addEventListener('click', () => { document.getElementById('integrity-overlay').hidden = true; });
document.getElementById('integrity').addEventListener('click', async (e) => {
  const button = e.target.closest('#integrity-request');
  if (!button) return;
  button.disabled = true;
  try {
    const res = await fetch('/api/integrity/request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const { ok, data } = await parseJsonResponse(res);
    if (!ok) throw new Error(data.error || "Couldn't request the missing data.");
  } catch (err) {
    window.alert(err.message || String(err));
  }
  loadIntegrity();
});

// One request at a time (a slow server doesn't pile up polls); the panel is redrawn only when something changed,
// or always after a button (`force`), which re-enables it.
let jobsLoading = false;
let jobsShown = '';
async function loadJobs(force = false) {
  // Escape or a backdrop click hides the panel without the close button: stop polling then too.
  if (document.getElementById('jobs-overlay').hidden) { clearInterval(jobsTimer); return; }
  if (jobsLoading && !force) return;
  jobsLoading = true;
  try {
    const res = await fetch('/api/jobs');
    const { ok, data } = await parseJsonResponse(res);
    if (!ok) throw new Error(data.error || 'Couldn\'t load build progress.');
    const text = JSON.stringify(data);
    if (force || text !== jobsShown) renderJobs(data);
    jobsShown = text;
  } catch (err) {
    jobsShown = '';
    document.getElementById('jobs').innerHTML = `<p class="error">${escapeHtml(err.message || String(err))}</p>`;
  } finally {
    jobsLoading = false;
  }
}

document.getElementById('jobs-button').addEventListener('click', () => {
  document.getElementById('jobs-overlay').hidden = false;
  loadJobs(true);
  clearInterval(jobsTimer);
  jobsTimer = setInterval(loadJobs, 3000); // only while the panel is open
});

document.getElementById('jobs').addEventListener('click', async (e) => {
  const button = e.target.closest('#jobs-pause, #jobs-retry, #jobs-rebuild');
  if (!button) return;
  button.disabled = true;
  try {
    const res = await fetch('/api/jobs/esef', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: button.dataset.action }) });
    const { ok, data } = await parseJsonResponse(res);
    if (!ok) throw new Error(data.error || 'Couldn\'t change the builds.');
  } catch (err) {
    window.alert(err.message || String(err));
  }
  loadJobs(true);
});

document.getElementById('jobs-close').addEventListener('click', () => {
  document.getElementById('jobs-overlay').hidden = true;
  clearInterval(jobsTimer);
});

function addKind() {
  const checked = document.querySelector('input[name="add-kind"]:checked');
  return checked ? checked.value : 'trust';
}

function openAddCompany() {
  document.getElementById('lei-error').hidden = true;
  document.getElementById('bulk-add-status').hidden = true;
  document.getElementById('bulk-add-input').value = '';
  document.querySelector(`input[name="add-kind"][value="${state.group === TRUSTS ? 'trust' : 'company'}"]`).checked = true;
  document.getElementById('lookup-input').value = '';
  updateLookupPlaceholder();
  document.getElementById('lookup-results').innerHTML = '';
  document.getElementById('lookup-status').hidden = true;
  document.getElementById('add-company-overlay').hidden = false;
  if (!delisted) changeDelisted();
  document.getElementById('lookup-input').focus();
}

function updateLookupPlaceholder() {
  document.getElementById('lookup-input').placeholder = { company: 'e.g. Tesco', delisted: 'e.g. Dechra' }[addKind()] || 'e.g. Merchants Trust';
}
document.querySelector('.add-kind').addEventListener('change', updateLookupPlaceholder);

// Name search against the FCA register via /api/lookup (ADR-011).
let lookupTimer = null;
let lookupSeq = 0;
document.getElementById('lookup-input').addEventListener('input', (e) => {
  clearTimeout(lookupTimer);
  const q = e.target.value.trim();
  const statusEl = document.getElementById('lookup-status');
  const resultsEl = document.getElementById('lookup-results');
  if (q.length < 3) {
    lookupSeq++;
    resultsEl.innerHTML = '';
    statusEl.hidden = true;
    return;
  }
  lookupTimer = setTimeout(async () => {
    const seq = ++lookupSeq;
    statusEl.hidden = false;
    statusEl.textContent = 'Searching…';
    try {
      const res = await fetch(`/api/lookup?q=${encodeURIComponent(q)}`);
      const { ok, data } = await parseJsonResponse(res);
      if (seq !== lookupSeq) return;
      if (!ok) throw new Error(data.error || 'Search failed.');
      const found = data.companies || [];
      statusEl.textContent = found.length ? '' : 'No filers found with that name. Try a shorter name, or paste the LEI below.';
      statusEl.hidden = found.length > 0;
      const watched = new Map(loadWatchlist().map((c) => [c.lei, kindOf(c)]));
      resultsEl.innerHTML = found.map((c) => {
        const name = tidyFcaName(c.name);
        const last = c.lastFiled ? new Date(c.lastFiled).toLocaleDateString(undefined, { month: 'short', year: 'numeric' }) : '';
        const already = watched.get(c.lei);
        return `<li><button type="button" class="lookup-result" data-lei="${escapeHtml(c.lei)}" data-name="${escapeHtml(name)}">
          <span class="lookup-name">${escapeHtml(name)}</span>
          <span class="hint">${escapeHtml(c.lei)}${last ? ` · last filed ${escapeHtml(last)}` : ''}${already ? ` · watched as a ${KINDS[already].one}` : ''}</span>
        </button></li>`;
      }).join('');
    } catch (err) {
      if (seq !== lookupSeq) return;
      resultsEl.innerHTML = '';
      statusEl.hidden = false;
      statusEl.textContent = friendlyError(err.message || String(err));
    }
  }, 300);
});

document.getElementById('lookup-results').addEventListener('click', (e) => {
  const btn = e.target.closest('.lookup-result');
  if (!btn) return;
  const kind = addKind();
  if (addCompany(btn.dataset.lei, btn.dataset.name, kind)) {
    const statusEl = document.getElementById('lookup-status');
    statusEl.hidden = false;
    statusEl.textContent = kind === 'delisted' ? `Added ${btn.dataset.name}. Now ${DELISTED_NEXT}.` : `Added ${btn.dataset.name} to ${KINDS[kind].many}.`;
    btn.disabled = true;
    loadFeed();
  }
});

document.getElementById('add-company-close').addEventListener('click', () => {
  document.getElementById('add-company-overlay').hidden = true;
});

document.getElementById('add-company-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const leiInput = document.getElementById('lei-input');
  const nameInput = document.getElementById('name-input');

  if (addCompany(leiInput.value, nameInput.value, addKind())) {
    leiInput.value = '';
    nameInput.value = '';
    leiInput.focus();
    loadFeed();
  }
});

document.getElementById('bulk-add-btn').addEventListener('click', () => {
  const textarea = document.getElementById('bulk-add-input');
  if (bulkAddCompanies(textarea.value, addKind()) > 0) {
    textarea.value = '';
    loadFeed();
  }
});

document.getElementById('edit-company-open').addEventListener('click', () => {
  delistedShown = false;
  renderEditCompanyList();
  changeDelisted().then(renderEditCompanyList);
  document.getElementById('watchlist-io-status').hidden = true;
  document.getElementById('edit-company-overlay').hidden = false;
});

document.getElementById('edit-company-close').addEventListener('click', () => {
  document.getElementById('edit-company-overlay').hidden = true;
});

document.getElementById('edit-company-filter').addEventListener('input', () => { renderEditCompanyList(); renderDelisted(); });


document.getElementById('watchlist-export').addEventListener('click', exportWatchlist);
document.getElementById('watchlist-import-btn').addEventListener('click', () => {
  document.getElementById('watchlist-import-file').click();
});
document.getElementById('watchlist-import-file').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (file) importWatchlistFile(file);
  e.target.value = ''; // allow re-importing the same file again later
});

// Automatic email digests: unlike the ad-hoc "Send Notification" flow above
// (one report, typed-in-the-moment email, sent immediately), these are
// server-side subscriptions - one row per email address, each with its own
// send frequency and its own per-trust/per-report-type selection - stored
// in Postgres and sent by a scheduler in server.js even with no browser tab
// open. Fixed to these five categories.
const NOTIFICATION_CATEGORIES = ['Half-year Financial Report', 'Annual Financial Report', 'Dividend Declaration', 'Portfolio Update', 'Miscellaneous'];
const NOTIFICATION_CATEGORY_LABELS = {
  'Half-year Financial Report': 'Half-year',
  'Annual Financial Report': 'Annual',
  'Dividend Declaration': 'Dividend',
  'Portfolio Update': 'Portfolio',
  'Miscellaneous': 'Misc',
};
// [value, label] - generates each email row's own schedule <select>. Daily
// and monthly send at that subscription's own send_time_utc (a <input
// type="time"> shown alongside the select, GMT); "immediate" ("as they
// occur") has no time of its own - see IMMEDIATE_CATEGORIES below for the
// category restriction that comes with it.
const NOTIFICATION_SCHEDULE_TYPES = [
  ['paused', 'Paused'],
  ['daily', 'Daily'],
  ['monthly', 'Monthly'],
  ['immediate', 'As they occur'],
];
const SCHEDULE_TYPES_WITH_TIME = new Set(['daily', 'monthly']);
const DEFAULT_SEND_TIME_UTC = '08:00';

// Mirrors lib/sendDigest.js's IMMEDIATE_CATEGORIES - an "immediate"
// subscription only ever notifies for these two, since they're the only
// ones with an actual filing deadline worth hearing about the moment they
// land (see lib/dueDates.js). Enforced here too (not just server-side) so
// the matrix simply doesn't offer the other three as options for it.
const IMMEDIATE_CATEGORIES = ['Half-year Financial Report', 'Annual Financial Report'];

// Which categories a given subscription may select at all - every category
// for daily/monthly/paused, only the immediate-eligible two for "as they
// occur".
function categoriesForSchedule(subscription) {
  return subscription && subscription.scheduleType === 'immediate'
    ? IMMEDIATE_CATEGORIES
    : NOTIFICATION_CATEGORIES;
}

let notificationsState = { enabled: false, subscriptions: [], selectedId: null };
// Which trusts currently have their per-category detail expanded - a
// session-only UI preference (not saved to the subscription), reset by
// nothing but the user collapsing them again.
let notificationsExpandedLeis = new Set();

function currentSubscription() {
  return notificationsState.subscriptions.find((s) => s.id === notificationsState.selectedId) || null;
}

function showNotificationsStatus(message) {
  const statusEl = document.getElementById('notifications-status');
  statusEl.hidden = !message;
  statusEl.textContent = message || '';
}

async function loadSubscriptions() {
  const res = await fetch('/api/subscriptions');
  const { ok, status, data } = await parseJsonResponse(res);
  if (!ok) throw new Error(data.error || `Couldn't load notifications (${status})`);

  notificationsState.enabled = Boolean(data.enabled);
  notificationsState.subscriptions = data.subscriptions || [];
  if (!notificationsState.subscriptions.some((s) => s.id === notificationsState.selectedId)) {
    notificationsState.selectedId = notificationsState.subscriptions[0] ? notificationsState.subscriptions[0].id : null;
  }
}

// Sets or clears every category at once for one trust (its row's own
// checkbox) or one category across every trust (a bulk-apply chip above
// the list) - both just call the same per-cell logic in a loop, then
// re-render so every checkbox's checked/indeterminate state and every
// chip's active state stay correct (a bulk change can flip several trusts,
// not just the one clicked).
function setAllCategoriesForTrust(lei, checked) {
  const subscription = currentSubscription();
  if (!subscription) return;
  const company = loadWatchlist().find((c) => c.lei === lei);
  if (checked) {
    subscription.prefs[lei] = { name: (company && company.name) || lei, categories: [...categoriesForSchedule(subscription)] };
  } else {
    delete subscription.prefs[lei];
  }
  saveCurrentSubscription();
  renderNotificationsMatrix(subscription);
}

function setCategoryForAllTrusts(category, checked) {
  const subscription = currentSubscription();
  if (!subscription) return;
  if (!categoriesForSchedule(subscription).includes(category)) return;
  for (const company of loadWatchlist()) {
    const existing = subscription.prefs[company.lei] || { name: company.name || company.lei, categories: [] };
    const categories = new Set(existing.categories);
    if (checked) categories.add(category); else categories.delete(category);
    if (categories.size === 0) {
      delete subscription.prefs[company.lei];
    } else {
      subscription.prefs[company.lei] = { name: company.name || company.lei, categories: [...categories] };
    }
  }
  saveCurrentSubscription();
  renderNotificationsMatrix(subscription);
}

// The master "select everything" action - every category for every trust
// in one click, rather than clicking each of the five category chips (or
// each trust's own row checkbox) in turn.
function setAllCategoriesForAllTrusts(checked) {
  const subscription = currentSubscription();
  if (!subscription) return;
  for (const company of loadWatchlist()) {
    if (checked) {
      subscription.prefs[company.lei] = { name: company.name || company.lei, categories: [...categoriesForSchedule(subscription)] };
    } else {
      delete subscription.prefs[company.lei];
    }
  }
  saveCurrentSubscription();
  renderNotificationsMatrix(subscription);
}

// The bulk-apply chips above the list are static (never re-created), so
// their active/disabled state is refreshed here on every render instead of
// re-wiring listeners each time - those are attached once, further down.
// A chip reads "active" only when every trust already has that category -
// there's no third visual state for "some but not all" (unlike the row/
// list checkboxes below, which do show indeterminate) since a chip's own
// click always means "make this true everywhere", not "toggle this cell".
// The master "select all" chip has no data-category of its own (it isn't
// one of the per-category loop below) - handled separately since its
// active state depends on every category for every trust, not just one.
function updateNotificationsBulkChips(subscription, watchlist) {
  const eligibleCategories = categoriesForSchedule(subscription);
  document.querySelectorAll('.notifications-bulk-chip[data-category]').forEach((chip) => {
    // "As they occur" only accepts Half-year/Annual - the other three chips
    // are disabled rather than hidden, so the row layout doesn't jump
    // around when switching a subscription's schedule type back and forth.
    if (!eligibleCategories.includes(chip.dataset.category)) {
      chip.classList.remove('is-active');
      chip.disabled = true;
      chip.title = 'Only available for Daily/Monthly subscriptions - "As they occur" only covers Half-year and Annual reports.';
      return;
    }
    if (watchlist.length === 0) {
      chip.classList.remove('is-active');
      chip.disabled = true;
      chip.title = '';
      return;
    }
    chip.disabled = false;
    chip.title = '';
    const selectedCount = watchlist.filter((c) => {
      const categories = (subscription.prefs[c.lei] && subscription.prefs[c.lei].categories) || [];
      return categories.includes(chip.dataset.category);
    }).length;
    chip.classList.toggle('is-active', selectedCount === watchlist.length);
  });

  const selectAllChip = document.getElementById('notifications-select-all');
  if (watchlist.length === 0) {
    selectAllChip.classList.remove('is-active');
    selectAllChip.disabled = true;
  } else {
    selectAllChip.disabled = false;
    const everyTrustFullySelected = watchlist.every((c) => {
      const categories = (subscription.prefs[c.lei] && subscription.prefs[c.lei].categories) || [];
      return categories.length === eligibleCategories.length;
    });
    selectAllChip.classList.toggle('is-active', everyTrustFullySelected);
  }
}

// One collapsed line per trust by default - just its name, an "all types"
// checkbox, and a count of how many report types it's watching - instead
// of always showing all five category checkboxes for all 20+ trusts at
// once. Expanding a row (notificationsExpandedLeis) reveals its individual
// category checkboxes for fine-grained selection.
function renderNotificationsMatrix(subscription) {
  const listEl = document.getElementById('notifications-matrix-body');
  const watchlist = loadWatchlist();

  listEl.innerHTML = '';
  if (watchlist.length === 0) {
    listEl.innerHTML = '<li class="empty">Add companies to your watchlist first.</li>';
    updateNotificationsBulkChips(subscription, watchlist);
    return;
  }

  const eligibleCategories = categoriesForSchedule(subscription);

  for (const company of watchlist) {
    const name = company.name || company.lei;
    // Filtered to only the categories this subscription's schedule can
    // still notify for - a category left over in prefs from before a
    // switch to "immediate" shouldn't render checked or count towards
    // "All types" once it's no longer selectable.
    const storedSelected = (subscription.prefs[company.lei] && subscription.prefs[company.lei].categories) || [];
    const selected = storedSelected.filter((c) => eligibleCategories.includes(c));
    const allSelected = selected.length === eligibleCategories.length;
    const expanded = notificationsExpandedLeis.has(company.lei);

    let countLabel = '';
    if (allSelected) countLabel = 'All types';
    else if (selected.length > 0) countLabel = `${selected.length} of ${eligibleCategories.length} types`;

    const li = document.createElement('li');
    li.className = 'notifications-trust-row';
    li.innerHTML = `
      <div class="notifications-trust-summary">
        <button type="button" class="notifications-trust-expand" aria-expanded="${expanded}" aria-label="${expanded ? 'Collapse' : 'Expand'} report types for ${escapeHtml(name)}">${expanded ? '⌄' : '›'}</button>
        <input type="checkbox" class="notifications-row-all" data-lei="${escapeHtml(company.lei)}" ${allSelected ? 'checked' : ''} aria-label="All report types for ${escapeHtml(name)}" title="Notify for every report type" />
        <span class="notifications-trust-name">${escapeHtml(name)}</span>
        <span class="kind-label">${kindOf(company) === 'company' ? 'Company' : 'Trust'}</span>
        <span class="notifications-trust-count">${countLabel}</span>
      </div>
      <div class="notifications-trust-detail"${expanded ? '' : ' hidden'}>
        ${eligibleCategories.map((category) => `
          <label class="notifications-detail-item">
            <input type="checkbox" class="notifications-pref" data-lei="${escapeHtml(company.lei)}" data-category="${escapeHtml(category)}" ${selected.includes(category) ? 'checked' : ''} />
            ${escapeHtml(NOTIFICATION_CATEGORY_LABELS[category])}
          </label>
        `).join('')}
      </div>
    `;
    listEl.appendChild(li);
    li.querySelector('.notifications-row-all').indeterminate = selected.length > 0 && !allSelected;
  }

  listEl.querySelectorAll('.notifications-pref').forEach((checkbox) => {
    checkbox.addEventListener('change', () => {
      toggleNotificationPref(checkbox.dataset.lei, checkbox.dataset.category, checkbox.checked);
    });
  });

  listEl.querySelectorAll('.notifications-row-all').forEach((checkbox) => {
    checkbox.addEventListener('change', () => {
      setAllCategoriesForTrust(checkbox.dataset.lei, checkbox.checked);
    });
  });

  listEl.querySelectorAll('.notifications-trust-expand').forEach((btn) => {
    btn.addEventListener('click', () => {
      const lei = btn.closest('.notifications-trust-row').querySelector('.notifications-row-all').dataset.lei;
      if (notificationsExpandedLeis.has(lei)) notificationsExpandedLeis.delete(lei);
      else notificationsExpandedLeis.add(lei);
      renderNotificationsMatrix(subscription);
    });
  });

  updateNotificationsBulkChips(subscription, watchlist);
}

// One row per subscribed email - address, its own schedule select (plus a
// GMT time-of-day picker for daily/monthly), and a remove button - instead
// of a dropdown that only shows one at a time plus a separate
// always-visible "type a new one" row. Clicking a row (anywhere but its own
// select/input/button) selects it as the one being configured below.
function renderNotificationsEmailList() {
  const listEl = document.getElementById('notifications-email-list');
  listEl.innerHTML = '';

  if (notificationsState.subscriptions.length === 0) {
    listEl.innerHTML = '<li class="hint notifications-email-empty">No emails yet - add one above.</li>';
    return;
  }

  for (const subscription of notificationsState.subscriptions) {
    const scheduleType = subscription.scheduleType || 'daily';
    const showTime = SCHEDULE_TYPES_WITH_TIME.has(scheduleType);

    const li = document.createElement('li');
    li.className = subscription.id === notificationsState.selectedId
      ? 'notifications-email-row is-selected'
      : 'notifications-email-row';
    li.innerHTML = `
      <span class="notifications-email-address">${escapeHtml(subscription.email)}</span>
      <select class="notifications-email-schedule">
        ${NOTIFICATION_SCHEDULE_TYPES.map(([value, label]) => `<option value="${value}" ${value === scheduleType ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('')}
      </select>
      <input type="time" class="notifications-email-time" value="${escapeHtml(subscription.sendTimeUtc || DEFAULT_SEND_TIME_UTC)}" title="Time of day (GMT) to send" ${showTime ? '' : 'hidden'} />
      <button type="button" class="notifications-send-now" title="Send this digest now, using whatever's new since its last send">Send now</button>
      <button type="button" class="notifications-send-test" title="Send a real test email right now, with recent reports regardless of what's new - doesn't affect the digest's normal schedule">Send test</button>
      <button type="button" class="remove-company" aria-label="Remove ${escapeHtml(subscription.email)}" title="Remove this email">&times;</button>
    `;

    li.addEventListener('click', (e) => {
      if (e.target.closest('select, input, button')) return;
      notificationsState.selectedId = subscription.id;
      renderNotificationsOverlay();
    });

    const scheduleSelect = li.querySelector('.notifications-email-schedule');
    scheduleSelect.addEventListener('change', (e) => {
      subscription.scheduleType = e.target.value;
      saveCurrentSubscription();
      // Re-render the whole overlay, not just this row - switching to/from
      // "immediate" shows/hides the time input here and changes which
      // categories the matrix below offers.
      renderNotificationsOverlay();
    });
    scheduleSelect.addEventListener('click', (e) => e.stopPropagation());

    const timeInput = li.querySelector('.notifications-email-time');
    timeInput.addEventListener('change', (e) => {
      subscription.sendTimeUtc = e.target.value || DEFAULT_SEND_TIME_UTC;
      saveCurrentSubscription();
    });
    timeInput.addEventListener('click', (e) => e.stopPropagation());

    li.querySelector('.notifications-send-now').addEventListener('click', () => sendSubscriptionNow(subscription));
    li.querySelector('.notifications-send-test').addEventListener('click', () => sendSubscriptionTest(subscription));
    li.querySelector('.remove-company').addEventListener('click', () => removeSubscription(subscription.id));

    listEl.appendChild(li);
  }
}

// Triggers a real send right now (same sendDigestForSubscription()+markSent()
// the scheduler itself runs, via POST /api/subscriptions/:id/send-now) -
// not a fake preview, so this is how someone setting up a digest confirms
// it actually delivers without waiting for its frequency to come due.
async function sendSubscriptionNow(subscription) {
  showNotificationsStatus(`Sending to ${subscription.email}…`);
  try {
    const res = await fetch(`/api/subscriptions/${encodeURIComponent(subscription.id)}/send-now`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const { ok, status, data } = await parseJsonResponse(res);
    if (!ok) throw new Error(data.error || `Couldn't send (${status})`);

    subscription.lastSentAt = data.lastSentAt;
    showNotificationsStatus(data.sent
      ? `Sent to ${subscription.email}: ${data.count} report${data.count === 1 ? '' : 's'}.`
      : `Nothing new to send to ${subscription.email} right now.`);
  } catch (err) {
    showNotificationsStatus(`Failed to send: ${err.message || err}`);
  }
}

// Unlike sendSubscriptionNow(), always sends a real email (recent reports,
// or a placeholder if none matched) and never updates lastSentAt - purely
// for confirming delivery/formatting on demand, without touching the
// subscription's actual send schedule.
async function sendSubscriptionTest(subscription) {
  showNotificationsStatus(`Sending test to ${subscription.email}…`);
  try {
    const res = await fetch(`/api/subscriptions/${encodeURIComponent(subscription.id)}/send-test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const { ok, status, data } = await parseJsonResponse(res);
    if (!ok) throw new Error(data.error || `Couldn't send (${status})`);

    showNotificationsStatus(`Test sent to ${subscription.email}: ${data.count} report${data.count === 1 ? '' : 's'}.`);
  } catch (err) {
    showNotificationsStatus(`Failed to send test: ${err.message || err}`);
  }
}

async function removeSubscription(id) {
  try {
    const res = await fetch(`/api/subscriptions/${encodeURIComponent(id)}`, { method: 'DELETE' });
    const { ok, status, data } = await parseJsonResponse(res);
    if (!ok) throw new Error(data.error || `Couldn't remove (${status})`);

    notificationsState.subscriptions = notificationsState.subscriptions.filter((s) => s.id !== id);
    if (notificationsState.selectedId === id) {
      notificationsState.selectedId = notificationsState.subscriptions[0] ? notificationsState.subscriptions[0].id : null;
    }
    showNotificationsStatus('');
    renderNotificationsOverlay();
  } catch (err) {
    showNotificationsStatus(`Failed to remove: ${err.message || err}`);
  }
}

function renderNotificationsOverlay() {
  const unavailableEl = document.getElementById('notifications-unavailable');
  const bodyEl = document.getElementById('notifications-body');
  unavailableEl.hidden = notificationsState.enabled;
  bodyEl.hidden = !notificationsState.enabled;
  if (!notificationsState.enabled) return;

  renderNotificationsEmailList();

  const editingLabel = document.getElementById('notifications-editing-label');
  const matrixBody = document.getElementById('notifications-matrix-body');
  const keywordRow = document.getElementById('notifications-keyword-row');

  const subscription = currentSubscription();
  if (!subscription) {
    editingLabel.hidden = true;
    keywordRow.hidden = true;
    matrixBody.innerHTML = '<li class="empty">Add an email above to configure its notifications.</li>';
    document.querySelectorAll('.notifications-bulk-chip').forEach((chip) => {
      chip.classList.remove('is-active');
      chip.disabled = true;
    });
    return;
  }

  editingLabel.hidden = false;
  editingLabel.textContent = `Configuring notifications for ${subscription.email}`;
  keywordRow.hidden = false;
  document.getElementById('notifications-keyword-input').value = subscription.keyword || '';
  renderNotificationsMatrix(subscription);
}

// One save at a time, in order (two quick ticks would otherwise race and the older could win).
let subscriptionSaving = Promise.resolve();
function saveCurrentSubscription() {
  subscriptionSaving = subscriptionSaving.then(sendCurrentSubscription);
  return subscriptionSaving;
}
async function sendCurrentSubscription() {
  const subscription = currentSubscription();
  if (!subscription) return;
  try {
    const res = await fetch(`/api/subscriptions/${encodeURIComponent(subscription.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scheduleType: subscription.scheduleType, sendTimeUtc: subscription.sendTimeUtc, prefs: subscription.prefs, keyword: subscription.keyword }),
    });
    const { ok, status, data } = await parseJsonResponse(res);
    if (!ok) throw new Error(data.error || `Couldn't save (${status})`);
    showNotificationsStatus('');
  } catch (err) {
    showNotificationsStatus(`Failed to save: ${err.message || err}`);
  }
}

function toggleNotificationPref(lei, category, checked) {
  const subscription = currentSubscription();
  if (!subscription) return;

  const company = loadWatchlist().find((c) => c.lei === lei);
  const existing = subscription.prefs[lei] || { name: (company && company.name) || lei, categories: [] };
  const categories = new Set(existing.categories);
  if (checked) categories.add(category); else categories.delete(category);

  if (categories.size === 0) {
    delete subscription.prefs[lei];
  } else {
    subscription.prefs[lei] = { name: (company && company.name) || lei, categories: [...categories] };
  }
  saveCurrentSubscription();
  // Re-render so this trust's "All types" checkbox and this category's
  // column-header checkbox pick up the new checked/indeterminate state -
  // both depend on every cell, not just the one just clicked.
  renderNotificationsMatrix(subscription);
}

// Shared by the Notifications button and the `#notifications` deep link a
// digest email's "Manage notification preferences" footer link points at
// (see lib/sendDigest.js's wrapEmail()) - both just need to open the
// overlay and load whatever's actually saved.
async function openNotificationsOverlay() {
  document.getElementById('notifications-overlay').hidden = false;
  showNotificationsStatus('');
  try {
    await loadSubscriptions();
  } catch (err) {
    showNotificationsStatus(`Failed to load: ${err.message || err}`);
  }
  renderNotificationsOverlay();
}

document.getElementById('notifications-button').addEventListener('click', openNotificationsOverlay);

document.getElementById('notifications-close').addEventListener('click', () => {
  document.getElementById('notifications-overlay').hidden = true;
});

// The bulk-apply chips are static (outside the re-rendered list), so their
// listeners are wired once here rather than in renderNotificationsMatrix().
// Mirrors clicking a native indeterminate/unchecked checkbox: not every
// trust has it yet -> select it for all of them; already active -> clear
// it from all of them.
document.querySelectorAll('.notifications-bulk-chip[data-category]').forEach((chip) => {
  chip.addEventListener('click', () => {
    setCategoryForAllTrusts(chip.dataset.category, !chip.classList.contains('is-active'));
  });
});

document.getElementById('notifications-select-all').addEventListener('click', (e) => {
  setAllCategoriesForAllTrusts(!e.currentTarget.classList.contains('is-active'));
});

document.getElementById('notifications-keyword-input').addEventListener('change', (e) => {
  const subscription = currentSubscription();
  if (!subscription) return;
  subscription.keyword = e.target.value.trim();
  saveCurrentSubscription();
});

document.getElementById('notifications-email-add').addEventListener('click', async () => {
  const input = document.getElementById('notifications-new-email');
  const email = input.value.trim();
  if (!EMAIL_RE.test(email)) {
    showNotificationsStatus("That doesn't look like a valid email address.");
    return;
  }

  try {
    const res = await fetch('/api/subscriptions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, scheduleType: 'daily', sendTimeUtc: DEFAULT_SEND_TIME_UTC, prefs: {} }),
    });
    const { ok, status, data } = await parseJsonResponse(res);
    if (!ok) throw new Error(data.error || `Couldn't add (${status})`);

    notificationsState.subscriptions.push(data.subscription);
    notificationsState.selectedId = data.subscription.id;
    input.value = '';
    showNotificationsStatus('');
    renderNotificationsOverlay();
  } catch (err) {
    showNotificationsStatus(`Failed to add: ${err.message || err}`);
  }
});

// ---- FCA filing refresh splash (ADR-031) ---------------------------------------
// While the server refreshes filings from the FCA, the site is covered by a splash screen with its progress.

async function getRefreshState() {
  try {
    const res = await fetch('/api/refresh');
    return res.ok ? await res.json() : null;
  } catch {
    return null; // the page carries on; the server's own errors show where data loads
  }
}

// Resolves once no refresh is running, showing the splash meanwhile.
async function waitForRefresh() {
  const splash = document.getElementById('refresh-splash');
  for (;;) {
    const state = await getRefreshState();
    const r = state && state.running;
    if (!r || r.trigger === REQUEST_TRIGGER) { splash.hidden = true; return; }
    const bar = document.getElementById('refresh-splash-bar');
    bar.max = Math.max(1, r.companies);
    bar.value = r.done;
    document.getElementById('refresh-splash-text').textContent = r.step === 'prices'
      ? `Updating prices: ${r.done} of ${r.companies} requests${r.failed ? ` (${r.failed} failed)` : ''}`
      : `${r.done} of ${r.companies} companies refreshed${r.failed ? ` (${r.failed} failed)` : ''}`;
    splash.hidden = false;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

// A page left open is covered by the next scheduled refresh too, and reloads its data after it.
let waitingForRefresh = false;
setInterval(async () => {
  if (waitingForRefresh) return;
  const state = await getRefreshState();
  if (!state || !state.running || state.running.trigger === REQUEST_TRIGGER) return;
  waitingForRefresh = true;
  try { await waitForRefresh(); reloadCurrent(); } finally { waitingForRefresh = false; }
}, 30000);

(async () => {
  initTheme(); // first, so the splash is in the user's theme
  waitingForRefresh = true;
  await waitForRefresh();
  waitingForRefresh = false;
  initMenus();
  initKeyboard();
  // adoptUrlParams() merges LEIs from an old shared link into the watchlist,
  // so the watchlist must be loaded first.
  await Promise.all([initWatchlist(), initSeenBackend()]);
  await adoptUrlParams();
  if (urlViewError) console.warn(urlViewError);
  readStateFromUrl();
  const days = new URLSearchParams(window.location.search).has('days') ? state.days : 0;
  window.history.replaceState(null, '', pageHref({ ...state, days }) + window.location.hash); // drops leis, v and categories from an old link
  initControls();
  initSearch();
  showPage();
  loadFeed();
  initPushControl(); // not awaited - a background enhancement
  if (!state.trust) fetchFigures([]).catch(() => {}); // shows the CSV menu item when figures are stored

  // A digest email's "Manage notification preferences" link lands here.
  if (window.location.hash === '#notifications') openNotificationsOverlay();
})();
