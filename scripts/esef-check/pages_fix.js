// node pages.js <id>... : download a filing, find the pages where its statements are printed, screenshot them, delete the download
const { chromium } = require('playwright'); const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const T0 = __dirname, T = T0 + '/fix', M = JSON.parse(fs.readFileSync(T0 + '/progress.json'));
const KEY = {
  income: 'ProfitLoss|ProfitLossBeforeTax|IncomeTaxExpenseContinuingOperations|BasicEarningsLossPerShare\\w*|DilutedEarningsLossPerShare\\w*|Revenue|ProfitLossFromOperatingActivities|FinanceCosts|FinanceIncome|InterestExpense|RevenueFromInterest\\w*',
  balance: 'Assets|EquityAndLiabilities|Liabilities|NoncurrentAssets|CurrentAssets|Equity|NetAssetsLiabilities|NoncurrentLiabilities|CurrentLiabilities|IssuedCapital|RetainedEarnings|Inventories|PropertyPlantAndEquipment|SharePremium|CashAndCashEquivalents|Goodwill|IntangibleAssetsOtherThanGoodwill|DeferredTaxAssets|DeferredTaxLiabilities',
  cashflow: 'CashFlowsFromUsedIn\\w+|IncreaseDecreaseInCashAndCashEquivalents\\w*|DividendsPaid\\w*|PaymentsOfLeaseLiabilities\\w*|PurchaseOfPropertyPlant\\w*|RepaymentsOfBorrowings\\w*|InterestPaid\\w*|IncomeTaxesPaid\\w*|ProceedsFromBorrowings\\w*',
};
const forms = (v) => { const a = Math.abs(v), s = String(a), [i, d] = s.split('.'); const c = i.replace(/\B(?=(\d{3})+$)/g, ','); return (i.replace(/^0$/, '') + (d || '')).length < 3 ? null : [c + (d ? '.' + d : ''), s, c.replace(/,/g, '.') + (d ? ',' + d : '')]; };
(async () => {
  const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
  for (const id of process.argv.slice(2)) { const zip = `${T}/zip/${id}.zip`, html = `${T}/html/${id}.xhtml`; let ctx; try {
    if (fs.existsSync(`${T}/pages/${id}.json`)) continue;
    if (!fs.existsSync(zip)) execFileSync('curl', ['-sSf', '--retry', '4', '--retry-all-errors', '-m', '240', '-o', zip, M[id].url]);
    execFileSync('python3', ['-I', '-c', 'import zipfile,sys\nz=zipfile.ZipFile(sys.argv[1]);f=max((i for i in z.infolist() if i.filename.lower().endswith(("html","htm"))),key=lambda i:i.file_size);open(sys.argv[2],"wb").write(z.read(f))', zip, html]); fs.unlinkSync(zip);
    const live = JSON.parse(fs.readFileSync(`${T0}/live/${id}.json`)), want = {}, thin = {};
    for (const k in KEY) { const L = ((live.statements[k] || {}).lines || []).filter((l) => l.kind !== 'heading'); const m = new Map(); for (const l of L) for (const v of l.values) if (v) { const f = forms(v); if (f) m.set(f[0], f); } want[k] = [...m.values()]; thin[k] = L.length < 10 || (live.warnings || []).some((w) => /incomplete/.test(w) && w.toLowerCase().startsWith(k.slice(0, 4))); }
    ctx = await browser.newContext({ viewport: { width: 1200, height: 1400 }, deviceScaleFactor: 1.25, offline: true }); const page = await ctx.newPage(); page.setDefaultTimeout(150000);
    await page.goto('file://' + html, { waitUntil: 'load', timeout: 150000 });
    await page.addStyleTag({ content: '#page-container{position:static!important;overflow:visible!important;height:auto!important}#sidebar{display:none!important}.pc{display:block!important}html,body{overflow:visible!important;height:auto!important}' });
    const out = await page.evaluate(({ KEY, want, thin }) => {
      const re = Object.fromEntries(Object.entries(KEY).map(([k, v]) => [k, new RegExp(':(' + v + ')$')]));
      const facts = [...document.getElementsByTagName('*')].filter((e) => /^ix:nonfraction$/i.test(e.tagName)).map((e) => { let p = e; while (p && !p.getClientRects().length) p = p.parentElement; return p && p !== document.body && p !== document.documentElement ? [p, e.getAttribute('name')] : null; }).filter(Boolean);
      const box = (e) => { let b = e; for (let p = e; p && p !== document.body; p = p.parentElement) { const r = p.getBoundingClientRect(); if (Math.max(r.height, p.scrollHeight) > 1.7 * Math.max(r.width, 700)) break; if (r.width > 300) b = p; } return b; };
      const like = () => [...document.querySelectorAll('div,section,article,table')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 450 && r.height > 0.4 * r.width && r.height < 1.8 * r.width; });
      const sets = [() => { const p = [...document.querySelectorAll('.pf')]; return p.length > 5 ? p : []; }, () => [...new Set(facts.map(([f]) => box(f)))].sort((a, b) => (a.compareDocumentPosition(b) & 4 ? -1 : 1)), like];
      const res = {};
      for (const [si, mk] of sets.entries()) { const P = mk(); if (!P.length) continue;
        const txt = P.map((e) => e.textContent.replace(/[\s\u00a0\u2009\u202f]/g, '')), names = P.map(() => new Set()); const at = new Map(P.map((e, i) => [e, i]));
        for (const [f, n] of facts) for (let q = f; q; q = q.parentElement) if (at.has(q)) { names[at.get(q)].add(n); break; }
        for (const k in want) { const W = want[k], hit = txt.map((t) => new Set(W.map((f, j) => (f.some((x) => t.includes(x)) ? j : -1)).filter((j) => j >= 0))); const key = names.map((s) => [...s].filter((n) => re[k].test(n)).length);
          const score = (i) => hit[i].size + Math.min(key[i], 12) * (W.length < 12 ? 2 : 0.2); let b = 0; P.forEach((_, i) => { if (score(i) > score(b)) b = i; });
          const use = [b], got = new Set(hit[b]);
          for (;;) { let n = -1, add = Math.max(1, Math.min(2, W.length * 0.05)); for (const u of use) for (const i of [u - 1, u + 1, u + 2]) if (P[i] && !use.includes(i) && !use.some((q) => P[q].contains(P[i]) || P[i].contains(P[q]))) { const a = [...hit[i]].filter((j) => !got.has(j)).length; if (a > add) { add = a; n = i; } } if (n < 0 || use.length > 3) break; use.push(n); hit[n].forEach((j) => got.add(j)); }
          { const u=[...use]; for (const q of u) for (const i of [q - 1, q + 1]) if (P[i] && !use.includes(i) && !use.some((x) => P[x].contains(P[i]) || P[i].contains(P[x])) && (key[i] >= 3 || i > q)) use.push(i); }
          if (0) for (const i of [b - 1, b + 1]) if (P[i] && !use.includes(i) && key[i] >= 5) use.push(i);
          const cover = W.length ? got.size / W.length : key[b] >= 5 ? 1 : 0;
          if (!res[k] || cover > res[k].cover + 0.05) res[k] = { cover, want: W.length, key: key[b], set: si, els: use.sort((x, y) => x - y).map((i) => P[i]), idx: use.slice() };
        }
        if (Object.values(res).every((r) => r.cover >= 0.9)) break; }
      let c = 0; const o = {}; for (const k in res) { o[k] = { ...res[k], cover: +res[k].cover.toFixed(3), ids: res[k].els.map((e) => { if (!e.getAttribute('data-shot')) e.setAttribute('data-shot', String(++c)); return e.getAttribute('data-shot'); }) }; delete o[k].els; } return o;
    }, { KEY, want, thin });
    const clip = await page.evaluate(() => Math.max(0, ...[...document.querySelectorAll('[data-shot]')].map((e) => { const l = e.getBoundingClientRect(); let r = l.right; const w = document.createTreeWalker(e, 4); const g = document.createRange(); for (let n; (n = w.nextNode());) if (/\d/.test(n.data)) { g.selectNodeContents(n); r = Math.max(r, g.getBoundingClientRect().right); } return r > l.right + 8 ? r + 40 : 0; })));
    if (clip) { console.log(id, 'WIDE', Math.round(clip)); await page.setViewportSize({ width: Math.min(2600, Math.ceil(clip)), height: 1400 }); }
    const seen = new Map(); let c = 0;
    for (const k in out) { out[k].files = []; for (const s of out[k].ids) { if (!seen.has(s)) { const f = `${id}-${++c}.png`; seen.set(s, f);
      await page.evaluate((i) => { document.querySelectorAll('[data-hid]').forEach((e) => { e.style.display = e.getAttribute('data-hid'); e.removeAttribute('data-hid'); }); let e = document.querySelector(`[data-shot="${i}"]`); for (; e && e !== document.body; e = e.parentElement) for (const q of e.parentElement.children) if (q !== e && q.style && !/^(style|script|link|head|tr|td|th|tbody|thead|colgroup|col)$/i.test(q.tagName)) { q.setAttribute('data-hid', q.style.display); q.style.setProperty('display', 'none', 'important'); } }, s);
      await page.waitForTimeout(150); { const r = await page.evaluate((i) => { const q = document.querySelector(`[data-shot="${i}"]`); for (let p = q; p && p !== document.body; p = p.parentElement) p.style.setProperty('overflow', 'visible', 'important'); const r = q.getBoundingClientRect(); return { x: Math.max(0, r.x + scrollX - 20), y: r.y + scrollY, width: r.width + 100, height: r.height }; }, s); await page.screenshot({ path: `${T}/img/${f}`, clip: r, fullPage: true }); } } out[k].files.push(seen.get(s)); } delete out[k].ids; }
    fs.writeFileSync(`${T}/pages/${id}.json`, JSON.stringify(out)); console.log(id, Object.entries(out).map(([k, v]) => `${k}:${v.cover}/${v.want} set${v.set} ${v.idx}`).join(' | '));
  } catch (e) { console.log(id, 'FAILED', e.message.slice(0, 160).replace(/\n/g, ' ')); }
  if (ctx) await ctx.close().catch(() => {}); fs.rmSync(html, { force: true }); }
  await browser.close();
})();
