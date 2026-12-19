const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { wrapEmail, formatDateTime } = require('../lib/emailLayout');

describe('wrapEmail', () => {
  it('uses a fixed-width table shell (Outlook ignores max-width on divs)', () => {
    const html = wrapEmail({ headline: 'H', bodyHtml: '<p>B</p>' });
    assert.match(html, /<table[^>]*width="600"/);
  });

  it('includes an escaped, hidden preheader when given', () => {
    const html = wrapEmail({ headline: 'H', bodyHtml: '', preheader: '<b>x</b>' });
    assert.match(html, /display:none[^>]*>&lt;b&gt;x&lt;\/b&gt;</);
  });
});

describe('formatDateTime', () => {
  it('renders in UK time without seconds, regardless of server timezone', () => {
    // 09:03:35 UTC in September is 10:03 BST.
    assert.match(formatDateTime('2026-09-28T09:03:35Z'), /^28 Sept? 2026, 10:03$/);
  });

  it('handles missing and invalid dates', () => {
    assert.equal(formatDateTime(null), 'Unknown date');
    assert.equal(formatDateTime('nope'), 'Unknown date');
  });
});
