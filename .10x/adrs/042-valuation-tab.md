# ADR-042: Valuation tab; companies ranked on price to book alone

**Status:** Accepted (amends ADR-037's Value factor)
**Date:** 2026-12-22
**Feature:** valuation
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
The user wants P/B, EV/EBITDA, EV/EBITA, EV/EBIT and dividend yield on each company, and a valuation score from P/B by
which companies are ranked. The Value factor averaged earnings yield and book yield.

## Decision
1. Operating companies get a Valuation tab: the score, then each multiple beside its sector median.
2. The score is the `value` factor, now book yield (1 / P/B) alone: 0-100 within the GICS sector, 100 = lowest P/B.
   Offered a blend of the multiples, the user chose P/B only. There is one value rank, not two. P/E stays, unranked.
3. Negative equity, losses and negative EV give "n/m" and no rank, never a cheap-looking negative.
4. Figures come from the latest annual ESEF report, by tag and, for companies' own tags, by label (`lib/valuation.js`):
   - Shares: profit attributable / basic EPS; total profit where there are no minority interests. Not used when EPS is
     printed so coarsely that rounding alone could move it more than 10%.
   - EV = market value + borrowings + leases + minority interests - cash and short-term deposits. Pensions are left out.
   - EBITDA = reported operating profit + depreciation and amortisation (with impairment where reported as one line).
     Blank unless both are covered. EBITA adds back all amortisation, only where it is reported apart.
   - Dividend yield = dividends paid to shareholders in the year / market value, specials included.
5. Companies in Financials get P/B and dividend yield only: borrowing is their trade, so EV means little.

## Alternatives Considered
| Alternative | Why Not |
|-------------|---------|
| Blend P/B, EV/EBIT, EV/EBITDA, dividend yield | Recommended; the user chose P/B only |
| A second rank beside Value | Two competing measures of cheapness |
| Buy fundamentals from EODHD | User: calculate these ourselves |

## Consequences
- P/B ranks companies with few assets or large buybacks as dear whatever they earn (Sage: about 26x).
- On 58 real reports: P/B 53, EV/EBIT 49, dividend yield 50, EV/EBITDA 29, EV/EBITA 19. The rest have the figures only in
  the notes, or in one line that can't be split.
- Bank equity and profit include AT1 holders' share, so bank P/B is approximate. Property companies' operating profit
  includes revaluations.
- Book value is as of the year end; the share count is the year's average.
