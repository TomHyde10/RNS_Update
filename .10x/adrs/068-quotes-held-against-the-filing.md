# ADR-068: A failed check is settled by the filing, not by Claude's word

**Status:** Accepted, asked for by the owner (replaces ADR-067's decision 2). Replaced by ADR-070
**Date:** 2026-12-23
**Feature:** statements

## Context
ADR-067 let Claude settle a failed check with `confirmed: true` on a second save. Nothing showed that it had looked again.

## Decision
1. `save_statements` takes `printed`: rows copied from the filing. The server opens the filing itself (the text `get_document` gives) and a
   row counts only if it is in there, has at least half the words of the line's label, and then the line's saved figures side by side,
   signs and brackets too.
2. A check is settled when every line behind it is borne out, not only the one it names: for a sum, the total and all its parts,
   as any of them could be the misread one. The reply lists what is left to quote (`to_quote`).
3. A sum that doesn't add up is still refused, unless the filing prints it so. It is no longer sent as a plain line, which hid it.
4. `confirmed: true` is gone. One save with good quotes is enough: it is the filing that vouches.
5. No quote settles a missing line, a year split over two columns, or a figure 100 or 1,000 times out (no row shows its unit). Nor can
   one be checked when the filing can't be opened or its text is scrambled. Those stay marked "check".

6. A figure saved as blank or nought must be printed as a dash or nought: a gap in the row could be a figure left out.

## Measured
On 57 of the 113 failing reports, with quotes made by a script: 99 of 147 failed checks could be settled; 17 of the others can't be by any
quote (point 5), and most of the rest are rows whose label and figures are apart in the filing's text, or whose blank isn't printed.
Of 1,080 lines with a sign or digit made wrong or a figure blanked, 6 found a row to back them: 5 are figures the filing prints with
both signs in different places, 1 a row of the same name elsewhere.

## Consequences
- It proves the figure, not its meaning: a wrong tag passes, and so does a line that mixes two things (Barclays' dividends).
- A row from another table with the same label and figures counts too, such as the parent company's.
