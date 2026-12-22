# ADR-045: Grade each statement 1 to 3 by what the filing can check about itself

**Status:** Proposed
**Date:** 2026-12-22
**Feature:** esef-accuracy

## Context
The reader will never be right every time. Statements it can't vouch for should go to Claude or a person, so it has to know
which those are without knowing the right answer. A filing says the same thing several times (tags, totals, next year's
comparatives); a misreading usually makes two of them disagree.

## Decision
1. Each statement, not each report, is graded: **1** passed every check, **2** has a warning, **3** couldn't be read.
2. Every check writes a warning starting with its statement's name. The grade is worked out from those when rows are read
   (`gradeStatements`), so nothing new is stored. A warning of no known kind still makes a 2.
3. New checks: results tagged with the opposite sign; results with the opposite sign in next year's report; a balance sheet
   that doesn't balance; one period split over two columns; footnotes read as lines.
4. "Adds up 5 tagged items but only 4 are printed" doesn't lower the grade: if it matters, the sum is wrong too.
5. Rows from a reader before v6 are ungraded: they haven't had every check.

## Measured
- 64 random filings (192 statements): 168 grade 1, 18 grade 2, 6 grade 3 (two files too large), before the split-column check
  moved two more to grade 2. 10 of the 18 were footnotes, whose figures are extra lines, not wrong ones.
- Against PDFs, before that check: 175 grade 1 statements, 10 with a difference. One was a misreading (Chesnara 2023, a year
  split over two columns, which the check now catches); the rest were notes, the filing's own rounding (Aviva's EPS of 0.3
  pounds) or the comparison misreading the PDF.
- The sums miss lost minus signs: they allow for printed signs that differ from the tags. Savills 2020 reads its financing
  outflow as +77.6; the sign checks show it.

## Not done
- Comparing every figure with next year's report: 263 of 3,052 differ, too many to be misreadings; companies restate.
- The factors still use every grade. Leaving grade 2 out before anything corrects it would only blank rankings.
