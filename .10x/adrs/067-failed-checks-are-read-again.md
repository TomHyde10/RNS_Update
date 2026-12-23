# ADR-067: A statement that fails a check is read again

**Status:** Accepted, asked for by the owner (extends ADR-045, ADR-062, ADR-066); the reading again of failed checks replaced by ADR-070, the dividend rule stands
**Date:** 2026-12-23
**Feature:** statements, factors

## Context
The owner wants tests on every statement, and those that fail read again by Claude, rather than fixes by hand. The checks existed
(ADR-045), but any saved report counted as done. Most faults found so far weren't misreadings: Barclays really prints dividends and
coupons in one line, so reading it again gives the same figure.

## Decision
1. **Checks on copying** (sums, balance, signs and sizes against the company's other reports, footnotes, columns, missing parts): the
   report is `read_again` in `get_extraction_plan` and `get_build_log`, with what failed, and is counted under Background jobs. Set
   at every save, for the company's other reports too, and each night.
2. **A second reading settles it.** `save_statements` with `confirmed: true` says the report prints it so. It counts only for a kind of
   fault the reading before had too, so one reading can't vouch for itself. A new kind of fault, or a save without it, asks again.
3. **Until then** the figures count and the company is marked "check". Leaving them out would only blank ranks.
4. **Checks on meaning** (ADR-066) don't send a report back: the copy is right. Where another source gives the figure, it is used by
   rule: when the accounts' dividends are 1.5 times from the price data's, whether companies pay 10 or 60 days after going
   ex-dividend, the dividend yield and growth come from the price data, a share.
5. The checks run when a statement is read from the database, not as saved with it, so a new or better check reaches every report at
   once. "(€ cents)" in a label is no longer taken for a footnote.

## Measured
- 113 of the 1,547 readings failed a copying check before 5, 16 of them a company's newest. Most are sums.
- The dividend rule was tried on the 245 scored companies with a year of dividends at hand. It fires for four, rightly: Barclays
  (yield 4.2% to 2.1%), Schroder Real Estate (4.2% to 8.2%) and Greencore (0.5% to 0.9%), whose shares about doubled, and Paragon (none to
  5.6%), whose cash flow prints only totals. Schroder's score goes from 8 to 16; no other moves more than 3.
- A fixed 40 days would have been wrong for IAG, which goes ex-dividend days before it pays.

## Consequences
- `save_statements` refuses sums that don't add up, so a report that prints such a sum is saved with that line as a plain one. It then
  passes without `confirmed`.
- The server can't tell whether Claude really looked again.
- Wrong dividends in the price data would now be used too; ADR-059 checks those of companies held.
- A wrong tag, or a lost line where no total is printed, still passes.
