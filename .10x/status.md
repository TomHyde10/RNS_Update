# Project status

**The plan is now [`ROADMAP.md`](../ROADMAP.md).** This file is the history of work up to 2026-12-22.

**Phase:** ROADMAP Phases 1 to 3 done and checked live (ADR-048, ADR-050, ADR-051). Phase 4 done (ADR-052: portfolio), first one saved by the owner 2026-12-22 18:41 UTC. Phase 5 live (ADR-053: track record, digest alerts), with the FTAL fund in place of the FTSE All-Share, which EODHD lacks (ADR-054); live and checked 2026-12-22 18:50 UTC (341 betas). Closes given in pounds are put back into pence (ADR-055); live check on LIVE to do with Stage 6 (ADR-056: four features removed, README cut), merged 2026-12-22. Stage 7 merged 2026-12-22 (ADR-057: growth, value, momentum and accruals, dividends, directors' dealings); live check to do: dividends of five companies. Stage 9 merged 2026-12-22 (ADR-058: monthly portfolio, purchase checks, old rules kept on paper); Stage 8 waits for the owner to agree the cost. Statements now come from Claude's readings, the reader is gone (ADR-062). Stages 6 to 10 planned in ROADMAP.md 4b: a UK version of the SmartGARP process, one release each. Dividends of companies held are checked against announcements (ADR-059). No accruals rank from directors' dealings alone (ADR-060).
**Last updated:** 2026-12-22

All decisions under `decisions/` are tagged `[DISCOVERED]`: reverse-engineered
from the code, README and git history, not actively decided by this team.
Remove the tag once the user confirms or corrects each one.

## Products / feature slugs

| Slug | What | State |
|------|------|-------|
| `rns-update` | FCA NSM filing watchlist web app (core) | Live at rns.tomhyde.co.uk (Northflank only) |
| `notifications` | Email digests, Web Push, RSS | Built (.ics feed and per-report email removed, ADR-008) |
| `company-tickers` | Searchable ticker per company | Built 2026-12-19; deploying |
| `frontend-refresh` | Feed + watchlist page, trust history, new since last visit | Built and verified 2026-12-19; deploying |
| `history-layout` | History page layout refinement (13 UX issues) | Built + verified 2026-12-20; on main, awaiting deploy |
| `ticker-sidebar` | Ticker-only sidebar, feed fills width (supersedes ADR-016 cap) | Built + verified; on main, awaiting deploy |
| `mcp-endpoint` | Read-only MCP server for Claude at `/mcp/<token>` | Live, 2026-12-19 |
| `gilt-ladder` | Gilt ladder planner | Removed 2026-12-19 (ADR-005); `gilt_plans` table left in Postgres |

## Settings windows (2026-12-22, ADR-043)
- [x] Background jobs and Data integrity: state first, details folded, closing prices section removed
- [x] User approved; merged to main 2026-12-22
- [ ] Deploy

## Factor history (2026-12-22, ADR-046)
- [x] Month-end history charts on Valuation and Factors; half-year reports used in today's figures too
- [x] User approved the push to main
- [ ] Deploy; first run reads about 2,200 half-year reports (roughly an hour)
- [ ] User checks a few half-year based figures
- [x] De-listed companies: see below (ADR-049)

## De-listed companies (2026-12-22, ADR-049)
- [x] Design approved; 122 drafted (`config/delisted.js`), own list in Edit companies, main switch (off to start) and a tick each
- [x] Prices by EODHD's de-listed list with a date check; reports by the nightly build; cut off at the last trading day
- [ ] Pushed 2026-12-22; deploy; first run about 240 EODHD calls and 350 or so annual reports
- [ ] User checks the list, and which have no prices, then switches it on

## Valuation (2026-12-22, ADR-042)
- [x] Valuation tab; the Value rank is P/B alone; multiples beside sector medians
- [x] Pushed 2026-12-22
- [ ] User checks a few companies against figures they trust

## European filings (2026-12-22, `eu-filings`)
- [x] Phase 0: Netherlands works, France works with the AMF database added, Norway stopped on its terms: `reviews/2026-12-22-eu-filings-phase0.md`
- [x] User: build France and the Netherlands, leave Norway out
- [x] Phase 1 built and checked live (ADR-041); 302 tests after merging main, none failing
- [x] Merged to main 2026-12-22
- [ ] Deploy, refresh the MCP connector, then add LVMH and ASML with add_company

## Data integrity (2026-12-22, ADR-040)
- [x] Settings, Data integrity: live checks, price and filing coverage, Request missing data
- [x] Gaps in one company's prices are now found (only wholly empty days were before)
- [x] Pushed 2026-12-22
- [ ] User opens the window to see how many gaps there really are

## ESEF accuracy fixes (2026-12-22, ADR-039)
- [x] Size check between a company's reports; reader v4 (decimal points, split brackets, fullest table, no changes in equity)
- [x] Tests: 270 pass with the database, 2 skipped
- [x] v4 run on the real filings: 7 of 9 right (HSX, DIA wrong)
- [x] Reader v6 (ADR-044): split roles, more role names, clip boxes, "looks incomplete" warning; 8 of 9 right (HSX wrong)
- [x] Grades 1-3 per statement (ADR-045): on the page and in MCP `get_statement_grades`
- [ ] Merge, deploy, then rebuild with v6 (live v5 is a different, smaller change)
- [ ] After the rebuild: run `get_statement_grades`, then decide on the LLM route for grades 2 and 3 (`save_statements` refuses ESEF links, `get_document` returns the reader's own output for them, factors read only ESEF rows)
- [ ] Next: the 60 MB zip limit (37 filings), rows split by a hair's difference in baseline (SThree, Unite, GPE), footnotes read as lines, HSX's hidden tags

## UI redesign (2026-12-22)
- [x] Mockup reviewed over several rounds; spec: `specs/2026-12-22-ui-redesign-design.md`
- [x] Spec approved 2026-12-22 (FTSE All-Share only); ADR-038
- [x] Step 1 built: index prices alone, shown in Background jobs
- [x] Step 1 pushed 2026-12-22 (c6bedd9)
- [x] Steps 2-4: betas, returns and averages; star, chart and five-year endpoints; the new pages
- [x] Step 5: README, notes, full tests, phone/desktop/light/dark check
- [x] Steps 2-5 pushed 2026-12-22 (e010832)
- [ ] User checks the FTSE All-Share line in Background jobs, and AEP Plantations' P/E (about 8)

## Share-split EPS fix (2026-12-22)
- [x] EPS (and implied shares, book yield, 3-year growth, acceleration) restated for splits after the report was published; AEP P/E 0.8 -> 8.0 on its real reports
- [x] Tests: 262 pass with the database, 2 skipped
- [x] Pushed 2026-12-22 (ec4bbae); the factor table recalculates on restart

## Audit fixes (2026-12-21)
- [x] All 20 audit findings handled (3 cut back or not needed) — `decisions/sde/audit-fixes.md`
- [x] Tests: 259 pass with the database (missing ones added 2026-12-22); ESEF reader unchanged on 459 real filings (builder stays v3)
- [x] Pushed 2026-12-22 (67a63cd)
- [x] Watchlist-save correction and tests pushed (a24a5cb)
- [ ] Confirm the deploy; new column `covered_until` is added on first use

## Sectors and factors (2026-12-21, ADR-037)
- [x] Spec approved; ADR-037; sectors, builder v3 per-share amounts, FX, factors, Screen, Factors box, MCP `get_factors`
- [x] Continuing-operations EPS (Unilever/Tesco disposals distorted total EPS); statutory EPS limit noted in README
- [x] Tests: 245 pass with the database — `decisions/sde/sectors-factors.md`
- [ ] Push and deploy; nightly run rebuilds statements with v3 (value/growth blank until then)
- [ ] User checks default sectors in Edit companies (uncertain: FVA, FOUR, ATG, COA, CAPD, MTLN, RM, SWC, MKS, GRG)

## Startup optimisation (2026-12-21, ADR-036)
- [x] Request timeout and 5-minute limit on the price run (55020cb)
- [x] Shared pool, fresh companies skipped at startup, prices not awaited, targeted startup build, old-builder failures retried
- [x] Routine filings left out server-side; ticker map cached; eodhd-check script and nsm_cache copy deleted
- [ ] Push and deploy; check the startup log shows an ESEF build within minutes, and the 268 v1 failures retried
- [ ] User drops `nsm_cache` (`DROP TABLE IF EXISTS nsm_cache;`)

## Price feed (2026-12-21, ADR-034)
- [x] Coverage tested on Northflank: 365 of 367 watchlist tickers on EODHD; PAC missing; 4 listings in USD/EUR
- [x] Store, update run, `/api/prices`, prices on reports, sidebar, company page, feed, MCP `get_prices`, jobs panel
- [x] Gaps filled behind the splash, split-adjusted moves (ADR-035)
- [ ] Push and deploy; first refresh backfills ~367 tickers with splits (≈740 calls), then ~100 calls a weekday
- [ ] Check PAC's listing; check the one ticker EODHD matched to an ETF (shown in Background jobs)

## ESEF builder v2 (2026-12-21)
- [x] Reader handles DataTracks pages, spreads, suffixed pdf2htmlEX, glyphs; document-order fallback — `decisions/sde/esef-page-layouts.md`
- [x] `scripts/esef-eval.js` scores the reader on real filings (failures 0% -> 99%; unseen companies 88% -> 99%; no regressions)
- [x] Pushed (f405920)
- [ ] After deploy: Retry failed and Rebuild with v2 in Background jobs
- [ ] Still failing: 2 filings with no presentation role; 22 too-large filings

## Recent work (2026-12-19, outside the 10x flow; retro ADRs 001–003)
- [x] MCP endpoint (`lib/mcpServer.js`) — ADR-001
- [x] MCP requests reuse cache up to 1 hour — ADR-002
- [x] NSM paging, MCP 5-year window, NAV filings excluded app-wide — ADR-003

## Open items found during discovery
- [x] `main` is the GitHub default branch (changed by user, verified 2026-12-19)
- [x] Old branches deleted by user (verified 2026-12-19); only `main` remains
- [x] CI: decided against (user, 2026-12-19); run `npm test` before pushing
- [x] README drift fixed: paging and NAV exclusion documented in the NSM section and Known limitations
- [x] Removed `render.yaml`, `api/`, `middleware.js`; docs updated (ADR-004) — user confirmed Northflank only
- [x] Deleted `scripts/phase0-check-headlines.js` (NAV probe)
- [x] Backup policy written (README "Database backups", `decisions/sre/backups.md`)
- [ ] PARKED (user, 2026-12-19): create the two backup schedules in Northflank, then do one test restore
- [ ] PARKED (user, 2026-12-19): take a one-off backup, then run `DROP TABLE IF EXISTS gilt_plans;`
- [x] `DATABASE_URL` is set on Northflank (user-confirmed): cache, watchlist, digests, push persist

## Optimisation and security review (2026-12-19)
Report: `reviews/2026-12-19-optimisation-security-review.md`.
- [x] All 13 findings fixed, plus S9 (pg pool errors crashed the app), found during verification. ADR-006. Tests: 141 pass, 1 skipped.
- [x] Live check 2026-12-19 after deploy: security headers on every response; MCP search over 365 days for 24 companies returns 76 reports from the Postgres cache.
- [x] Verified live 2026-12-19 (mcp-auth deploy): the rightmost X-Forwarded-For is the real caller. From 160.79.106.x, `/mcp` passes the IP check (401 Bearer), and a forged `X-Forwarded-For: 8.8.8.8` is ignored. So the login throttle keys on the real client too.
- [x] mcp-auth live: `/mcp` needs Anthropic IP + header token; `/mcp/<token>` now hits the password prompt. 147 tests pass, 1 skipped.
- [x] Connector re-added by the user with the header token; verified 2026-12-19: 30-day watchlist search (9 reports) and a 1,000-day search both work through Claude.
- [ ] PARKED by user: watchlist LEI for Murray International (213800GCWBY7VAU5ZI70) has no FCA filings; FCA files it under 549300BP77JO5Y8LM553. Fix in the app's watchlist.

## Frontend refresh (2026-12-19, ADR-008)
- [x] Spec approved; strategy, design and planning notes written
- [x] Server: `all=1`; due dates, calendar feed and `/api/notify` removed
- [x] New page: watchlist, feed, chips, search, new since last visit, trust history
- [x] README rewritten; QA + security review `reviews/2026-12-19-frontend-refresh-qa-security.md`
- [x] Tests: 131, 130 pass, 1 skipped; browser suite 7/7
- [ ] Live check after Northflank deploy

## Company tickers (2026-12-19, ADR-009)
- [x] Ticker column, defaults in `config/tickers.js`, page + search + MCP `tickers`
- [x] Tests: 134, 133 pass, 1 skipped
- [x] JPMorgan Emerging Markets Dividend Income set to JEMI (user, 2026-12-19)
- [x] Default tickers checked by the user (2026-12-19)

## Five-year periods (2026-12-19, ADR-010)
- [x] Dropdown to 5 years; history follows longer periods; Show more batching; RSS capped at 200
- [x] Saved cache: touch-only update when a top-up finds nothing new
- [x] Tests: 138, 137 pass, 1 skipped
- [x] 5 years verified live by the user (2026-12-19)

## Gilt model (2026-12-19)
- [x] Plan reviewed, then scrapped by the user (`reviews/2026-12-19-gilt-model-plan-review.md`). `gilt_plans` drop still parked.

## Operating companies (2026-12-19, ADR-011)
- [x] Spec approved; strategy, design, planning notes written
- [x] 1 exclusions + fetch continuation  - [x] 2 kind + MCP  - [x] 3 /api/lookup
- [x] 4 client switch/chips/routine  - [x] 5 add dialog  - [x] 6 tests, docs; review `reviews/2026-12-19-operating-companies-qa-security.md`
- [x] Tests: 143, 142 pass, 1 skipped; browser 10/10
- [x] Live 2026-12-19: MCP `list_companies` returns `kind`; user verified the Companies view (Tesco, Helios, HSBC Holdings, Shell). Follow-up fixes: lookup ranks listed issuers first; holdings notices naming a company as shareholder dropped; empty view names the search

## Key figures (2026-12-19, ADR-012)
- [x] Spec approved; strategy, design, planning notes written
- [x] 1 validation  - [x] 2 store  - [x] 3 MCP tools  - [x] 4 /api/figures  - [x] 5 page + CSV  - [x] 6 docs; review `reviews/2026-12-19-key-figures-qa-security.md`
- [x] Tests: 162, 159 pass, 3 skipped (DB suites pass against local Postgres 16)
- [x] Live 2026-12-20: get_figures reports saving_enabled:true (secret file NAME=value now accepted)
- [x] Live round trip 2026-12-20: Claude saved 4 Merchants periods (Jan 2025 – Jul 2026); user sees them on the history page

## Blockers
None.

## History tabs (2026-12-20, ADR-013)
Bug: filings list had zero height on history pages with a long key-figures table.
- [x] Spec `specs/2026-12-20-history-tabs-design.md` approved; ADR-013; design + planning notes
- [x] Tab bar + moved figures panel; grouped table
- [x] Tests (163: 160 pass, 3 skipped; browser 13/13), README, QA/security review
- [ ] Live check after deploy

## Trust figure sections (2026-12-20, ADR-014)
- [x] Spec + ADR-014 (sections, 7 new trust ids, calculated dividend and reserve cover)
- [x] Built; tests 164 (161 pass, 3 skipped); README; QA/security review
- [ ] Deploy, then re-save Merchants through Claude with the new ids; live check

## Normalised statements (2026-12-20, ADR-018)
- [x] Scope from user: companies, one-offs stripped, stored in app, ESEF tags + Claude
- [x] ESEF reader checked on real Tesco, Shell, Unilever packages; Tesco FY + H1 round trip against local Postgres matched Tesco's adjusted operating profit and profit after tax
- [x] Tests: 172 (169 pass, 3 skipped DB); with TEST_DATABASE_URL all DB suites pass; browser 15/15
- [ ] Deploy, then save a first company through Claude; live check of the Statements tab
- [x] PDF-only half-years: get_document now reads PDFs (ADR-019)

## Adjusted-profit bridge (2026-12-20, ADR-021)
- [x] Scope from user: page + Claude entry, standing rules per company, stated figures as a check, EBITDA/OP/PBT/PAT/EPS
- [x] bridge(), rules (reverse/add), adjustment_rules table, PUT /api/adjustment-rules, MCP save_adjustment_rules, page bridge + rules editor
- [x] IFRS statements view (default): the three primary statements in IFRS order, reported figures only
- [x] ADR-022: other views, basis switch, rules editor and PUT /api/adjustment-rules removed from the page; ratios (margins, returns, liquidity, leverage, coverage) computed in-app, LTM for half-years
- [x] ADR-023: valuation ratios from Yahoo Finance prices (period-end and now), shares_outstanding line
- [x] Prices stored in Postgres (share_prices, price_symbols): at most one Yahoo call per ticker per trading day; Now = latest close
- [x] Tesco H1 round trip: company adjusted matches Tesco's stated OP, PBT, PAT and EPS; rules applied to FY and H1; page edit verified
- [x] Tests: 178 (175 pass, 3 skipped); with DB 183/184 pass, 1 skipped; browser 15/15

## ESEF gap filling (2026-12-20, ADR-020)
- [x] Anchors (wider only), concept sums, flagged wider concepts; Claude's figure beats a flagged one
- [x] Probe: 5 of 26 gaps filled across Tesco/Shell/Unilever; Tesco FY re-saved end to end (33 lines)
- [x] Tests: 176 (173 pass, 3 skipped); with DB 181/182 pass, 1 skipped

## PDF documents (2026-12-20, ADR-019)
- [x] pdfjs-dist; offset/find paging; Node 22.13+ (Dockerfile + engines)
- [x] Real PDFs: Tesco interim (49 pages, 1.5 s) and prelims; BP annual report (26 MB, 1.7M chars, 5 s, ~335 MB RSS)
- [ ] Deploy: check Northflank builds on Node 22 and the instance has memory headroom for a large PDF

## Figures overwrite (2026-12-20, ADR-015)
- [x] Re-save overwrites; old history rows deleted at startup; `include_history` removed. Tests pass (incl. DB suites).

## As-written statements (2026-12-21, ADR-024)
- [x] Extraction tables wiped by the user (filing_statements, filing_figures, adjustment_rules = 0)
- [x] Spec + ADR-024 + plan
- [x] Build (7 tasks in decisions/engineering-manager/as-written-statements.md)
- [x] QA + security (reviews/2026-12-21-as-written-statements-qa-security.md)
- [ ] Deploy on Northflank, refresh MCP connector, test via Claude

## MCP add company (2026-12-21, ADR-025)
- [x] find_company / add_company, tests, README
- [ ] Deploy, refresh MCP connector

## NSM concurrency (2026-12-21)
- [x] 8-request cap across the server; 200-LEI cap removed from figures/statements
- [ ] Deploy

## Background jobs (2026-12-21, ADR-026)
- [x] Warm-up 07:15/13:15 UK weekdays; ESEF build at startup + 02:30 UK; feed served from cache
- [ ] Deploy; check logs for 'Cache warm-up:' and 'ESEF build:' lines

## Statement build progress (2026-12-21, ADR-027)
- [x] Menu → Statement builds panel, /api/jobs
- [ ] Deploy
- [x] Pause/resume (ADR-028)

## Build log (2026-12-21, ADR-029)
- [x] build_log table, MCP get_build_log, failures not retried
- [ ] Deploy
- [x] Builder version, Retry failed, Rebuild with newer builder (ADR-030)

## Optimisation review fixes (2026-12-21, ADR-032)
- [x] All nine audit findings fixed (see `decisions/sde/optimisation-review.md`); tests and a live local run pass
- [ ] Held locally with 8567146, 402ab4b and the review-fix commits: not pushed until the user says
- [ ] After deploy: user drops the old `nsm_cache` table once the feed looks right

## UI review fixes (2026-12-21)
- [x] Findings 1-16 fixed and checked rendered (see `decisions/sde/ui-review-fixes.md`); 189 tests pass
- [ ] Held locally: not pushed until the user says
- [ ] Not picked: 17-21
