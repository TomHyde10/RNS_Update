# ADR-033: ESEF reader falls back to document order; changes are scored on real filings

**Status:** Accepted
**Date:** 2026-12-21
**Feature:** esef-page-layouts
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
The reader (ADR-024) rebuilds statements from layout: HTML tables, or converted-PDF pages. 175 filings failed because
their converter's layout wasn't one it parsed, and each new converter meant a new parser written against the filings
that failed, which risks fitting those filings rather than the formats.

## Decision
1. Keep the layout parsers, and add one layout-free fallback per statement: the statement's facts in document order,
   lines split where words come between numbers, labels from the text before each line's numbers.
2. Judge every reader change with `scripts/esef-eval.js` on real filings, against the filing itself (coverage, label
   match, presentation order, sums), with a set of companies never opened during development and a
   saved-output diff against the previous version on filings that already read.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|-------------|------|------|---------|
| A parser per converter (INTEGIX, positioned boxes) | Exact layout | Three more parsers, each fitted to a few filings | The fallback read them at 89-100% label match |
| Lines and labels from the presentation linkbase only | Layout-free, always ordered | Filed labels, not printed ones; IFRS labels not in the zip | Printed labels are the product (ADR-024) |
| Claude transcribes failures (save_statements) | No reader work | ESEF zips are refused by design; per-filing cost | Reader now reads 99% |

## Consequences
### Positive
- 99% of build-log failures and of unseen companies' filings read; no regression on filings that read before.
### Negative
- A converter writing numbers before labels reads wrongly beyond the one-number case handled.
- The corpus (6 GB of zips) lives outside the repo; re-downloading it is needed to rerun the scoring.
### Risks
- The fallback may pick the wrong stretch of facts where a note repeats the statement's concepts densely; the
  scoring's coverage/order numbers flag it.
