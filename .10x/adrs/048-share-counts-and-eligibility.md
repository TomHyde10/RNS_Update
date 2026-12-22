# ADR-048: Announced share counts, and which companies' figures can be relied on

**Status:** Accepted (extends ADR-037, ADR-039, ADR-042, ADR-046; ROADMAP Phase 1)
**Date:** 2026-12-22
**Feature:** share-counts
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
Market value rested on shares worked out as profit / EPS. Six companies tag pence as pounds (3i: 539.4), so theirs was 100
to 100,000 times too small, P/B about 0.01, and they ranked as the cheapest in the list. BP and Glencore round EPS too
coarsely to give a count, and AstraZeneca uses another tag. Eight companies' newest reports were over the 60 MB limit.

## Decision
1. Read each company's latest Total Voting Rights announcement into `share_counts` (`lib/shareCount.js`). A number counts
   only if the rest of the text bears it out (shares less treasury, stated twice, or none in treasury); otherwise the
   announcement before is tried, up to three, then nothing is saved.
2. Today's market value = that count x price, adjusted for later splits. EPS-implied shares are still used when there is no
   count; when other classes share in the company (`exact: false`); for dual-listed groups (Rio Tinto, Investec, Ninety
   One); and when the count is over 400 days old and at odds with the accounts.
3. Each report's EPS is checked against the count: out by a power of ten from 100, it is corrected, with a statement warning
   (grade 2); continuing EPS is held against continuing profit (Smiths 2026 sold a business for a £1.8bn gain). Out by another large amount, near the count's date, it is left out. Past months get corrected EPS but not
   today's count.
4. Packages of 60 to 400 MB are read in parts with range requests: the zip's directory, the report and its link files.
   Pictures, nearly all of the size, are dropped as they arrive. Peak memory in a test was 182 MB (HSBC).
5. `eligible` and `issues` on every company in `get_factors` and `/api/factors`. Only faults in the figures, age, size and
   trading count against a company. A real 75% fall or a very large dividend doesn't.

## Alternatives Considered
| Alternative | Why Not |
|---|---|
| Rely on "pence" in the label | LIO and CSN don't say it |
| Buy share counts from a data provider | Costs money; the announcements are free, official and already in the cache |
| Raise the 60 MB limit | Holds the whole file: Harbour Energy's is 268 MB |
| Exclude every P/B under 0.05 | Hides the error instead of fixing it, and would hide a genuine one |

## Consequences
- Of 302 real announcements, 293 give a count. Of the 251 that could be checked against EPS, 234 agree within 25%; 7 of the
  17 others are wrong EPS, and the rest are share issues, old announcements, other classes and one dual listing.
- About 40 companies have no announcement and keep implied shares.
- P/E changes for BP: EPS had been the one per ADS (six shares).
- First run after deploy: about 300 downloads, one a second.
