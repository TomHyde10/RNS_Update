# Frontend refresh — design

**Date:** 2026-12-19
**Feature slug:** `frontend-refresh`
**Status:** Approved in brainstorming (layout, behaviour, removals); awaiting the user's review of this spec

## Why

The user opens RNS Update to find out three things (asked 2026-12-19):
1. what's new since the last visit,
2. one trust's filing history,
3. recent filings across the watchlist, of every type.

They mostly use it on a desktop. Problems with today's page, seen in local screenshots:
- **Header:** six unrelated controls in one row: Notifications, Diagnostics, auto-refresh, the "Updated" time, Refresh and Theme. On a phone they wrap into three rows.
- **Sidebar:** mostly empty. "Companies" shows only Add and Edit, never the companies.
- **Summary text:** reads like debug output ("0 companies loaded from memory, 21 loaded from NSM").
- **Default view:** 7 days of annual and half-year reports only, which is usually one or two rows.
- **Company names:** shown as the FCA stores them, e.g. "JPMORGAN ASIA GROWTH & INCOME PLC;", centred and dotted-underlined.
- **"New" marking:** lasts only for the page load where a filing first appears.
- **Trust history:** a separate modal window.

The user never uses saved views, the filing calendar or due dates, or the per-row Send Notification button.

## Scope

**In scope:**
- A new layout and behaviour for `index.html`, `app.js` and `style.css`.
- Removing the unused features, together with the server code that only they use.

**Out of scope:**
- The MCP endpoint, email digests, push notifications, RSS, CSV, watchlist storage, the NSM fetching and caching, and Basic Auth. They stay as they are.
- A framework or build step. The frontend stays plain JavaScript (approach chosen 2026-12-19).

## Layout

Desktop-first. Below about 900px wide, the watchlist folds above the feed as a collapsible list.

```
┌──────────────────────────────────────────────────────────────┐
│ RNS Update        [Search…]    Updated 14:15 [↻]   [Menu ▾]  │
├──────────────────┬───────────────────────────────────────────┤
│ WATCHLIST    [+] │ [All][Results][Dividends][Portfolio][Other]│
│ All trusts    12 │ Last 30 days ▾                             │
│ Merchants        │───────────────────────────────────────────│
│ Edinburgh      2 │ NEW SINCE LAST VISIT (3)  [Mark all seen]  │
│ …                │ ● JPMorgan Asia G&I  Annual Report 2026 …  │
│                  │ TODAY                                      │
│ Group: All ▾     │   Polar Capital Tech  Half Year Report …   │
└──────────────────┴───────────────────────────────────────────┘
```

- **Top bar:**
  - title
  - a search box that filters the loaded feed by trust name, headline or report type as you type (this replaces today's filter box and the Keyword setting)
  - "Updated hh:mm" with a refresh button that bypasses the cache, as Refresh does now
  - a **Menu** button
- **Menu**, a dropdown, in this order:
  - Notifications (the existing email digest window)
  - Push notifications on/off (shown only when the server supports push, as now)
  - Auto-refresh (off / 5 / 15 / 30 / 60 min, as now)
  - Theme (Auto / Light / Dark)
  - RSS feed link
  - Download CSV
  - Edit companies (the existing window)
  - Diagnostics (the existing window, loaded on open as now)
- **Watchlist (left, adjustable width):**
  - "All trusts" first, then each trust by its watchlist name, never the FCA's company string
  - beside each trust, the number of unseen filings in the current period and types; nothing when it is zero
  - the selected trust is highlighted
  - **+** opens the existing Add companies window
  - a group selector at the bottom, replacing the "All groups" dropdown, which limits both the list and the feed to that group
- **Feed (right):**
  - **Type chips** (one at a time):
    - All
    - Results (Annual + Half-year Financial Report)
    - Dividends (Dividend Declaration)
    - Portfolio (Portfolio Update)
    - Other: every type not in another chip, NAV still excluded server-side
  - **Time period:** 24 hours, 7, 14, 30 or 90 days. The default is **30 days**.
  - **"New since last visit (n)"** first, with a **Mark all as seen** button. It is hidden when there are none.
  - The remaining filings follow, grouped under headings: **Today**, **Yesterday**, then the date (e.g. "Mon 14 Dec").
  - **Each row:**
    - an unseen dot
    - trust name (clean)
    - the headline, linking to the document in a new tab
    - a coloured type tag
    - the time, or the date in history mode
  - **Empty state:** "No filings in the last N days for these types." with a hint to widen the period.
  - **Status line (one line, plain English):** "12 filings · 3 new · last 30 days". The memory/NSM counts move to Diagnostics.

## Behaviour

- **Data:** the feed asks the server for every filing type at once (`/api/reports?…&all=1`) and the chips, search and trust selection filter in the browser, so switching chips needs no request. `all=1` is a small server addition: every non-NAV filing in the window is returned as `reports` (with the watchlist name and id), with no `scannedItems`. The RSS link sends `all=1` for the All and Other chips and the matching categories for the others, so `/api/feed` accepts `all=1` too.
- **Dropped settings:** Keyword (the search box covers it) and "Other report types" (every type is already loaded, and the Other chip shows them).

- **"New" persistence:**
  - A filing is unseen until the user opens its link or presses Mark all as seen.
  - Loading the page no longer marks anything as seen.
  - Seen state is stored where it is today: on the server (`/api/seen`) when there is a database, otherwise in this browser.
  - First visit (nothing seen yet): every loaded filing is marked seen, as now, so the first view isn't all "new".
- **Unseen counts per trust** are computed in the browser from the loaded feed and the seen set.
- **Trust history mode:**
  - Clicking a trust shows only that trust in the feed: a header with its name and LEI, all types, the **last 365 days** (the web app's existing limit), the same chips, and grouping by month instead of by day.
  - Choosing "All trusts", or pressing the browser's Back button, returns to the full feed.
  - This replaces the history modal.
- **The URL holds the state** (`?trust=<LEI>&type=results&days=30&q=…`): refresh, Back/Forward and bookmarks restore it. Today's `syncUrlWithState` mechanism and the encrypted view links (`/api/view`, `VIEW_TOKEN_SECRET`) keep working.
- **Keyboard:**
  - `/` focuses search
  - Esc closes the menu, popovers and windows
  - all controls are real buttons or links with visible focus

## Removals

- **Frontend:**
  - the saved Views panel (the `rns-views` localStorage key becomes unused and is left in place)
  - the calendar button and window
  - the due-dates pill and window
  - the per-row Send Notification button
  - the history modal (replaced by history mode)
- **Server:**
  - `/api/due-dates` and `lib/dueDates.js`
  - `/api/calendar.ics` and `lib/buildIcs.js`
  - `/api/notify` and `lib/sendNotification.js`
  - `findReport` in `lib/fetchReports.js`, used only by `/api/notify`
  - their tests: `test/dueDates.test.js`, `test/buildIcs.test.js`, and any notify tests
  - the README sections for each
- **Kept:**
  - `lib/emailLayout.js`, which digests still use; its comment mentioning `sendNotification` gets updated
  - every digest, push, RSS, CSV, watchlist, seen and MCP route

## Error handling

- If the feed request fails: an inline message in the feed ("Couldn't load filings: <reason>. Retry"). The watchlist stays usable.
- If saving seen state fails: the filing stays marked as seen on screen, the error is logged to the console, and the next load corrects it. Nothing is shown to the user, as now.
- If one trust's NSM fetch fails, the server returns the rest as it does now. A note in the status line says how many trusts couldn't be loaded, with details in Diagnostics.

## Testing

- **Server:** the existing `npm test` suite, minus the removed modules' tests, plus a test that the removed routes now return 404.
- **Frontend:** a Playwright script run locally against the real server with a stubbed NSM, as in `test/hardening.test.js`. It is kept in `test/` and runs with `npm test`. It checks:
  - the feed renders grouped by day
  - chips filter
  - search filters
  - clicking a trust enters history mode and Back leaves it
  - opening a link marks it seen and the count drops
  - Mark all as seen clears the section
  - reloading keeps the state from the URL
  - no console errors
- **Manual:** screenshots at 1366×900 and 390×844 in light and dark themes, reviewed before shipping.

## Risks

- **`app.js` (about 3,000 lines) is rewritten in large parts.** Mitigation: keep the data and API functions (watchlist, seen, push, subscriptions, notifications window) and replace only the rendering and layout code. Each step is committed with the suite passing.
- **The "new" behaviour changes:** a filing that is never opened stays new. That is intended. Mark all as seen is always one click away.
