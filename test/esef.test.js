// ESEF statements as written (ADR-024), against a cut-down copy of Tesco's FY2024/25 ESEF filing
// (test/fixtures/tesco-2025-esef.json.gz: its contexts, statement tables and statement linkbases).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { readZip, buildStatements, isEsefUrl } = require('../lib/esef');

const fixture = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'fixtures', 'tesco-2025-esef.json.gz'))));
const built = buildStatements(fixture.report, fixture);
const line = (key, label) => built.statements[key].lines.find((l) => l.label === label);

describe('lib/esef.js buildStatements (Tesco FY2024/25)', () => {
  it('reads the period, currency and printed scale', () => {
    assert.equal(built.period_end, '2025-02-22');
    assert.equal(built.period_type, 'annual');
    assert.equal(built.currency, 'GBP');
    assert.equal(built.scale, 1000000);
    assert.deepEqual(built.warnings, []);
  });

  it('keeps the income statement\'s printed columns, including before / after adjusting items', () => {
    const cols = built.statements.income.columns.map((c) => c.label);
    assert.deepEqual(cols, [
      '12 months to 2025-02-22 · Before adjusting items', '12 months to 2025-02-22 · Adjusting items', '12 months to 2025-02-22',
      '12 months to 2024-02-24 · Before adjusting items', '12 months to 2024-02-24 · Adjusting items', '12 months to 2024-02-24',
    ]);
  });

  it('copies labels, order, printed signs and totals', () => {
    const inc = built.statements.income.lines;
    assert.equal(inc[0].label, 'Continuing operations');
    assert.equal(inc[0].kind, 'heading');
    assert.deepEqual(line('income', 'Revenue').values, [69916, 0, 69916, 68187, 0, 68187]);
    assert.equal(line('income', 'Revenue').kind, 'subtotal');
    assert.deepEqual(line('income', 'Cost of sales').values, [-63886, -319, -64205, -62832, -4, -62836]);
    const op = line('income', 'Operating profit/(loss)');
    assert.equal(op.values[2], 2711);
    assert.deepEqual(op.sum_of.map((i) => inc[i].label), ['Gross profit/(loss)', 'Administrative expenses']);
    assert.equal(line('balance', 'Net assets').kind, 'total');
    assert.deepEqual(line('balance', 'Net assets').values, [11662, 11665]);
    assert.deepEqual(line('balance', 'Borrowings').values, [-1861, -1536]);
  });

  it('joins a wrapped label and keeps one-line breakdowns in the printed column', () => {
    assert.ok(line('balance', 'Assets of the disposal group and non-current assets classified as held for sale'));
    const cf = built.statements.cashflow;
    assert.equal(cf.columns.length, 2);
    assert.deepEqual(cf.lines.find((l) => l.label === 'Operating profit/(loss) of discontinued operations').values, [35, -659]);
  });
});

describe('lib/esef.js cash flow balances', () => {
  it('puts the prior year\'s closing cash in the prior column, not over this year\'s opening', () => {
    const cf = built.statements.cashflow.lines;
    const open = cf.find((l) => /at the beginning of the year/.test(l.label)).values;
    const close = cf.find((l) => /at the end of the year/.test(l.label)).values;
    assert.equal(close[1], open[0]);
    assert.ok(close.every((v) => v !== null));
  });
});

// Tesco FY2022/23 is a converted PDF: no <table>s, text placed by CSS classes (test/fixtures/tesco-2023-esef-pages.json.gz).
describe('lib/esef.js buildStatements (converted-PDF layout, Tesco FY2022/23)', () => {
  const pages = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'fixtures', 'tesco-2023-esef-pages.json.gz'))));
  const b = buildStatements(pages.report, pages);
  const find = (key, label) => b.statements[key].lines.find((l) => l.label === label);

  it('reads all three statements with no warnings', () => {
    assert.equal(b.period_end, '2023-02-25');
    assert.deepEqual(b.warnings, []);
    assert.equal(b.statements.income.columns.length, 6);
  });

  it('reads labels in printed order without their note numbers', () => {
    const inc = b.statements.income.lines;
    assert.equal(inc[0].label, 'Continuing operations');
    assert.deepEqual(find('income', 'Revenue').values, [65762, 0, 65762, 61344, 0, 61344]);
    assert.ok(find('income', 'Taxation'));
    assert.ok(find('income', 'Earnings/(losses) per share from continuing and discontinued operations'));
    assert.equal(find('income', 'Gross profit/(loss)').kind, 'subtotal');
    assert.ok(!inc.some((l) => /^\(?[a-z]\)$|February/.test(l.label)));
    assert.deepEqual(find('balance', 'Net assets').values, [12230, 15644]);
    assert.deepEqual(find('cashflow', 'Cash and cash equivalents at the end of the year').values, [1565, 1771]);
  });
});

// ATG FY2026 (DataTracks for Toppan Merrill): converted-PDF pages with left/bottom in each div's style, a real table
// elsewhere in the report, and two-page spreads with a statement continuing in the right half
// (test/fixtures/atg-2026-esef-pages.json.gz).
describe('lib/esef.js buildStatements (DataTracks pages and spreads, ATG FY2026)', () => {
  const pages = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'fixtures', 'atg-2026-esef-pages.json.gz'))));
  // Built in the first test, not here: a throw while a describe runs is reported but doesn't fail the run.
  let b;
  const find = (key, label) => b.statements[key].lines.find((l) => l.label === label);

  it('reads all three statements with no warnings, though the report also has a real table', () => {
    b = buildStatements(pages.report, pages);
    assert.match(pages.report, /<table\b/);
    assert.deepEqual(Object.keys(b.statements), ['income', 'balance', 'cashflow']);
    assert.deepEqual(b.warnings, []);
    assert.deepEqual(find('income', 'Revenue').values, [251.3, 190.2]);
  });

  it('reads the right half of a spread after the left, with its own labels', () => {
    assert.deepEqual(find('cashflow', 'Proceeds from loans and borrowings').values, [0, 210]);
    assert.deepEqual(find('cashflow', 'Net cash (used in)/from financing activities').values, [-61.5, 37.9]);
    assert.deepEqual(find('balance', 'Share premium').values, [0, 335.2]);
    assert.ok(b.statements.cashflow.lines.findIndex((l) => l.label === 'Net cash used in investing activities')
      < b.statements.cashflow.lines.findIndex((l) => l.label === 'Repayment of loans and borrowings'));
    assert.ok(!Object.values(b.statements).some((st) => st.lines.some((l) => l.kind !== 'heading' && !l.label)), 'every line has a label');
  });
});

// Clarkson FY2021 (pdf2htmlEX with page-suffixed classes: pf1_12, t_12, x23_9): a whole row is often one div,
// so a label and its first number share it (test/fixtures/clarkson-2021-esef-pages.json.gz).
describe('lib/esef.js buildStatements (suffixed pdf2htmlEX, Clarkson FY2021)', () => {
  const pages = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'fixtures', 'clarkson-2021-esef-pages.json.gz'))));
  // Built in the first test, not here: a throw while a describe runs is reported but doesn't fail the run.
  let b;
  const find = (key, label) => b.statements[key].lines.find((l) => l.label === label);

  it('reads all three statements with no warnings', () => {
    b = buildStatements(pages.report, pages);
    assert.deepEqual(Object.keys(b.statements), ['income', 'balance', 'cashflow']);
    assert.deepEqual(b.warnings, []);
  });

  it('splits a label from the number printed in the same div, keeping its bracket', () => {
    assert.deepEqual(find('income', 'Revenue').values, [443.3, 0, 443.3, 358.2, 0, 0, 358.2]);
    assert.deepEqual(find('income', 'Cost of sales').values, [-16.5, 0, -16.5, -13.3, 0, 0, -13.3]);
    assert.equal(find('income', 'Trading pro\ufb01t').kind, 'subtotal');
  });
});

// A stored (uncompressed) zip, enough to test readZip.
function zipOf(files, { deflate = false } = {}) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text);
    const data = deflate ? require('zlib').deflateRawSync(raw) : raw;
    const method = deflate ? 8 : 0;
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(method, 8); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(n.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(method, 10); dir.writeUInt32LE(data.length, 20); dir.writeUInt32LE(raw.length, 24); dir.writeUInt16LE(n.length, 28); dir.writeUInt32LE(offset, 42);
    locals.push(local, n, data);
    central.push(dir, n);
    offset += 30 + n.length + data.length;
  }
  const dirBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(dirBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dirBuf, end]);
}

describe('lib/esef.js readZip', () => {
  it('returns the report and each kind of linkbase', async () => {
    const z = await readZip(zipOf({ 'x/reports/r.xhtml': '<html/>', 'x/a_pre.xml': 'P', 'x/a_cal.xml': 'C', 'x/a_lab-en.xml': 'L', 'x/a_def.xml': 'D' }));
    assert.equal(z.report, '<html/>');
    assert.deepEqual([z.pre, z.cal, z.lab], [['P'], ['C'], ['L']]);
  });

  it('cuts embedded images out while inflating, across chunk boundaries', async () => {
    // Many images, so some ";base64," markers and payloads straddle the inflater's chunks.
    const parts = [];
    for (let i = 0; i < 400; i++) parts.push(`<p>${i}</p><img src="data:image/png;base64,${'QUJD'.repeat(50 + (i % 97))}=="/>`);
    const report = `<html>${parts.join('')}</html>`;
    const want = report.replace(/;base64,[A-Za-z0-9+/=]*/g, ';base64,');
    for (const deflate of [false, true]) {
      const z = await readZip(zipOf({ 'x/reports/r.xhtml': report }, { deflate }));
      assert.equal(z.report, want);
    }
  });

  it('refuses a zip with no report, and non-zip data', async () => {
    await assert.rejects(() => readZip(zipOf({ 'a_pre.xml': 'P' })), /No inline XBRL report/);
    await assert.rejects(() => readZip(Buffer.from('not a zip at all, just text')), /Not a zip/);
  });

  it('only treats FCA .zip links as ESEF', () => {
    assert.equal(isEsefUrl('https://data.fca.org.uk/artefacts/NSM/Portal/NI-1/NI-1_X-2025-02-22.zip'), true);
    assert.equal(isEsefUrl('https://data.fca.org.uk/artefacts/NSM/RNS/1.html'), false);
    assert.equal(isEsefUrl('https://example.com/a.zip'), false);
  });
});
