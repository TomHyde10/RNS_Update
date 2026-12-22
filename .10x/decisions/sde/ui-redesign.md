# SDE — ui-redesign (ADR-038)
- 2026-12-22, step 1: `updateIndex` in `lib/prices.js` stores `FTAS.INDX` after each price update (5 years once, then new
  days). Its dates or its error show under Closing prices in Background jobs. `missingDays` ignores `%.INDX`.
- Unverified until deployed: that EODHD serves the code on the user's plan.
- Step 2: `lib/market.js` (returns, beta, group averages); trusts leave the factor ranks.
- Step 3: `starred` column, `/api/chart`, `/api/years`.
- Step 4: `index.html`, `style.css` and the page code in `app.js` rewritten; `chart.js` new; Archivo served by the app.
- Differences from the spec: cash conversion is left out for companies without a revenue line (banks).
- Gone with the old pages: filings-per-month bars, the day's move on filing rows, "Updated hh:mm", the sidebar's
  remove button (now only in Edit companies). Trusts' routine filings are hidden too unless asked for.
- Known limits: chart dots a few days apart overlap until zoomed; a tab open from before the deploy saves without stars.
