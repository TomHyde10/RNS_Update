# SDE — ui-redesign (ADR-038)
- 2026-12-22, step 1: `updateIndex` in `lib/prices.js` stores `FTAS.INDX` after each price update (5 years once, then new
  days). Its dates or its error show under Closing prices in Background jobs. `missingDays` ignores `%.INDX`.
- Unverified until deployed: that EODHD serves the code on the user's plan.
