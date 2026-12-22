# ADR-049: De-listed companies in the factor history

**Status:** Accepted (extends ADR-046; design approved by the user 2026-12-22)
**Date:** 2026-12-22
**Feature:** delisted-companies
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
Past ranks compare today's watchlist only. Companies taken over or failed since are missing, which flatters the past. The
user wants them added, in their own area of the Edit companies window, and able to be switched on or off.

## Decision
1. They live in their own table (`delisted_companies`), not in `watchlist_companies` with a flag: about twenty places read
   the watchlist (feed, digests, push, prices, betas, integrity, MCP), and one missed filter would show a dead company as live.
2. The drafted list is `config/delisted.js` (main-market operating companies, from the FCA archive's exit notices); a database row overrides or adds to it, as sectors do. A drafted company can
   be unticked, not removed.
3. One main switch (`delisted_state.included`), **off** until the user has checked the draft. It and each tick only decide
   who is passed to `factorHistory.update`; nothing stored is lost, and the history's signature works the months out again.
4. A company counts at a month end on or before its last trading day, never after: a last close is otherwise carried on.
5. Closes are stored under `<LEI>.GONE`, never the ticker, as London tickers are reused by other companies.
6. Closes come from the EODHD de-listed symbol list (1 call when there is anything to fetch) and 2 calls a company, once.
   A symbol is taken by ticker or name, and only if its last close is within 20 days of the last trading day. Otherwise the
   company has no prices, the window says why, and it isn't in the ranks. Changing its ticker or date asks again.
7. A company moved from the active list takes a copy of the closes already stored, so EODHD isn't asked.
8. In the window they are a second list behind an Active / De-listed switch, not a section below: about 367 active rows would bury it.
9. Reports use the same nightly plan, builder and half-year reader as active companies.

## Alternatives Considered
| Alternative | Why Not |
|-------------|---------|
| A `delisted` flag on the watchlist | Every reader of the watchlist would need the filter |
| Trust the ticker | A reused ticker returns the new company's prices |
| List from memory | Misses failures, wrong dates; drafted from the FCA archive's cancellation notices instead |

## Consequences
- Survivorship bias is reduced, not removed: today's list was chosen today, and some companies will lack prices.
- A company's last part-month, including a collapse after its shares were suspended, isn't in any month end.
- EODHD's coverage of de-listed London shares could not be checked from here (no key): the window shows what was found.
