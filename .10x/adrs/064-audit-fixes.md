# ADR-064: What an audit of the whole app put right

**Status:** Accepted, asked for by the owner (amends ADR-031, ADR-035, ADR-042, ADR-052)
**Date:** 2026-12-22
**Feature:** digests, prices, valuation, portfolio, watchlist

## Decision
1. **Digests** leave out companies no longer on the watchlist: nothing refreshes them, so one made every digest two days late.
   A company not refreshed for 3 days (was 2) stops holding the others back, longer than the gap between Friday's and Monday's
   refreshes. If none was refreshed, nothing new is covered. An "as they occur" digest that has sent nothing starts from when it was set up.
2. **Splits** are asked for with the dividends, 1 more call a code a week. ADR-035 looked only after a 20% move, but a
   consolidation beside a special dividend leaves the price where it was (Johnson Matthey, August 2026).
3. **Lines without a tag** are told apart by label and value; before, only the first of a statement counted. Those below the
   closing cash are a note and don't count (Halma gives its rent again there).
4. **A holding that has left the table** (paused, removed, taken over) is worth its latest stored close, not its price at the last rebalance.
5. **The page saves only the companies it changed.** When the list can't be loaded it says so, and doesn't offer the browser's own.
6. A lost connection during a transaction no longer stops the app; a reading list and a company's dividends are each replaced in one transaction.

## Consequences
- A consolidation of the kind in 2 can be up to a week late.
- Closes, splits and dividends are still fetched only for the watchlist, so a holding that is paused or removed keeps its last stored close.
- Two pages editing the same company: the later save wins.
