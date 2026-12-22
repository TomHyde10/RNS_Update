# ADR-039: Reader fixes from a test against printed reports; sizes checked between reports

**Status:** Proposed
**Date:** 2026-12-22
**Feature:** esef-accuracy

## Context
Saved statements were compared with 41 printed annual reports: 97.5% of values matched. The worst errors gave no
warning, because a dropped decimal point or a wrong scale puts every line out alike and the sums still add up.

## Decision
1. **Size check, on read** (`checkSizes`, called by `listStatements`): a year is printed in two reports. The same tagged
   figure 10, 100, 1,000... times the other puts a warning on both. It is worked out when statements are read, so it covers
   rows already saved and doesn't depend on build order. Nothing is corrected: either report could be the wrong one.
2. **Reader (builder v4):** a comma-decimal number printed with a decimal point is read as printed; a bracket ending the
   cell before a number makes it negative; a row whose sign agrees with its tag in one column but not another gives a
   warning; the statement is the run of tables holding the most of its concepts, not the first; rows with two or more
   components of equity are left out.
3. **`scripts/esef-answers.js`** reads nine filings that were wrong and checks them against their printed values.

## Consequences
- On the 1,462 saved filings the size check warns on 14 rows (7 companies), including all three silent errors.
- The Screen doesn't act on the warnings yet: a flagged EPS still ranks.
- The reader changes were tested on made-up tables and four stored filings, not on the filings that failed: the session
  couldn't reach the FCA. Run `esef-answers.js`, and `esef-eval.js --compare` against v3 (ADR-033), before rebuilding.
