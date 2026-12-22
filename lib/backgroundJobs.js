// Background jobs (ADR-026, ADR-031): the FCA filing refresh at startup and twice each weekday, and a nightly build of every operating
// company's unbuilt ESEF annual reports. Timers re-arm themselves; times are UK (Europe/London) wall clock.

// Minutes London is ahead of UTC at this instant (0 in winter, 60 in summer).
function londonOffsetMinutes(date) {
  const name = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', timeZoneName: 'shortOffset' })
    .formatToParts(date).find((p) => p.type === 'timeZoneName').value; // "GMT" or "GMT+1"
  const m = /GMT([+-]\d+)?(?::(\d+))?/.exec(name);
  return m && m[1] ? Number(m[1]) * 60 + Math.sign(Number(m[1])) * Number(m[2] || 0) : 0;
}

// The next instant after `now` that is one of `times` ("HH:MM", UK time), optionally weekdays only.
function nextUkTime(now, times, { weekdaysOnly = false } = {}) {
  for (let day = 0; day < 9; day++) {
    const base = new Date(now.getTime() + day * 86400000);
    const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(base).split('-').map(Number);
    const dow = new Date(Date.UTC(ymd[0], ymd[1] - 1, ymd[2])).getUTCDay();
    if (weekdaysOnly && (dow === 0 || dow === 6)) continue;
    const candidates = times.map((t) => {
      const [h, min] = t.split(':').map(Number);
      const guess = Date.UTC(ymd[0], ymd[1] - 1, ymd[2], h, min);
      return new Date(guess - londonOffsetMinutes(new Date(guess)) * 60000);
    }).filter((d) => d > now).sort((a, b) => a - b);
    if (candidates.length) return candidates[0];
  }
  throw new Error('No next run time found.');
}

// Runs fn at each next UK time, for ever. unref() so the timer alone never keeps the process up.
// Returns { next }: when it runs next.
function scheduleAt(times, opts, fn) {
  const schedule = { next: null };
  const arm = () => {
    const at = nextUkTime(new Date(), times, opts);
    schedule.next = at;
    setTimeout(async () => {
      try { await fn(); } catch (err) { console.error('Background job failed:', err.message || err); }
      arm();
    }, at.getTime() - Date.now()).unref();
  };
  arm();
  return schedule;
}

// The FCA filing refresh (ADR-031): brings every watched company's cached filings up to date, `concurrency`
// companies at a time (4: a busy issuer's first full fetch holds tens of thousands of filings). refreshStatus is what the
// splash screen and the jobs panel show (GET /api/refresh, GET /api/jobs). One run at a time.
const refreshStatus = { running: null, last: null };
const refreshFailed = new Set(); // LEIs whose latest refresh failed (ADR-040)
async function refreshAll({ leis, refreshCompany, trigger = 'scheduled', concurrency = 4 }) {
  if (refreshStatus.running) return null;
  // errors: each reason with how many companies failed for it, so the panel can say why.
  const run = { trigger, started: new Date().toISOString(), companies: leis.length, done: 0, failed: 0, errors: {} };
  refreshStatus.running = run;
  try {
    let next = 0;
    const worker = async () => {
      while (next < leis.length) {
        const lei = leis[next++];
        let r;
        try { r = await refreshCompany(lei); } catch (err) { r = { error: err.message || String(err) }; }
        refreshFailed.delete(lei);
        if (r.error) {
          refreshFailed.add(lei);
          run.failed++;
          const reason = String(r.error).slice(0, 200);
          run.errors[reason] = (run.errors[reason] || 0) + 1;
        }
        run.done++;
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, leis.length) }, worker));
  } finally {
    refreshStatus.running = null;
    refreshStatus.last = { ...run, finished: new Date().toISOString() };
  }
  return { companies: run.companies, failed: run.failed };
}

// Builds and saves each unbuilt ESEF annual report, one filing at a time (each up to ~170 MB).
// `log` (lib/buildLogStore.js, ADR-029) records what can't be completed: filings that failed (never retried by this
// job; Claude can retry with build_statements), filings only Claude can read, and companies whose plan failed.
// Without a log, failures are skipped until restart (failedFilings).
// esefStatus is what the page's "Statement builds" panel shows (GET /api/jobs).
const failedFilings = new Set();
const esefStatus = { running: null, last: null, paused: false };
// Pause (ADR-028): the filing being built finishes, then the run waits here until resumed. A run that starts while
// paused waits before its first company. Saved in Postgres by the route (build_state), restored at startup.
let resumeWaiters = [];
function pauseEsef() { esefStatus.paused = true; }
function resumeEsef() {
  esefStatus.paused = false;
  resumeWaiters.forEach((resume) => resume());
  resumeWaiters = [];
}
const whilePaused = () => (esefStatus.paused ? new Promise((resume) => resumeWaiters.push(resume)) : null);

// A log write that fails is reported, never allowed to stop the run.
async function logSafely(what, fn) {
  try { await fn(); } catch (err) { console.error(`Build log: couldn't record ${what}:`, err.message || err); }
}

// targets: build exactly these filings ([{ lei, url, kind, period_end, filed }]) instead of each company's plan, even
// if they failed or are saved already (Retry failed and Rebuild, ADR-030).
// before: run once the run is claimed and before anything is read (Retry clears the failures it will retry).
// version: the builder version, recorded with failures; an older version's failures are tried again.
// The run is claimed before this function's first await, so a caller that checked esefStatus.running in the same
// tick can't be beaten to it.
async function buildAllEsef({ leis = [], plan, build, log = null, names = {}, trigger = 'nightly', targets = null, before = null, version = null }) {
  if (esefStatus.running) return null; // a run is already going (e.g. startup still busy at 02:30)
  const forced = targets ? new Map() : null;
  if (targets) for (const f of targets) (forced.get(f.lei) || forced.set(f.lei, []).get(f.lei)).push(f);
  if (forced) leis = [...forced.keys()];
  const run = { trigger, started: new Date().toISOString(), companies: leis.length, done: 0, built: 0, failed: 0, current: null, busy: false };
  esefStatus.running = run;
  try {
    if (before) await before();
    const skip = new Set(failedFilings);
    if (log) await logSafely('(reading failures)', async () => { for (const u of await log.failedUrls(version)) skip.add(u); });
    for (const lei of leis) {
      await whilePaused();
      run.current = { lei, name: names[lei] || lei, period_end: null };
      let filings = forced ? forced.get(lei) : [];
      if (!forced) {
        try {
          filings = (await plan(lei)).filings;
          if (log) await logSafely(`the plan for ${lei}`, () => log.recordPlan(lei, filings));
        } catch (err) {
          console.error(`ESEF build: no plan for ${lei}:`, err.message || err);
          if (log) await logSafely(`the plan failure for ${lei}`, () => log.recordPlanFailure(lei, err.message || String(err)));
        }
      }
      for (const f of filings) {
        // Targets are tried even if they failed before; saved statements stay if a rebuild fails.
        if (!forced && (f.status !== 'server_can_build' || skip.has(f.url))) continue;
        await whilePaused();
        run.current.period_end = f.period_end;
        run.busy = true;
        try {
          await build(lei, f.url);
          run.built++;
        } catch (err) {
          failedFilings.add(f.url);
          skip.add(f.url);
          run.failed++;
          console.error(`ESEF build failed for ${f.url}:`, err.message || err);
          if (log) await logSafely(`the failure of ${f.url}`, () => log.recordFailure(lei, f, err.message || String(err), version));
        } finally {
          run.busy = false;
        }
      }
      run.done++;
    }
  } finally {
    esefStatus.running = null;
    esefStatus.last = { trigger, started: run.started, finished: new Date().toISOString(), companies: run.companies, built: run.built, failed: run.failed };
  }
  return { companies: run.companies, built: run.built, failed: run.failed };
}

const OLD_SIZE_LIMIT = 'The ESEF package is too large to read.'; // over 60 MB, before those were read in parts (ADR-048)
// The automatic rebuild list: failures from an older builder or that limit (`failed`, build_log rows) and statements an older builder
// made (`outdated`), for watched companies (`names`). `failedNow` (URLs that already failed with `version`) are left
// out until Retry failed or a new builder: a failed rebuild keeps the old row, so it would otherwise run every startup and night.
function rebuildTargets({ names, failed = [], outdated = [], failedNow = new Set(), version }) {
  return [
    ...failed.filter((r) => names[r.lei] && ((r.builder_version || 0) < version || r.error === OLD_SIZE_LIMIT))
      .map((r) => ({ lei: r.lei, url: r.filing_url, kind: r.kind, period_end: r.period_end, filed: r.filed })),
    ...outdated.filter((r) => names[r.lei] && !failedNow.has(r.filing_url))
      .map((r) => ({ lei: r.lei, url: r.filing_url, kind: 'annual', period_end: r.period_end, filed: null })),
  ];
}

// Which companies a build run plans. Every one when the last full plan is missing or a week old (the safety net);
// otherwise those with an annual or half-year report filed since 2 days before the last plan of any kind (a filing
// reaches the cache at the next FCA refresh, after that night's plan), those never planned, and `readable`: those with a
// filing logged for Claude that the server can now build (e.g. .xbri packages, read since 2026-12-21) or whose last
// plan failed (the FCA was unreachable), so one bad night doesn't wait a week.
// results: Map(lei -> filed_at) of each company's latest results; unplanned, readable: Sets of leis.
const FULL_PLAN_MS = 7 * 86400000;
const PLAN_MARGIN_MS = 2 * 86400000;
function planLeis({ leis, plannedAt, checkedAt, results = new Map(), unplanned = new Set(), readable = new Set(), now = Date.now() }) {
  if (!plannedAt || now - plannedAt > FULL_PLAN_MS) return { full: true, leis };
  const since = (checkedAt || plannedAt) - PLAN_MARGIN_MS;
  return { full: false, leis: leis.filter((l) => unplanned.has(l) || readable.has(l) || (results.has(l) && new Date(results.get(l)).getTime() >= since)) };
}

module.exports = { londonOffsetMinutes, nextUkTime, scheduleAt, refreshAll, refreshStatus, refreshFailed, buildAllEsef, failedFilings, esefStatus, pauseEsef, whilePaused, resumeEsef, rebuildTargets, planLeis };
