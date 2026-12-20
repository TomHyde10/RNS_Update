// Normalised statements (ADR-018): template validation, the normalisation
// sums, the ESEF zip/iXBRL reader, and the MCP tools with a fake FCA.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');

delete process.env.DATABASE_URL;
const { validateStatements, validateRules, bridge, mergeEsef, ratios } = require('../lib/statements');
const { readZip, reportFromZip, parseAnchors, parseIxbrl, mapStatements, isEsefUrl } = require('../lib/esef');

// A zip of { name: text } entries (deflated), enough for readZip.
function zipOf(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = zlib.deflateRawSync(Buffer.from(text));
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(Buffer.byteLength(text), 22); local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(Buffer.byteLength(text), 24); central.writeUInt16LE(n.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, n, data);
    centrals.push(central, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  const count = Object.keys(files).length;
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(count, 8); eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const ctx = (id, period, dims = '') => `<xbrli:context id="${id}"><xbrli:entity><xbrli:identifier scheme="x">L</xbrli:identifier>${dims}</xbrli:entity><xbrli:period>${period}</xbrli:period></xbrli:context>`;
const dur = (s, e) => `<xbrli:startDate>${s}</xbrli:startDate><xbrli:endDate>${e}</xbrli:endDate>`;
const fact = (name, c, text, extra = '', unit = 'gbp') => `<ix:nonFraction name="${name.includes(':') ? name : `ifrs-full:${name}`}" contextRef="${c}" unitRef="${unit}" decimals="-6" scale="6" format="ixt4:num-dot-decimal"${extra}><span>${text}</span></ix:nonFraction>`;
const REPORT = `<html><body><ix:header><ix:resources>
  ${ctx('fy', dur('2025-01-01', '2025-12-31'))}${ctx('py', dur('2024-01-01', '2024-12-31'))}${ctx('end', '<xbrli:instant>2025-12-31</xbrli:instant>')}
  ${ctx('adj', dur('2025-01-01', '2025-12-31'), '<xbrli:segment><xbrldi:explicitMember dimension="a:X">a:Y</xbrldi:explicitMember></xbrli:segment>')}
  <xbrli:unit id="gbp"><xbrli:measure>iso4217:GBP</xbrli:measure></xbrli:unit>
  <xbrli:unit id="eps"><xbrli:divide><xbrli:unitNumerator><xbrli:measure>iso4217:GBP</xbrli:measure></xbrli:unitNumerator><xbrli:unitDenominator><xbrli:measure>xbrli:shares</xbrli:measure></xbrli:unitDenominator></xbrli:divide></xbrli:unit>
  </ix:resources></ix:header>
  ${fact('Revenue', 'fy', '1 ,23 4')}${fact('Revenue', 'py', '999')}
  ${fact('ProfitLossFromOperatingActivities', 'fy', '100')}${fact('ProfitLossFromOperatingActivities', 'adj', '150')}
  ${fact('ProfitLoss', 'fy', '(40)', ' sign="-"')}${fact('ProfitLoss', 'py', '30')}
  ${fact('ProfitLossBeforeTax', 'fy', '-', '', 'gbp').replace('num-dot-decimal', 'fixed-zero')}
  <ix:nonFraction name="ifrs-full:BasicEarningsLossPerShare" contextRef="fy" unitRef="eps" decimals="3" format="ixt4:num-comma-decimal">0,215</ix:nonFraction>
  ${fact('Equity', 'end', '500')}${fact('Equity', 'end', '600')}
  ${fact('Goodwill', 'end', '30')}${fact('IntangibleAssetsOtherThanGoodwill', 'end', '12')}
  ${fact('PropertyPlantAndEquipmentIncludingRightofuseAssets', 'end', '700')}
  ${fact('co:PurchaseOfPpeAndInvestmentProperty', 'fy', '55')}${fact('co:RevenueFromGoods', 'fy', '1')}
</body></html>`;

// A definition linkbase in the shape ESEF filers use (no prefixes, attributes in any order).
const DEF = `<linkbase><definitionLink>
  <loc xlink:type="locator" xlink:href="https://xbrl.ifrs.org/full_ifrs-cor.xsd#ifrs-full_PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities" xlink:label="a" />
  <loc xlink:label="b" xlink:type="locator" xlink:href="co.xsd#co_PurchaseOfPpeAndInvestmentProperty" />
  <loc xlink:type="locator" xlink:href="https://xbrl.ifrs.org/full_ifrs-cor.xsd#ifrs-full_Revenue" xlink:label="c" />
  <loc xlink:type="locator" xlink:href="co.xsd#co_RevenueFromGoods" xlink:label="d" />
  <definitionArc xlink:type="arc" xlink:from="b" xlink:to="a" xlink:arcrole="http://www.esma.europa.eu/xbrl/esef/arcrole/wider-narrower" />
  <definitionArc xlink:type="arc" xlink:from="c" xlink:to="d" xlink:arcrole="http://www.esma.europa.eu/xbrl/esef/arcrole/wider-narrower" />
  <definitionArc xlink:type="arc" xlink:from="d" xlink:to="a" xlink:arcrole="http://xbrl.org/int/dim/arcrole/domain-member" />
</definitionLink></linkbase>`;
const PACKAGE = { 'L/reports/L.xhtml': REPORT, 'L/co.com/L_def.xml': DEF, 'L/META-INF/catalog.xml': '<x/>' };

describe('ESEF reader (ADR-018)', () => {
  it('takes the report out of the zip and maps the consolidated current-period facts', () => {
    const html = reportFromZip(zipOf({ 'LEI-2025-12-31/reports/LEI-2025-12-31.xhtml': REPORT }));
    const r = mapStatements(parseIxbrl(html));
    assert.equal(r.period_end, '2025-12-31');
    assert.equal(r.period_type, 'annual');
    assert.equal(r.currency, 'GBP');
    assert.equal(r.lines.revenue.value, 1234, 'stray spaces in the number, prior year ignored');
    assert.equal(r.lines.operating_profit.value, 100, 'the dimensional (adjusted) fact is ignored');
    assert.equal(r.lines.profit.value, -40, 'sign="-"');
    assert.equal(r.lines.pre_tax_profit.value, 0, 'fixed-zero format');
    assert.equal(r.lines.eps_basic.value, 21.5, 'GBP per share -> pence, comma decimal');
    assert.equal(r.lines.equity.value, 500, 'first of conflicting values');
    assert.equal(r.lines.revenue.source, 'esef');
    assert.match(r.warnings.join(' '), /Total equity: the report tags 2 different values/);
  });

  it('uses one combined company tag for one line only', () => {
    const ix = {
      contexts: { fy: { start: '2025-03-28', end: '2026-03-26', instant: null, dims: false } },
      units: { gbp: { currency: 'GBP' } },
      facts: [{ name: 'ifrs-full:ProfitLoss', context: 'fy', unit: 'gbp', value: 63e6 }, { name: 'co:PurchaseOfPpeAndIntangibles', context: 'fy', unit: 'gbp', value: 41.7e6 }],
    };
    const r = mapStatements(ix, [
      ['co:PurchaseOfPpeAndIntangibles', 'ifrs-full:PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities'],
      ['co:PurchaseOfPpeAndIntangibles', 'ifrs-full:PurchaseOfIntangibleAssetsClassifiedAsInvestingActivities'],
    ]);
    assert.equal(r.lines.capex_ppe.value, 41.7);
    assert.equal(r.lines.capex_intangibles, undefined, 'not counted twice');
  });

  it('drops embedded base64 images from the report before parsing', () => {
    const img = `<img src="data:image/png;base64,${'QUJD'.repeat(1000)}=="/>`;
    const { report } = readZip(zipOf({ 'pkg/reports/r.xhtml': `<html>${img}<p>kept</p>${img}</html>` }));
    assert.equal(report, '<html><img src="data:image/png;base64,"/><p>kept</p><img src="data:image/png;base64,"/></html>');
  });

  it('adds up split concepts, flags wider ones, and fills gaps from anchored company tags (ADR-020)', () => {
    const { report, definitions } = readZip(zipOf(PACKAGE));
    const anchors = parseAnchors(definitions);
    assert.deepEqual(anchors, [
      ['co:PurchaseOfPpeAndInvestmentProperty', 'ifrs-full:PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities'],
      ['ifrs-full:Revenue', 'co:RevenueFromGoods'],
    ], 'only wider-narrower arcs');
    const r = mapStatements(parseIxbrl(report), anchors);
    assert.deepEqual(r.lines.intangibles, { value: 42, source: 'esef', concept: 'ifrs-full:Goodwill + ifrs-full:IntangibleAssetsOtherThanGoodwill' });
    assert.equal(r.lines.ppe.value, 700);
    assert.equal(r.lines.ppe.approx, true);
    assert.equal(r.lines.capex_ppe.value, 55);
    assert.equal(r.lines.capex_ppe.concept, 'co:PurchaseOfPpeAndInvestmentProperty');
    assert.equal(r.lines.capex_ppe.approx, true);
    assert.equal(r.lines.revenue.value, 1234, 'a narrower company tag never replaces the IFRS line');
    assert.match(r.warnings.join(' '), /Purchase of PP&E: Tagged as co:PurchaseOfPpeAndInvestmentProperty, which the filing links as wider/);
    assert.equal(mapStatements(parseIxbrl(report)).lines.capex_ppe, undefined, 'no anchors, no fill');
  });

  it('refuses a zip without a report, and non-zip urls', () => {
    assert.throws(() => reportFromZip(zipOf({ 'META-INF/catalog.xml': '<x/>' })), /No inline XBRL report/);
    assert.throws(() => reportFromZip(Buffer.from('not a zip at all, padded out to more than twenty-two bytes')), /Not a zip/);
    assert.equal(isEsefUrl('https://data.fca.org.uk/artefacts/NSM/Portal/NI-1/NI-1_L-2025-12-31.zip'), true);
    assert.equal(isEsefUrl('https://data.fca.org.uk/artefacts/NSM/RNS/1.html'), false);
    assert.equal(isEsefUrl('https://evil.example/artefacts/x.zip'), false);
  });
});

describe('statement validation and the adjusted-profit bridge (ADR-018, ADR-021)', () => {
  const base = { filing_url: 'https://data.fca.org.uk/artefacts/NSM/RNS/h1.html', period_end: '2025-06-30', period_type: 'half-year', currency: 'GBP' };

  it('accepts template lines and adjustments', () => {
    const { row, error } = validateStatements({ ...base, lines: [{ id: 'revenue', value: 10 }], adjustments: [{ name: 'Restructuring', amount: 5 }] });
    assert.equal(error, undefined);
    assert.deepEqual(row.lines, { revenue: { value: 10, source: 'claude' } });
    assert.deepEqual(row.adjustments, [{ name: 'Restructuring', amount: 5, tax_effect: 0, below_operating_profit: false, in_depreciation: false }]);
  });

  it('rejects bad input with a message', () => {
    assert.match(validateStatements({ ...base, lines: [{ id: 'nope', value: 1 }] }).error, /Unknown line "nope"/);
    assert.match(validateStatements({ ...base, lines: [{ id: 'revenue', value: '1' }] }).error, /numeric value/);
    assert.match(validateStatements({ ...base, period_type: 'quarter' }).error, /period_type/);
    assert.match(validateStatements({ ...base, currency: 'JPY' }).error, /currency/);
    assert.match(validateStatements({ ...base, filing_url: 'https://example.com/a.html' }).error, /FCA filing link/);
    assert.match(validateStatements({ ...base, adjustments: [{ name: 'x', amount: 1, below_operating_profit: 'yes' }] }).error, /true or false/);
  });

  it('merges ESEF lines: exact tags win, flagged ones only fill gaps', () => {
    const esef = { currency: 'GBP', warnings: ['w'], lines: {
      revenue: { value: 100, source: 'esef', concept: 'ifrs-full:Revenue' },
      capex_ppe: { value: 55, source: 'esef', concept: 'co:X', approx: true },
      ppe: { value: 700, source: 'esef', concept: 'ifrs-full:P', approx: true },
    } };
    const row = mergeEsef({ lines: { revenue: { value: 90, source: 'claude' }, capex_ppe: { value: 50, source: 'claude' } } }, esef);
    assert.equal(row.lines.revenue.value, 100);
    assert.deepEqual(row.lines.capex_ppe, { value: 50, source: 'claude' });
    assert.equal(row.lines.ppe.value, 700);
    assert.equal(row.currency, 'GBP');
    assert.deepEqual(row.warnings, ['Revenue: you gave 90, the XBRL tag says 100; the tag was used.', 'w']);
  });

  // Tesco H1 2026/27 as saved from its interim PDF.
  const lines = { operating_profit: { value: 1709 }, depreciation_amortisation: { value: 989 }, pre_tax_profit: { value: 1455 }, profit: { value: 1062 },
    profit_to_owners: { value: 1060 }, weighted_shares: { value: 6285 }, eps_basic: { value: 16.9 }, share_based_payments: { value: 36 },
    stated_operating_profit: { value: 1783 }, stated_profit: { value: 1101 }, stated_eps: { value: 17.5 }, stated_pre_tax_profit: { value: 1500 } };
  const adjustments = [
    { name: 'Amortisation of acquired intangibles', amount: 38, tax_effect: 0, below_operating_profit: false, in_depreciation: true },
    { name: 'Banking separation costs', amount: 25, tax_effect: 0, below_operating_profit: false, in_depreciation: false },
    { name: 'Restructuring', amount: 11, tax_effect: 0, below_operating_profit: false, in_depreciation: false },
    { name: 'Fair value remeasurements', amount: -24, tax_effect: 0, below_operating_profit: true, in_depreciation: false },
    { name: 'Tax on adjusting items', amount: 0, tax_effect: 11, below_operating_profit: false, in_depreciation: false },
  ];

  it('bridges reported to company adjusted and checks it against the company\'s own figures', () => {
    const b = bridge({ lines, adjustments });
    assert.deepEqual(b.reported, { ebitda: 2698, operating_profit: 1709, pre_tax_profit: 1455, profit: 1062, profit_to_owners: 1060, eps: 16.9 });
    assert.equal(b.company.ebitda, 2734, 'amortisation inside D&A does not move EBITDA');
    assert.equal(b.company.operating_profit, 1783);
    assert.equal(b.company.pre_tax_profit, 1505);
    assert.equal(b.company.profit, 1101);
    assert.equal(b.company.eps, 17.49, 'profit to owners over weighted shares');
    assert.deepEqual(b.check, { operating_profit: 0, pre_tax_profit: -5, profit: 0, eps: 0.01 }, 'a stated figure 5 off shows up');
    assert.deepEqual(b.self, b.company, 'no rules: your adjusted equals the company\'s');
    assert.deepEqual(b.own_items, []);
  });

  it('applies your rules on top: reverse a company item, add back a statement line', () => {
    const { rules, error } = validateRules([
      { type: 'reverse', item: 'AMORTISATION of acquired intangibles', tax_rate: 25 },
      { type: 'add', line: 'share_based_payments', tax_rate: 25 },
      { type: 'reverse', item: 'Pension curtailment' },
      { type: 'add', line: 'impairment', sign: -1 },
    ]);
    assert.equal(error, undefined);
    const b = bridge({ lines, adjustments }, rules);
    assert.deepEqual(b.own_items.map((j) => [j.name, j.amount, j.tax_effect]), [['Reverse: Amortisation of acquired intangibles', -38, -9.5], ['Share-based payments', 36, 9]]);
    assert.equal(b.self.ebitda, 2770, 'the reversed item sits inside D&A, so only the add-back moves EBITDA');
    assert.equal(b.self.operating_profit, 1781);
    assert.equal(b.self.pre_tax_profit, 1503);
    assert.equal(b.self.profit, 1099.5);
    assert.equal(b.self.eps, 17.46);
    assert.deepEqual(b.not_applied.map((x) => x.reason), ['no company adjustment of that name this period', 'no impairment losses saved this period']);
    // Without a share count, EPS scales reported basic EPS.
    const noShares = { ...lines };
    delete noShares.weighted_shares;
    assert.equal(bridge({ lines: noShares, adjustments }).company.eps, Math.round(16.9 * (1099 / 1060) * 100) / 100);
    assert.deepEqual(bridge({ lines: {}, adjustments: [] }), { reported: {}, company: {}, self: {}, stated: {}, check: {}, own_items: [], not_applied: [] });
  });

  it('rejects bad rules with a message', () => {
    assert.match(validateRules('x').error, /list/);
    assert.match(validateRules([{ type: 'drop' }]).error, /Rule 1: type must be/);
    assert.match(validateRules([{ type: 'reverse' }]).error, /item must be/);
    assert.match(validateRules([{ type: 'add', line: 'revenue' }]).error, /line must be one of share_based_payments/);
    assert.match(validateRules([{ type: 'add', line: 'impairment', sign: 2 }]).error, /sign/);
    assert.match(validateRules([{ type: 'reverse', item: 'x', tax_rate: 120 }]).error, /tax_rate/);
    assert.deepEqual(validateRules([{ type: 'add', line: 'impairment' }]).rules,
      [{ type: 'add', line: 'impairment', name: 'Impairment losses', sign: 1, tax_rate: 0, below_operating_profit: false, in_depreciation: false }]);
  });
});

describe('MCP statement tools (ADR-018)', () => {
  const { handleMessage } = require('../lib/mcpServer');
  const realFetch = global.fetch;
  const ZIP = 'https://data.fca.org.uk/artefacts/NSM/Portal/NI-1/NI-1_L-2025-12-31.zip';
  let id = 0;
  const call = async (name, args) => (await handleMessage({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } })).result;
  const zip = zipOf(PACKAGE);

  before(() => {
    process.env.MCP_ALLOW_WRITES = '1';
    global.fetch = async () => ({ ok: true, status: 200, headers: new Map([['content-type', 'application/zip']]), arrayBuffer: async () => zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.length) });
  });
  after(() => { global.fetch = realFetch; delete process.env.MCP_ALLOW_WRITES; });

  it('get_document returns the tagged lines for an ESEF zip', async () => {
    const r = await call('get_document', { url: ZIP });
    assert.equal(r.isError, undefined);
    assert.equal(r.structuredContent.lines.revenue.value, 1234);
  });

  it('save_statements is offered only with writes on, and checks the company and period first', async () => {
    const tools = (await handleMessage({ jsonrpc: '2.0', id: ++id, method: 'tools/list' })).result.tools.map((t) => t.name);
    assert.ok(['save_statements', 'get_statements', 'save_adjustment_rules'].every((t) => tools.includes(t)));
    // No database: the default watchlist (all trusts) is the watchlist; add a company for the test.
    const watchlist = require('../config/watchlist');
    const company = { lei: '2138002P5RNKC5W2JZ46', name: 'Tesco', kind: 'company' };
    watchlist.push(company);
    try {
      const say = async (args) => (await call('save_statements', { filing_url: ZIP, period_type: 'annual', period_end: '2025-12-31', ...args })).content[0].text;
      assert.match(await say({ lei: watchlist[0].lei }), /operating companies/);
      assert.match(await say({ lei: 'X'.repeat(20) }), /not on the watchlist/);
      assert.match(await say({ lei: company.lei, period_end: '2024-12-31' }), /period ending 2025-12-31/);
      assert.match(await say({ lei: company.lei, filing_url: 'https://data.fca.org.uk/artefacts/NSM/RNS/h1.html', period_type: 'half-year', lines: [{ id: 'revenue', value: 1 }] }), /currency is required/);
      assert.match(await say({ lei: company.lei }), /DATABASE_URL/);
      const rules = async (args) => (await call('save_adjustment_rules', args)).content[0].text;
      assert.match(await rules({ lei: watchlist[0].lei, rules: [] }), /operating companies/);
      assert.match(await rules({ lei: company.lei, rules: [{ type: 'add', line: 'revenue' }] }), /line must be one of/);
      assert.match(await rules({ lei: company.lei, rules: [{ type: 'reverse', item: 'Amortisation' }] }), /DATABASE_URL/);
    } finally {
      watchlist.pop();
    }
  });
});

describe('ratios (ADR-022)', () => {
  const r4 = (v) => Math.round(v * 1e4) / 1e4;
  const p = (period_end, period_type, vals) => ({ lei: 'L', period_end, period_type, lines: Object.fromEntries(Object.entries(vals).map(([k, v]) => [k, { value: v }])) });
  const fy = p('2026-02-28', 'annual', { revenue: 200, operating_profit: 20, depreciation_amortisation: 10, profit_to_owners: 12, dividends_paid: 6, equity_to_owners: 100, borrowings_non_current: 50, cash: 20, current_assets: 40, current_liabilities: 80, inventories: 10 });
  const h1 = p('2026-08-29', 'half-year', { revenue: 110, operating_profit: 12, depreciation_amortisation: 5, profit_to_owners: 7, dividends_paid: 4, equity_to_owners: 110, borrowings_non_current: 60, cash: 30, current_assets: 50, current_liabilities: 100, inventories: 20 });
  const priorH1 = p('2025-08-30', 'half-year', { revenue: 100, operating_profit: 10, depreciation_amortisation: 5, profit_to_owners: 6, dividends_paid: 3 });

  it('works out an annual period from its own flows and balances', () => {
    const { basis, values } = ratios(fy, [fy]);
    assert.equal(basis, 'annual');
    assert.equal(values.operating_margin, 0.1);
    assert.equal(values.roe, 0.12);
    assert.equal(values.net_debt, 30);
    assert.equal(values.net_debt_ebitda, 1);
    assert.equal(values.payout_ratio, 0.5);
    assert.equal(values.quick_ratio, 0.375);
  });

  it('uses the last twelve months for a half-year when the annual and prior half are saved', () => {
    const { basis, values } = ratios(h1, [h1, fy, priorH1]);
    assert.equal(basis, 'ltm');
    assert.equal(values.operating_margin, r4(12 / 110), 'margins stay on the half\'s own figures');
    assert.equal(values.roe, r4((12 + 7 - 6) / 110), 'LTM profit = annual + this half - prior half');
    assert.equal(values.net_debt_ebitda, r4(30 / (20 + 12 - 10 + 10 + 5 - 5)));
  });

  it('leaves out full-year ratios for a half-year without the periods to build them', () => {
    const { basis, values } = ratios(h1, [h1, fy]);
    assert.equal(basis, null);
    assert.equal(values.operating_margin, r4(12 / 110));
    assert.equal(values.current_ratio, 0.5);
    assert.ok(!('roe' in values) && !('net_debt_ebitda' in values) && !('payout_ratio' in values));
  });

  it('gives no debt multiple on negative EBITDA', () => {
    const loss = p('2026-02-28', 'annual', { operating_profit: -30, depreciation_amortisation: 10, borrowings_non_current: 50, cash: 20 });
    assert.ok(!('net_debt_ebitda' in ratios(loss, [loss]).values));
  });
});
