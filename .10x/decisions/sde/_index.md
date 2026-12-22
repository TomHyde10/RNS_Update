# SDE — index

## Built so far [DISCOVERED unless dated]
- rns-update: watchlist (LEI-based), search settings, report list with NEW badges, filter/sort, CSV export, per-company history, filing calendar with estimated due dates, sector groups and saved views, encrypted share links, theme toggle, debug panel.
- notifications: Send Notification email, automatic digests, Web Push, RSS, .ics.
- gilt-ladder: removed 2026-12-19 (ADR-005).
- 2026-12-19: MCP endpoint (ADR-001), MCP 1-hour cache (ADR-002), NSM paging + 5-year MCP window + NAV exclusion (ADR-003). See [mcp-endpoint](mcp-endpoint.md).
- 2026-12-19: removed Render/Vercel deployment files (ADR-004). See [rns-update](rns-update.md).
- 2026-12-19: fixed all review findings + S9 (ADR-006). See [perf-security-pass](perf-security-pass.md).
- 2026-12-19: removed the Gilt Ladder (ADR-005). See [rns-update](rns-update.md).
- 2026-12-22: factor history with half-year reports (ADR-046). See [factor-history](factor-history.md).

## Tech debt
- Login throttle assumes one proxy hop (see perf-security-pass.md).
- None else recorded. (README paging drift and the NAV probe script were cleared 2026-12-19.)
- 2026-12-19: [mcp-auth](mcp-auth.md) — MCP header token + IP allowlist (ADR-007).

- `frontend-refresh.md` — feed + watchlist redesign (ADR-008), 2026-12-19

- `company-tickers.md` — ticker per company (ADR-009), 2026-12-19
- `five-year-feed.md` — 5-year periods from the saved cache (ADR-010), 2026-12-19
- `operating-companies.md` — trusts and operating companies (ADR-011), 2026-12-19
- `key-figures.md` — key figures via MCP (ADR-012), 2026-12-19
- `history-tabs.md` — Filings | Key figures tabs (ADR-013), 2026-12-20
- `trust-figure-sections.md` — analyst sections, wider core set, calculated cover (ADR-014), 2026-12-20
- `figures-overwrite.md` — re-save overwrites, history purged (ADR-015), 2026-12-20
- `history-layout` — history page layout refinement (ADR-016), 2026-12-20
- `ticker-sidebar` — ticker-only sidebar, feed fills width (ADR-017), 2026-12-20
- `as-written-statements.md` — statements as printed, ESEF builder + Claude (ADR-024), 2026-12-21
- `mcp-add-company.md` — find/add watchlist companies over MCP (ADR-025), 2026-12-21
- `nsm-concurrency.md` — 8 NSM requests at once, 200-LEI cap removed, 2026-12-21
- `background-jobs.md` — warm-up, nightly ESEF build, feed from cache (ADR-026), 2026-12-21
- `build-progress.md` — Statement builds panel (ADR-027), 2026-12-21
- `build-log.md` — persistent build log + MCP get_build_log (ADR-029), 2026-12-21
- [review-fixes-builds](review-fixes-builds.md) — six review fixes: build lock, targets, watchlist removed-only saves
- [esef-memory](esef-memory.md) — stream-inflate ESEF reports; build peak 340 -> 168 MB; queue covers get_document
- [refresh-memory](refresh-memory.md) — bounded NSM memory cache, refresh progress in panel, interrupted rebuilds finish
- [scheduled-refresh](scheduled-refresh.md) — one scheduled FCA refresh, splash screen (ADR-031)
- [optimisation-review](optimisation-review.md) — audit fixes 1-9: filing-row cache, alerts after refresh, retry 403/429 only (ADR-032)
- [ui-review-fixes](ui-review-fixes.md) — UI review findings 1-16: labels, skip link, tap targets, dates, error copy
- [esef-page-layouts](esef-page-layouts.md) — builder v2: new page layouts, glyphs, document-order fallback; 99% of failures and of unseen filings read; scoring script
- [price-feed](price-feed.md) — EODHD closing prices: store, update run, sidebar/company/feed/MCP (ADR-034)
- [startup-optimisation](startup-optimisation.md) — audit fixes: shared pool, lighter startup, version-aware failures, routine filter server-side (ADR-036)
- [sectors-factors](sectors-factors.md) — GICS sectors, builder v3 per-share amounts, FX, factor ranks, Screen, get_factors; continuing EPS (ADR-037)
- [audit-fixes](audit-fixes.md) — whole-repo audit: digest/push cursor, minus negatives (cut back after the corpus run), refresh delta, save ordering, lean-up
- [ui-redesign](ui-redesign.md) — new pages, chart, betas, shortlist (ADR-038)
- [data-integrity](data-integrity.md) — the Data integrity window (ADR-040)
- [valuation](valuation.md) — the Valuation tab, P/B as the value rank (ADR-042)
- [eu-filings](eu-filings.md) — French and Dutch filings (ADR-041), 2026-12-22
- [delisted-companies](delisted-companies.md) — de-listed companies in the factor history (ADR-048), 2026-12-22
