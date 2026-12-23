# ADR-069: Two blind readings, and only the rules that compare sources

**Status:** Proposed, waiting for the owner's approval. Nothing is built.
**Date:** 2026-12-23
**Feature:** statements (would replace ADR-067's and ADR-068's checks, and most of ADR-045)

## Why
The records of the 1,547-report comparison (git, `9485875~1:scripts/esef-check/`): the old reader had 130 wrong statements of 4,641. The
rules of the time flagged 567 statements, 48 of them wrong, and missed 81. Comparing it with a blind reading by Claude found those 81.
Of 355 rows a second reader judged, Claude was wrong in 47, so one reading isn't enough either.

## How `save_statements` works
1. **First save of a report:** kept apart as reading 1. It isn't in the scores, on the site or in any tool. The reply says only that a
   second reading is needed, by a fresh session or subagent that is told the filing link and nothing else.
2. **Second save:** the server compares the two: currency, scale, unit of earnings per share, column dates, and every figure with its
   sign. Blank, dash and nought count as the same.
3. **They match:** saved, marked "read twice", and in the scores.
4. **They don't:** the reply names the rows and columns that differ, never the figures. A third reader sends just those rows. A
   figure two of the three agree on is accepted; if all three differ it goes to the owner, and the report stays out of the scores.
5. The plan and the build log say `needs_second_reading` or `needs_third_reading`. The second reader is given the report's other form
   (PDF for a zip) where one was filed.
6. No `sum_of`, `minus` or `printed` to send any more: each reading is shorter than today's.

## What stays, what goes
- **Stays,** because two readings can agree and still be wrong: size and sign against the company's other reports, earnings against the
  share count, dividends against the price data. These put "check" beside the score. They don't ask for another reading.
- **Goes:** sums, balance, footnotes, split columns, looks incomplete, the checked quote, and the `read_again` list.
- A key line without its tag is still refused: the screener couldn't find it.

## Reports already saved
- The 1,547 annual reports count as read twice.
- Anything else saved, mostly half-years, keeps counting, marked "read once", until a second reading is in. Its figures are hidden from the
  tools until then, so that the second reader can't see them.

## Tested before it goes live, with the pass marks set now
1. On the stored records, the comparison must find every one of the 42 mistakes by Claude that were put right, and every error planted
   in a figure the scores use (sign, digit, column, unit, missing row).
2. Ten saved reports are read again blind: annual and half-year, zip and PDF, a bank and a property company. No more than one row in 100
   may be sent to a third reader only because of layout or wording.
3. If either fails, it isn't released, and the owner sees the results before anything else is tried.

## Limits
- The server can't prove that the second reader is a fresh session; a session that sends its own reading twice would pass.
- A mistake both readings make isn't seen, unless a source comparison catches it. How often is unknown.
- A new report reaches the scores only after two readings; until then the company keeps its last figures.
