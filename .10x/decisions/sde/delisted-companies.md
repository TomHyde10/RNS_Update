# SDE: delisted-companies (ADR-048)
- `config/delisted.js` (draft), `lib/delistedStore.js`, `updateDelisted()` in `lib/prices.js`, `copyCode`/`deleteCode` in
  `lib/priceStore.js`, the month cut-off in `lib/factorHistory.js`, `/api/delisted`, `renderDelisted()` in `app.js`.
- Drafted from the FCA archive: 29 headline searches and about 100 names, each checked against its own filings. Last trading
  days come from the notices (comments mark the approximate ones). Tickers and sectors are from memory: check them.
- Left out: funds, AIM shares, companies still trading under a new parent or venue in London (Ashtead, Wise, Ferguson), and
  suspended ones that may return (Ferrexpo, Petra, Grit).
- Not checked live: EODHD's de-listed London coverage. A company without prices is shown as not counted, with the reason.
- A drafted company still on the watchlist counts as an active one until it is moved.
