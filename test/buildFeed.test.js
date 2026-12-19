const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildRssFeed } = require('../lib/buildFeed');

describe('buildRssFeed', () => {
  it('keeps only the newest 200 items, newest first', () => {
    const day = 86400000;
    // Oldest first on purpose: the feed must sort, not trust input order.
    const reports = Array.from({ length: 250 }, (_, i) => ({
      title: `R${i}`, company: 'C', category: 'Other', url: `https://example.com/${i}`,
      publishedAt: new Date(Date.UTC(2026, 0, 1) + i * day).toISOString(),
    }));
    const xml = buildRssFeed({ reports, feedUrl: 'https://x/feed', siteUrl: 'https://x/', title: 'T', description: 'D' });
    const titles = [...xml.matchAll(/<title>[^<]*?(R\d+)[^<]*<\/title>/g)].map((m) => m[1]);
    assert.equal(titles.length, 200);
    assert.equal(titles[0], 'R249');
    assert.equal(titles[199], 'R50');
  });
});
