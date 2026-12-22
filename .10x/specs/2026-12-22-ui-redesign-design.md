# UI redesign: research workspace, shortlist, indices and betas — design

**Date:** 2026-12-22
**Status:** Approved by the user 2026-12-22, with one change: the FTSE All-Share is the only index (ADR-038)
**Feature slug:** `ui-redesign`
**Mockup:** https://claude.ai/artifact/1DEb8U7qYUrX5QNAAHqkkb (version "Less crowded: key information first").
The mockup sets the look and layout. Where it and this spec differ (section 2), this spec wins.

## 1. Goal
The app centres on companies, not on the filings feed. Each page opens with key information only; detail is one
click away. New: a shortlist, a chart that zooms and moves over five years, an Indices section, and betas.

### Decided with the user
- Research workspace layout. Investment trusts are one group among the others, not a separate mode.
- Filings on the price chart are dots; hovering shows the report type.
- Year-on-year growth is an option on the financials table and moves nothing when switched on.
- No factor analysis for trusts.
- 1, 3 and 5-year chart with a group average; operating margin and cash conversion; a shortlist.
- Indices section used for beta and adjusted beta. FTSE All-Share only (user, on approving this spec).
- Less crowded: key information first.

## 2. Where the app will differ from the mockup
| Mockup | App | Why |
|---|---|---|
| Trust pages have no financial figures | Trusts with saved key figures get a **Financials** tab | The live app already shows them (ADR-012, ADR-014); the mockup left them out by mistake |
| "12-month return" column holds the momentum measure, which skips the latest month (Tesco +25%) | The column is the plain **1-year return** (Tesco +20%), matching the chart | Two different "one-year" figures for one company. The 12-1 month figure stays on the Factors tab under that name |
| "New since Monday 18:00" and "You were last here on Monday" | Heading is **New**, with the count and "Mark all as seen" | The app records which filings were seen, not when you last visited. The existing rule stays |
| Three indices, with a list to pick from; three betas per company | FTSE All-Share only: no index list, one beta | User's change on approval |
| Sectors only in the left list | Your own groups (Edit companies) are listed below the sectors, when any exist | Otherwise the group filter would be lost |
| Note about Tesco's 53-week year | Left out | The app can't tell a 53-week year from the filing data |

## 3. Pages

### Navigation
- Top bar: Companies, Filings, Indices; search; Alerts; Settings.
- Alerts: email digests, push, RSS feed of the current view.
- Settings: theme, Edit companies, Background jobs, Diagnostics, and the CSV downloads.
- Search matches company names, tickers and headlines. Enter on a company opens it.
- The Trusts/Companies switch, the Screen button and the resizable sidebar go.

### Companies
- **Overview (start page):** Shortlist, then New (companies with unseen filings). Columns: company, price, day, latest
  filing, date. "Add a company" top right. With an empty shortlist, one line says how to star a company.
- **Left list:** Overview, Shortlist, the 11 sectors, No sector (only if any), Investment trusts, your own groups (only
  if any), All companies. Trusts appear under Investment trusts, not Financials.
- **Sector table:** company, price, day, value, growth, momentum. "More columns" adds earnings momentum, P/E, 1-year
  return, adjusted beta and latest filing. Any column sorts. The choice is remembered in the browser.
- **Investment trusts table:** company, price, day, 1-year return; more: 5-year return, adjusted beta, latest filing.
- **Shortlist table:** as Investment trusts, since it can mix both kinds.
- **All companies and your own groups:** company, price, day, latest filing.

### Company page
- Header: name, star, ticker, sector (a link to its group), latest close and day move.
- **Overview:** the chart; key figures; the latest three filings of any type that isn't routine.
  - Companies: P/E, EPS growth, operating margin, adjusted beta. Trusts: 1-year return, 5-year return, adjusted beta.
  - A figure that can't be calculated is left out, not shown as zero.
- **Filings:** the company's history with type and period filters and the routine-filings option, as now.
- **Financials:** companies: five-year table (section 6), then the income statement, balance sheet and cash flow, folded,
  with the existing filing picker. Saved key figures, for either kind, show here too. No data, no tab.
- **Factors** (companies only): the measures, ranks and dates used, as now, then beta, adjusted beta and explained by index.

### Filings
- One list for companies and trusts together, by day: time, company, type, headline. Unseen filings are marked.
- Left list: filing types. The two existing type lists merge into one: Results, Trading updates, Dividends, Deals,
  Board, Portfolio, Other.
- Menus: period, and group. "Show routine filings" goes at the foot of the left list.
- As now, long lists draw in batches of 300.

### Indices
- One page, the FTSE All-Share: level and day move, the chart, and the five highest and five lowest adjusted betas.
- "Show all" gives a sortable table: company, group, beta, explained by index, adjusted beta.
- "How beta is worked out" is folded underneath.

### Phones
Single column; the left list becomes a menu. Tables show the first columns only and never scroll sideways, except the
financial tables. "More columns" isn't offered. Companies are starred from their own page.

### Addresses and saved links
- `?trust=<LEI>` still opens a company, so links in old emails and bookmarks work. `?view=screen` opens Companies.
- New: `?view=filings`, `?view=indices`, `?group=<name>`, `?tab=<name>`. Back and Forward work throughout.

## 4. Chart
- 1Y, 3Y, 5Y; + and −; drag to move; pinch or Ctrl+scroll to zoom; sideways scroll moves it. Plain scroll moves the page.
  Keyboard: arrows move, + and − zoom. Closest view: 14 trading days.
- One dot per filing day, results, trading updates, dividends, deals and board changes only. Hover, focus or tap shows
  the type and date; clicking opens the filing. Several filings on a day share a dot and are listed.
- Compare menu: the group average and the FTSE All-Share. With one ticked, lines show % change since the first date
  shown. Lines differ by dash as well as colour.
- Closes are adjusted for splits up to the latest close. Dividends are not included; the page says so.
- **Group average:** equal weight, reset at the start of each month; a new listing joins the next month. Built from
  today's watchlist, so past years leave out companies that have since been removed or taken over, and so read
  a little high. The page says this under "About this chart".

## 5. Indices and beta

### Index prices
- FTSE All-Share from EODHD, code `FTAS.INDX`. The code comes from a third-party list, and your plan's access is **not
  confirmed**. Step 1 of the build settles both before anything depends on them.
- Stored in `price_closes` under that code. The first run takes five years; later runs ask from the day after the last
  stored close. One call a run, none when up to date.
- `missingDays` must ignore `%.INDX` as it does `%.FOREX`; otherwise an index close would hide a missing day of
  share prices.
- If the index isn't available, the Indices page and betas are left out and Background jobs shows the error. Nothing is
  substituted without asking. The alternative to discuss then is an index-tracking ETF listed in London.

### Beta
- Weekly returns from the last close of each Monday–Friday week, over the latest 104 complete weeks.
- A week counts only if the share and the index both have a close in it and in the week before. Fewer than 52 such
  weeks: no beta.
- Beta = covariance ÷ variance of the index. Adjusted beta = 0.67 × beta + 0.33. "Explained by index" = R².
- Split-adjusted, prices only. Calculated for every company and trust.
- Below 20% explained, the page says the beta is a rough guide.
- Known limit: the four listings priced in USD or EUR use their own currency, so their betas include currency moves.

### Returns
1-year and 5-year: latest close against the last close on or before the same date one or five years ago,
split-adjusted, without dividends. Blank if the company wasn't listed then.

## 6. Five-year table
- Revenue, operating profit, basic EPS, operating cash flow, dividends paid, operating margin (operating profit ÷
  revenue), cash conversion (operating cash flow ÷ operating profit). Latest year first.
- From the annual ESEF statements by IFRS concept, each year as first reported. EPS is on the same basis as the
  factors: continuing operations where tagged, restated for later splits.
- A row with no data is left out (banks have no operating profit). Margin and conversion are blank when operating
  profit is zero or negative.
- Growth compares with the prior-year column of the same report, so restated years compare like with like. For the two
  percentages it is the change in percentage points. Growth from a zero or negative base is blank.
- Growth fills space already reserved for it.

## 7. Factors: trusts removed
- Factor measures, ranks and the median market move cover operating companies only.
- **Effect:** momentum ranks in Financials will change, because 24 trusts leave that group. The results reaction
  shifts slightly everywhere, as the median move no longer includes trusts.
- MCP `get_factors`: trusts return returns and beta, with no ranks. Companies gain the same two fields.

## 8. Server and data
| Change | Where |
|---|---|
| `starred BOOLEAN NOT NULL DEFAULT false` on `watchlist_companies`, saved with the list as every other field is | `lib/watchlistStore.js`, `PUT /api/companies`, export/import |
| Index closes, `%.INDX` left out of `missingDays` | `lib/prices.js`, `lib/priceStore.js` |
| Betas, returns and group averages, calculated after each price update with the factor table and kept in memory | new `lib/market.js` (pure functions), called from `refreshFactors` |
| `GET /api/factors` rows gain `return_1y`, `return_5y`, `beta` | `lib/factors.js`, `lib/mcpServer.js` |
| `GET /api/chart?lei=` (without `lei`, the index): dates, split-adjusted closes, comparison series | `server.js` |
| `GET /api/years?lei=`: the five-year table | `server.js`, `lib/factors.js` |

- Only one database change, and it only adds a column. Going back is a revert; the column can stay.
- Five years of closes for 367 companies is about 480,000 rows. Averages are read one group at a time, so memory stays
  low. A failed calculation keeps the last good results, as factors do now.
- `/api/chart` and `/api/years` check the LEI format and answer only for companies on the watchlist. Both sit behind the
  existing sign-in.

## 9. Frontend
- Still plain HTML, CSS and JavaScript, no framework or build step. The chart goes in its own `chart.js`; `index.html`
  and `style.css` are rewritten; `app.js` keeps its data, saving and alerts code and loses the views it replaces.
- Archivo is served by the app, not from a font host. Light, dark and automatic themes stay.
- Kept as they are: the refresh splash screen, Background jobs, Diagnostics, Add and Edit companies, notifications.
  They take the new style only.

## 10. When something is missing or fails
- No database: no prices, factors, chart or indices, as now; filings and the browser-only watchlist still work.
- No price (Pacific Assets Trust): the company page shows filings and figures without a chart.
- A failed load shows a message with "Try again" in that section only.
- A failed star save puts the star back and says so.

## 11. Tests
- `test/market.test.js`: beta of an index against itself is 1, and of twice its moves is 2; weeks with gaps; under 52
  weeks; a split inside the window; average with a new listing and month reset.
- Prices: the index fetched once, then only new days; an index close doesn't hide a missing share-price day.
- Factors: trusts get no ranks and don't affect companies'. Five-year table: missing rows, negative base, split.
- Watchlist: a star is saved, exported and imported.
- Frontend: existing tests rewritten for the new pages, none dropped without its feature; plus chart zoom and move,
  compare, growth moving nothing, star, old `?trust=` links, phone width, keyboard use.

## 12. Build order
1. **Index prices only.** Pushed on its own, with your go-ahead; you check Background jobs for the FTSE All-Share.
2. Betas, returns, averages and trusts out of the factors, with MCP.
3. `starred`, `/api/chart`, `/api/years`.
4. The new pages, in one release: half-old, half-new would be worse than either.
5. README, ADR-038, notes. Full tests, then a phone, desktop, light and dark check.

## 13. Not included
"Reporting soon", trust NAV discount, dividends in returns, benchmark per trust, indices other than the FTSE All-Share,
alerts on the shortlist, saved screens, factor history.
