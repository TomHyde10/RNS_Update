# ADR-054: A tracker fund in place of the FTSE All-Share

**Status:** Accepted, the owner's choice (amends ADR-038, ADR-053)
**Date:** 2026-12-22
**Feature:** portfolio, betas
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
EODHD returns no closes for `FTAS.INDX` and lists no London All-Share index, so the live site never had betas, the Indices
page or a comparison for the portfolio.

## Decision
1. Use the closes of the SPDR FTSE UK All Share fund (`FTAL.LSE`, launched 2012, 0.20% a year).
2. Store them as `FTAL.INDX`: codes ending `.INDX` are already kept out of the share price checks.
3. Every page calls it the FTSE All-Share fund, and the track record says its dividends are reinvested.

| Option | Why not |
|---|---|
| FTSE 100 fund that pays dividends out | Large companies only; the portfolio holds many smaller ones |
| XASX | Tracks a screened MSCI index now, not the All-Share |
| No comparison | Leaves the track record without a yardstick |

## Consequences
- The comparison favours the fund by about the market's dividend yield a year, until the portfolio counts dividends.
- Betas barely change: weekly moves, with dividends a small part of them.
- shortcut: a split of the fund isn't adjusted for; add its splits if it ever has one.
