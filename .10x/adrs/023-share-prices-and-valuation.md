# ADR-023: Share prices from Yahoo Finance for valuation ratios

**Status:** Accepted
**Date:** 2026-12-20
**Feature:** valuation
**Extends:** ADR-022

## Context
The user wants valuation ratios (P/E, EV/EBITDA, yield and so on), which need share prices. User choices
(2026-12-20): Yahoo Finance as the source; show both period-end and current valuations.

## Decision
- `lib/prices.js` fetches `query1.finance.yahoo.com/v8/finance/chart/<TICKER>.L?range=5y&interval=1d`. This gives
  daily closes and the latest price in one call per ticker, kept in memory for 6 hours; a failure is not cached.
  Prices in pence (GBp/GBX) become pounds.
- `valuation(row, rows, price)` in lib/statements.js is a pure function.
  - Market cap = price × shares; shares come from `shares_outstanding` (new line), else weighted shares, else
    profit to owners ÷ basic EPS, and the source is reported.
  - EV = market cap + net debt incl. leases + NCI.
  - Flow multiples use a year of flows, the same as the ratios.
- `/api/statements` and `get_statements` add `valuation` to each period (at the last close on or before the period
  end, within a week) and `current` per company (the latest period at today's price).
- A price in a different currency from the statements gives no valuation (no FX).

## Alternatives Considered
| Alternative | Why Not |
|---|---|
| Alpha Vantage (free key) | User chose Yahoo; Alpha Vantage would need a key and has a 25-call daily cap |
| Paid feed (EODHD, FMP) | Cost; reconsider if Yahoo blocks the server |
| Store prices in Postgres | Yahoo gives five years in one call; a memory cache is enough at watchlist scale |

## Consequences
- Yahoo is unofficial and may refuse cloud IPs (Northflank). The page shows the reason when it does.
- Companies need their LSE ticker set on the watchlist.
- Without saved shares in issue, market cap is an estimate. Buybacks since the period end are not reflected in the
  Now column.
