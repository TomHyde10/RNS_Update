# ADR-023: Share prices from Yahoo Finance for valuation ratios

**Status:** Accepted
**Date:** 2026-12-20
**Feature:** valuation
**Extends:** ADR-022

## Context
The user wants valuation ratios (P/E, EV/EBITDA, yield and so on), which need share prices. User choices
(2026-12-20): Yahoo Finance as the source; show both period-end and current valuations.

## Decision
- `lib/prices.js` fetches daily closes from `query1.finance.yahoo.com/v8/finance/chart/<TICKER>.L`; prices in pence
  (GBp/GBX) become pounds.
- To keep calls to a minimum (user request, 2026-12-20), closes are stored in Postgres (`lib/pricesStore.js`: tables
  `share_prices` and `price_symbols`; memory when there's no database).
  - A ticker is fetched only when no fetch has happened since the latest weekday 17:00 UTC (after the LSE close).
  - The first fetch takes 5 years; later fetches start a week before the last stored close.
  - Today's bar is never stored before the close is final.
  - A failed fetch falls back to stored closes and isn't retried for an hour. Concurrent requests share one fetch.
- Only end-of-day prices are used. "Now" is the latest stored close; Yahoo's live price is ignored.
- `valuation(row, rows, price)` in lib/statements.js is a pure function.
  - Market cap = price × shares; shares come from `shares_outstanding` (new line), else weighted shares, else
    profit to owners ÷ basic EPS, and the source is reported.
  - EV = market cap + net debt incl. leases + NCI.
  - Flow multiples use a year of flows, the same as the ratios.
- `/api/statements` and `get_statements` add `valuation` to each period (at the last close on or before the period
  end, within a week) and `current` per company (the latest period at the latest close).
- A price in a different currency from the statements gives no valuation (no FX).

## Alternatives Considered
| Alternative | Why Not |
|---|---|
| Alpha Vantage (free key) | User chose Yahoo; Alpha Vantage would need a key and has a 25-call daily cap |
| Paid feed (EODHD, FMP) | Cost; reconsider if Yahoo blocks the server |
| Keep prices in memory only | Every restart or 6-hour expiry refetched five years; the user wants calls kept to a minimum |
| Live (intraday) price for Now | Needs a call on every refresh; end-of-day is enough for valuation |

## Consequences
- Yahoo is unofficial and may refuse cloud IPs (Northflank). The page shows the reason when it does.
- Companies need their LSE ticker set on the watchlist.
- Without saved shares in issue, market cap is an estimate. Buybacks since the period end are not reflected in the
  Now column.
