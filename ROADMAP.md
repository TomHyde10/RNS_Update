# Roadmap: UK stock screener

**Goal:** a UK stock screener that reads each company's filings, ranks companies on value, quality, momentum and growth,
and builds a portfolio from the best of them.

**How:** extend this app, don't start again. Filings, statements, prices and three of the four factors are already here.
Still missing: figures safe to buy on, a quality factor, one combined score, a screener page, and the portfolio.

This file is the only plan. Tick a box when its check passes. Earlier plans and reviews (`.10x/`, but for the ADRs) were deleted
on 22 December 2026; they are in the git history up to `506c39c`.

## 1. What the app does today

| Step | Feature | Where | For the screener |
|---|---|---|---|
| Collect | UK filings (FCA) | `lib/fetchReports.js`, `cacheStore.js` | Core |
| Collect | Daily closes, volumes, splits, FX, FTSE All-Share tracker fund (EODHD) | `lib/prices.js`, `priceStore.js` | Core |
| Read | Annual statements, read by Claude and graded 1 to 3 | `lib/esefText.js`, `reportedStatements.js`, `statementsStore.js` | Core |
| Read | Half-year figures | `lib/halfYear.js` | Core |
| Calculate | Value, growth, momentum and earnings momentum ranks | `lib/factors.js` | Core |
| Calculate | P/E, EV multiples, dividend yield | `lib/valuation.js` | Core |
| Calculate | Month-end factor history; beta and returns | `lib/factorHistory.js`, `market.js` | Core |
| Show | Company pages, sector tables, shortlist, filings feed | `app.js`, `chart.js` | Core |
| Run | Nightly jobs, build log, data integrity | `lib/backgroundJobs.js`, `buildLogStore.js`, `integrity.js` | Core |
| Access | Claude connection (MCP) | `lib/mcpServer.js` | Core |
| Side | Investment trust pages and key figures saved by Claude | `lib/figures.js`, `figuresStore.js` | Frozen |
| Side | Email digests, with the portfolio alerts | `lib/sendDigest.js`, `digestScheduler.js`, `subscriptionStore.js` | Kept |

**Kept** and **Frozen** features keep working and tested, but get no new work. Nothing is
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
| Factors | Growth, value, momentum, accruals: 25% each, ranked against every company (ADR-057) |
| Value | Earnings, cash flow, dividends, book value and EBITDA (ADR-057) |
| Loss-making companies | Stay in the ranking; a loss ranks low on returns and earnings yield |
| Portfolio | Long only, bought at 90 or more, up to 40 holdings, 5% at most, sized by score and time held, sectors within 10 points of the market (ADR-058) |
| Rebalance | Monthly. A holding stays until it scores below 50 |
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

## 4b. Next stages (planned 22 December 2026)

One release each: one merge, one deploy, one live check. Small fixes wait for the next release, unless a held company's
figures or the money sums are wrong.

### Stage 6: Slim down

The first request was about the app's size, and Phases 1 to 5 only added to it.

- [x] **6.1** Push notifications, RSS, encrypted view links and French and Dutch filings removed (the owner's choice, ADR-056).
      Stored tables stay. Email digests stay for the portfolio alerts, trust pages for Claude's trust reviews.
- [x] **6.2** One features table in the README, which went from 1,130 lines to under 200.
- [x] **6.3** The tables that can't be rebuilt are listed under Backups. **The owner restores one backup once, to prove it works.**
- [x] **6.4** Ships with it: closes in pounds (ADR-055).

**Done when:** every feature left is on that one page, all tests pass, and Living REIT's July and August closes read 75p to 80p.
**Live by 4 January 2027**, the first trading day of the quarter. From 8 January the bad closes would reach six-month returns.

### The target: a UK version of the Artemis SmartGARP process

The owner's choice, 22 December 2026, from their research note on the global smaller companies fund. Eight scores make one
score out of 100. Holdings come from the top tenth, are checked by hand, and are sold when the score falls below 50.
Artemis's formulas aren't published, so this copies the process, not the scores.

| SmartGARP | Weight | Here today | Stage |
|---|---|---|---|
| Growth: returns on assets, capital and equity; growth in EPS, sales, cash flow, dividends; forecasts | 1 | Split between quality and growth; no cash flow, dividends or forecasts | 7, forecasts 8 |
| Value: P/E, P/CF, dividend yield, P/B, EV/EBITDA; forecasts | 0.5 to 2 | P/B only | 7, forecasts 8, moving weight 10 |
| Estimate revisions | 2 | Nothing | 8 |
| Momentum: price, results-day reaction, broker ratings | 1 | Price; results-day reaction is shown but not scored | 7, ratings 8 |
| Accruals: careful accounting, directors buying | 1 | Nothing, but the figures and filings are here | 7 |
| Macro; investor sentiment; ESG | 1 each | Nothing | 10 |

The note states the weights of value and revisions only; 1 for the rest is an assumption.

**What can't be copied one for one.** Their list is about 6,500 companies, ours about 275, so the top tenth is about 27
companies, not 650. Holding 90 to 160 would mean buying a third or more of the market, and starting at 0.3% to 0.5%
would leave most of the money in cash. Stage 9 scales both.

### Stage 7: The score from our own data

- [x] **7.1** Growth, value, momentum and accruals as in the table, on reported figures. Quality joins growth. Accruals:
      profit less operating cash flow, over assets; and directors' market purchases less sales over six months, read from
      their filings (about 440 a month; awards, options and tax sales don't count).
- [x] **7.2** Rank against the whole market, not within sector, as SmartGARP does. Measures that mean nothing for a sector
      (EV/EBITDA for banks) are left out for it, and the rest averaged. **Changes ADR-042 and section 3.**
- [x] **7.3** Dividends from EODHD (listed in its basic plan), stored by ex-date: for momentum on total return, and for the
      portfolio record, so that it compares fairly with the fund.
- [x] **7.4** Old and new scores side by side over the past months: top fifth less bottom fifth, next three months.

**Done when:** ten companies' scores match a hand calculation, five companies' dividends match their announcements, and the
new top tenth has been read against the accounts. It doesn't touch the saved portfolio.

**Built 22 December 2026 (ADR-057).** The dividends check needs the live prices, so it is done once deployed.

### Stage 8: Forecasts

- [ ] **8.1** Check first, before building: for 30 companies from large to small, does EODHD give estimates, revisions over
      7 to 90 days and the number of analysts? **Costs money** (the plan with forecasts lists at $59.99 a month, or $99.99
      with prices), and using it at work needs a commercial licence. Go on only if at least 200 of 275 have three analysts.
- [ ] **8.2** Store every company's estimates weekly from the first day. Past estimates may not be sold later, so what isn't
      kept can't be tested.
- [ ] **8.3** Estimate revisions at double weight; forecast growth and value; broker ratings if given; at least three analysts.

**Done when:** ten companies' estimates agree with a second source the owner trusts.
**If coverage fails or the owner says no:** the results-day reaction and trading statements are the nearest free signs of
changing forecasts. That is weaker, and the page must not call it estimate revisions.

### Stage 9: Portfolio by the SmartGARP rules

- [x] **9.1** Buy from the top tenth, sell below 50, check monthly. About 25 to 40 holdings.
- [x] **9.2** Size by score and how long it has lasted: start near 2%, 5% at most. Sectors within 10 points of the market's.
- [x] **9.3** A check on every purchase before it can be accepted: what drives the score, one-off profits, takeover bids, late
      accounts, odd prices. The owner passes or rejects it, and the reason is kept.
- [x] **9.4** The current portfolio stays as a second record, so the new rules can be judged against the old ones.

**Done when:** every rule holds on live data and the trades from old to new, with their cost, were shown before accepting.

**Built 22 December 2026 (ADR-058).** The first proposal by these rules appears after the first trading day of January 2027.

### Stage 10: Test it, then the top-down scores

- [x] **10.0** Wrong dividends from EODHD put right from the announcements: Antofagasta (all since 2022), British Land (three),
      Investec (one stored twice), Johnson Matthey (a special beside a consolidation) and Lancashire (one). The list is `DIVIDEND_FIXES` in `lib/priceStore.js`.
- [x] **10.0b** New dividends of companies held are checked against their announcements (ADR-059). Still by hand: Antofagasta's,
      while it isn't held.
- [ ] **10.1** The owner checks the de-listed list and switches it on. Then the whole process quarter by quarter, after costs,
      against the All-Share fund and an equal-weight portfolio of every eligible company. About 16 quarters, without past
      revisions: enough to find something broken, not to prove an edge.
- [x] **10.2** Compared with Artemis SmartGARP UK Equity, which runs the real process on UK shares, on 22 December 2026.
      Its top ten at 30 November (artemisfunds.com): Shell 86, GSK 34, Standard Chartered 62, London Stock Exchange 44,
      Glencore 4, Man Group 59, Imperial Brands 85, BP 76; Lion Finance has no score here and Repsol isn't covered. Two of
      eight are above 80, average 56. With four more from an undated autumn list (hl.co.uk): NatWest 88, HSBC 51, Lloyds 42, Barclays 29.
      Of the 60 largest companies the fund's average 55 and the rest 41: the right direction, but one time in
      fourteen by chance. The agreement is in value (66 against 32); there is none in growth or momentum.
- [x] **10.2a** Accruals left out where it rested on directors' dealings alone: 63 Financials and Real Estate companies (ADR-060).
- [x] **10.2b** Lion Finance and TBC Bank report in lari, for which there was no exchange rate: added (ADR-060). Check live that EODHD has it.
- [ ] **10.2c** Latest half-year results missing from the figures: 79 companies on 22 December 2026, 69 of them scored, six in
      the top tenth. Every half-year page found was read again with `lib/halfYear.js`. About 36 pages hold only highlights, the
      statements being in a PDF (Glencore; 23 of the 36 filed one with the FCA). About 22 hold them and the reader fails (Shell,
      Weir, SSE, Sabre, Plus500, Lion Finance, TBC). 13 are read but don't tie to the annual equity, some for a good reason
      (Hill & Smith now reports in dollars). 8 have no page. Glencore: $5.4bn over the twelve months to June, a P/E of about 13; it shows 204.
      The code to use half-years Claude saves is written (ADR-063, needs a deploy). The owner's other session is reading the reports.
- [ ] **10.2d** One-off gains count as earnings (Mears: £9.4m on selling its facilities business; without it EPS fell about 4%
      over the year, not up 16%). Reported profit is used everywhere, so others are flattered or hurt the same way.
- [ ] **10.3** Value's moving weight, by a fixed rule from how far apart cheap and dear shares are.
- [ ] **10.4** Macro, sentiment, ESG: each only if a sound source is found. They need surveys, judgement or paid scores, so the
      default is to leave them out and say so.

### Not planned

Trade placing, companies outside the UK, weights fitted to past returns.

## 5. How to run it

Start a session with:

> Read ROADMAP.md and do the next unfinished stage.

For each phase, Claude:

1. Starts from the latest `main` and measures section 2 again through the MCP connection.
2. Does the tasks in order, with a test for each, committing after each one.
3. Runs all tests **with a database** (`TEST_DATABASE_URL`, local Postgres), so the 13 skipped ones run too.
4. Reviews its own changes, then checks new pages in a real browser on desktop and phone.
5. Ticks the boxes, updates section 2 and the README, and pushes the branch.
6. Before the merge, tries the release on live data copied through the MCP connection into a local database, so faults show
   up here and not after a deploy.
7. After the one deploy, checks "Done when" on live data once. **The next stage waits for this.**

**It stops and asks only if:**
- a "Done when" check still fails after two different attempts
- something would delete stored data, remove a feature, cost money or place a trade
- a default in section 3 turns out to be unworkable

Otherwise it takes the simplest option, notes it in the commit and carries on.

**The owner's part:** merge and deploy each phase (or let Claude merge once tests pass), look over the first top 25 in
Phase 3, and accept the first portfolio in Phase 4.

## For the owner, from the deleted notes

- [ ] **Murray International** is on the watchlist under an LEI the FCA has no filings for (213800GCWBY7VAU5ZI70). They are under
      549300BP77JO5Y8LM553: add that one, then remove the old one.
- [ ] Check the sectors set with least certainty: FVA, FOUR, ATG, COA, CAPD, MTLN, RM, SWC, MKS, GRG.
