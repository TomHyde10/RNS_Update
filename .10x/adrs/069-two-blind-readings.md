# ADR-069: Two blind readings, and only the rules that compare sources

**Status:** Accepted by the owner, built and tested on `claude/epic-mccarthy-do5poz`; not on `main` until the owner has seen the results below
**Date:** 2026-12-23
**Feature:** statements (replaces ADR-067's and ADR-068's checks, and most of ADR-045)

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

## Results, 2026-12-23
1. **Passed.** Every known mistake was found: the 42 put right and the 5 others of the 47 (20 of them an extra column, replayed as one). So was
   every planted error, about 13,000: signs, digits, blanks, columns, missing rows, currency, scale, earnings per share unit. All 1,547 reports
   compared with themselves show no difference.
2. **Passed.** Ten reports read blind (Lloyds, Savills, United Utilities, Barratt Redrow, DFS from zips; L&G, Clarkson, ITV from the PDF; the
   Hays half-year from a PDF and A.G. Barr's from a web page): no figure differs in 922 rows. 2 rows (0.2%, in 2 of the 10 reports) go
   to a third reader, for their tag. The two half-years aren't in the stored records, so both were read twice.

**Added after seeing Test 2:** the comparison covers tags too. The two readers gave the same figure another tag in those 2 rows (L&G's revenue,
Hays' equity), and the scores find figures by tag, so matching figures alone would have let one through. A tag counts only where it is one the
scores look for, or changes a figure they take from the report; about 3% of rows differ in ways that change nothing.

**Not shown by this:** the readers in Test 2 made no mistake, so it measures false alarms, not how often two readers share a mistake.

## As built
- `lib/readings.js` compares; `lib/statementsStore.js` keeps unsettled readings in `statement_readings`. `save_statements` takes `reading`: 1, 2 or 3.
- A difference in currency, scale, unit or columns needs the whole report from the third reader, not rows.
- Three that differ show in Settings, Background jobs: the owner picks a reading for each row, or has it read afresh.
- What was saved before stays until a new pair of readings agrees.
- A report read only once puts "check" beside the score.

## Limits
- The server can't prove that the second reader is a fresh session; a session that sends its own reading twice would pass.
- A mistake both readings make isn't seen, unless a source comparison catches it. How often is unknown.
- A new report reaches the scores only after two readings; until then the company keeps its last figures.
