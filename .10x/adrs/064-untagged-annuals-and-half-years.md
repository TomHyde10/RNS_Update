# ADR-064: The untagged annual reports and the half-years are read too

**Status:** Accepted, the owner's choice
**Date:** 2026-12-23
**Feature:** statements

## Context
ADR-062 loaded the 1,547 annual reports that carry XBRL tags. The rest of what the regulator holds for listed companies has none:
annual reports from before tagging, and every half-year. The screener finds figures by tag, so their lines need one.

## Decision
1. **Claude read those as well**, from the report's text (page images for scanned ones, the linked PDF where the announcement
   only points to it). They are in `data/statements-untagged.json.gz`.
2. **Tags are worked out, not printed.** They were learned from the wording and layout of the 1,547 tagged reports, then checked
   where a tagged report prints the same period: its figure says which line a tag belongs to.
3. `loadMoreReadings` adds them once, after `loadReadings`. A period already saved is left alone, whatever its link, so nothing
   saved since is overwritten. The table `loaded_readings` marks the load as done.
4. Left out: notices, repeats of a period, accounts of a subsidiary or parent filed under the group, and announcements that print no
   statements.

## Consequences
- COUNTS
- A tag on a year no tagged report covers rests on wording alone. On 60 companies it hadn't seen, about 95% of key figures came out right.
- A statement the announcement doesn't print is missing from its row, which grades 3.
- To undo: delete the rows whose `filing_url` is in the file, and the name in `loaded_readings`.
