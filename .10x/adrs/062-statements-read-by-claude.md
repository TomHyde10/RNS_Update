# ADR-062: Claude reads the annual reports; the statement reader is removed

**Status:** Accepted, the owner's choice
**Date:** 2026-12-22
**Feature:** statements

## Context
ADR-061 compared 1,547 annual reports with an independent reading by Claude. The reader's faults came one filing at a time, so
each fix helped a few reports, and a rebuild would have written its remaining mistakes over figures already read correctly.

## Decision
1. **The readings are the statements.** `data/statements.json.gz` holds all 1,547 (336 companies), with the XBRL tags the
   screener finds figures by. `loadReadings` puts them in once, at the first start, in one transaction. The table as it was is
   kept as `reported_statements_before_adr062`, which also marks the load as done.
2. **The reader, its version number, rebuilds and retries are gone**, with the `build_statements` tool. `lib/esefText.js` only turns
   a report package into text, each row with its tags at the end, for `get_document`.
3. **New statements come through `save_statements`.** For an annual report it refuses what the screener couldn't use: a key
   line without its tag, no single total column for the year, or earnings per share without a unit. Totals must add up.
4. The nightly run lists every annual and half-year report nobody has read, whatever its format, de-listed companies' too.
   **Background jobs** and `get_build_log` show them, newest first.

## Consequences
- Nothing reads a new annual report by itself: its company keeps last year's figures until Claude is asked.
- 136 of 4,641 statements are grade 2. Most have a sum that doesn't add up, usually in the printed report too.
- Everything else the old reader made is deleted: 289 reports of de-listed companies on 2026-12-22. Until Claude reads those,
  the companies drop out of the factor history and past months look better than they were (ADR-049).
- To undo: copy the kept table back. The comparison's scripts and evidence are in git history (`scripts/esef-check/`).
