# RNS Update

A UK stock screener for one person. It reads companies' filings from the FCA's **National Storage Mechanism** (NSM),
works out growth, value, momentum and accruals, ranks the companies, and builds a model portfolio from the best. It also
follows investment trusts and emails you about new filings.

One Node server (`server.js`), Postgres, and a page with no build step. Live on Northflank. What is planned next:
[ROADMAP.md](ROADMAP.md). Why things are as they are: `.10x/adrs/`, named here as ADR-0xx.

- [Features](#features)
- [Quick start](#quick-start)
- [How the figures are worked out](#how-the-figures-are-worked-out)
- [What runs when](#what-runs-when)
- [Settings](#settings)
- [Claude (MCP)](#claude-mcp)
- [The FCA search](#the-fca-search)
- [Deploying](#deploying)
- [Testing](#testing)
- [Known limits](#known-limits)

## Features

Everything the app does. If it isn't in this table, it isn't in the app.

| Feature | What it is for | Files |
|---|---|---|
| **Companies** | Shortlist (starred), companies with new filings, and a table for each sector, trusts and your own groups | `app.js` |
| **Company page** | Price chart with filings marked on it, the latest day's trading against its 5, 30 and 90 day averages, filings, statements, valuation, factors, five years of history | `app.js`, `chart.js` |
| **Screener** | Every eligible company by combined score; filters, factor weights, CSV | `app.js`, `score.js` |
| **Portfolio** | Up to 40 holdings built from the screener, a proposal each month, a check on every new company, trades and costs, the track record, dividends that don't match their announcement. Never trades | `lib/portfolio.js`, `portfolioStore.js`, `portfolioChecks.js`, `dividendCheck.js` |
| **Filings** | Everything filed, by type, group and period; routine ones hidden unless ticked | `lib/fetchReports.js`, `cacheStore.js` |
| **Indices** | A FTSE All-Share tracker fund, and every company's beta against it | `lib/market.js` |
| **Email digests** | New filings on a schedule, results from companies held, and holdings that can't be kept | `lib/sendDigest.js`, `digestScheduler.js`, `subscriptionStore.js`, `emailLayout.js` |
| **Watchlist** | Add by name or LEI, rename, pause, sector, group, ticker; import and export | `lib/watchlistStore.js`, `seenStore.js`, `config/` |
| **De-listed companies** | Counted in past months, so the past looks less rosy, once Claude has read their reports; off until switched on in Edit companies | `lib/delistedStore.js`, `config/delisted.js` |
| **Statements** | Each annual and half-year report's three statements as printed, read by Claude and graded 1 to 3. The first 1,547 are in `data/statements.json.gz`, loaded once, and the untagged annual reports and half-years in `data/statements-untagged.json.gz` | `lib/reportedStatements.js`, `esefText.js`, `statementsStore.js`, `buildLogStore.js` |
| **Half-year figures, share counts** | Bring the annual figures up to date | `lib/halfYear.js`, `shareCount.js`, `politeFetch.js` |
| **Factors** | Figures, ranks, eligibility and month-end history | `lib/factors.js`, `valuation.js`, `factorHistory.js` |
| **Prices** | Daily closes, volumes, splits, exchange rates | `lib/prices.js`, `priceStore.js` |
| **Data integrity, Background jobs** | What is missing, failed or waiting for Claude to read, with buttons to fetch or pause | `lib/integrity.js`, `backgroundJobs.js` |
| **Claude connection** | Claude can read all of this, and save trust figures and statements | `lib/mcpServer.js`, `figures.js`, `figuresStore.js`, `pdfText.js` |

Also there: `lib/basicAuth.js` (login), `db.js` (Postgres), `secretFiles.js`, `ticker.js`.

Removed on 22 December 2026 (ADR-056): push notifications, RSS, encrypted links, French and Dutch filings.

**Getting about.** Press `/` to search companies and headlines. The address keeps the page and its filters, so bookmarks
and Back work. Opening a filing marks it seen; "new" means published since this browser's first visit.

## Quick start

```
npm install
npm start
```

Open <http://localhost:3000>. Nothing needs setting to look at filings. `DATABASE_URL` and `EODHD_API_KEY` bring the rest:
without a database the watchlist stays in the browser and there are no factors, portfolio or digests.
`config/watchlist.js` fills an empty watchlist once.

## How the figures are worked out

**Factors** (operating companies only). Each figure is ranked 0 to 100 against every company, whatever its sector, 100
being best. A factor is the average of its figures' ranks, ranked again (ADR-057).

| Factor | Figures |
|---|---|
| Growth | Return on assets, on capital and on equity; growth in EPS (one and three years), sales, cash from operations and dividends |
| Value | Earnings, cash from operations, dividends and equity, each / market value; EBITDA / enterprise value |
| Momentum | Return with dividends over 12 months less the last one, and over 6 months; the two-day move after results |
| Accruals | (Profit less cash from operations) / total assets, lower being better; shares directors bought less sold in the market over six months / shares in issue |

- **Left out where they mean little**: for Financials, anything on assets, cash flow or enterprise value; for Real Estate,
  profit less cash (revaluations). A factor needs two figures; accruals needs profit less cash,
  so those two sectors have no accruals rank (ADR-060).
- **Cash from operations** is after rent, which IFRS 16 counts as repaying a debt.
- **Directors' dealings** are read from their notices. Share plans, awards, options and sales to pay tax don't count.
- **Score**: the average of growth, value, momentum and accruals. Growth, value and momentum are needed (ADR-051); without
  accruals it is the average of those three.
- **Eligible**: accounts under 18 months old and readable, a price in the last 10 days, a known share count, no compulsory
  redemption, at least £100m market value and £250,000 traded on a middling day (ADR-048). The page says what failed.
- **Read twice**: an annual or half-year report counts once two readings, each by a session that hasn't seen the other, agree on every
  figure. Where they differ a third settles it, or you do in **Background jobs** (ADR-070).
- **Checks**: equity against assets less liabilities, dividends against the price data, shares against the accounts, the length of
  the period, and any value or accruals figure far beyond the rest. What fails is marked "check" beside the score and said on
  the company's page; the score stays (ADR-066). Dividends that don't match are taken from the price data instead (ADR-067). A report
  whose figures disagree with the company's other reports, or that was read only once, is marked too (ADR-070).
- **Earnings** are as reported in the tagged annual report, brought up to the latest twelve months from the half-year
  report where its figures pass their checks (ADR-046), Claude's reading of it before the page reader's (ADR-063). EPS is basic, from continuing operations where tagged.
- **Recalculated** whenever a figure behind the scores or the list of companies changes, past months included (ADR-063).
- **Shares** come from the latest Total Voting Rights announcement, else from profit / EPS (ADR-048).
- **Enterprise value** leaves pensions out.
- **Prices** are closes adjusted for splits. Returns in the ranks count dividends; the 1- and 5-year returns shown don't. A pence price EODHD gives in pounds is put right (ADR-055). Dividends it has wrong are listed with the announced amount in `DIVIDEND_FIXES` in `lib/priceStore.js`; add those the Portfolio page lists under **Dividends to check** (ADR-059).
- **Beta** is on weekly moves over up to two years; adjusted beta is 0.67 x beta + 0.33.

**Portfolio** (ADR-058): bought at a score of 90 or more, sold below 50, at most 40 companies and 5% in one. Size follows the
score and doubles over a year of holding. Each sector stays within 10 points of its part of the market. Costs are 0.5% stamp
duty on purchases and 0.25% a trade. A proposal appears after the first trading day of each month. You pass or reject every
new company, then accept; nothing is saved until you do, and a saved month never changes. The rules used until the end of
2026 (25 equal parts, quarterly) carry on beside it on paper, to compare. The record is after costs and counts dividends from the ex-date, spent at the next rebalance (ADR-053, ADR-054, ADR-057).

**Statement grades** (ADR-045): 1 passed every check, 2 needs checking, 3 couldn't be read. 1 doesn't mean it is right.

## What runs when

UK time. `BACKGROUND_JOBS=0` turns it all off.

| When | What |
|---|---|
| Startup; 07:15 and 13:15 on weekdays | New filings for every company, behind a splash screen; then prices, dividends and splits (weekly), exchange rates and the fund; then factors. "As they occur" digests go out |
| Startup and 02:30 daily | The list of reports waiting for Claude, dividends of companies held against their announcements, share counts, half-year figures, directors' dealings, de-listed companies, factor history |
| Every 5 minutes | Daily and monthly digests that are due |

- A new annual report reaches the screener only once Claude has read it twice, blind: ask Claude to "read the reports waiting".
  **Background jobs** lists them.
- A price run stops at 2,000 EODHD calls and carries on next time. The first run fetches five years.
- At most 8 FCA searches run at once. When the FCA throttles, all of them wait 15 seconds to 2 minutes.

## Settings

All optional. Each can also be a file of that name in `/etc/secrets` (or `SECRET_FILE_DIR`).

| Variable | For |
|---|---|
| `DATABASE_URL` | Postgres: nearly everything. `DATABASE_SSL_CA` for a private certificate; `DATABASE_SSL_VERIFY=false` as a last resort |
| `EODHD_API_KEY` | Prices. Needs bulk downloads, so not the free plan |
| `APP_USERNAME`, `APP_PASSWORD` | A login on everything but `/mcp`. Without a password the app is open to anyone with the address |
| `RESEND_API_KEY`, `NOTIFY_EMAIL_FROM`, `NOTIFY_EMAIL_TO` | Digests. Without `APP_PASSWORD` they go to `NOTIFY_EMAIL_TO` only |
| `APP_URL` | A link back to the app in each digest |
| `MCP_TOKEN` | Claude's connection. A long random value |
| `MCP_ALLOW_WRITES` | `1` lets Claude save statements and trust figures, and add companies |
| `MCP_ALLOWED_IPS` | Who may call `/mcp`. Anthropic's addresses unless set; `any` turns it off |
| `BACKGROUND_JOBS`, `PORT` | `0` stops the jobs; the port is 3000 unless set |

## Claude (MCP)

`POST /mcp`, with the token as `Authorization: Bearer <MCP_TOKEN>`. Each tool describes itself to Claude.

| Tools | For |
|---|---|
| `list_companies`, `find_company`, `add_company`* | The watchlist |
| `search_reports`, `get_document` | Filings, and one filing as text (PDFs too; long ones in parts, or from a phrase with `find`) |
| `get_factors`, `get_prices`, `get_portfolio` | Ranks and score, closes, and the portfolio. Claude can't check a purchase or accept a rebalance |
| `get_statements`, `get_statement_grades`, `get_extraction_plan`, `get_build_log`, `save_statements`* | Statements as printed, the reports still to be read, and saving what Claude reads |
| `get_figures`, `save_figures`* | Key figures from trusts' reports (ADR-012, ADR-014) |

\* only with `MCP_ALLOW_WRITES=1`. Saving figures again for a filing replaces what was there; statements change only when two readings agree.

## The FCA search

The NSM has no documented API. This request was copied from the FCA site's own search, so it can change without notice.
Look here first if filings stop arriving (`fetchForLei` in `lib/fetchReports.js`).

```
POST https://api.data.fca.org.uk/search?index=nsm-search

{ "from": 0, "size": 100, "sort": "submitted_date", "sortorder": "desc",
  "criteriaObj": {
    "criteria": [
      { "name": "company_lei", "value": ["", "<LEI>", "disclose_org", "related_org"] },
      { "name": "latest_flag", "value": "Y" } ],
    "dateCriteria": [
      { "name": "publication_date", "value": { "from": "<iso>", "to": "<iso>" } },
      { "name": "submitted_date", "value": { "from": "<iso>", "to": "<iso>" } } ] } }
```

- The answer is a raw Elasticsearch result (`hits.hits[]._source`). `download_link` is relative to
  `https://data.fca.org.uk/artefacts/`. A few filings have `html_link` instead.
- One company a request; several at once is untested. The first value is a company name, used for the name search.
- 1,000 filings a page, and none past 10,000: then it starts again from the oldest date seen.
- A refresh asks for what is new since two days before the last one. If any page fails, nothing is saved for that company.
- NAV announcements and takeover dealing forms are dropped as they arrive (`EXCLUDED_TYPES`).
- One company failing doesn't fail the rest; the page says which couldn't be checked.

## Deploying

Northflank deploys each merge to `main`. To set it up again: a combined service on this repository (Buildpack, or the
`Dockerfile`), a public HTTP port **3000** (Northflank doesn't set `PORT`), a PostgreSQL addon with its `DATABASE_URL`
linked to the service, and the settings above. Tables are created by themselves.

**Backups** are the Postgres addon's own: daily native dumps at 03:00 UTC kept 30 days, weekly on Sunday at 03:30 kept 90.
Take one by hand before changing data by hand. Restore one into a new, temporary addon once, to prove it works.

These can't be rebuilt, so check they are in the restored copy: **`portfolio_rebalances`**, `portfolio_checks`, `watchlist_companies`,
`delisted_companies`, `filing_figures`, `notification_subscriptions`, `seen_reports`. Everything else comes back from the
FCA and EODHD, slowly. `push_subscriptions`, `eu_documents`, `gilt_plans` and `nsm_cache` belong to removed features and are
no longer used.

## Testing

```
npm test
```

Node's own test runner; the page is tested in a real browser against a fake FCA. Database tests are skipped unless
`TEST_DATABASE_URL` names a **disposable** database, and then need `--test-concurrency=1`, as they share tables.

## Known limits

- Earnings are as reported, so one-offs move P/E and growth. There are no forecasts.
- Tagged accounts begin around 2022. The watchlist was chosen today, so past ranks flatter the past.
- Default sectors (`config/sectors.js`) and tickers (`config/tickers.js`) were set by hand.
- Nothing goes back more than 5 years on the page; filings are kept for 8.
- Shares priced in dollars or euros have betas that include currency moves.
- A digest's keyword looks at a filing's headline, not its text.
