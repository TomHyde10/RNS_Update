// Checks each live European source by hand (ADR-041): node scripts/check-eu-sources.js [--documents]
// Finds one known company per country, lists its last 13 months of reports, and with --documents reads the newest
// annual and half-year one. Makes real requests, a second apart; not part of npm test.
const { checkCompany, fetchItems, loadDocument } = require('../lib/euFilings');

const COMPANIES = [
  { country: 'FR', lei: 'IOG4E947OATN0KJYSD45', source_id: 'RS00001689' }, // LVMH
  { country: 'NL', lei: '724500Y6DUVHQD6OXN27', source_id: 'ASML Holding N.V.' },
];

(async () => {
  let bad = 0;
  for (const c of COMPANIES) {
    try {
      console.log(`\n${c.country}:`, JSON.stringify(await checkCompany(c.country, c)));
      const { items, error } = await fetchItems(c, new Date(Date.now() - 400 * 86400000));
      if (error) throw new Error(error);
      for (const i of items) console.log(`  ${i.publication_date} | ${i.type} | ${i.period_end} | ${i.language} | ${i.headline}\n    ${i.html_link}`);
      for (const type of ['Annual Financial Report', 'Half-year Financial Report']) {
        const item = items.filter((i) => i.type === type).sort((a, b) => b.publication_date.localeCompare(a.publication_date))[0];
        if (!item) throw new Error(`no ${type} in the last 13 months`);
        if (!process.argv.includes('--documents')) continue;
        const doc = await loadDocument(item.html_link);
        console.log(`  read: ${item.headline}:`, doc.esef ? `${doc.lei} period ${doc.esef.period_end}, ${Object.keys(doc.esef.statements).join(', ')}` : `${doc.text.length} characters`);
      }
    } catch (err) {
      bad++;
      console.log(`  FAILED: ${err.message}`);
    }
  }
  process.exitCode = bad ? 1 : 0;
})();
