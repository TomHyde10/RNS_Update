# SDE: valuation (ADR-041)
- `lib/valuation.js` (inputs, multiples), `statementsStore.valuationLines`, P/B and market value in `lib/factors.js`,
  the Valuation tab and P/B column in `app.js`. No schema change; nothing to rebuild.
- Lines are picked by tag and label patterns, checked by eye on 58 companies' latest reports. A new own tag can be missed
  (blank) or, less likely, wrongly counted.
