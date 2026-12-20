# Trust figure sections — design (approved 2026-12-20, ADR-014)

| Section | Rows |
|---|---|
| Performance | NAV per share · Net assets · Share price · NAV total return · Share price total return · Benchmark total return |
| Income | Revenue return per share · Dividend per share · Dividend yield · Dividend cover (calc) · Revenue reserve per share · Revenue reserve cover (calc) |
| Gearing | Gearing · Borrowings |
| Discount & buybacks | Discount · Shares bought back (cost) |
| Other reported figures | Ongoing charge · extras (alphabetical) |

Calculation rules in ADR-014. Sections with no values are omitted; a calculated row shows only if one value exists.
Companies keep ADR-013 groups. Merchants is re-saved once through Claude to move extras into core ids.
Tests: validator accepts new ids; page shows sections in order and calculated cover (incl. half-year reserve cover
from the prior annual dividend, blank on unit mismatch).
