// Key figures validation, FCA URL rule and HTML to text (ADR-012).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { isFcaArtefactUrl, htmlToText, title, validateFigures } = require('../lib/figures');

const URL_OK = 'https://data.fca.org.uk/artefacts/NSM/RNS/8bccfe16-c526-447f-9e72-e2b7a80e29d0.html';

describe('isFcaArtefactUrl', () => {
  it('accepts FCA artefact links only', () => {
    assert.equal(isFcaArtefactUrl(URL_OK), true);
    for (const bad of [
      'http://data.fca.org.uk/artefacts/NSM/RNS/x.html',
      'https://data.fca.org.uk.evil.com/artefacts/x.html',
      'https://evil.com/?https://data.fca.org.uk/artefacts/x.html',
      'https://data.fca.org.uk:8443/artefacts/x.html',
      'https://user:pw@data.fca.org.uk/artefacts/x.html',
      'https://data.fca.org.uk/search',
      'https://data.fca.org.uk/artefacts/../search',
      'file:///etc/passwd',
      '',
      null,
    ]) assert.equal(isFcaArtefactUrl(bad), false, String(bad));
  });
});

describe('htmlToText', () => {
  it('strips tags, scripts and styles, decodes entities, keeps line breaks', () => {
    const html = '<html><head><title>T</title><style>p{}</style></head><body><script>alert(1)</script><p>NAV &pound;1.23&nbsp;per share</p><table><tr><td>A</td><td>&#8364;5</td></tr></table></body></html>';
    assert.equal(htmlToText(html), 'NAV £1.23 per share\nA\t€5');
    assert.equal(title(html), 'T');
  });

  it('reads a real FCA filing page', { skip: !fs.existsSync(path.join(__dirname, 'fixtures', 'shell-dividend.html')) }, () => {
    const text = htmlToText(fs.readFileSync(path.join(__dirname, 'fixtures', 'shell-dividend.html'), 'utf8'));
    assert.match(text, /US\$0\.3906 per ordinary share/);
    assert.doesNotMatch(text, /<[a-z]/i);
  });
});

describe('validateFigures', () => {
  const base = { filing_url: URL_OK, period_end: '2026-06-30', period_type: 'half-year' };

  it('accepts core figures for the kind plus extras', () => {
    const { row, error } = validateFigures({ ...base, figures: { nav_per_share: { value: 512.3, unit: 'p' }, discount: { value: -6.1, unit: '%' } }, extras: [{ name: 'Net assets', value: 1450, unit: '£m' }] }, 'trust');
    assert.equal(error, undefined);
    assert.deepEqual(row.figures.discount, { value: -6.1, unit: '%' });
    assert.deepEqual(row.extras, [{ name: 'Net assets', value: 1450, unit: '£m' }]);
  });

  it('takes the MCP list form and plain unit codes, storing the symbols', () => {
    const { row } = validateFigures({ ...base, figures: [{ id: 'nav_per_share', value: 561, unit: 'p' }, { id: 'discount', value: -4.2, unit: 'pct' }], extras: [{ name: 'Net assets', value: 830, unit: 'GBPm' }] }, 'trust');
    assert.deepEqual(row.figures, { nav_per_share: { value: 561, unit: 'p' }, discount: { value: -4.2, unit: '%' } });
    assert.deepEqual(row.extras, [{ name: 'Net assets', value: 830, unit: '£m' }]);
    assert.match(validateFigures({ ...base, figures: [{ id: 'gearing', value: 1, unit: 'pct' }, { id: 'gearing', value: 2, unit: 'pct' }] }, 'trust').error, /twice/);
    assert.match(validateFigures({ ...base, figures: 'nav 561' }, 'trust').error, /list of/);
  });

  it('uses the company list for companies', () => {
    assert.ok(validateFigures({ ...base, figures: { revenue: { value: 1, unit: '$m' } } }, 'company').row);
    assert.match(validateFigures({ ...base, figures: { nav_per_share: { value: 1, unit: 'p' } } }, 'company').error, /Unknown figure "nav_per_share"/);
    assert.deepEqual(Object.keys(validateFigures({ ...base, figures: [{ id: 'revenue_reserve_per_share', value: 20.3, unit: 'p' }, { id: 'shares_bought_back', value: 4.4, unit: 'GBPm' }] }, 'trust').row.figures), ['revenue_reserve_per_share', 'shares_bought_back'], 'ADR-014 trust ids');
    assert.match(validateFigures({ ...base, figures: { revenue: { value: 1, unit: '£m' } } }, 'trust').error, /Unknown figure "revenue"/);
  });

  it('rejects bad values, units, dates, types, URLs and empty saves', () => {
    const fig = (f) => validateFigures({ ...base, figures: { eps: f } }, 'company').error;
    assert.match(fig({ value: '12', unit: 'p' }), /numeric value/);
    assert.match(fig({ value: NaN, unit: 'p' }), /numeric value/);
    assert.match(fig({ value: 1, unit: 'pounds' }), /unit/);
    assert.match(validateFigures({ ...base, period_end: '2026-02-30', figures: { eps: { value: 1, unit: 'p' } } }, 'company').error, /period_end/);
    assert.match(validateFigures({ ...base, period_end: '2999-01-01', figures: { eps: { value: 1, unit: 'p' } } }, 'company').error, /period_end/);
    assert.match(validateFigures({ ...base, period_type: 'monthly', figures: { eps: { value: 1, unit: 'p' } } }, 'company').error, /period_type/);
    assert.match(validateFigures({ ...base, filing_url: 'https://example.com/x', figures: { eps: { value: 1, unit: 'p' } } }, 'company').error, /filing_url/);
    assert.match(validateFigures({ ...base }, 'company').error, /at least one/);
  });

  it('limits extras', () => {
    const extra = (name) => ({ name, value: 1, unit: '%' });
    assert.match(validateFigures({ ...base, extras: Array.from({ length: 21 }, (_, i) => extra(`x${i}`)) }, 'trust').error, /at most 20/);
    assert.match(validateFigures({ ...base, extras: [extra('A'), extra('a')] }, 'trust').error, /twice/);
    assert.match(validateFigures({ ...base, extras: [extra('x'.repeat(61))] }, 'trust').error, /1 to 60/);
  });
});
