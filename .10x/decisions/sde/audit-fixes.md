# Audit fixes (2026-12-21)

The 20 findings of the whole-repo audit. What changed, and where a finding turned out wrong or was cut back.

**Must fix**
1. **Minus-sign negatives (esef.js).** A table cell whose text starts with a minus right against the digit ("-60",
   "−54", `&minus;5`) is read as negative. Cut back from the first try: a minus or dash anywhere before the number
   (raw HTML, across inline tags) made 3 of 459 real filings worse (COA revenue −1503.8, CLI, COST: a nil "–" in the
   previous column flipped the next number) and fixed none, so the raw-text readers stay bracket-only. Against the
   v3 baseline over the 459-filing corpus: 0 filings changed. `BUILDER_VERSION` stays 3 (a bump would rebuild every
   statement for no change).
2. **Digest and push cursor.** Each digest and push check covers filings up to `coveredUntil(leis)`
   (fetchReports.js): the oldest last refresh of its companies, less an hour, never more than 2 days back. The next
   one starts there. New column `notification_subscriptions.covered_until`; `markSent(id, sentAt, coveredUntil)`;
   push saves it as `last_checked_at`. `last_sent_at` still drives due times and the empty-digest throttle.
3. **Store setup retry.** watchlist, seen, subscription and push stores forget a failed `ensureSchema` so the next
   call tries again.
4. **Feed race.** `loadFeed` numbers each load; only the newest renders.

**Should fix**
5. `PUT /api/companies` needs both `companies` and `removed` arrays (400 otherwise); the full-replace branch is gone.
6. Watchlist and subscription saves go one at a time, in order; a failed watchlist save shows in the header.
   Corrected 2026-12-22, when its test was written: the next feed load wiped the message, and a removal whose save
   failed was never sent again. The message now stays until a save works, and the next save resends the removal.
7. A refresh fetches back to 2 days before the last one (first page 100), not a guessed count. `catchUpSize` gone.
8. Concurrent fetches of one company share one request (`updateCompany` keeps them by LEI).
9. Nightly rebuilds skip outdated statements of companies no longer watched (the Rebuild button still includes paused ones).
10. Nightly plan includes companies whose last plan failed.
11. Subscription prefs are cleaned (`normalizePrefs`: LEI keys, name, ≤50 categories); `filterDigestReports`
    tolerates missing categories; send-now and send-test need a JSON content type (one merged route).
12. Watchlist import keeps ticker, group and paused; group filter refreshed after.
13. MCP: one ticker or LEI as a string is a list of one; `get_extraction_plan` and `get_statements` need a company.
14. MCP `build_statements` and `save_statements` refresh the factor table.
15. Factors ask Postgres for the market median only on the days inside some company's results window.
16. Search filters the Screen table too and waits 150 ms for a pause in typing.

**Nice to have**
17. `refreshSeen` merges into the seen set.
18. Entity decoder: more entities, a bad character code stays as written. Statement dates must be real calendar dates.
19. Jobs panel: one poll at a time, redrawn only when the data changed (always after a button).
20. Lean: dead CSS (#sort-select, .overlay-header-actions, .icon-button), 7 unused exports, factors use
    `prices.addDays` and `FX_CODES`, 30 server responses through `sendJson`, one MCP write check, one
    `updateCompany(lei, patch)` for five setters, stale comments.
    Not done: the Diagnostics hint was right (`scannedItems` is every item scanned); a `withNames` helper saves
    nothing (two uses that differ); the legacy shared-link code stays (old links still work through it).

Tests: 259 pass with Postgres (2 skipped), 236 without (9 skipped). New with the fixes: coveredUntil, shared fetches,
minus cells, impossible dates, unwatched rebuilds, the JSON check, the PUT guard, MCP string tickers and the digest
cursor column. Added 2026-12-22 (this note first claimed prefs cleaning was already tested; it wasn't): store setup
retry (3), save order and failure (6), prefs cleaning (11).
Not tested: a real email or push send.
