# QA — history-layout
- `npm test`: 164 tests, 161 pass, 3 skipped, 0 fail.
- New assertions (frontend.test.js): Other row has no tag and carries the category tooltip; Half-year row keeps its pill; title "name TICKER" with LEI tooltip; chart label "Last 12 months: 4 filings"; back link hidden on desktop; status inside the filter row; tab count "· 4"; leaving history via sidebar "All trusts".
- Manual (Playwright screenshots, fake 90-filing history): 1910px history, bar click → April 2026 at top; 390px mobile (back link shown, tags under titles, chips wrap, count on its own line); 1910px main feed (date within 64rem).
- Not checked: dark theme screenshots; real NSM data on the live site; keyboard access to chart bars (mouse-only by design, headings remain the keyboard path).
