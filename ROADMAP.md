# Roadmap: UK stock screener

**Goal:** a UK stock screener that reads each company's filings, ranks companies on value, quality, momentum and growth,
and builds a portfolio from the best of them.

**How:** extend this app, don't start again. Filings, statements, prices and three of the four factors are already here.
Still missing: figures safe to buy on, a quality factor, one combined score, a screener page, and the portfolio.

This file is the only plan. Tick a box when its check passes. `.10x/status.md` is history.

## 1. What the app does today

| Step | Feature | Where | For the screener |
|---|---|---|---|
| Collect | UK filings (FCA) | `lib/fetchReports.js`, `cacheStore.js` | Core |
| Collect | Daily closes, volumes, splits, FX, FTSE All-Share tracker fund (EODHD) | `lib/prices.js`, `priceStore.js` | Core |
| Read | Annual statements from tagged reports, graded 1 to 3 | `lib/esef.js`, `reportedStatements.js`, `statementsStore.js` | Core |
| Read | Half-year figures | `lib/halfYear.js` | Core |
| Calculate | Value, growth, momentum and earnings momentum ranks | `lib/factors.js` | Core |
| Calculate | P/E, EV multiples, dividend yield | `lib/valuation.js` | Core |
| Calculate | Month-end factor history; beta and returns | `lib/factorHistory.js`, `market.js` | Core |
| Show | Company pages, sector tables, shortlist, filings feed | `app.js`, `chart.js` | Core |
| Run | Nightly jobs, build log, data integrity | `lib/backgroundJobs.js`, `buildLogStore.js`, `integrity.js` | Core |
| Access | Claude connection (MCP) | `lib/mcpServer.js` | Core |
| Side | Investment trust pages and key figures saved by Claude | `lib/figures.js`, `figuresStore.js` | Frozen |
| Side | Email digests, push, RSS, encrypted links (about 1,080 lines) | `lib/sendDigest.js`, `digestScheduler.js`, `sendPush.js`, `buildFeed.js`, `viewToken.js` and others | Frozen |
| Side | French and Dutch filings (about 350 lines) | `lib/euFilings.js`, `filingsFR.js`, `filingsNL.js` | Frozen |

**Frozen** means it keeps working and its tests keep passing, but it gets no new work until Phase 5 is done. Nothing is
deleted without the owner's say.

## 2. Starting point (live data, 22 December 2026)

A statement rebuild was running at the time, so coverage may rise by itself. Measure again when Phase 1 starts.

| Measure | Now |
|---|---|
| UK operating companies | 343 |
| With a value rank | 283 (315 after Phase 1) |
| With value, growth and momentum ranks | 277 |
| Latest accounts over 18 months old | 23 |
| P/B under 0.05, all of them errors | 6: III, JDW, RAT, LIO, CSN, CAPD |
| Tests | 338: 325 pass, 13 skipped (no database), 0 fail |

**Those errors would be bought first.** A simple top 25 on value, growth and momentum includes four of the six. 3i shows a
market value of £259m because its report tags earnings of 539.4 *pence* as 539.4 *pounds*. The app works out share counts as
profit / EPS, so market value is 100 times too small. Its income statement is still grade 1.

## 3. Choices already made

Defaults, so work doesn't stop to ask. The owner can change any of them here.

| Choice | Default |
|---|---|
| Companies | UK operating companies on the watchlist. No trusts, no European companies |
| Size and trading | Market value at least £100m; median daily trading over 60 days at least £250,000 |
| Factors | Value, quality, momentum, growth: 25% each, ranked within sector |
| Value | P/B only, as decided in ADR-042 |
| Loss-making companies | Stay in the ranking; their growth rank may rest on sales alone |
| Earnings momentum | Shown, but outside the combined score |
| Portfolio | Long only, 25 holdings, equal weight, at most 6 from one sector |
| Rebalance | Quarterly. A holding stays until it falls out of the top 50, to limit trading |
| Costs | 0.5% stamp duty on purchases, plus 0.25% per trade for the spread |
| Trading | The app lists trades. It never places them |

## 4. Phases

Each phase is one branch and one merge, useful by itself. Do them in order.

### Phase 1: Figures safe to buy on

- [x] **1.1 Real share counts.** Read each company's latest "Total Voting Rights" filing (already in the filings cache) into
      a `share_counts` table: company, date, shares, link. New file `lib/shareCount.js`, run nightly with the half-years,
      using `politeFetch`. Where a company has several share classes, or the text is unclear, save nothing and keep today's
      method. Test on at least 20 saved real filings, including VTY, CPI, BP, SHEL and one with treasury shares.
- [x] **1.2 Use them.** In `lib/factors.js`, today's market value = share count x price, adjusted for splits since the filing.
      This also fills blanks where EPS can't give a count: BP and GLEN (EPS too small), AZN (wrong tag). Past months keep
      the EPS method, with 1.3's correction.
- [x] **1.3 Catch wrong EPS units.** Compare profit / EPS with the real count. About 100 or 1,000 times out: correct EPS and say
      so. Out by any other large amount: leave EPS blank. Report both as statement warnings, so the grade drops.
      Labels don't always say "pence" (LIO, CSN), so don't rely on them. Check BP too: two EPS lines, one per ADS.
- [x] **1.4 Read the large reports.** Eight companies' newest accounts are over the 60 MB limit: AAL, BT.A, DGE, HBR, HSBA,
      INCH, LGEN, LRE (72 to 255 MB). The FCA server accepts range requests, so fetch the zip's directory and only the
      report and its link files. Don't raise the limit: that risks the server's memory.
- [x] **1.5 "Can we trust it" check.** Each company gets `eligible: true`, or `false` with reasons: accounts over 18 months
      old, no share count or a mismatch, a grade 3 statement, latest price over 10 days old, a capital return the prices
      don't adjust for (TMIP), too small, or too thinly traded. Show the reasons on the company page. Only eligible
      companies are ranked in Phase 3.

Built 22 December 2026 (ADR-048). Changes from the plan: a missing announcement doesn't make a company ineligible if its
EPS gives a sound share count (about 40 have none), and "grade 3" means the income statement or balance sheet couldn't be read.

**Done when**, on live data (**passed 22 December 2026, 17:31 UTC: 315 value ranks, 274 eligible, no mismatches, all 42 large reports read**):
- the six errors above show a market value within 5% of share count x price, and no eligible company has a P/B under 0.05
- at least 310 of 343 companies have a value rank, or a stated good reason not to (such as negative equity)
- genuine extremes are **not** excluded as errors: VTY and CPI really fell about 75% in a day, and PTEC really paid a very
  large dividend

### Phase 2: Quality factor

- [x] **2.1 Inputs.** Add total assets, current liabilities and operating cash flow to `lib/factors.js` and `valuation.js`.
      Where total assets isn't tagged (TSCO, ITV, SVT, BT.A), use non-current + current assets.
- [x] **2.2 Measures**, each ranked within sector:

      | Measure | Formula | Found in a 40-company sample |
      |---|---|---|
      | Return on capital | operating profit / (total assets - current liabilities) | about 35 |
      | Cash return | operating cash flow / total assets | about 35 |
      | Balance sheet strength | equity / total assets | about 35 |

      Financials use return on equity alone, as the others mean little for banks. Gross margin is left out: only 26 of 40
      report gross profit.
- [x] **2.3 Show it.** Add `quality` to `FACTORS`, the Factors tab, sector tables, `get_factors` and the history (raise
      `HISTORY_VERSION`). Record it as an ADR.

Built 22 December 2026 (ADR-050). Changes from the plan: total assets is the larger of the tag and the sum, and
cash return replaces cash backing, which rewarded large losses.

**Done when** (**passed 22 December 2026, 17:37 UTC: 274 of 274 eligible ranked; the changed cash measure confirmed at 18:14 UTC, 275 of 275**)**:** at least 85% of eligible companies have a quality rank, and ten companies' figures, worked out by hand from
their statements, match.

### Phase 3: Combined score and screener page

- [x] **3.1 Score.** Weighted average of the four ranks, then ranked 0 to 100 across all eligible companies. All four are
      needed: a missing factor is never treated as average. Pure function in `lib/factors.js`.
- [x] **3.2 Screener page.** A new top-bar section. One table of eligible companies: score, four ranks, sector, market value,
      P/B, P/E, 12-month return. Sort by any column; filter by sector, size and minimum rank; change the four weights; a
      link to excluded companies with reasons; CSV download. Settings live in the address bar.
- [x] **3.3 Claude.** Add score, quality and eligibility to `get_factors`.

Built 22 December 2026 (ADR-051). The top 25 has been read against the accounts; phone and keyboard checked.

**Done when** (**passed on live data 22 December 2026, 18:21 UTC**)**:** the page and `get_factors` give the same top 25, it works on a phone and by keyboard, and all 25 have been
checked by reading their figures, not just by tests.

### Phase 4: Portfolio

- [x] **4.1 Builder.** `lib/portfolio.js`, a pure function: ranked companies + current holdings + rules -> new holdings and
      trades. Tests: sector limit, the top-50 rule, too few eligible companies, a holding that becomes ineligible, ties.
- [x] **4.2 Store it.** One table of dated rebalances with holdings, prices, scores and rules. Past ones are never changed.
- [x] **4.3 Portfolio page.** Holdings with the reason for each, sector split, trades since last time, turnover and
      estimated cost. Enter an amount in pounds to get whole share numbers. CSV download.
- [x] **4.4 Quarterly run.** A proposal on the first trading day of January, April, July and October. It is saved only when
      the owner accepts it on the page.
- [x] **4.5 Claude.** A read-only `get_portfolio` tool.

Built 22 December 2026 (ADR-052). The quarterly run needs no scheduled job: a proposal appears once a new quarter has a
closing price.

**Done when** (**passed on live data 22 December 2026, 18:28 UTC; the owner saved the first portfolio at 18:41 UTC**)**:** the same inputs always give the same portfolio, every rule in section 3 holds on live data, and the first
portfolio is saved.

### Phase 5: Track record

- [x] **5.1** Portfolio value each day from the first saved portfolio, after costs, against the FTSE All-Share. Both without
      dividends, and labelled so.
- [x] **5.2** What each holding and sector added or lost.
- [x] **5.3** An alert, through the existing digest, when a holding becomes ineligible or publishes results.

Built 22 December 2026 (ADR-053). EODHD has no FTSE All-Share, so a tracker fund that reinvests dividends stands in
(ADR-054, the owner's choice). A hand calculation for 20 November to 21 December, with the first 25 companies at stored
prices, matched the builder and the record on every day and every holding.

**Done when** (**the same check on the saved portfolio waits for a month of prices, from 21 January 2027**)**:** a hand calculation for one
month matches the page.

### Later, only if the owner asks

- **Back-test.** Not possible honestly today. Companies that were taken over or went bust are missing, which flatters the
  past, and tagged accounts only start around 2022. De-listed companies can now be included (ADR-049), once their prices are checked. Until then,
  don't use the factor history to choose weights.
- Dividends in returns, forecasts, optimised weights, more UK companies, removing frozen features.

## 5. How to run it

Start a session with:

> Read ROADMAP.md and do the next unfinished phase.

For each phase, Claude:

1. Starts from the latest `main` and measures section 2 again through the MCP connection.
2. Does the tasks in order, with a test for each, committing after each one.
3. Runs all tests **with a database** (`TEST_DATABASE_URL`, local Postgres), so the 13 skipped ones run too.
4. Reviews its own changes, then checks new pages in a real browser on desktop and phone.
5. Ticks the boxes, updates section 2 and the README, and pushes the branch.
6. After the merge and deploy, checks "Done when" on live data. **The next phase waits for this.**

**It stops and asks only if:**
- a "Done when" check still fails after two different attempts
- something would delete stored data, remove a feature, cost money or place a trade
- a default in section 3 turns out to be unworkable

Otherwise it takes the simplest option, notes it in the commit and carries on.

**The owner's part:** merge and deploy each phase (or let Claude merge once tests pass), look over the first top 25 in
Phase 3, and accept the first portfolio in Phase 4.
