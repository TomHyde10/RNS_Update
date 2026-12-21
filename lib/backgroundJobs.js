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
// requests still get most of the 8 NSM slots.
async function warmCache({ leis, fetchReports, days = 30 }) {
  let failed = 0;
  for (let i = 0; i < leis.length; i += 2) {
    const { status, body } = await fetchReports({ leis: leis.slice(i, i + 2), days, allTypes: true });
    if (status !== 200) failed += 2;
    else failed += (body.failedLeis || []).length;
  }
  return { companies: leis.length, failed };
}

// Builds and saves each unbuilt ESEF annual report, one filing at a time (each can take ~350 MB).
// A filing that fails is skipped until the next restart (shortcut: in-memory skip list, persist if failures pile up).
// esefStatus is what the page's "Statement builds" panel shows (GET /api/jobs).
const failedFilings = new Set();
const esefStatus = { running: null, last: null, failed: [], paused: false };
// Pause (ADR-028): the filing being built finishes, then the run waits here until resumed. A run that starts while
// paused waits before its first company. Not kept across restarts.
let resumeWaiters = [];
function pauseEsef() { esefStatus.paused = true; }
function resumeEsef() {
  esefStatus.paused = false;
  resumeWaiters.forEach((resume) => resume());
  resumeWaiters = [];
}
const whilePaused = () => (esefStatus.paused ? new Promise((resume) => resumeWaiters.push(resume)) : null);
async function buildAllEsef({ leis, plan, build, names = {}, trigger = 'nightly' }) {
  if (esefStatus.running) return null; // a run is already going (e.g. startup still busy at 02:30)
  const run = { trigger, started: new Date().toISOString(), companies: leis.length, done: 0, built: 0, failed: 0, current: null, busy: false };
  esefStatus.running = run;
  try {
    for (const lei of leis) {
      await whilePaused();
      run.current = { lei, name: names[lei] || lei, period_end: null };
      let filings = [];
      try {
        filings = (await plan(lei)).filings;
      } catch (err) {
        console.error(`ESEF build: no plan for ${lei}:`, err.message || err);
      }
      for (const f of filings) {
        if (f.status !== 'server_can_build' || failedFilings.has(f.url)) continue;
        await whilePaused();
        run.current.period_end = f.period_end;
        run.busy = true;
        try {
          await build(lei, f.url);
          run.built++;
        } catch (err) {
          failedFilings.add(f.url);
          esefStatus.failed.push({ lei, name: names[lei] || lei, url: f.url, period_end: f.period_end, error: err.message || String(err) });
          run.failed++;
          console.error(`ESEF build failed for ${f.url}:`, err.message || err);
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

module.exports = { londonOffsetMinutes, nextUkTime, scheduleAt, warmCache, buildAllEsef, failedFilings, esefStatus, pauseEsef, resumeEsef };
