// Background jobs (ADR-026, ADR-031): the FCA filing refresh at startup and twice each weekday, and a nightly check
// for annual and half-year reports nobody has read yet. Timers re-arm themselves; times are UK (Europe/London) wall clock.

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

// Lists each company's reports that have no saved statements, for Claude to read (get_build_log, ADR-060). planStatus is what
// the page's "Annual reports" panel shows (GET /api/jobs).
const planStatus = { running: null, last: null, paused: false };
// Pause (ADR-028) holds this and the rest of the night's reading (share counts, half-years, directors' dealings) until
// resumed. Saved in Postgres by the route (build_state), restored at startup.
let resumeWaiters = [];
function pauseReading() { planStatus.paused = true; }
function resumeReading() {
  planStatus.paused = false;
  resumeWaiters.forEach((resume) => resume());
  resumeWaiters = [];
}
const whilePaused = () => (planStatus.paused ? new Promise((resume) => resumeWaiters.push(resume)) : null);

async function planReports({ leis, plan, log, names = {}, trigger = 'nightly' }) {
  if (planStatus.running) return null; // a run is already going (e.g. startup still busy at 02:30)
  const run = { trigger, started: new Date().toISOString(), companies: leis.length, done: 0, failed: 0, current: null };
  planStatus.running = run;
  try {
    for (const lei of leis) {
      await whilePaused();
      run.current = { lei, name: names[lei] || lei };
      try {
        await log.recordPlan(lei, (await plan(lei)).filings);
      } catch (err) {
        run.failed++;
        console.error(`Reports to read: no plan for ${lei}:`, err.message || err);
        await log.recordPlanFailure(lei, err.message || String(err)).catch((e) => console.error(`Couldn't log it for ${lei}:`, e.message || e));
      }
      run.done++;
    }
  } finally {
    planStatus.running = null;
    planStatus.last = { trigger, started: run.started, finished: new Date().toISOString(), companies: run.companies, failed: run.failed };
  }
  return { companies: run.companies, failed: run.failed };
}

// Which companies a run plans. Every one when the last full plan is missing or a week old (the safety net);
// otherwise those with an annual or half-year report filed since 2 days before the last plan of any kind (a filing
// reaches the cache at the next FCA refresh, after that night's plan), those never planned, and `failed`: those whose
// last plan failed (the FCA was unreachable), so one bad night doesn't wait a week.
// results: Map(lei -> filed_at) of each company's latest results; unplanned, failed: Sets of leis.
const FULL_PLAN_MS = 7 * 86400000;
const PLAN_MARGIN_MS = 2 * 86400000;
function planLeis({ leis, plannedAt, checkedAt, results = new Map(), unplanned = new Set(), failed = new Set(), now = Date.now() }) {
  if (!plannedAt || now - plannedAt > FULL_PLAN_MS) return { full: true, leis };
  const since = (checkedAt || plannedAt) - PLAN_MARGIN_MS;
  return { full: false, leis: leis.filter((l) => unplanned.has(l) || failed.has(l) || (results.has(l) && new Date(results.get(l)).getTime() >= since)) };
}

module.exports = { londonOffsetMinutes, nextUkTime, scheduleAt, refreshAll, refreshStatus, refreshFailed, planReports, planStatus, pauseReading, whilePaused, resumeReading, planLeis };
