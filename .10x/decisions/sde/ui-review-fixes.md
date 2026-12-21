# UI review fixes 1-16 (2026-12-21)

Frontend only (index.html, app.js, style.css); no ADR: no change to data flow or APIs.

| # | Finding | Change |
|---|---|---|
| 1 | History counts disagree (chart 12 calendar months vs status 365 days) | Chart label is "Filings per month" with no count; its aria-label lists each month's count. The status line holds the one count. |
| 2 | Add dialog inputs unlabelled | Visible labels on search, LEI, display name and the paste box |
| 3 | 36 Tabs to the first filing | "Skip to filings" link, `#feed` takes focus |
| 4 | Group select unnamed in the compact sidebar | `aria-label="Group"` |
| 5 | Selected watchlist item not announced | No change: `aria-current="true"` was already set; the aria snapshot used in the review doesn't show it |
| 6 | LEI shown as a name | `displayName`: stored name, then FCA name, then ticker, then LEI. Edit companies shows it as the name placeholder; the sidebar doesn't repeat a ticker as the name |
| 7 | "← All trusts" hidden on desktop | Shown at every width |
| 8 | Small tap targets | ≤900px or coarse pointer: buttons, selects, chips, tabs, search, row links and icon buttons ≥44px |
| 9 | Native selects unlike chips | Period, group and statement filing selects use the chip border and radius |
| 10 | Add dialog hard to scan | "Add as" legend visible, section headings, search example follows the kind (Merchants Trust / Tesco) |
| 11 | Names truncated | Feed name column up to clamp(14rem, 22vw, 22rem); Edit companies card 820px, name field 14rem basis |
| 12 | Statements table on a phone | Tables in `.table-scroll`, which scrolls on its own below 900px; headings "Year to 31 Dec 2025" |
| 13 | ISO dates, uneven decimals | `shortDate` for statement headings and the jobs panel; each statement row uses the same decimals (max 2) |
| 14 | Default blue links | `a` uses `--accent` |
| 15 | Jobs panel copy | "1 company", heading "Failed", "up to date apart from N failed", seconds under a minute |
| 16 | Developer error text | `friendlyError`: network → "Can't reach the server…", NSM/FCA → "The FCA's filing service isn't responding…" |

Checked rendered (Playwright, en-GB): 1440 light and dark, 375 phone with touch; Add, Edit companies and jobs dialogs; server down on a company page. Frontend tests updated for the chart label, the visible back link, dates (tests run en-US) and row decimals.

Not done: 17-21 (push alert(), phone shortcut hint, headline repeats, notifications without DB, chart spacing). Edit companies still cuts the longest names ("JPMorgan UK Small Cap Growth & Income PL") because the LEI column keeps its width.
