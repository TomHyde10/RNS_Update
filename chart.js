// The price and index chart (ADR-038): 1, 3 or 5 years, zoom, drag, filing dots and comparison lines. No library.
// createChart(el, cfg) draws into `el`. cfg: { key, title, name, dates, values, format, comps: [{ id, name, values }],
// about }. Returns { setEvents(events), highlight(day), pick(i) }; events: [{ day, items: [{ label, title, url, key }] }].
// cfg.onPick(i): a monthly history (ADR-046) instead of prices: every comparison is drawn, all as they are rather than as
// moves, and a click picks a month. cfg.range fixes the scale.
// The dates shown are kept per key and the ticked comparisons across pages, for as long as the page is open.
const chartViews = new Map();
const chartCompare = new Set(['benchmark']); // the portfolio's comparison (ADR-053) starts ticked
const CHART_MIN_DAYS = 14; // the closest view, in trading days

function createChart(el, cfg) {
  const { dates, values, comps, format } = cfg;
  const N = dates.length - 1;
  const monthly = Boolean(cfg.onPick);
  const MIN = Math.min(monthly ? 6 : CHART_MIN_DAYS, N);
  const esc = escapeHtml;
  let events = [];
  let picked = N;
  let plot = 1; // the share of the width that is plot; the rest is the value labels
  const dateText = (d, opts) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', ...opts });
  const longDate = (d) => dateText(d, { day: 'numeric', month: 'short', year: 'numeric' });
  // The last position on or before the same day `y` years before the latest close.
  const yearsBack = (y) => {
    const target = `${Number(dates[N].slice(0, 4)) - y}${dates[N].slice(4)}`;
    let i = 0;
    while (i < N && dates[i + 1] <= target) i++;
    return i;
  };
  const percent = (v, dp) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(dp)}%`;
  const move = (v) => (v == null ? '–' : `<span class="${v < 0 ? 'down' : 'up'}">${percent(v, 0)}</span>`);

  if (!chartViews.has(cfg.key)) chartViews.set(cfg.key, { from: monthly ? 0 : yearsBack(1), to: N, last: dates[N] });
  const view = chartViews.get(cfg.key);
  // The page reloaded its data (a refresh) and there is a newer close: keep the width, end on it.
  if (view.last !== dates[N] || view.to > N) Object.assign(view, { from: Math.max(0, N - (view.to - view.from)), to: N, last: dates[N] });

  el.innerHTML = `<div class="cbar"><h2 class="sec">${esc(cfg.title)}</h2>
    <div class="seg" role="group" aria-label="Period">${[1, 3, 5].map((y) => `<button type="button" data-years="${y}">${y}Y</button>`).join('')}</div>
    ${comps.length && !monthly ? `<details class="pop cmp"><summary>Compare</summary><div class="pop-menu">${comps.map((c) => `<label><input type="checkbox" data-compare="${c.id}"${chartCompare.has(c.id) ? ' checked' : ''} /> ${esc(c.name)}</label>`).join('')}</div></details>` : ''}
    <div class="seg" role="group" aria-label="Zoom"><button type="button" data-zoom="0.6" aria-label="Zoom in">+</button><button type="button" data-zoom="1.67" aria-label="Zoom out">−</button></div></div>
    <div class="leg"></div>
    <div class="chart" tabindex="0" role="group" title="${monthly ? 'Click a month to see its figures below. ' : ''}Drag to move. Pinch, or Ctrl and scroll, to zoom." aria-label="${esc(cfg.title)}. Arrow keys move, plus and minus zoom."><svg></svg><div class="tip" role="status" hidden></div></div>
    <p class="note rng"></p>
    <details class="about"><summary>About this chart</summary><p class="note">${esc(cfg.about)}</p></details>`;
  const $ = (sel) => el.querySelector(sel);
  const box = $('.chart');
  const tip = $('.tip');

  function pan(by) {
    const width = view.to - view.from;
    view.from = Math.min(N - width, Math.max(0, view.from + by));
    view.to = view.from + width;
    draw();
  }
  // `at`: the point that stays put, 0 (left edge) to 1 (right edge).
  function zoom(factor, at) {
    const width = Math.min(N, Math.max(MIN, (view.to - view.from) * factor));
    const centre = view.from + (view.to - view.from) * at;
    view.from = Math.min(N - width, Math.max(0, centre - width * at));
    view.to = view.from + width;
    draw();
  }

  function draw() {
    if (!el.isConnected || N < 1) return;
    const phone = window.innerWidth <= 760;
    const W = Math.max(260, box.clientWidth);
    const H = phone ? 250 : 380;
    const top = 14;
    const bottom = 26;
    const right = 58;
    plot = (W - right) / W;
    const { from, to } = view;
    const first = Math.ceil(from - 1e-6);
    const last = Math.floor(to + 1e-6);
    hideTip();
    const shown = comps.map((c, i) => ({ ...c, cls: i ? 'c2' : 'c1', dash: i ? '2 5' : '8 5' })).filter((c) => monthly || chartCompare.has(c.id));
    const relative = shown.length > 0 && !monthly;
    const valueAt = (v, i) => (v[i] == null ? null : relative ? (v[first] == null ? null : (v[i] / v[first] - 1) * 100) : v[i]);
    const change = (v) => (v[first] == null || v[last] == null ? null : (v[last] / v[first] - 1) * 100);
    const lines = [{ values, cls: 'line', dash: '' }, ...shown];
    let lo = Infinity;
    let hi = -Infinity;
    for (const l of lines) for (let i = first; i <= last; i++) { const y = valueAt(l.values, i); if (y != null) { lo = Math.min(lo, y); hi = Math.max(hi, y); } }
    if (cfg.range) [lo, hi] = cfg.range;
    if (lo > hi) [lo, hi] = [0, 1]; // nothing in view
    const pad = (hi - lo) * 0.04 || Math.abs(hi) * 0.02 || 1;
    lo -= pad;
    hi += pad;
    const X = (i) => ((i - from) / (to - from)) * (W - right);
    const Y = (v) => top + ((hi - v) / (hi - lo)) * (H - top - bottom);

    const raw = (hi - lo) / 4;
    const power = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw * 0.999) || raw;
    let grid = '';
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
      const y = Y(v).toFixed(1);
      const t = Number(v.toFixed(4));
      grid += `<line x1="0" x2="${W - right}" y1="${y}" y2="${y}" stroke="var(--rule)"/><text x="${W - right + 8}" y="${Number(y) + 4}">${esc(relative ? percent(t, Math.abs(step) < 1 ? 1 : 0) : format(t))}</text>`;
    }

    // Date labels: month starts, thinned to fit; single days when zoomed right in.
    const fits = phone ? 4 : 7;
    let ticks = [];
    for (let i = Math.max(1, first); i <= last; i++) if (dates[i].slice(0, 7) !== dates[i - 1].slice(0, 7)) ticks.push(i);
    if (ticks.length < 3) {
      ticks = [];
      for (let i = first; i <= last; i += Math.max(1, Math.ceil((last - first) / fits))) ticks.push([i, dateText(dates[i], { day: 'numeric', month: 'short' })]);
    } else {
      const every = [1, 2, 3, 6, 12].find((n) => ticks.length / n <= fits) || 12;
      ticks = ticks.filter((i) => (Number(dates[i].slice(5, 7)) - 1) % every === 0)
        .map((i) => [i, every === 12 ? dates[i].slice(0, 4) : dateText(dates[i], { month: 'short' }) + (monthly || to - from > 300 || dates[i].slice(5, 7) === '01' ? ` ${dates[i].slice(2, 4)}` : '')]);
    }
    const labels = ticks.map(([i, t]) => [X(i), t]).filter(([x]) => x >= 0 && x <= W - right - 24).map(([x, t]) => `<text x="${x.toFixed(1)}" y="${H - 4}">${esc(t)}</text>`).join('');

    const path = (v) => {
      let d = '';
      let pen = false;
      for (let i = Math.max(0, first - 1); i <= Math.min(N, last + 1); i++) {
        const y = valueAt(v, i);
        if (y == null) { pen = false; continue; }
        d += `${pen ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(y).toFixed(1)}`;
        pen = true;
      }
      return d;
    };
    const far = to - from > 500;
    const dots = events.map((ev, n) => {
      if (ev.day < dates[0]) return '';
      let k = dates.findIndex((d) => d >= ev.day);
      if (k < 0) k = N; // filed since the latest close
      if (k < first || k > last || values[k] == null) return '';
      const cx = X(k);
      const cy = Y(valueAt(values, k));
      const href = safeHref(ev.items[0].url);
      return `<a class="ev" data-n="${n}" data-k="${k}" data-x="${((cx / W) * 100).toFixed(2)}" data-y="${((cy / H) * 100).toFixed(2)}"${href ? ` href="${esc(href)}" target="_blank" rel="noopener"` : ''} data-key="${esc(ev.items[0].key)}" aria-label="${esc(`${ev.items.map((x) => x.label).join(' and ')}, ${longDate(ev.day)}`)}"><circle class="hit" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${far ? 8 : 13}"/><circle class="dot" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${far ? 4 : 5}"/></a>`;
    }).join('');

    const mark = monthly && picked >= first && picked <= last ? `<line class="picked" x1="${X(picked).toFixed(1)}" x2="${X(picked).toFixed(1)}" y1="${top}" y2="${H - bottom}"/>` : '';
    const svg = $('svg');
    const focused = svg.contains(document.activeElement) ? document.activeElement.dataset.n : null;
    const clip = `clip-${cfg.key}`;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.innerHTML = `<clipPath id="${esc(clip)}"><rect x="0" y="0" width="${W - right}" height="${H - bottom + 4}"/></clipPath>${grid}${labels}<g clip-path="url(#${esc(clip)})" fill="none" stroke-width="2" stroke-linejoin="round">${
      lines.slice().reverse().map((l) => `<path class="series" d="${path(l.values)}" stroke="var(--${l.cls})"${l.dash ? ` stroke-dasharray="${l.dash}" stroke-linecap="${l.dash[0] === '2' ? 'round' : 'butt'}"` : ''}/>`).join('')}</g>${mark}${dots}`;
    if (focused !== null) svg.querySelector(`[data-n="${focused}"]`)?.focus({ preventScroll: true });

    $('.leg').innerHTML = monthly
      ? [{ name: cfg.name, values, n: 0, cls: 'line' }, ...shown.map((s) => ({ ...s, n: 1 }))].map((l) => `<span><i class="d${l.n}" style="--c:var(--${l.cls})"></i>${esc(l.name)} ${l.values[picked] == null ? '–' : esc(format(l.values[picked]))}</span>`).join('')
      : relative
      ? [{ name: cfg.name, values, cls: 'line', n: 0 }, ...shown.map((s) => ({ ...s, n: s.cls === 'c1' ? 1 : 2 }))].map((l) => `<span><i class="d${l.n}" style="--c:var(--${l.cls})"></i>${esc(l.name)} ${move(change(l.values))}</span>`).join('')
      : `<span>${move(change(values))} over the dates shown</span>`;
    $('.rng').textContent = `${longDate(dates[first])} to ${longDate(dates[last])}`;
    const starts = [1, 3, 5].map(yearsBack);
    el.querySelectorAll('[data-years]').forEach((b, i) => {
      b.disabled = i > 0 && starts[i] === starts[i - 1]; // the prices don't go back further
      b.setAttribute('aria-pressed', String(!b.disabled && Math.abs(from - starts[i]) < 0.6 && to > N - 0.6));
    });
    const [zoomIn, zoomOut] = el.querySelectorAll('[data-zoom]');
    zoomIn.disabled = to - from <= MIN + 0.1;
    zoomOut.disabled = to - from >= N - 0.1;
  }

  function hideTip() {
    tip.hidden = true;
    el.querySelectorAll('.ev.on').forEach((o) => o.classList.remove('on'));
  }
  // `links`: on a touch screen the tip carries the links, as a tap can't both show it and open the filing.
  function showTip(dot, links) {
    hideTip();
    if (!dot) return;
    const ev = events[dot.dataset.n];
    const k = Number(dot.dataset.k);
    const day = k ? (values[k] / values[k - 1] - 1) * 100 : 0;
    const same = (x) => x.title.toLowerCase() === x.label.toLowerCase();
    tip.innerHTML = ev.items.map((x) => `<strong>${esc(x.label)}</strong>${same(x) ? '' : `<span>${esc(x.title)}</span>`}`).join('')
      + `<span>${esc(longDate(ev.day))}${ev.day <= dates[k] && !monthly ? `, closed ${esc(format(values[k]))} (${percent(day, 1)})` : ''}</span>`
      + (links ? ev.items.filter((x) => safeHref(x.url)).map((x) => `<a class="more" href="${esc(safeHref(x.url))}" data-key="${esc(x.key)}" target="_blank" rel="noopener">Open ${esc(x.label.toLowerCase())}</a>`).join('') : '');
    const x = Number(dot.dataset.x);
    const y = Number(dot.dataset.y);
    tip.style.left = `${x}%`;
    tip.style.top = `${y}%`;
    tip.className = `tip${x > 62 ? ' left' : x < 30 ? ' right' : ''}${y < 40 ? ' below' : ''}`;
    tip.hidden = false;
    dot.classList.add('on');
  }

  const pointers = new Map();
  let lastPoint = null;
  let moved = false;
  let touch = false;
  const fraction = (x) => { const r = box.getBoundingClientRect(); return Math.min(1, Math.max(0, (x - r.left) / (r.width * plot))); };
  const spread = () => { const [a, b] = [...pointers.values()]; return { mid: (a + b) / 2, gap: Math.max(12, Math.abs(a - b)) }; };
  box.addEventListener('pointerdown', (e) => {
    touch = e.pointerType === 'touch';
    if (e.button || e.target.closest('.tip')) return;
    pointers.set(e.pointerId, e.clientX);
    moved = pointers.size > 1;
    lastPoint = pointers.size === 2 ? spread() : { x: e.clientX };
  });
  box.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, e.clientX);
    const px = box.getBoundingClientRect().width * plot;
    if (pointers.size === 2) {
      const now = spread();
      zoom(lastPoint.gap / now.gap, fraction(lastPoint.mid));
      pan((-(now.mid - lastPoint.mid) / px) * (view.to - view.from));
      lastPoint = now;
      return;
    }
    if (!moved && Math.abs(e.clientX - lastPoint.x) < 5) return;
    if (!moved) { moved = true; box.setPointerCapture(e.pointerId); box.classList.add('drag'); }
    pan((-(e.clientX - lastPoint.x) / px) * (view.to - view.from));
    lastPoint = { x: e.clientX };
  });
  const release = (e) => {
    pointers.delete(e.pointerId);
    box.classList.remove('drag');
    if (pointers.size === 1) lastPoint = { x: [...pointers.values()][0] };
  };
  box.addEventListener('pointerup', release);
  box.addEventListener('pointercancel', release);
  // A press released outside the box, before the drag took hold of the pointer.
  box.addEventListener('pointerleave', (e) => { if (!box.hasPointerCapture(e.pointerId)) release(e); if (e.pointerType !== 'touch') hideTip(); });
  box.addEventListener('dragstart', (e) => e.preventDefault());
  box.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      zoom(Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * 0.012), fraction(e.clientX));
    } else if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      e.preventDefault();
      pan((e.deltaX / box.clientWidth) * (view.to - view.from));
    }
  }, { passive: false });
  box.addEventListener('keydown', (e) => {
    if (e.target !== box || e.ctrlKey || e.metaKey || e.altKey) return;
    const eighth = (view.to - view.from) / 8;
    const act = { ArrowLeft: () => pan(-eighth), ArrowRight: () => pan(eighth), '+': () => zoom(0.7, 1), '=': () => zoom(0.7, 1), '-': () => zoom(1.43, 1) }[e.key];
    if (act) { e.preventDefault(); act(); }
  });
  box.addEventListener('click', (e) => {
    const dot = e.target.closest('.ev');
    if (moved) { e.preventDefault(); moved = false; } else if (dot && touch) { e.preventDefault(); showTip(dot, true); } else if (!dot && !e.target.closest('.tip')) {
      hideTip();
      if (monthly) cfg.onPick(Math.min(N, Math.max(0, Math.round(view.from + fraction(e.clientX) * (view.to - view.from)))));
    }
  });
  box.addEventListener('pointerover', (e) => { if (e.pointerType !== 'touch' && !pointers.size) showTip(e.target.closest('.ev')); });
  box.addEventListener('focusin', (e) => { const dot = e.target.closest('.ev'); if (dot && !touch) showTip(dot); });
  box.addEventListener('focusout', () => { if (!touch) hideTip(); });
  el.querySelectorAll('[data-years]').forEach((b) => b.addEventListener('click', () => { Object.assign(view, { from: yearsBack(Number(b.dataset.years)), to: N }); draw(); }));
  el.querySelectorAll('[data-zoom]').forEach((b) => b.addEventListener('click', () => zoom(Number(b.dataset.zoom), view.to >= N - 0.5 ? 1 : 0.5)));
  el.querySelectorAll('[data-compare]').forEach((i) => i.addEventListener('change', () => { if (i.checked) chartCompare.add(i.dataset.compare); else chartCompare.delete(i.dataset.compare); draw(); }));
  new ResizeObserver(draw).observe(box); // draws the first time too

  return {
    setEvents(list) { events = list; draw(); },
    pick(i) { if (i !== picked) { picked = i; draw(); } },
    highlight(day) { showTip(day && [...el.querySelectorAll('.ev')].find((d) => events[d.dataset.n].day === day)); },
  };
}
