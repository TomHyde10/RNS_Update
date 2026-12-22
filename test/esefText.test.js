// The text of ESEF annual reports for Claude (ADR-060), against cut-down copies of Tesco's filings: FY2024/25 has real
// tables; FY2022/23 is a converted PDF, its text placed by CSS classes.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { readZip, reportText, readEsefText } = require('../lib/esefText');
const { isEsefUrl } = require('../lib/figures');

const report = (name) => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'fixtures', name)))).report;
const row = (text, label) => text.split('\n').find((l) => l.startsWith(`${label}\t`));

describe('lib/esefText.js reportText', () => {
  it('gives a table row on one line, columns by tabs, its tag at the end', () => {
    const text = reportText(report('tesco-2025-esef.json.gz'));
    assert.match(row(text, 'Revenue'), /\t69,916\t.*68,187\t\[ifrs-full:Revenue\]$/);
    assert.match(row(text, 'Net assets'), /11,662\t11,665\t\[ifrs-full:\w+\]$/);
  });

  it('puts a converted PDF\'s placed text back into rows', () => {
    const text = reportText(report('tesco-2023-esef-pages.json.gz'));
    assert.match(row(text, 'Revenue'), /65,762.*61,344.*\[ifrs-full:Revenue\]$/);
    assert.match(text, /^\[page 1\]$/m);
  });

  it('keeps a real table on such a page, and every tag of a number tagged twice', () => {
    const fact = (name, v) => `<ix:nonFraction name="${name}" contextRef="c">${v}</ix:nonFraction>`;
    const text = reportText(`<style>.x1{left:50px;}.y1{bottom:600px;}</style><div id="pf1" class="pf w0"><div class="t m0 x1 h1 y1">Income statement</div>
      <table><tr><td><div>Profit</div></td><td>(<ix:nonFraction name="a:Total" contextRef="c">${fact('ifrs-full:ProfitLoss', '4.0')}</ix:nonFraction>)</td></tr></table></div>`);
    assert.equal(text, '[page 1]\nIncome statement\nProfit\t(4.0)\t[a:Total ifrs-full:ProfitLoss]');
  });
});

it('reads one package at a time, however many are asked for', async () => {
  const realFetch = global.fetch;
  let active = 0;
  let peak = 0;
  global.fetch = async () => {
    peak = Math.max(peak, ++active);
    await new Promise((r) => setTimeout(r, 20));
    active--;
    return new Response('', { status: 404 });
  };
  try {
    const results = await Promise.allSettled([1, 2, 3].map((n) => readEsefText(`https://data.fca.org.uk/artefacts/NSM/Portal/NI-000/lock-${n}.zip`)));
    assert.ok(results.every((r) => r.status === 'rejected' && /404/.test(r.reason.message)));
    assert.equal(peak, 1);
  } finally {
    global.fetch = realFetch;
  }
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

describe('lib/esefText.js readZip', () => {
  it('cuts embedded images out while inflating, across chunk boundaries', async () => {
    // Many images, so some ";base64," markers and payloads straddle the inflater's chunks.
    const parts = [];
    for (let i = 0; i < 400; i++) parts.push(`<p>${i}</p><img src="data:image/png;base64,${'QUJD'.repeat(50 + (i % 97))}=="/>`);
    const report = `<html>${parts.join('')}</html>`;
    const want = report.replace(/;base64,[A-Za-z0-9+/=]*/g, ';base64,');
    for (const deflate of [false, true]) {
      const z = await readZip(zipOf({ 'x/reports/r.xhtml': report }, { deflate }));
      assert.equal(z, want);
    }
  });

  it('reads a package too large to hold in parts, asking only for what it needs', async () => {
    const zip = zipOf({ 'x/pictures.bin': 'z'.repeat(200000), 'x/reports/r.xhtml': '<html>£1</html>', 'x/a_pre.xml': 'P', 'x/a_def.xml': 'D' }, { deflate: false });
    let asked = 0;
    const part = async (from, to) => { asked += to - from; return zip.subarray(from, to); };
    const z = await readZip({ size: zip.length, read: part, stream: async (from, to) => [await part(from, to)] });
    assert.equal(Buffer.from(z, 'latin1').toString(), '<html>£1</html>');
    assert.ok(asked < 70000, `${asked} of ${zip.length} bytes`);
  });

  it('refuses a zip with no report, and non-zip data', async () => {
    await assert.rejects(() => readZip(zipOf({ 'a_pre.xml': 'P' })), /No inline XBRL report/);
    await assert.rejects(() => readZip(Buffer.from('not a zip at all, just text')), /Not a zip/);
  });

  it('only treats FCA .zip links as ESEF', () => {
    assert.equal(isEsefUrl('https://data.fca.org.uk/artefacts/NSM/Portal/NI-1/NI-1_X-2025-02-22.zip'), true);
    assert.equal(isEsefUrl('https://data.fca.org.uk/artefacts/NSM/DirectUpload/NI-000139235/NI-000139235_213800FKA5MF17RJKT63-2025-12-31.xbri'), true);
    assert.equal(isEsefUrl('https://data.fca.org.uk/artefacts/NSM/RNS/1.html'), false);
    assert.equal(isEsefUrl('https://example.com/a.zip'), false);
  });
});
