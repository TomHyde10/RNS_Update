// Background jobs (ADR-026): NSM cache warm-up twice each weekday, and a nightly build of every operating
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

// Refreshes every watched company's cached NSM results, two companies at a time so the page's own
// requests still get most of the 8 NSM slots. warmStatus is what the jobs panel shows (GET /api/jobs).
const warmStatus = { running: null, last: null };
async function warmCache({ leis, fetchReports, days = 30, trigger = 'scheduled' }) {
  const run = { trigger, started: new Date().toISOString(), companies: leis.length, done: 0, failed: 0 };
  warmStatus.running = run;
  try {
    for (let i = 0; i < leis.length; i += 2) {
      const { status, body } = await fetchReports({ leis: leis.slice(i, i + 2), days, allTypes: true });
      if (status !== 200) run.failed += 2;
      else run.failed += (body.failedLeis || []).length;
      run.done = Math.min(leis.length, i + 2);
    }
  } finally {
    warmStatus.running = null;
    warmStatus.last = { ...run, finished: new Date().toISOString() };
  }
  return { companies: leis.length, failed: run.failed };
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
// version: the builder version, recorded with failures.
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
    if (log) await logSafely('(reading failures)', async () => { for (const u of await log.failedUrls()) skip.add(u); });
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

module.exports = { londonOffsetMinutes, nextUkTime, scheduleAt, warmCache, warmStatus, buildAllEsef, failedFilings, esefStatus, pauseEsef, resumeEsef };
