// Reads real filings the reader once got wrong and checks them against the printed report (ADR-039, ADR-044).
// Known wrong: HSX (its tags are hidden beside the printed number, so the bracket is missed).
// Usage: node scripts/esef-answers.js   (needs to reach data.fca.org.uk; one filing at a time, nothing is saved)
// Eurowag 2021, also wrong once, is tagged in whole euros and printed in thousands: the size check covers it
// (test/reportedStatements.test.js), not the reader.
const { readEsef } = require('../lib/esef');
const { columnFor } = require('../lib/factors');

const NSM = 'https://data.fca.org.uk/artefacts/NSM/';
// [ticker, link, [[statement, line label, year end, printed value]...], extra check]
const ANSWERS = [
  ['HSW', 'Portal/NI-000116728/NI-000116728_213800OC94PF2D675H41-2024-12-31.zip', [['income', /^Revenue/, '2024-12-31', 92], ['income', /^Basic/, '2024-12-31', 7.28]]],
  ['IPO', 'DirectUpload/NI-000143093/NI-000143093_213800HG22UM138WFG43-2025-12-31.zip', [['income', /^Basic/, '2025-12-31', 7.24], ['income', /^Basic/, '2024-12-31', -19.97]]],
  ['OSB', 'Portal/NI-000046805/NI-000046805_213800ZBKL9BHSL2K459-2021-12-31.zip', [['income', /^Impairment of intangible/, '2020-12-31', -7], ['cashflow', /^Purchases of property/, '2020-12-31', -7.5]]],
  ['LMP', 'Portal/NI-000053156/NI-000053156_213800OCERWWPQDURL87-2022-03-31.zip', [['cashflow', /^Financial arrangement fees/, '2021-03-31', -7.5]]],
  ['HSX', 'Portal/NI-000022109/NI-000022109_5493007JXOLJ0QCY2D70-2020-12-31.zip', [['income', /before tax/, '2020-12-31', -268.5], ['income', /^Basic/, '2020-12-31', -91.6]]],
  ['GYM', 'Portal/NI-000054506/NI-000054506_213800VCU9TBANZIN455-2021-12-31.zip', [['income', /^Loss before tax/, '2020-12-31', -47.2], ['cashflow', /^Loss before tax/, '2020-12-31', -47.2]]],
  ['SBRY', 'Portal/NI-000076667/NI-000076667_213800VGZAAJIKJ9Y484-2023-03-04.zip', [['income', /^Cost of sales/, '2022-03-05', -27514]]],
  ['EXPN', 'Portal/NI-000053062/NI-000053062_635400RXXHHYT1JTSZ26-2022-03-31.zip', [['income', /^Revenue$/, '2021-03-31', 5372]],
    (b) => /^Revenue$/.test(b.statements.income.lines.find((l) => l.kind !== 'heading').label) || 'the income statement does not start at Revenue'],
  ['DIA', 'Portal/NI-000073859/NI-000073859_2138001AD31KKD29Z495-2022-12-31.zip', [['balance', /^Total equity/, '2022-12-31', 68.7]],
    (b) => b.statements.balance.columns.length === 2 || `the balance sheet has ${b.statements.balance.columns.length} columns, not 2`],
  // Printed values from the companies' own PDFs (ADR-044).
  ['BOOT', 'Portal/NI-000074761/NI-000074761_213800H5873O9TC3XT22-2022-12-31.zip', [['income', /^Profit before tax/, '2022-12-31', 45595], ['balance', /^Inventories/, '2021-12-31', 235296]]],
  ['MACF', 'Portal/NI-000053127/NI-000053127_213800LVRYDERSJAAZ73-2021-12-31.zip', [['income', /^Basic/, '2021-12-31', 8.71], ['cashflow', /^Cash generated from operations/, '2020-12-31', 26294]]],
  ['ECOR', 'Portal/NI-000051096/NI-000051096_213800LXSV317746JZ71-2021-12-31.zip', [['income', /^Basic/, '2020-12-31', -13.23], ['cashflow', /^Finance income/, '2020-12-31', -149]]],
];

(async () => {
  let wrong = 0;
  for (const [ticker, link, values, extra] of ANSWERS) {
    const problems = [];
    try {
      const built = await readEsef(NSM + link);
      for (const [key, label, end, printed] of values) {
        const s = built.statements[key];
        const line = s && s.lines.find((l) => l.kind !== 'heading' && label.test(l.label));
        const got = line ? line.values[columnFor(s.columns, end)] : undefined;
        if (got !== printed) problems.push(`${key} ${label} ${end}: read ${got}, printed ${printed}`);
      }
      const more = extra ? extra(built) : true;
      if (more !== true) problems.push(more);
    } catch (err) { problems.push(err.message); }
    if (problems.length) wrong++;
    console.log(`${problems.length ? 'WRONG' : 'ok   '} ${ticker}${problems.map((p) => `\n      ${p}`).join('')}`);
  }
  process.exitCode = wrong ? 1 : 0;
})();
