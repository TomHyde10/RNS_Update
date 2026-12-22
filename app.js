const STORAGE_KEY = 'rns-watchlist';
const SETTINGS_KEY = 'rns-settings';
const SEEN_KEY = 'rns-seen-reports';
const THEME_KEY = 'rns-theme';
// v2: the ticker-only default (ADR-017) ignores widths saved for the old 280px sidebar.
const SIDEBAR_WIDTH_KEY = 'rns-sidebar-width-v2';
const SIDEBAR_WIDTH_DEFAULT = 104;
const SIDEBAR_WIDTH_MIN = 88;
const SIDEBAR_WIDTH_MAX = 480;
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
const HISTORY_DAYS = 365;
// Rows drawn at a time; five years of filings is tens of thousands.
const RENDER_STEP = 300;

function periodLabel(days) {
  if (days === 1) return 'last 24 hours';
  if (days === 180) return 'last 6 months';
  if (days === 365) return 'last 12 months';
  if (days % 365 === 0) return `last ${days / 365} years`;
  return `last ${days} days`;
}

// A trust's history covers at least a year, or the feed's period if longer.
function historyDays() {
  return Math.max(HISTORY_DAYS, state.days);
}

// Type chips (spec 2026-12-19). "Other" is everything the first three don't
// claim; NAV filings never arrive (excluded server-side, ADR-003).
const TRUST_CHIPS = [
  { id: 'all', label: 'All' },
  { id: 'results', label: 'Results', categories: ['Annual Financial Report', 'Half-year Financial Report'] },
  { id: 'dividends', label: 'Dividends', categories: ['Dividend Declaration'] },
  { id: 'portfolio', label: 'Portfolio', categories: ['Portfolio Update', 'Geographical Distribution'] },
  { id: 'other', label: 'Other' },
];
// Operating companies (ADR-011). Names not seen in the 2026-12-19 survey are
// guesses at RNS type names; a wrong one never matches and lands in Other.
const COMPANY_CHIPS = [
  { id: 'all', label: 'All' },
  { id: 'results', label: 'Results', categories: ['Annual Financial Report', 'Half-year Financial Report', 'Final Results', 'Preliminary Results', 'Interim Results', '1st Quarter Results', '3rd Quarter Results', 'Quarterly Results', 'Notice of Results'] },
  { id: 'trading', label: 'Trading updates', categories: ['Trading Statement', 'Strategy/Company/ Operations Update', 'Interim Management Statement', 'Drilling/Production Report'] },
  { id: 'dividends', label: 'Dividends', categories: ['Dividend Declaration'] },
  { id: 'deals', label: 'Deals', categories: ['Acquisition', 'Disposal', 'Agreement', 'Offer for', 'Statement re Possible Offer', 'Scheme of Arrangement', 'Rule 2.7 Announcement', 'Form 8 (Opening Position Disclosure)', 'Form 8 (DD)'] },
  { id: 'board', label: 'Board', categories: ['Directorate change', 'Director Declaration', 'Company Secretary Change'] },
  { id: 'other', label: 'Other' },
];
const KINDS = {
  trust: { label: 'Trusts', all: 'All trusts', one: 'trust', many: 'trusts', chips: TRUST_CHIPS, routine: [] },
  company: {
    label: 'Companies', all: 'All companies', one: 'company', many: 'companies', chips: COMPANY_CHIPS,
    // Hidden unless "Show routine filings" is ticked: buybacks alone are most of a big company's filings.
    routine: ['transaction in own shares', 'total voting rights', 'director/pdmr shareholding'],
  },
};
const KIND_KEY = 'rns-kind';
const ROUTINE_KEY = 'rns-show-routine';
function kindOf(company) {
  return company && company.kind === 'company' ? 'company' : 'trust';
}
function currentKind() {
  return KINDS[state.kind];
}
function showRoutine() {
  return localStorage.getItem(ROUTINE_KEY) === '1';
}
function isHiddenRoutine(filing) {
  return !showRoutine() && currentKind().routine.includes((filing.category || '').toLowerCase());
}
const SHORT_TYPE_LABELS = {
  'annual financial report': 'Annual',
  'half-year financial report': 'Half-year',
  'dividend declaration': 'Dividend',
  'portfolio update': 'Portfolio',
  'geographical distribution': 'Portfolio',
};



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
let watchlistError = ''; // shown in place of "Updated 09:15" until a save works
function saveWatchlist(list) {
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
      watchlistError = '';
    }).catch((err) => {
      watchlistError = `Watchlist not saved: ${String(err.message || err).replace(/\.$/, '')}. Your next change will try again.`;
      document.getElementById('last-updated').textContent = watchlistError;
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

// Which sector/portfolio group (see cleanFields() below) the main
// report list is currently filtered to - 'all' (no filter) or one of
// getGroups()'s values. Persisted like sort/theme, but also the thing a
// saved "view" (see applyView()) overwrites when you switch views.
const GROUP_FILTER_KEY = 'rns-group-filter';

function loadGroupFilter() {
  return localStorage.getItem(GROUP_FILTER_KEY) || 'all';
}

function saveGroupFilter(v) {
  localStorage.setItem(GROUP_FILTER_KEY, v || 'all');
}

// Rebuilds the Group filter dropdown's options from whatever groups
// currently exist, keeping the current selection if it's still valid
// (falls back to "All groups" if the selected group was renamed/removed).
function renderGroupFilterOptions() {
  const select = document.getElementById('group-filter');
  if (!select) return;
  const groups = getGroups();
  const current = loadGroupFilter();
  select.innerHTML = '<option value="all">All groups</option>'
    + '<option value="__ungrouped">Ungrouped</option>'
    + groups.map((g) => `<option value="${escapeHtml(g)}">${escapeHtml(g)}</option>`).join('');
  select.value = current === 'all' || current === '__ungrouped' || groups.includes(current) ? current : 'all';
  if (select.value !== current) saveGroupFilter(select.value);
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
// browser like the other small UI preferences (theme, collapse state).
function initSidebarResize() {
  const layoutEl = document.querySelector('.layout');
  const resizer = document.getElementById('sidebar-resizer');
  if (!layoutEl || !resizer) return;

  let width = parseInt(localStorage.getItem(SIDEBAR_WIDTH_KEY), 10);
  if (Number.isNaN(width)) width = SIDEBAR_WIDTH_DEFAULT;

  function applyWidth(px) {
    width = Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, px));
    layoutEl.style.setProperty('--sidebar-width', `${width}px`);
  }

  applyWidth(width);

  let dragging = false;

  resizer.addEventListener('pointerdown', (e) => {
    dragging = true;
    resizer.setPointerCapture(e.pointerId);
    resizer.classList.add('is-dragging');
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  });

  resizer.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    applyWidth(e.clientX - layoutEl.getBoundingClientRect().left);
  });

  function stopDragging() {
    if (!dragging) return;
    dragging = false;
    resizer.classList.remove('is-dragging');
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    localStorage.setItem(SIDEBAR_WIDTH_KEY, String(width));
  }
  resizer.addEventListener('pointerup', stopDragging);
  resizer.addEventListener('pointercancel', stopDragging);

  // Keyboard equivalent for the drag - the resizer is a focusable
  // role="separator", the standard pattern for an accessible splitter.
  resizer.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    applyWidth(width + (e.key === 'ArrowRight' ? 16 : -16));
    localStorage.setItem(SIDEBAR_WIDTH_KEY, String(width));
    e.preventDefault();
  });
}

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
function sectorFor(lei) {
  return sectorOf(loadWatchlist().find((c) => c.lei === lei));
}

// The sidebar's sector view: 'all' (flat), '__by' (under sector headings) or one sector (watchlist and feed).
const SECTOR_VIEW_KEY = 'rns-sector-view';
function loadSectorView() {
  return localStorage.getItem(SECTOR_VIEW_KEY) || 'all';
}
function sectorMatches(lei) {
  const view = loadSectorView();
  return view === 'all' || view === '__by' || sectorFor(lei) === view;
}
function renderSectorOptions() {
  const select = document.getElementById('sector-filter');
  if (!select) return;
  const present = new Set(loadWatchlist().filter((c) => kindOf(c) === state.kind).map(sectorOf).filter(Boolean));
  const list = SECTORS.filter((s) => present.has(s));
  const current = loadSectorView();
  select.innerHTML = '<option value="all">All sectors</option><option value="__by">By sector</option>'
    + list.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('');
  select.value = current === 'all' || current === '__by' || list.includes(current) ? current : 'all';
  if (select.value !== current) localStorage.setItem(SECTOR_VIEW_KEY, select.value);
}

function companyGroupByLei() {
  return new Map(loadWatchlist().map((c) => [c.lei, (c.group || '').trim()]));
}

// The Edit companies overlay is the only place the watchlist is shown or
// managed - one row per company with a checkbox (include/exclude from
// searches, greyed out when off), an editable name field (renaming wasn't
// possible at all before - only add/remove), the LEI for reference, and
// the history/remove actions.
function renderEditCompanyList() {
  const listEl = document.getElementById('edit-company-list');
  const filterText = document.getElementById('edit-company-filter').value.trim().toLowerCase();
  const fullWatchlist = loadWatchlist().filter((c) => kindOf(c) === state.kind);
  const watchlist = filterText
    ? fullWatchlist.filter((c) => displayName(c.lei, c.name).toLowerCase().includes(filterText) || c.lei.toLowerCase().includes(filterText)
      || tickerFor(c.lei).toLowerCase().includes(filterText))
    : fullWatchlist;

  listEl.innerHTML = '';
  if (fullWatchlist.length === 0) {
    listEl.innerHTML = `<li class="hint">No ${currentKind().many} yet - use + beside Watchlist to add some.</li>`;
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
      renderSectorOptions();
      renderAll();
    });
  });

  listEl.querySelectorAll('.edit-company-group').forEach((input) => {
    input.addEventListener('change', () => {
      updateCompany(input.dataset.lei, { group: input.value });
      renderGroupFilterOptions();
      renderAll();
    });
  });

  listEl.querySelectorAll('.remove-company').forEach((btn) => {
    btn.addEventListener('click', () => removeCompany(btn.dataset.lei));
  });

  listEl.querySelectorAll('.history-company').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById('edit-company-overlay').hidden = true;
      selectTrust(btn.dataset.lei);
    });
  });
}

function removeCompany(lei) {
  saveWatchlist(loadWatchlist().filter((c) => c.lei !== lei));
  renderEditCompanyList();
  if (state.trust === lei) selectTrust(null);
  loadFeed();
}

function addCompany(lei, name, kind = state.kind) {
  const errorEl = document.getElementById('lei-error');
  const normalisedLei = lei.trim().toUpperCase();

  if (!LEI_RE.test(normalisedLei)) {
    errorEl.textContent = 'That doesn\'t look like a valid LEI (20 letters/digits, e.g. 549300UC0QPP7Y0W8056).';
    errorEl.hidden = false;
    return false;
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

function bulkAddCompanies(text, kind = state.kind) {
  const statusEl = document.getElementById('bulk-add-status');
  const found = extractLeis(text);
  statusEl.hidden = false;

  if (found.length === 0) {
    statusEl.textContent = 'No valid LEIs found (20-character letters/digits).';
    return 0;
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
      // Everything an export carries (ticker, group, paused), not just the name.
      .map((c) => ({ lei: c.lei.toUpperCase(), kind: kindOf(c), ...cleanFields({ name: c.name, ticker: c.ticker, group: c.group, sector: c.sector, enabled: c.enabled }) }));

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
    renderGroupFilterOptions();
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
  const daysParam = parseInt(daysValue, 10);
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

// A small inline bar chart (no charting library - plain SVG, matching the
// rest of the app) showing filing counts per month over the last year, so
// a burst of activity or a company having gone quiet is visible at a
// glance instead of only readable by scrolling the raw list below.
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
// statements: saved filings, newest first; pick: the filing_url shown on the Statements tab.
const historyFigures = { lei: null, rows: [], statements: [], pick: null };
// Which history tab is showing; back to Filings whenever another trust is opened.
const historyTab = { lei: null, tab: 'filings' };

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

async function loadHistoryFigures(lei) {
  Object.assign(historyFigures, { lei, rows: [], statements: [], pick: null });
  const company = loadWatchlist().find((c) => c.lei === lei);
  const [figures, statements] = await Promise.allSettled([
    fetchFigures([lei]),
    kindOf(company) === 'company' ? fetchStatements(lei) : Promise.resolve({ statements: [] }),
  ]);
  if (historyFigures.lei === lei) {
    if (figures.status === 'fulfilled') historyFigures.rows = figures.value;
    else console.warn(figures.reason.message || figures.reason);
    if (statements.status === 'fulfilled') historyFigures.statements = statements.value.statements || [];
    else console.warn(statements.reason.message || statements.reason);
  }
  if (state.trust === lei) renderHistoryFigures();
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

function renderHistoryFigures() {
  const el = document.getElementById('history-figures');
  const tabsEl = document.getElementById('history-tabs');
  const pane = document.querySelector('.feed-pane');
  if (historyTab.lei !== state.trust) Object.assign(historyTab, { lei: state.trust, tab: 'filings' });
  const rows = historyFigures.lei === state.trust ? historyFigures.rows : [];
  const stmts = historyFigures.lei === state.trust ? historyFigures.statements : [];
  if (!rows.length && !stmts.length) {
    el.hidden = true; el.innerHTML = ''; tabsEl.hidden = true; tabsEl.innerHTML = '';
    pane.classList.remove('show-figures');
    return;
  }
  const company = loadWatchlist().find((c) => c.lei === state.trust);
  const groups = FIGURE_GROUPS[kindOf(company) === 'company' || (!company && state.kind === 'company') ? 'company' : 'trust'];
  const getter = (id) => (CALC_FIGURES[id] ? (r) => CALC_FIGURES[id]({ ...r, figures: r.figures || {} }, rows) : (r) => r.figures && r.figures[id]);
  const has = (id) => rows.some(getter(id));
  const extraNames = [...new Set(rows.flatMap((r) => (r.extras || []).map((e) => e.name)))].sort((a, b) => a.localeCompare(b));
  const sections = [
    ...groups.map(([title, ids]) => [title, ids.filter(has).map((id) => ({ label: FIGURE_LABELS[id] || id, get: getter(id), flow: PERIOD_FLOWS.has(id) }))]),
  ];
  const extraLines = extraNames.map((name) => ({ label: name, get: (r) => (r.extras || []).find((e) => e.name === name), flow: false }));
  const other = sections.find(([title]) => title === 'Other reported figures');
  if (other) other[1].push(...extraLines); else sections.push(['Other reported figures', extraLines]);
  const shown = sections.filter(([, lines]) => lines.length);
  const lineCount = shown.reduce((n, [, lines]) => n + lines.length, 0);
  const latest = (i) => (i === 0 ? ' class="figures-latest"' : '');
  const head = rows.map((r, i) => {
    const d = new Date(`${r.period_end}T00:00:00Z`);
    const when = Number.isNaN(d.getTime()) ? r.period_end : d.toLocaleDateString(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' });
    return `<th scope="col"${latest(i)}>${escapeHtml(when)}<span class="hint">${escapeHtml(PERIOD_LABELS[r.period_type] || r.period_type)}</span></th>`;
  }).join('');
  const lineRow = (line) => {
    const points = rows.map((r) => line.get(r) && { ...line.get(r), type: r.period_type }).filter(Boolean);
    const cells = rows.map((r, i) => {
      const f = line.get(r);
      const href = safeHref(r.filing_url);
      if (!f) return `<td${latest(i)}><span class="figures-empty" aria-label="No value">–</span></td>`;
      if (f.calc) return `<td${latest(i)}><span class="figures-calc" title="Calculated from the figures above">${escapeHtml(formatFigure(f))}</span></td>`;
      return `<td${latest(i)}>${href ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener" title="Source filing">${escapeHtml(formatFigure(f))}</a>` : escapeHtml(formatFigure(f))}</td>`;
    }).join('');
    return `<tr><th scope="row">${escapeHtml(line.label)}</th><td class="figure-trend-cell">${points.length ? sparkline(points, line.flow) : ''}</td>${cells}</tr>`;
  };
  const body = shown.map(([title, lines]) => `<tbody><tr class="figures-group"><th scope="colgroup" colspan="${rows.length + 2}">${escapeHtml(title)}</th></tr>${lines.map(lineRow).join('')}</tbody>`).join('');
  if ((historyTab.tab === 'figures' && !rows.length) || (historyTab.tab === 'statements' && !stmts.length)) historyTab.tab = 'filings';
  const tab = (id, label) => `<button type="button" role="tab" id="history-tab-${id}" class="history-tab" data-tab="${id}" aria-controls="${id === 'filings' ? 'feed' : 'history-figures'}" aria-selected="${historyTab.tab === id}" tabindex="${historyTab.tab === id ? 0 : -1}">${label}</button>`;
  tabsEl.innerHTML = tab('filings', 'Filings')
    + (rows.length ? tab('figures', `Key figures <span class="tab-count">· ${lineCount}</span>`) : '')
    + (stmts.length ? tab('statements', `Statements <span class="tab-count">· ${stmts.length}</span>`) : '');
  tabsEl.hidden = false;
  el.setAttribute('aria-labelledby', `history-tab-${historyTab.tab === 'statements' ? 'statements' : 'figures'}`);
  el.innerHTML = historyTab.tab === 'statements' ? statementsTable(stmts, historyFigures.pick) : `<h3 id="history-figures-heading" class="visually-hidden">Key figures</h3>
    <div class="table-scroll"><table class="figures-table"><thead><tr><th scope="col"><span class="visually-hidden">Figure</span></th><th scope="col"><span class="visually-hidden">Trend</span></th>${head}</tr></thead>${body}</table></div>`;
  const showFigures = historyTab.tab !== 'filings';
  el.hidden = !showFigures;
  pane.classList.toggle('show-figures', showFigures);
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
  const statement = (st) => {
    const head = st.columns.map((c) => `<th scope="col">${escapeHtml(columnLabel(c.label))}</th>`).join('');
    const body = st.lines.map((l) => {
      if (l.kind === 'heading') return `<tr class="stmt-heading"><th scope="colgroup" colspan="${st.columns.length + 1}">${escapeHtml(l.label)}</th></tr>`;
      const cls = l.kind === 'line' ? '' : ` class="stmt-${l.kind}"`;
      // Every value in a row to the same decimals, so 3.03 and 3 line up as 3.03 and 3.00.
      const dp = Math.max(0, ...l.values.filter((v) => v !== null && v !== undefined).map(decimalsOf));
      return `<tr${cls}><th scope="row">${escapeHtml(l.label)}</th>${l.values.map((v) => `<td>${escapeHtml(printed(v, dp))}</td>`).join('')}</tr>`;
    }).join('');
    return `<h4 class="stmt-title">${escapeHtml(st.title || '')}</h4>
      <div class="table-scroll"><table class="figures-table stmt-table"><caption class="visually-hidden">${escapeHtml(st.title || '')}</caption><thead><tr><th scope="col"><span class="visually-hidden">Line</span></th>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
  };
  const warnings = (row.warnings || []).length ? `<ul class="stmt-warnings">${row.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul>` : '';
  return `<h3 class="visually-hidden">Financial statements</h3>
    <div class="stmt-bar">
      <label>Filing <select id="statement-filing">${options}</select></label>
      ${href ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener">Source filing</a>` : ''}
    </div>
    <p class="hint">As printed, in ${escapeHtml(units)} (per-share lines in their printed units). Brackets are negative.</p>
    ${warnings}
    ${['income', 'balance', 'cashflow'].filter((k) => row.statements[k]).map((k) => statement(row.statements[k])).join('')}`;
}

function selectHistoryTab(tab) {
  if (tab === historyTab.tab) return;
  historyTab.tab = tab;
  renderHistoryFigures();
  document.getElementById(`history-tab-${tab}`).focus();
}

async function exportFigures() {
  const companies = loadWatchlist().filter((c) => kindOf(c) === state.kind);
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
  if (!rows.length) { window.alert(`No key figures saved for your ${currentKind().many} yet.`); return; }
  const header = ['Company', 'Ticker', 'LEI', 'Period end', 'Period type', 'Figure', 'Value', 'Unit', 'Filing URL', 'Saved at'];
  const lines = [];
  for (const r of rows) {
    const base = [displayName(r.lei, ''), tickerFor(r.lei), r.lei, r.period_end, r.period_type];
    const tail = [r.filing_url, r.saved_at];
    for (const [id, f] of Object.entries(r.figures || {})) lines.push([...base, FIGURE_LABELS[id] || id, f.value, f.unit, ...tail]);
    for (const e of r.extras || []) lines.push([...base, e.name, e.value, e.unit, ...tail]);
  }
  const csv = [header, ...lines].map((l) => l.map(toCsvField).join(',')).join('\n');
  downloadBlob(csv, 'text/csv;charset=utf-8', `rns-key-figures-${state.kind}-${new Date().toISOString().slice(0, 10)}.csv`);
}

function monthKey(d) {
  return `${d.getFullYear()}-${d.getMonth()}`;
}

function renderHistoryActivity(items) {
  const containerEl = document.getElementById('history-activity');
  if (items.length === 0) {
    containerEl.hidden = true;
    containerEl.innerHTML = '';
    return;
  }

  const now = new Date();
  const months = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months.push({ key: monthKey(d), label: d.toLocaleDateString(undefined, { month: 'short' }), count: 0 });
  }
  const byKey = new Map(months.map((m) => [m.key, m]));

  for (const item of items) {
    const d = item.publishedAt ? new Date(item.publishedAt) : null;
    if (!d || Number.isNaN(d.getTime())) continue;
    const bucket = byKey.get(monthKey(d));
    if (bucket) bucket.count++;
  }

  const maxCount = Math.max(1, ...months.map((m) => m.count));
  const barWidth = 18;
  const gap = 6;
  const chartHeight = 36;
  const width = months.length * (barWidth + gap) - gap;

  const bars = months.map((m, i) => {
    const height = m.count > 0 ? Math.max(2, Math.round((m.count / maxCount) * chartHeight)) : 0;
    const x = i * (barWidth + gap);
    return `<rect data-month="${m.key}" x="${x}" y="${chartHeight - height}" width="${barWidth}" height="${height}" rx="2" fill="${m.count > 0 ? 'var(--accent)' : 'var(--border)'}"><title>${escapeHtml(m.label)}: ${m.count} filing${m.count === 1 ? '' : 's'}</title></rect>`;
  }).join('');

  // Every third month, newest last, so the labels never crowd.
  const labels = months.map((m, i) => {
    if ((months.length - 1 - i) % 3) return '';
    const x = i * (barWidth + gap) + barWidth / 2;
    return `<text x="${x}" y="${chartHeight + 12}" font-size="10" fill="var(--muted)" text-anchor="middle">${escapeHtml(m.label)}</text>`;
  }).join('');

  containerEl.innerHTML = `
    <p class="hint history-activity-label">Filings per month</p>
    <svg viewBox="0 0 ${width} ${chartHeight + 16}" width="${width}" height="${chartHeight + 16}" role="img" aria-label="Filings per month: ${escapeHtml(months.map((m) => `${m.label} ${m.count}`).join(', '))}">${bars}${labels}</svg>
  `;
  containerEl.hidden = false;
}

// ---------------------------------------------------------------------------
// Feed, watchlist and history mode (spec 2026-12-19, ADR-008).
//
// One loaded set per view - the main feed (every enabled trust, state.days)
// and, while a trust is selected, its history (that trust, historyDays()). Both
// hold every filing type; chips, search and group only filter what's already
// loaded, so none of them make a request.
// ---------------------------------------------------------------------------

const state = { kind: 'trust', trust: null, type: 'all', days: DEFAULT_DAYS, q: '', screen: false };
const feedData = { filings: [], meta: null, loaded: false, error: null, loading: false };
const historyData = { lei: null, filings: [], meta: null, loaded: false, error: null, loading: false };
let seenSet = new Set();

function chipFor(category) {
  const c = (category || '').toLowerCase();
  const chip = currentKind().chips.find((t) => t.categories && t.categories.some((x) => x.toLowerCase() === c));
  return chip ? chip.id : 'other';
}

function shortTypeLabel(category) {
  return SHORT_TYPE_LABELS[(category || '').toLowerCase()] || category || 'Filing';
}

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

// On first load a URL without `kind` falls back to this browser's last view;
// afterwards (Back/Forward) no `kind` means trusts, the default.
function readStateFromUrl({ initial = false } = {}) {
  const params = new URLSearchParams(window.location.search);
  const kind = params.get('kind') || (initial ? localStorage.getItem(KIND_KEY) : null);
  state.kind = kind === 'company' ? 'company' : 'trust';
  const trust = (params.get('trust') || '').toUpperCase();
  const type = params.get('type');
  state.trust = LEI_RE.test(trust) ? trust : null;
  state.type = currentKind().chips.some((t) => t.id === type) ? type : 'all';
  state.days = parseDays(params.get('days'), loadSettings().days);
  state.q = params.get('q') || '';
  state.screen = params.get('view') === 'screen' && !state.trust;
}

// pushState for a trust change (so Back leaves history mode), replaceState
// for everything else (so typing in search doesn't flood the history).
function writeStateToUrl({ push = false } = {}) {
  const params = new URLSearchParams();
  if (state.kind === 'company') params.set('kind', 'company');
  if (state.trust) params.set('trust', state.trust);
  if (state.type !== 'all') params.set('type', state.type);
  if (state.days !== DEFAULT_DAYS) params.set('days', String(state.days));
  if (state.q) params.set('q', state.q);
  if (state.screen) params.set('view', 'screen');
  const qs = params.toString();
  const url = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
  if (push) window.history.pushState(null, '', url);
  else window.history.replaceState(null, '', url);
}

function activeLeis() {
  return loadWatchlist().filter((c) => isCompanyEnabled(c) && kindOf(c) === state.kind).map((c) => c.lei);
}

// Routine types the RSS feed should leave out to match the screen.
function hiddenRoutineTypes() {
  return showRoutine() ? [] : currentKind().routine;
}

function feedQuery({ leis, days, rss = false }) {
  const params = new URLSearchParams({ leis: leis.join(','), days: String(days) });
  const chip = currentKind().chips.find((t) => t.id === state.type);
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

// Filings come from the server's cache, which only its scheduled refresh updates (ADR-031).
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
function moveHtml(changeP) {
  if (changeP == null) return '';
  return `<span class="move move-${changeP > 0 ? 'up' : changeP < 0 ? 'down' : 'flat'}">${moveText(changeP)}</span>`;
}
const priceTitle = (p) => `Close ${shortDate(p.date)}: ${formatClose(p)}${p.change_p == null ? '' : ` (${moveText(p.change_p)} on the day)`}`;

let feedSeq = 0;
async function loadFeed() {
  const leis = activeLeis();
  const seq = ++feedSeq;
  const current = () => seq === feedSeq; // a newer load (another window, company list or kind) wins
  feedData.loading = true;
  feedData.error = null;
  if (!state.trust) renderFeed();
  if (leis.length === 0) {
    Object.assign(feedData, { filings: [], meta: null, loaded: true, loading: false });
    renderAll();
    return;
  }
  try {
    const pricesLoaded = loadPrices();
    const { filings, meta } = await fetchFilings(leis, state.days);
    await pricesLoaded;
    if (!current()) return;
    rememberFcaNames(filings);
    await refreshSeen();
    Object.assign(feedData, { filings, meta, loaded: true });
    document.getElementById('last-updated').textContent = watchlistError || `Updated ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  } catch (err) {
    if (current()) feedData.error = err.message || String(err);
  } finally {
    if (current()) {
      feedData.loading = false;
      renderAll();
    }
  }
}

function selectKind(kind) {
  if (kind === state.kind || !KINDS[kind]) return;
  state.kind = kind;
  localStorage.setItem(KIND_KEY, kind);
  state.trust = null;
  state.type = 'all';
  writeStateToUrl({ push: true });
  applyKind();
  loadFeed();
}

// Everything on the page that depends on the kind but not on loaded data.
function applyKind() {
  const kind = currentKind();
  Object.assign(feedData, { filings: [], meta: null, loaded: false, error: null });
  document.querySelectorAll('#kind-switch button').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.kind === state.kind));
  });
  document.getElementById('type-chips').innerHTML = kind.chips.map((t) => `<button type="button" class="chip" data-type="${t.id}" aria-pressed="false">${escapeHtml(t.label)}</button>`).join('');
  document.getElementById('routine-toggle').hidden = kind.routine.length === 0;
  document.getElementById('search').placeholder = `Search ${kind.many}, tickers, headlines…  ( / )`;
  document.getElementById('history-exit').textContent = `← ${kind.all}`;
  const add = document.getElementById('add-company-open');
  add.title = `Add ${kind.many}`;
  add.setAttribute('aria-label', `Add ${kind.many}`);
  renderAll();
}

async function loadHistory(lei) {
  Object.assign(historyData, { lei, filings: [], meta: null, loaded: false, error: null, loading: true });
  loadHistoryFigures(lei); // not awaited: the filings don't wait for figures
  renderAll();
  const routine = showRoutine();
  const current = () => historyData.lei === lei && routine === showRoutine(); // else a newer load wins
  try {
    const { filings, meta } = await fetchFilings([lei], historyDays());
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

function reloadCurrent() {
  loadFeed();
  if (state.trust) loadHistory(state.trust);
}

function selectTrust(lei) {
  const next = lei || null;
  if (next === state.trust && !state.screen) return;
  state.trust = next;
  state.screen = false;
  writeStateToUrl({ push: true });
  closeWatchlistOnNarrow();
  if (next) loadHistory(next);
  renderAll();
  document.getElementById('feed').scrollTop = 0;
  window.scrollTo(0, 0);
}

function groupMatches(lei, groupByLei, groupFilter) {
  if (groupFilter === 'all') return true;
  const group = groupByLei.get(lei) || '';
  return groupFilter === '__ungrouped' ? !group : group === groupFilter;
}

// Filters shared by the feed list and the watchlist counts: group (feed mode
// only) and type chip. Search is applied on top, for the feed list only.
function chipAndGroupFiltered(filings, { applyGroup }) {
  const groupFilter = loadGroupFilter();
  const groupByLei = applyGroup && groupFilter !== 'all' ? companyGroupByLei() : null;
  return filings.filter((f) => (state.type === 'all' || chipFor(f.category) === state.type)
    && !isHiddenRoutine(f)
    && (!groupByLei || groupMatches(f.lei, groupByLei, groupFilter))
    && (!applyGroup || sectorMatches(f.lei)));
}

function visibleFilings() {
  const source = state.trust ? historyData.filings : feedData.filings;
  const q = state.q.trim().toLowerCase();
  return chipAndGroupFiltered(source, { applyGroup: !state.trust }).filter((f) => !q
    || displayName(f.lei, f.company).toLowerCase().includes(q)
    || tickerFor(f.lei).toLowerCase().includes(q)
    || (f.title || '').toLowerCase().includes(q)
    || (f.category || '').toLowerCase().includes(q));
}

function unseenCountsByLei() {
  const counts = new Map();
  for (const f of chipAndGroupFiltered(feedData.filings, { applyGroup: false })) {
    if (isUnseen(f)) counts.set(f.lei, (counts.get(f.lei) || 0) + 1);
  }
  return counts;
}

function renderWatchlist() {
  renderSectorOptions(); // the sectors present depend on the kind and the watchlist
  const listEl = document.getElementById('watchlist-list');
  const groupFilter = loadGroupFilter();
  const groupByLei = companyGroupByLei();
  const ofKind = loadWatchlist().filter((c) => kindOf(c) === state.kind);
  const companies = ofKind
    .filter(isCompanyEnabled)
    .filter((c) => groupMatches(c.lei, groupByLei, groupFilter) && sectorMatches(c.lei))
    .map((c) => ({ lei: c.lei, name: displayName(c.lei, c.name), ticker: tickerFor(c.lei), price: priceByLei.get(c.lei), sector: sectorOf(c) }))
    // The default sidebar shows tickers only (ADR-017), so sort by what's shown; no ticker → name.
    .sort((a, b) => (a.ticker || a.name).localeCompare(b.ticker || b.name));
  const bySector = loadSectorView() === '__by';
  // Stable sort: tickers stay in order within a sector; no sector last.
  if (bySector) companies.sort((a, b) => (!a.sector - !b.sector) || a.sector.localeCompare(b.sector));
  const counts = unseenCountsByLei();
  const total = companies.reduce((sum, c) => sum + (counts.get(c.lei) || 0), 0);
  const paused = ofKind.filter((c) => !isCompanyEnabled(c)).length;

  const item = (lei, name, count, extraClass = '', ticker = '', price = null) => `
    <li class="watchlist-row"><button type="button" class="watchlist-item${extraClass}${ticker ? ' has-ticker' : ''}${state.trust === lei ? ' is-selected' : ''}" data-lei="${escapeHtml(lei || '')}" title="${escapeHtml(lei ? name : currentKind().all)}"${state.trust === lei ? ' aria-current="true"' : ''}>
      <span class="watchlist-name">${lei ? (name === ticker ? '' : escapeHtml(name)) : `All<span class="wide-only"> ${escapeHtml(currentKind().many)}</span>`}</span>${ticker || price ? `<span class="ticker-stack">${ticker ? `<span class="ticker">${escapeHtml(ticker)}</span>` : ''}${price ? `<span class="watchlist-price" title="${escapeHtml(priceTitle(price))}">${escapeHtml(formatClose(price))} ${moveHtml(price.change_p)}</span>` : ''}</span>` : ''}${count ? `<span class="watchlist-count" title="${count} unseen">${count}</span>` : ''}
    </button>${lei ? `<button type="button" class="watchlist-remove" data-lei="${escapeHtml(lei)}" data-name="${escapeHtml(name)}" title="Remove ${escapeHtml(name)}" aria-label="Remove ${escapeHtml(name)}">&times;</button>` : ''}</li>`;

  if (ofKind.length === 0) {
    listEl.innerHTML = `<li class="hint watchlist-empty">No ${currentKind().many} yet. Use + to add some.</li>`;
    return;
  }
  listEl.innerHTML = item(null, currentKind().all, total, ' watchlist-all')
    + companies.map((c, i) => (bySector && (i === 0 || companies[i - 1].sector !== c.sector)
      ? `<li class="watchlist-sector" role="presentation">${escapeHtml(c.sector || 'No sector')}</li>` : '')
      + item(c.lei, c.name, counts.get(c.lei) || 0, '', c.ticker, c.price)).join('')
    + (paused ? `<li class="hint watchlist-paused">${paused} paused (Menu → Edit companies)</li>` : '');
  listEl.querySelectorAll('.watchlist-item').forEach((btn) => {
    btn.addEventListener('click', () => selectTrust(btn.dataset.lei || null));
  });
  listEl.querySelectorAll('.watchlist-remove').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (window.confirm(`Remove ${btn.dataset.name} from your ${currentKind().many}?`)) removeCompany(btn.dataset.lei);
    });
  });
}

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
  return date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
}

function filingRow(f, { showTrust, byMonth }) {
  const date = f.publishedAt ? new Date(f.publishedAt) : null;
  const valid = date && !Number.isNaN(date.getTime());
  const when = !valid ? '' : byMonth
    ? date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
    : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const href = safeHref(f.url);
  const title = escapeHtml(f.title || '(untitled)');
  const unseen = isUnseen(f);
  const chip = chipFor(f.category);
  return `
    <li class="filing${unseen ? ' is-unseen' : ''}"${f.category ? ` title="${escapeHtml(f.category)}"` : ''}>
      <span class="filing-dot" aria-hidden="true"></span>
      ${showTrust ? `<button type="button" class="filing-trust" data-lei="${escapeHtml(f.lei || '')}" title="Show this ${currentKind().one}'s history">${tickerFor(f.lei) ? `<span class="ticker">${escapeHtml(tickerFor(f.lei))}</span> ` : ''}${escapeHtml(displayName(f.lei, f.company))}</button>` : ''}
      ${href ? `<a class="filing-title" href="${escapeHtml(href)}" target="_blank" rel="noopener" data-key="${escapeHtml(f.key)}">${title}</a>` : `<span class="filing-title">${title}</span>`}
      ${chip === 'other' ? '<span class="tag-none"></span>' : `<span class="tag tag-${chip}">${escapeHtml(shortTypeLabel(f.category))}</span>`}
      <span class="filing-price"${f.price ? ` title="${escapeHtml(priceTitle(f.price))}"` : ''}>${f.price ? moveHtml(f.price.change_p) || escapeHtml(formatClose(f.price)) : ''}</span>
      <time class="filing-time"${valid ? ` datetime="${escapeHtml(date.toISOString())}" title="${escapeHtml(date.toLocaleString())}"` : ''}>${escapeHtml(when)}</time>
      ${unseen ? '<span class="visually-hidden">(new)</span>' : ''}
    </li>`;
}

function renderGroups(filings, opts) {
  const groups = [];
  for (const f of filings) {
    const d = f.publishedAt ? new Date(f.publishedAt) : null;
    const valid = d && !Number.isNaN(d.getTime());
    const heading = groupHeading(valid ? d : null, opts.byMonth);
    const last = groups[groups.length - 1];
    if (last && last.heading === heading) last.items.push(f);
    else groups.push({ heading, month: opts.byMonth && valid ? monthKey(d) : '', items: [f] });
  }
  return groups.map((g) => `
    <section class="feed-group">
      <h3 class="feed-group-heading"${g.month ? ` data-month="${g.month}"` : ''}>${escapeHtml(g.heading)}</h3>
      <ul class="filing-list">${g.items.map((f) => filingRow(f, opts)).join('')}</ul>
    </section>`).join('');
}

function renderHistoryHeader() {
  const header = document.getElementById('history-header');
  header.hidden = !state.trust;
  if (!state.trust) { renderHistoryFigures(); return; }
  const company = loadWatchlist().find((c) => c.lei === state.trust);
  const sample = historyData.filings[0];
  const titleEl = document.getElementById('history-title');
  const ticker = tickerFor(state.trust);
  const price = priceByLei.get(state.trust);
  titleEl.innerHTML = `${escapeHtml(displayName(state.trust, (company && company.name) || (sample && sample.company)))}${ticker ? ` <span class="ticker">${escapeHtml(ticker)}</span>` : ''}${price ? ` <span class="history-price">${escapeHtml(formatClose(price))} ${moveHtml(price.change_p)} <span class="hint">close ${escapeHtml(shortDate(price.date))}</span></span>` : ''}${company ? '' : ' <span class="hint">not in your watchlist</span>'}`;
  titleEl.title = `LEI ${state.trust}`;
  renderHistoryActivity(historyData.loaded ? historyData.filings : []);
  renderHistoryFigures();
  if (!factorData.loaded && !factorData.loading && !factorData.error) loadFactors();
  renderHistoryFactors();
}

function renderStatus(visible, data) {
  const el = document.getElementById('status');
  if (data.loading && !data.loaded) { el.textContent = 'Loading…'; return; }
  if (data.error) { el.textContent = ''; return; }
  const unseen = visible.filter(isUnseen).length;
  const period = periodLabel(state.trust ? historyDays() : state.days);
  const failed = (data.meta && data.meta.failedLeis) || [];
  const parts = [`${visible.length} filing${visible.length === 1 ? '' : 's'}`];
  if (unseen) parts.push(`${unseen} new`);
  parts.push(period);
  if (data.loading) parts.push('refreshing…');
  if (failed.length) parts.push(`${failed.length} ${failed.length === 1 ? currentKind().one : currentKind().many} couldn't be loaded (see Diagnostics)`);
  el.textContent = parts.join(' · ');
}

// Network and FCA failures in plain words; anything else as the server said it.
function friendlyError(message) {
  const m = String(message || '');
  if (/failed to fetch|networkerror|load failed/i.test(m)) return "Can't reach the server. Check your connection and try again.";
  if (/NSM|FCA/.test(m)) return "The FCA's filing service isn't responding. Try again in a few minutes.";
  return m.replace(/\.+$/, '.');
}

function renderFeed() {
  const data = state.trust ? historyData : feedData;
  const feedEl = document.getElementById('feed');
  const newSection = document.getElementById('new-section');
  const visible = visibleFilings();
  const byMonth = Boolean(state.trust);
  const opts = { showTrust: !state.trust, byMonth };

  renderHistoryHeader();
  renderStatus(visible, data);
  document.querySelectorAll('#type-chips .chip').forEach((chip) => {
    const active = chip.dataset.type === state.type;
    chip.classList.toggle('is-active', active);
    chip.setAttribute('aria-pressed', String(active));
  });
  document.getElementById('days-select').hidden = Boolean(state.trust);
  updateFeedLink();

  if (data.error) {
    newSection.hidden = true;
    feedEl.innerHTML = `<div class="feed-message feed-error">Couldn't load filings. ${escapeHtml(friendlyError(data.error))} <button type="button" id="feed-retry">Retry</button></div>`;
    document.getElementById('feed-retry').addEventListener('click', () => reloadCurrent());
    return;
  }
  if (!data.loaded) {
    newSection.hidden = true;
    feedEl.innerHTML = '<div class="feed-message">Loading filings…</div>';
    return;
  }
  if (!state.trust && !loadWatchlist().some((c) => kindOf(c) === state.kind)) {
    newSection.hidden = true;
    feedEl.innerHTML = `<div class="feed-message">No ${currentKind().many} in your watchlist yet. Use <strong>+</strong> beside Watchlist to add some by name or LEI.</div>`;
    return;
  }

  const unseen = visible.filter(isUnseen);
  const rest = visible.filter((f) => !isUnseen(f));
  newSection.hidden = unseen.length === 0;
  document.getElementById('new-count').textContent = String(unseen.length);
  document.getElementById('new-list').innerHTML = unseen.map((f) => filingRow(f, { ...opts, byMonth: true })).join('');

  if (visible.length === 0) {
    const filtered = state.q || state.type !== 'all' || (!state.trust && loadGroupFilter() !== 'all');
    // Name the search: it carries over into a company's history and is easy to miss.
    feedEl.innerHTML = `<div class="feed-message">${state.q
      ? `No filings match the search “${escapeHtml(state.q)}”. <button type="button" id="feed-clear-search">Clear search</button>`
      : filtered
        ? `No filings match these filters${state.trust || state.days >= 365 ? '' : ` in the ${periodLabel(state.days)}. Try a longer period`}.`
        : state.trust ? `No filings from this ${currentKind().one} in the ${periodLabel(historyDays())}.` : `No filings in the ${periodLabel(state.days)}. Try a longer period.`}</div>`;
    const clear = document.getElementById('feed-clear-search');
    if (clear) clear.addEventListener('click', () => {
      state.q = '';
      document.getElementById('search').value = '';
      writeStateToUrl();
      renderFeed();
    });
    return;
  }
  // Back to one batch whenever the view itself changes.
  const view = JSON.stringify([state.kind, state.trust, state.type, state.days, state.q, loadGroupFilter(), showRoutine()]);
  if (view !== shownView) { shownView = view; shownCount = RENDER_STEP; }
  const left = rest.length - shownCount;
  feedEl.innerHTML = rest.length
    ? renderGroups(rest.slice(0, shownCount), opts)
      + (left > 0 ? `<div class="feed-more"><button type="button" id="feed-more">Show ${Math.min(left, RENDER_STEP)} more (${left} not shown)</button></div>` : '')
    : '<div class="feed-message">Nothing else in this period.</div>';
  const more = document.getElementById('feed-more');
  if (more) more.addEventListener('click', () => { shownCount += RENDER_STEP; renderFeed(); });
}
let shownView = '';
let shownCount = RENDER_STEP;

function renderAll() {
  renderWatchlist();
  renderFeed();
  renderScreen();
}

// ---- Factors (ADR-037) ------------------------------------------------------

const factorData = { rows: [], byLei: new Map(), computed_at: null, loaded: false, loading: false, error: null, at: 0 };
const FACTOR_LABELS = { value: 'Value', growth: 'Growth', momentum: 'Momentum', earnings_momentum: 'Earnings' };
async function loadFactors({ force = false } = {}) {
  if (factorData.loading || (!force && factorData.loaded && Date.now() - factorData.at < 5 * 60 * 1000)) return;
  factorData.loading = true;
  try {
    const res = await fetch('/api/factors');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    Object.assign(factorData, { rows: data.companies || [], computed_at: data.computed_at, loaded: true, error: null, at: Date.now() });
    factorData.byLei = new Map(factorData.rows.map((r) => [r.lei, r]));
  } catch (err) {
    factorData.error = err.message || String(err);
  } finally {
    factorData.loading = false;
    renderAll();
  }
}

const pct = (v) => (v == null ? null : `${(v * 100).toFixed(1)}%`);
// The Screen's columns: key, heading, title, value, display, and whether trusts have it.
const SCREEN_COLUMNS = [
  { key: 'company', label: 'Company', value: (r) => (tickerFor(r.lei) || displayName(r.lei, r.name)).toLowerCase(), trusts: true },
  { key: 'sector', label: 'Sector', value: (r) => r.sector || '', trusts: false },
  { key: 'pe', label: 'P/E', title: 'Price / latest annual basic EPS (continuing operations where tagged)', value: (r) => r.metrics.pe, show: (v) => v.toFixed(1) },
  { key: 'earnings_yield', label: 'Earn. yield', title: 'Latest annual basic EPS (continuing operations where tagged) / price', value: (r) => r.metrics.earnings_yield, show: pct },
  { key: 'book_yield', label: 'Book yield', title: 'Equity per share / price (shares implied by profit / EPS)', value: (r) => r.metrics.book_yield, show: pct },
  { key: 'eps_growth', label: 'EPS gr.', title: 'Basic EPS against the year before, on the same basis', value: (r) => r.metrics.eps_growth, show: pct },
  { key: 'revenue_growth', label: 'Rev. gr.', title: 'Revenue against the year before', value: (r) => r.metrics.revenue_growth, show: pct },
  { key: 'eps_growth_3y', label: 'EPS 3y', title: 'Basic EPS growth a year over 3 years', value: (r) => r.metrics.eps_growth_3y, show: pct },
  { key: 'return_12_1', label: '12-1m', title: 'Return from 12 months ago to a month ago, split-adjusted', value: (r) => r.metrics.return_12_1, show: pct, trusts: true },
  { key: 'return_6m', label: '6m', title: 'Return over 6 months, split-adjusted', value: (r) => r.metrics.return_6m, show: pct, trusts: true },
  { key: 'eps_acceleration', label: 'EPS accel.', title: "This year's EPS growth less last year's", value: (r) => r.metrics.eps_acceleration, show: pct },
  { key: 'results_reaction', label: 'Results', title: 'Move over the latest results day and the next, less the watchlist median', value: (r) => r.metrics.results_reaction, show: pct, trusts: true },
  ...Object.entries(FACTOR_LABELS).map(([key, label]) => ({
    key: `rank_${key}`, label, rank: key, title: `${label} rank within the sector (0-100)`, value: (r) => r.ranks[key], trusts: key === 'momentum' || key === 'earnings_momentum',
  })),
];
const screenSort = { key: 'rank_value', dir: -1 };

function rankHtml(r, factor) {
  const v = r.ranks[factor];
  if (v == null) return '<span class="missing" title="Not enough data">—</span>';
  const across = r.ranked_across && r.ranked_across[factor];
  const where = across ? 'the watchlist' : (r.sector || 'the watchlist');
  return `<span class="rank${v >= 67 ? ' rank-hi' : v <= 33 ? ' rank-lo' : ''}" title="${escapeHtml(`${FACTOR_LABELS[factor]}: ${ordinal(v)} percentile in ${where}`)}">${v}${across ? '*' : ''}</span>`;
}
function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
}

function renderScreen() {
  const section = document.getElementById('screen');
  const button = document.getElementById('screen-button');
  if (!section) return;
  button.setAttribute('aria-pressed', String(state.screen));
  section.hidden = !state.screen;
  // Everything else in the pane steps aside while the Screen shows (style.css .show-screen).
  document.querySelector('.feed-pane').classList.toggle('show-screen', state.screen);
  if (!state.screen) return;
  if (!factorData.loaded && !factorData.loading && !factorData.error) loadFactors();
  const status = document.getElementById('screen-status');
  const table = document.getElementById('screen-table');
  if (!factorData.loaded) {
    status.textContent = factorData.error ? `Couldn't load factors: ${friendlyError(factorData.error)}` : 'Calculating…';
    table.innerHTML = '';
    return;
  }
  const trusts = state.kind === 'trust';
  const cols = SCREEN_COLUMNS.filter((c) => !trusts || c.trusts);
  const q = state.q.trim().toLowerCase();
  const kindLeis = new Set(activeLeis());
  const rows = factorData.rows
    .filter((r) => kindLeis.has(r.lei) && sectorMatches(r.lei))
    .filter((r) => !q || displayName(r.lei, r.name).toLowerCase().includes(q) || tickerFor(r.lei).toLowerCase().includes(q));
  // A sort the kind doesn't have (Value for trusts) shows its first rank, highest first, and is kept for the other kind.
  const chosen = cols.find((c) => c.key === screenSort.key);
  const col = chosen || cols.find((c) => c.rank);
  const dir = chosen ? screenSort.dir : -1;
  rows.sort((a, b) => {
    const va = col.value(a);
    const vb = col.value(b);
    if (va == null && vb == null) return 0;
    if (va == null) return 1; // missing last either way
    if (vb == null) return -1;
    return (va < vb ? -1 : va > vb ? 1 : 0) * dir;
  });
  status.textContent = `${rows.length} ${rows.length === 1 ? currentKind().one : currentKind().many} · calculated ${new Date(factorData.computed_at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
  const head = cols.map((c) => {
    const sorted = c.key === col.key;
    return `<th scope="col"${sorted ? ` aria-sort="${dir > 0 ? 'ascending' : 'descending'}"` : ''}${c.title ? ` title="${escapeHtml(c.title)}"` : ''}><button type="button" data-sort="${c.key}">${escapeHtml(c.label)}${sorted ? (dir > 0 ? ' ▲' : ' ▼') : ''}</button></th>`;
  }).join('');
  const cell = (r, c) => {
    if (c.key === 'company') {
      const ticker = tickerFor(r.lei);
      return `<td><button type="button" class="screen-company" data-lei="${escapeHtml(r.lei)}" title="${escapeHtml(displayName(r.lei, r.name))}">${ticker ? `<span class="ticker">${escapeHtml(ticker)}</span> ` : ''}${escapeHtml(ticker ? '' : displayName(r.lei, r.name))}</button></td>`;
    }
    if (c.key === 'sector') return `<td>${escapeHtml(r.sector || '—')}</td>`;
    if (c.rank) return `<td>${rankHtml(r, c.rank)}</td>`;
    const v = c.value(r);
    return v == null ? '<td class="missing" title="Not available: needs an ESEF annual statement, a price, or an exchange rate">—</td>' : `<td>${escapeHtml(c.show(v))}</td>`;
  };
  table.innerHTML = `<thead><tr>${head}</tr></thead><tbody>${rows.map((r) => `<tr data-lei="${escapeHtml(r.lei)}">${cols.map((c) => cell(r, c)).join('')}</tr>`).join('')}</tbody>`;
}

function setScreen(on) {
  state.screen = on;
  if (on) state.trust = null;
  writeStateToUrl({ push: true });
  if (on) loadFactors();
  renderAll();
}

// The company page's line of factor ranks and figures.
function renderHistoryFactors() {
  const el = document.getElementById('history-factors');
  const r = state.trust && factorData.byLei.get(state.trust);
  if (!r || !Object.keys(r.ranks).length) { el.hidden = true; el.innerHTML = ''; return; }
  const figs = [
    ['P/E', r.metrics.pe != null ? r.metrics.pe.toFixed(1) : null],
    ['EPS growth', pct(r.metrics.eps_growth)],
    ['12-1m', pct(r.metrics.return_12_1)],
    ['Results', pct(r.metrics.results_reaction)],
  ].filter(([, v]) => v != null);
  el.hidden = false;
  el.innerHTML = `<span class="hint">${escapeHtml(r.sector || 'No sector')}</span>`
    + Object.keys(FACTOR_LABELS).filter((f) => r.ranks[f] != null)
      .map((f) => `<span class="factor"><span class="factor-name">${FACTOR_LABELS[f]}</span> ${rankHtml(r, f)}</span>`).join('')
    + figs.map(([k, v]) => `<span class="factor"><span class="factor-name">${escapeHtml(k)}</span> ${escapeHtml(v)}</span>`).join('')
    + (r.as_of && r.as_of.statement ? `<span class="hint">annual to ${escapeHtml(shortDate(r.as_of.statement))}</span>` : '');
}

// With VIEW_TOKEN_SECRET set, the RSS link carries one encrypted `v` token
// (lib/viewToken.js) instead of readable LEIs; `all` stays a plain param.
// A null token means no secret is configured, so stop asking.
let viewTokensAvailable = true;
const viewTokenCache = new Map();
async function updateFeedLink() {
  const link = document.getElementById('feed-link');
  const leis = state.trust ? [state.trust] : activeLeis();
  if (leis.length === 0) { link.removeAttribute('href'); return; }
  const readable = new URLSearchParams(feedQuery({ leis, days: state.trust ? historyDays() : state.days, rss: true }));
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

// Opening a filing (left, middle or keyboard) marks it seen; delegated so
// every re-render is covered.
function onFilingActivate(e) {
  const link = e.target.closest('a.filing-title');
  if (link && link.dataset.key) { markSeen([link.dataset.key]); return; }
  const trust = e.target.closest('.filing-trust');
  if (trust && e.type === 'click') selectTrust(trust.dataset.lei);
}

function closeWatchlistOnNarrow() {
  document.querySelector('.layout').classList.remove('watchlist-open');
  document.getElementById('watchlist-toggle').setAttribute('aria-expanded', 'false');
}

function initFeedControls() {
  document.getElementById('kind-switch').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-kind]');
    if (btn) selectKind(btn.dataset.kind);
  });
  const routine = document.getElementById('show-routine');
  routine.checked = showRoutine();
  routine.addEventListener('change', () => {
    localStorage.setItem(ROUTINE_KEY, routine.checked ? '1' : '0');
    renderAll();
    reloadCurrent();
  });
  // Another tab changed it: follow, so this tab's in-flight load (now stale) is replaced rather than left loading.
  window.addEventListener('storage', (e) => {
    if (e.key !== ROUTINE_KEY) return;
    routine.checked = showRoutine();
    renderAll();
    reloadCurrent();
  });

  const chipsEl = document.getElementById('type-chips');
  chipsEl.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    state.type = chip.dataset.type;
    writeStateToUrl();
    renderAll();
  });

  const daysSelect = document.getElementById('days-select');
  daysSelect.value = String(state.days);
  daysSelect.addEventListener('change', () => {
    state.days = parseDays(daysSelect.value, DEFAULT_DAYS);
    saveSettings({ ...loadSettings(), days: state.days });
    writeStateToUrl();
    loadFeed();
  });

  const search = document.getElementById('search');
  search.value = state.q;
  // Filters the feed and the Screen table; waits for a pause in typing, as each render looks up every filing's names.
  let searchTimer;
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.q = search.value;
      writeStateToUrl();
      renderFeed();
      renderScreen();
    }, 150);
  });

  for (const id of ['feed', 'new-list']) {
    const el = document.getElementById(id);
    el.addEventListener('click', onFilingActivate);
    el.addEventListener('auxclick', onFilingActivate);
  }

  document.getElementById('mark-seen').addEventListener('click', () => {
    markSeen(visibleFilings().filter(isUnseen).map((f) => f.key));
  });
  document.getElementById('history-exit').addEventListener('click', () => selectTrust(null));
  document.getElementById('screen-button').addEventListener('click', () => setScreen(!state.screen));
  document.getElementById('screen-table').addEventListener('click', (e) => {
    const sort = e.target.closest('[data-sort]');
    if (sort) {
      screenSort.dir = screenSort.key === sort.dataset.sort ? -screenSort.dir : (sort.dataset.sort === 'company' || sort.dataset.sort === 'sector' ? 1 : -1);
      screenSort.key = sort.dataset.sort;
      renderScreen();
      return;
    }
    const row = e.target.closest('tr[data-lei]');
    if (row) selectTrust(row.dataset.lei);
  });
  document.getElementById('history-activity').addEventListener('click', (e) => {
    const month = e.target.closest('rect[data-month]')?.dataset.month;
    const heading = month && document.querySelector(`#feed .feed-group-heading[data-month="${month}"]`);
    if (heading) heading.parentElement.scrollIntoView({ block: 'start', behavior: 'smooth' });
  });
  const historyTabs = document.getElementById('history-tabs');
  document.getElementById('history-figures').addEventListener('change', (e) => {
    if (e.target.id !== 'statement-filing') return;
    historyFigures.pick = e.target.value;
    renderHistoryFigures();
    document.getElementById('statement-filing').focus();
  });
  historyTabs.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tab]');
    if (btn) selectHistoryTab(btn.dataset.tab);
  });
  historyTabs.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const tabs = [...historyTabs.querySelectorAll('[data-tab]')].map((b) => b.dataset.tab);
    const step = e.key === 'ArrowRight' ? 1 : tabs.length - 1;
    selectHistoryTab(tabs[(tabs.indexOf(historyTab.tab) + step) % tabs.length]);
  });
  document.getElementById('export-csv').addEventListener('click', () => { closeMenu(); exportCsv(); });
  document.getElementById('export-figures').addEventListener('click', () => { closeMenu(); exportFigures(); });
  document.getElementById('group-filter').addEventListener('change', (e) => {
    saveGroupFilter(e.target.value);
    renderAll();
  });
  document.getElementById('sector-filter').addEventListener('change', (e) => {
    localStorage.setItem(SECTOR_VIEW_KEY, e.target.value);
    renderAll();
  });
  document.getElementById('watchlist-toggle').addEventListener('click', (e) => {
    const open = document.querySelector('.layout').classList.toggle('watchlist-open');
    e.currentTarget.setAttribute('aria-expanded', String(open));
  });

  window.addEventListener('popstate', () => {
    const before = state.trust;
    const beforeKind = state.kind;
    readStateFromUrl();
    search.value = state.q;
    daysSelect.value = String(state.days);
    if (state.kind !== beforeKind) {
      localStorage.setItem(KIND_KEY, state.kind);
      applyKind();
      loadFeed();
    }
    if (state.trust && state.trust !== before) loadHistory(state.trust);
    if (state.kind === beforeKind && state.days !== feedData.meta?.days && !state.trust) loadFeed();
    renderAll();
  });
}

// ---- Menu -------------------------------------------------------------------

function closeMenu() {
  const menu = document.getElementById('menu');
  if (menu.hidden) return;
  menu.hidden = true;
  document.getElementById('menu-button').setAttribute('aria-expanded', 'false');
}

function initMenu() {
  const button = document.getElementById('menu-button');
  const menu = document.getElementById('menu');
  button.addEventListener('click', (e) => {
    e.stopPropagation();
    menu.hidden = !menu.hidden;
    button.setAttribute('aria-expanded', String(!menu.hidden));
    if (!menu.hidden) menu.querySelector('button, a, select').focus();
  });
  document.addEventListener('click', (e) => {
    if (!menu.hidden && !menu.contains(e.target)) closeMenu();
  });
  // Items that open a window close the menu first.
  menu.querySelectorAll('[data-closes-menu]').forEach((el) => el.addEventListener('click', closeMenu));
}

function initKeyboard() {
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeMenu();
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
    view: state.trust ? `history ${state.trust}` : 'feed',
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
const minutes = (a, b) => {
  const s = Math.max(0, Math.round((new Date(b) - new Date(a)) / 1000));
  return s < 60 ? `${s} s` : `${Math.round(s / 60)} min`;
};
const companiesCount = (n) => `${n} ${n === 1 ? 'company' : 'companies'}`;

// The FCA filing refresh (ADR-031): progress of a run, then the last and next.
function refreshParts(warm, priceJob) {
  if (!warm) return [];
  const parts = ['<h3>FCA filing refresh</h3>'];
  const r = warm.running;
  if (r) {
    parts.push(`<p><strong>Now:</strong> Running · started ${escapeHtml(jobTime(r.started))}</p>
      <progress class="jobs-progress" max="${r.companies}" value="${r.done}" aria-label="Companies refreshed">${r.companies ? Math.round((r.done / r.companies) * 100) : 0}%</progress>
      <p>${r.step === 'prices' ? `Updating prices: ${r.done} of ${r.companies} requests` : `${r.done} of ${r.companies} companies refreshed`} · ${r.failed} failed</p>`);
  } else {
    parts.push('<p><strong>Now:</strong> Idle</p>');
  }
  if (warm.next) parts.push(`<p><strong>Next run:</strong> ${escapeHtml(jobTime(warm.next))}</p>`);
  if (warm.last) parts.push(`<p><strong>Last run:</strong> ${escapeHtml(jobTime(warm.last.started))} · ${companiesCount(warm.last.companies)} · ${warm.last.failed} failed · ${minutes(warm.last.started, warm.last.finished)}</p>`);
  // Why companies failed, most common reason first.
  const reasons = Object.entries((warm.last && warm.last.errors) || {}).sort((a, b) => b[1] - a[1]);
  if (reasons.length) {
    parts.push(`<ul class="jobs-failed">${reasons.map(([reason, n]) => `<li>${companiesCount(n)}<span class="jobs-error">${escapeHtml(reason)}</span></li>`).join('')}</ul>`);
  }
  parts.push(...priceParts(priceJob), '<h3>Statement builds</h3>');
  return parts;
}

// Closing prices from EODHD (ADR-034): brought up to date after each filing refresh.
function priceParts(job) {
  if (!job) return [];
  const parts = ['<h3>Closing prices</h3>'];
  if (!job.enabled) return [...parts, '<p>Off: needs EODHD_API_KEY and the database.</p>'];
  if (job.running) parts.push(`<p><strong>Now:</strong> Updating · started ${escapeHtml(jobTime(job.running.started))}</p>`);
  const cov = job.coverage;
  if (cov) {
    parts.push(`<p><strong>Coverage:</strong> ${cov.withHistory} of ${companiesCount(cov.companies)} have prices${cov.from && cov.to ? ` from ${escapeHtml(shortDate(cov.from))} to ${escapeHtml(shortDate(cov.to))}` : ''}${
      cov.noData.length ? ` · no prices on EODHD: ${escapeHtml(cov.noData.join(', '))}` : ''}</p>`);
  }
  const idx = cov && cov.index;
  if (idx && idx.withHistory) parts.push(`<p><strong>FTSE All-Share:</strong> ${escapeHtml(shortDate(idx.from))} to ${escapeHtml(shortDate(idx.to))}</p>`);
  if (job.indexError) parts.push(`<p><strong>FTSE All-Share:</strong> <span class="jobs-error">couldn't be updated: ${escapeHtml(job.indexError)}</span></p>`);
  const last = job.last;
  if (!last) return [...parts, job.running ? '' : '<p>No update yet: runs after the next filing refresh.</p>'];
  const days = last.days.length > 3 ? `${last.days.length} days filled` : last.days.length ? `days ${last.days.map(shortDate).join(', ')}` : '';
  const did = last.upToDate ? 'already up to date' : [`${last.saved.toLocaleString()} closes saved`, days, last.backfilled && `${last.backfilled} backfilled`, last.splits && `${last.splits} splits`].filter(Boolean).join(' · ');
  parts.push(`<p><strong>Last update:</strong> ${escapeHtml(jobTime(last.started))} (${escapeHtml(last.trigger)}) · ${did} · ${last.calls} API call${last.calls === 1 ? '' : 's'}</p>`);
  if (last.notListed.length) parts.push(`<p>Not on EODHD's London list: ${escapeHtml(last.notListed.join(', '))}</p>`);
  if (last.unusual.length) parts.push(`<p>Matched a non-share listing (check the ticker): ${escapeHtml(last.unusual.join(', '))}</p>`);
  if (last.errors.length) parts.push(`<ul class="jobs-failed">${last.errors.map((e) => `<li><span class="jobs-error">${escapeHtml(e)}</span></li>`).join('')}</ul>`);
  return parts;
}

function renderJobs(data) {
  const el = document.getElementById('jobs');
  const parts = refreshParts(data.refresh, data.prices);
  if (!data.enabled) { el.innerHTML = `${parts.join('')}<p>Statement builds need the database (DATABASE_URL).</p>`; return; }
  const { running, last, next, failed, paused, builder } = data.esef;
  const now = paused ? (running && running.busy ? 'Pausing after this filing…' : 'Paused') : running ? 'Running' : 'Idle';
  // Retry and rebuild start a run, so they wait while one is going (ADR-030).
  const busy = running ? ' disabled title="A build is running"' : '';
  parts.push(`<p class="jobs-controls"><button type="button" id="jobs-pause" data-action="${paused ? 'resume' : 'pause'}">${paused ? 'Resume' : 'Pause'}</button>${
    failed.length ? ` <button type="button" id="jobs-retry" data-action="retry-failed"${busy}>Retry failed (${failed.length})</button>` : ''}</p>`);
  if (builder) {
    parts.push(`<p><strong>Builder:</strong> v${builder.version}${builder.outdated
      ? ` · ${builder.outdated} statement${builder.outdated === 1 ? '' : 's'} built by an older version (from v${builder.oldest}) <button type="button" id="jobs-rebuild" data-action="rebuild-outdated"${busy}>Rebuild with v${builder.version}</button>`
      : failed.length ? ` · up to date apart from ${failed.length} failed (below)` : ' · all ESEF statements are up to date'}</p>`);
  }
  if (running) {
    const pct = running.companies ? Math.round((running.done / running.companies) * 100) : 0;
    const cur = running.current;
    parts.push(`<p><strong>Now:</strong> ${now} · ${escapeHtml(running.trigger)} · started ${escapeHtml(jobTime(running.started))}</p>
      <progress class="jobs-progress" max="${running.companies}" value="${running.done}" aria-label="Companies done">${pct}%</progress>
      <p>${running.done} of ${running.companies} companies${cur ? ` · building ${escapeHtml(cur.name)}${cur.period_end ? ` (annual to ${escapeHtml(shortDate(cur.period_end))})` : ''}` : ''}</p>
      <p>${running.built} filings built · ${running.failed} failed</p>`);
  } else {
    parts.push(`<p><strong>Now:</strong> ${now}${paused ? ' · the next run waits until you resume' : ''}</p>`);
  }
  if (next) parts.push(`<p><strong>Next run:</strong> ${escapeHtml(jobTime(next))}</p>`);
  if (last) parts.push(`<p><strong>Last run:</strong> ${escapeHtml(jobTime(last.started))} (${escapeHtml(last.trigger)}) · ${companiesCount(last.companies)} · ${last.built} built · ${last.failed} failed · ${minutes(last.started, last.finished)}</p>`);
  if (failed.length) {
    parts.push(`<h3 class="jobs-failed-heading">Failed</h3><ul class="jobs-failed">${failed.map((f) =>
      `<li>${escapeHtml(f.name)}${f.period_end ? ` · annual to ${escapeHtml(shortDate(f.period_end))}` : ''}${safeHref(f.url) ? ` · <a href="${escapeHtml(safeHref(f.url))}" target="_blank" rel="noopener">filing</a>` : ''}<span class="jobs-error">${escapeHtml(f.error)}</span></li>`).join('')}</ul>`);
  }
  el.innerHTML = parts.join('');
}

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
  return checked && checked.value === 'company' ? 'company' : 'trust';
}

document.getElementById('add-company-open').addEventListener('click', () => {
  document.getElementById('lei-error').hidden = true;
  document.getElementById('bulk-add-status').hidden = true;
  document.getElementById('bulk-add-input').value = '';
  document.querySelector(`input[name="add-kind"][value="${state.kind}"]`).checked = true;
  document.getElementById('lookup-input').value = '';
  updateLookupPlaceholder();
  document.getElementById('lookup-results').innerHTML = '';
  document.getElementById('lookup-status').hidden = true;
  document.getElementById('add-company-overlay').hidden = false;
  document.getElementById('lookup-input').focus();
});

function updateLookupPlaceholder() {
  document.getElementById('lookup-input').placeholder = addKind() === 'company' ? 'e.g. Tesco' : 'e.g. Merchants Trust';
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
    statusEl.textContent = `Added ${btn.dataset.name} to ${KINDS[kind].many}.`;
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
  renderEditCompanyList();
  document.getElementById('watchlist-io-status').hidden = true;
  document.getElementById('edit-company-overlay').hidden = false;
});

document.getElementById('edit-company-close').addEventListener('click', () => {
  document.getElementById('edit-company-overlay').hidden = true;
});

document.getElementById('edit-company-filter').addEventListener('input', renderEditCompanyList);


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
    if (!r) { splash.hidden = true; return; }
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
  if (!state || !state.running) return;
  waitingForRefresh = true;
  try { await waitForRefresh(); reloadCurrent(); } finally { waitingForRefresh = false; }
}, 30000);

(async () => {
  initTheme(); // first, so the splash is in the user's theme
  waitingForRefresh = true;
  await waitForRefresh();
  waitingForRefresh = false;
  initSidebarResize();
  initMenu();
  initKeyboard();
  // adoptUrlParams() merges LEIs from an old shared link into the watchlist,
  // so the watchlist must be loaded first.
  await Promise.all([initWatchlist(), initSeenBackend()]);
  await adoptUrlParams();
  if (urlViewError) console.warn(urlViewError);
  readStateFromUrl({ initial: true });
  writeStateToUrl(); // drops legacy leis/v/categories params from the address bar
  renderGroupFilterOptions();
  initFeedControls();
  applyKind();
  renderAll();
  if (state.trust) loadHistory(state.trust);
  await loadFeed();
  initPushControl(); // not awaited - a background enhancement
  if (!state.trust) fetchFigures([]).catch(() => {}); // shows the CSV menu item when figures are stored

  // A digest email's "Manage notification preferences" link lands here.
  if (window.location.hash === '#notifications') openNotificationsOverlay();
})();
