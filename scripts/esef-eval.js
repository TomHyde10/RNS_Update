// Scores the ESEF reader over a folder of real filings, so a change can be judged on filings it was not written for.
// Usage: node scripts/esef-eval.js <corpus.tsv> <zip dir> [--set dev|held] [--group fail|ok|unseen]
//          [--labels ifrs-labels.json] [--save snapdir] [--compare snapdir] [--list] [--jobs 3]
// corpus.tsv rows: ticker, lei, filing url, group, set. Zips are named as the url's last path part.
// Each filing scores, per statement read, against the filing itself (no hand labels):
//   coverage  share of the statement's tagged concepts (current period, no breakdown) that are on a line
//   labels    share of labelled lines whose label shares words with the concept's filed or IFRS label
//   order     share of consecutive lines in the order the presentation linkbase gives
//   blank     lines with numbers but no label;  warn  sums that do not add up, missing items
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const path = require('path');

if (isMainThread) main(); else worker();

function main() {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
  const [corpus, dir] = args;
  if (!corpus || !dir) { console.error('usage: node scripts/esef-eval.js <corpus.tsv> <zip dir> [options]'); process.exit(2); }
  const rows = fs.readFileSync(corpus, 'utf8').trim().split('\n').map((l) => l.split('\t'))
    .map(([ticker, lei, url, group, set]) => ({ ticker, lei, url, group, set, file: path.join(dir, url.split('/').pop()) }))
    .filter((r) => (!opt('set') || r.set === opt('set')) && (!opt('group') || r.group === opt('group')) && fs.existsSync(r.file));
  const jobs = Number(opt('jobs') || 3);
  const results = [];
  let next = 0;
  const done = () => report(results, opt, args.includes('--list'));
  let running = 0;
  const start = () => {
    if (next >= rows.length) { if (!running) done(); return; }
    const row = rows[next++];
    running++;
    // One worker per filing: a 100 MB report's memory is freed when it exits.
    const w = new Worker(__filename, { workerData: { file: row.file, labels: opt('labels') }, resourceLimits: { maxOldGenerationSizeMb: 3000 } });
    let got = null;
    w.on('message', (m) => { got = m; });
    w.on('error', (e) => { got = { status: 'error', error: e.message }; });
    w.on('exit', () => { results.push({ ...row, ...(got || { status: 'error', error: 'worker died' }) }); running--; process.stderr.write(`\r${results.length}/${rows.length}`); start(); });
  };
  for (let i = 0; i < jobs; i++) start();
}

function report(results, opt, list) {
  process.stderr.write('\n');
  results.sort((a, b) => a.url.localeCompare(b.url));
  const groups = new Map();
  for (const r of results) { const k = `${r.set}/${r.group}`; (groups.get(k) || groups.set(k, []).get(k)).push(r); }
  const pct = (x) => (x === null || Number.isNaN(x) ? '   -' : `${(100 * x).toFixed(0).padStart(3)}%`);
  const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  console.log('set/group        n  read  stmts  cover labels  order  blank/st warn/st');
  for (const [k, rs] of [...groups].sort()) {
    const sts = rs.flatMap((r) => r.statements || []);
    console.log(`${k.padEnd(14)} ${String(rs.length).padStart(3)}  ${pct(rs.filter((r) => r.status === 'read').length / rs.length)}  ${pct(sts.length / (3 * rs.length))}  ${pct(mean(sts.map((s) => s.coverage).filter((x) => x !== null)))}  ${pct(mean(sts.map((s) => s.labels).filter((x) => x !== null)))}  ${pct(mean(sts.map((s) => s.order).filter((x) => x !== null)))}  ${(mean(sts.map((s) => s.blank)) ?? 0).toFixed(2).padStart(8)} ${(mean(rs.filter((r) => r.status === 'read').map((r) => r.warn)) ?? 0).toFixed(2).padStart(7)}`);
  }
  if (list) {
    for (const r of results) {
      const s = (r.statements || []).map((x) => `${x.key[0]}:${pct(x.coverage).trim()}/${pct(x.labels).trim()}/${pct(x.order).trim()}/${x.blank}`).join(' ');
      console.log(`${(r.ticker || r.lei).padEnd(20)} ${r.group.padEnd(6)} ${r.status.padEnd(5)} ${(r.generator || '').padEnd(26)} ${s} ${r.status === 'read' ? `warn=${r.warn}` : (r.error || '').slice(0, 110)}  ${r.url.split('/').pop()}`);
    }
  }
  const save = opt('save');
  if (save) {
    fs.mkdirSync(save, { recursive: true });
    for (const r of results) fs.writeFileSync(path.join(save, `${r.url.split('/').pop()}.json`), JSON.stringify(r.snapshot ?? r.error ?? null));
  }
  const compare = opt('compare');
  if (compare) {
    const changed = [];
    for (const r of results) {
      const f = path.join(compare, `${r.url.split('/').pop()}.json`);
      if (!fs.existsSync(f)) continue;
      const before = JSON.parse(fs.readFileSync(f, 'utf8'));
      const after = r.snapshot ?? r.error ?? null;
      if (JSON.stringify(before) === JSON.stringify(after)) continue;
      const was = before && typeof before === 'object' ? 'read' : 'fail';
      changed.push(`${was}->${r.status === 'read' ? 'read' : 'fail'}  ${(r.ticker || r.lei).padEnd(20)} ${r.url.split('/').pop()}`);
    }
    console.log(`\n${changed.length} changed against ${compare}`);
    for (const c of changed.sort()) console.log(`  ${c}`);
  }
}

async function worker() {
  const esef = require('../lib/esef');
  const { file, labels: labelFile } = workerData;
  const out = { status: 'fail' };
  try {
    const { report, ...lb } = await esef.readZip(fs.readFileSync(file));
    out.generator = ((/<meta name="generator" content="([^"]{0,40})/i.exec(report) || /Generated by ([^\n<]{0,40})/.exec(report) || /(pdf2htmlEX)/.exec(report) || [])[1] || '').replace(/\s+version.*$/i, '').trim();
    let built;
    try { built = esef.buildStatements(report, lb); } catch (e) { out.error = e.message.replace('No income statement could be read from this filing. ', ''); parentPort.postMessage(out); return; }
    const { contexts, facts } = esef.parseIxbrl(report);
    const pre = esef.parseLinks(lb.pre, 'presentationLink');
    const ref = { ...(labelFile ? JSON.parse(fs.readFileSync(labelFile, 'utf8')) : {}) };
    const own = esef.parseLabels(lb.lab);
    out.status = 'read';
    out.warn = built.warnings.length;
    out.snapshot = built;
    out.statements = Object.entries(built.statements).map(([key, st]) => score(key, st, { pre, facts, contexts, own, ref, esef }));
  } catch (e) { out.status = 'error'; out.error = e.message; }
  parentPort.postMessage(out);
}

const words = (s) => new Set((s || '').toLowerCase().replace(/\[[^\]]*\]/g, '').match(/[a-z]{3,}/g)?.filter((w) => !STOP.has(w)) || []);
const STOP = new Set(['and', 'the', 'for', 'from', 'with', 'other', 'net', 'total', 'year', 'period', 'per', 'its', 'than']);
const stem = (w) => w.replace(/(ies|es|s|ing|ed)$/, '');

function score(key, st, { pre, facts, contexts, own, ref, esef }) {
  const role = esef.findRole(pre, key);
  const cur = st.columns[0] || {};
  const onLines = new Set(st.lines.map((l) => l.concept).filter(Boolean));
  let coverage = null;
  let order = null;
  if (role) {
    const expected = new Set(facts.filter((f) => role.concepts.has(f.name) && contexts[f.context] && !contexts[f.context].dims.length
      && (contexts[f.context].instant ? key === 'balance' && contexts[f.context].instant === cur.period_end : contexts[f.context].end === cur.period_end && contexts[f.context].start === cur.period_start)).map((f) => f.name));
    coverage = expected.size ? [...expected].filter((c) => onLines.has(c)).length / expected.size : null;
    // Presentation order: depth-first from the roots, children by arc order.
    const kids = new Map();
    const child = new Set();
    for (const a of role.arcs) { (kids.get(a.from) || kids.set(a.from, []).get(a.from)).push(a); child.add(a.to); }
    const seq = new Map();
    const walk = (c) => { if (seq.has(c)) return; seq.set(c, seq.size); for (const a of (kids.get(c) || []).sort((x, y) => x.order - y.order)) walk(a.to); };
    for (const a of role.arcs) if (!child.has(a.from)) walk(a.from);
    const ranks = st.lines.map((l) => seq.get(l.concept)).filter((x) => x !== undefined);
    // Pairs, not a strict sequence: a concept printed twice (opening/closing cash) breaks one pair, not the rest.
    let good = 0;
    for (let i = 1; i < ranks.length; i++) if (ranks[i] >= ranks[i - 1]) good++;
    order = ranks.length > 1 ? good / (ranks.length - 1) : null;
  }
  const judged = st.lines.filter((l) => l.concept && l.label && (own[l.concept] || ref[l.concept]));
  const agrees = (l) => {
    const a = new Set([...words(l.label)].map(stem));
    return [own[l.concept], ...(ref[l.concept] || [])].filter(Boolean).some((t) => [...words(t)].map(stem).some((w) => a.has(w)));
  };
  return {
    key,
    coverage,
    order,
    labels: judged.length ? judged.filter(agrees).length / judged.length : null,
    blank: st.lines.filter((l) => l.kind !== 'heading' && !l.label).length,
  };
}
