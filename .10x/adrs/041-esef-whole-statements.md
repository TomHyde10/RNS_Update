# ADR-041: Read whole statements: split roles, clip boxes, and a warning when one looks cut short

**Status:** Proposed
**Date:** 2026-12-22
**Feature:** esef-accuracy

## Context
Reader v4 was run on 64 random filings (one per company) and compared both ways with the PDF each company filed. About 99%
of the lines it read matched. The larger fault was lines not read: of 507 saved filings (120 random companies), 23 had a
statement missing or cut to a few lines, 6 of them with no warning. `esef-eval.js` can't show this: it measures coverage
against the role the reader picked, and the role was often the wrong one.

## Decision (builder v5)
1. **Roles.** Links with the same role are joined (some filers split a balance sheet over 5 to 12). Role names are tested
   without punctuation, with `Pnl` and `ProfitLoss` added. A balance sheet or cash flow with no role by name is the largest
   role holding total assets, or operating cash flow (Shell, Weir and CCEP file theirs under comprehensive income).
2. **Clip boxes.** Text in a pdf2htmlEX clip box is placed from the box's corner, so the box's position is added.
3. **A note is not the statement.** If the tables found hold under half of the role's concepts, the document-order reading is
   used when it finds more lines. Changes-in-equity rows are left out of that reading too.
4. **"Looks incomplete" warning** (`missingParts`): under 8 lines, or no profit / tax, equity / assets, or two of the three
   cash flow totals. One missing cash flow total is allowed: Close Brothers prints no financing total. It is worked out when
   a filing is built, so saved statements get it on rebuild.

## Consequences
- All 19 failures in the build log that weren't "too large" now read, as do the truncated filings except Lloyds 2021 (its
  tags are in a hidden block), which now has the warning.
- On the saved filings the warning marks the truncated ones and no whole one.
- Eight of the newly read filings (AML, BMS, RIO, AAL, RCH, WEIR, BGEO, XAR) were compared with their PDFs: all 801 lines with
  values match, 3 of them with a wrong label (Reach). The rest were checked by line counts and sums only.
- Not fixed: a label and its numbers on baselines a pixel or two apart become two rows (SThree, Unite 2025, GPE). A fixed
  tolerance repairs SThree but breaks Eurocell.
