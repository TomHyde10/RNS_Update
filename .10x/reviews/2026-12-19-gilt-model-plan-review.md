# Gilt model plan review (2026-12-19)

**Scope:** the plan proposed in chat to rebuild `Gilt_Model.xlsx` as a Gilts section of
the site, with the user uploading a FactSet gilt list. Brainstorming stage; nothing built.

## Checks run on the workbooks
- The model's `Gilt List` sheet is identical to `Gilt_List_18.12.2026.xlsx` (110 rows), so
  the workbook's cached results are a valid reference for that upload.
- With the workbook's inputs (minimum maturing £0, no duration limit, no withdrawals),
  Solver's answer is exactly the 10 highest cash-back scores at the 10% cap. The gap
  between the 10th and 11th scores is 0.00068, so no tie.
- All 23 maturities stored as dates in the list have day and month swapped; names are the
  only reliable source (the model already uses them).

## Findings
| # | Role | Finding | Change to plan |
|---|---|---|---|
| 1 | CTO | ADR-005 removed an unused gilt tool on the same day. Building another needs a usage case: who runs it, how often, and what Excel can't do (Solver add-in step, inputs not remembered, desktop only). | Confirm with user before Phase 1. |
| 2 | QA | The only reference answer has no binding constraints and no withdrawals, so the hardest code (linear program with minimum-maturing/duration constraints, sale simulation, +1%/+2% proceeds) has nothing to be checked against. | User supplies 2 more Excel runs: one with a minimum maturing and duration limit, one with withdrawals that force sales. |
| 3 | Security | Upload as raw binary would bypass the JSON content-type rule that stops cross-site posts; the reused zip reader inflates with no size limit (zip bomb). | Send the file base64 inside JSON (list is ~20 KB, under the 1 MB body cap); `maxOutputLength` on inflate; first sheet only; 150 rows max, as Excel. |
| 4 | Security/DBA | Named per-client plans would store clients' financial details while database backups are still parked. | Default to saving only the last list and inputs, with no client names; per-client plans only after backups exist. |
| 5 | Architect | ADR-005's costs were startup fetches and a scheduler. | No startup work, no scheduler, no external calls: holidays from the old calendar module (table to 2028 + rules). |
| 6 | Staff | Old `bondMath.js` is curve-based (ACT/365) and not Excel-compatible; only `calendar.js`, `zip.js`, `xlsx.js` are reusable. Excel's YIELD/PRICE/MDURATION/COUP* (basis 1, short last period) must be written fresh. | Estimate raised from ~3 to ~4 days; Excel-function parity first, as its own task with tests. |
| 7 | Senior | Two endpoints are enough: `POST /api/gilts/list` (parse upload) and `POST /api/gilts/plan` (inputs + list → full result), recalculated on input change. | Adopted. |
| 8 | PM | Success = same answer as Excel for the same inputs, no Solver step, upload to plan in under a minute. | Adopted as acceptance criteria. |
| 9 | Model | "Yield after tax" uses the clean price and ignores the accrued-interest relief the cash-back score includes, so the yield tile and the optimiser's ranking can disagree slightly. | Keep for parity; note it on the page. |

## Verdict
Plan is sound with changes 2–7. Blocked on: usage case (1), saving choice (4) and two
reference runs from Excel (2).

## Outcome (2026-12-19)
Scrapped by the user after finding 1 (no usage case beyond the spreadsheet). Nothing built.
