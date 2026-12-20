# QA — history-tabs (ADR-013)

- Browser test extended: Filings selected by default with the feed > 100px tall; Key figures hides feed and chips,
  shows group headings, row order, links, dash for missing; ArrowLeft returns to Filings; exit from the figures tab
  restores the feed and chips; reopening the trust starts on Filings; no tab bar without figures.
- npm test: 163 tests, 160 pass, 0 fail, 3 skipped (DB-only). Browser suite 13/13.
- Visual check (1440×900, Merchants-like data, both tabs): filings fill the pane; table grouped and readable.
