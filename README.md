# RNS Update

A lightweight site that watches a list of companies you manage and shows
their report disclosures for a time period and set of report types you
choose — sourced directly from the FCA's **National Storage Mechanism**
(data.fca.org.uk), the UK regulator's public repository for company
disclosures. No API key, no account, no cost.

Static HTML/CSS/JS frontend served by a small persistent Node server
(`server.js`), deployed on Northflank (see [How it runs](#how-it-runs)).

What the app does, feature by feature, and what is planned next: [ROADMAP.md](ROADMAP.md).

## Contents

- [Quick start](#quick-start)
- [How it runs](#how-it-runs)
- [Using the app](#using-the-app)
  - [Companies](#companies)
  - [A company's page](#a-companys-page)
  - [Filings](#filings)
  - [Screener](#screener)
  - [Portfolio](#portfolio)
  - [Indices](#indices)
  - [Sectors and factors](#sectors-and-factors)
  - [The address bar](#the-address-bar)
  - [Alerts and Settings](#alerts-and-settings)
- [Notifications](#notifications)
  - [Automatic email digests](#automatic-email-digests)
  - [Push notifications](#push-notifications)
- [Authentication](#authentication)
- [Encrypted view links](#encrypted-view-links)
- [Sharing data across browsers and devices (Postgres)](#sharing-data-across-browsers-and-devices-postgres)
  - [The persistent NSM cache](#the-persistent-nsm-cache)
  - [The shared watchlist](#the-shared-watchlist)
  - [Shared "seen" tracking](#shared-seen-tracking)
- [Configuration reference](#configuration-reference)
- [API integration notes: the NSM search](#api-integration-notes-the-nsm-search)
- [Connecting Claude (MCP)](#connecting-claude-mcp)
  - [Key figures](#key-figures)
  - [Statements as written](#statements-as-written)
- [European filings (France and the Netherlands)](#european-filings-france-and-the-netherlands)
- [Deploying](#deploying)
  - [Northflank](#deploying-northflank)
- [Testing](#testing)
- [Project layout](#project-layout)
- [Known limitations](#known-limitations)

## Quick start

```
npm install
npm start
```

Then open <http://localhost:3000>. No `.env` file is needed to run the core
app — see `.env.example` for every optional variable, all of which unlock
one specific feature and are otherwise safely left unset.

`config/watchlist.js`'s companies seed the watchlist when it is empty (a
first visit, or a new database), via `/api/watchlist`; see
`initWatchlist()` in `app.js`. After that the list is yours: a removed
default stays removed. The watchlist otherwise lives in that
browser's `localStorage`, unless you've enabled the [shared
watchlist](#the-shared-watchlist).

## How it runs

Everything runs in one persistent Node process, **`server.js`**: locally
(`npm start`), in the **Docker** image, and in production on
**Northflank**. Because the process stays alive between requests, it can
run background loops (email digests, push checks)
and hold a database connection pool for the shared watchlist, shared
"seen" tracking, and the persistent cache.

## Using the app

Five sections sit in the top bar (`.10x/adrs/038-ui-redesign-and-index-beta.md`): **Companies**, **Screener**,
**Portfolio**, **Filings** and **Indices**, with search and two menus beside them. On a phone each page is one column and the list on the left
becomes a menu.

**Search** (or press `/`) finds a company by name or ticker, or filings by headline, type or company. Enter opens the
first result; the arrow keys move through them. Esc closes any menu or window.

### Companies

The **Overview** shows the **Shortlist** (companies you have starred) and **New**: companies with filings you haven't
opened, with **Mark all as seen**. Opening a filing marks it seen. Only filings published after this browser started
tracking (`rns-tracking-since` in `localStorage`, set on the first visit) count as new. Seen keys live in
`localStorage` (up to 5000) or, with a database, in [shared "seen" tracking](#shared-seen-tracking).

The list on the left holds the groups: each GICS sector, **Investment trusts**, and any groups of your own. A sector
shows price, day move and factor ranks; trusts and the Shortlist show returns. Click a heading to sort, or **More
columns** for the rest. Stars are saved with the watchlist, so everyone sharing it shares them.

**Add a company** (on the Overview) searches the FCA register by name (`GET /api/lookup?q=`, 3 or more letters): the
matches are the filers whose recent filings mention that name. You can also paste an **LEI** (Legal Entity Identifier,
a 20-character code), one or many. Each entry is a trust or a company (`.10x/adrs/011-operating-companies.md`); adding
an LEI already watched as the other asks whether to move it.

**Settings, Edit companies** renames, pauses or removes companies, sets the ticker, sector and group, and exports or
imports the list as JSON. A name left empty comes from the FCA filings, tidied. Default tickers are kept by hand in
`config/tickers.js`, as the NSM has none; clearing one shows the default again.

### A company's page

- **Overview**: a five-year share price chart, key figures and the latest filings. A dot on the chart is a day with
  results, a trading update, a dividend, a deal or a board change: point at it to see what was filed, click to open it.
  Drag to move; pinch, Ctrl and scroll, or + and − to zoom. **Compare** adds the group's average and a FTSE All-Share tracker fund.
- **Filings**: up to 5 years by month, with type and period.
- **Financials**: five years at a glance from the annual ESEF statements, each filing's statements as printed, and any
  [key figures](#key-figures) Claude has saved. **Show year-on-year growth** fills space already kept for it.
- **Valuation** (operating companies): a score from 0 to 100, which is the P/B rank in the sector (100 = lowest P/B), then
  P/B, P/E, EV/EBITDA, EV/EBITA, EV/EBIT and dividend yield beside the sector median. Only P/B counts in the score.
- **Factors** (operating companies): each measure with its rank in the sector, and beta.

Both tabs open with a **history** chart (ADR-046): choose a measure, and click a month to see the tables as they stood.

The chart and the five-year table need the database and `EODHD_API_KEY`. Prices are closes adjusted for splits;
dividends are left out. The group average is equal-weighted, reset monthly, and built from today's watchlist, so it
reads a little high in earlier years.

### Filings

Every filing from your enabled companies over the chosen period (24 hours to 5 years; 30 days by default), newest first
and grouped by day, 300 at a time. The types on the left, the group and the search all work without a new request. A
few type names were guessed rather than seen; one that never matches just leaves those filings in Other.

The first menu switches between **UK filings** and **EU filings** (French and Dutch annual and half-year reports, one year
by default); the two are never mixed. A European company's own page shows its filings as usual.

**Routine filings** (Transaction in Own Shares, Total Voting Rights, Director/PDMR Shareholding) are left out
everywhere and don't count as new. Tick **Show routine filings** to see them (remembered in this browser as
`rns-show-routine`).

The first time a long period is asked for, each company's history is fetched from the FCA once and saved in Postgres;
after that only the newest filings are fetched (see [The persistent NSM cache](#the-persistent-nsm-cache)).

### Screener

Every eligible UK operating company in one table, best first. The score averages its value, quality, momentum and growth
ranks and runs from 100 (best) to 0. Filter by sector, size or lowest rank, give a factor more or less weight, sort by any
column and download the result as CSV. The address keeps every setting, so a view can be bookmarked or shared. **Left out,
and why** lists the companies without a score: old accounts, no known share count, under £100m, thinly traded, or missing
one of the four ranks (ADR-048, ADR-051). Claude gives the same order with `get_factors` sorted by `score`.

### Portfolio

A model portfolio built from the Screener's order (ADR-052): 25 companies in equal parts, at most 6 from one sector. After
the first trading day of January, April, July and October the page proposes a rebalance. A holding stays while it is in the
top 50. Enter an amount to get whole share numbers, with the reason for each holding, the trades, turnover and estimated
costs, and a CSV download. Nothing is saved until you press **Accept and save**, and a saved quarter can't be changed. The
app lists trades and never places them. Saving needs `DATABASE_URL`.

Once one is saved, the page shows its **track record** (ADR-053): value after estimated costs, the return each day against
a FTSE All-Share tracker fund, and what each sector and holding added or lost. The fund reinvests its dividends and the
portfolio counts none, so the comparison favours the fund by about the market's dividend yield a year (ADR-054). Email digests
also report results from the companies held, and any holding that can no longer be kept.

### Indices

A fund tracking the FTSE All-Share (SPDR, `FTAL.LSE`; EODHD lacks the index, ADR-054) with every company's **beta** against it: weekly returns over the latest two
years, at least one. Adjusted beta is 0.67 × beta + 0.33. Where the index explains under 20% of a share's moves the page
calls the beta a rough guide. Shares priced in dollars or euros use their own currency. The section appears once there
are index prices; Data integrity shows the error if the last update failed.

### Sectors and factors

Every company has a **GICS sector** (ADR-037). Defaults are drafted by hand
in `config/sectors.js`. Change one in Edit companies (the sector dropdown;
"Default: X" follows the file).

Operating companies are ranked on five factors, calculated by the app from
what it already stores (no extra data plan):

| Factor | Figures |
|---|---|
| Value | book yield (equity / market value), the inverse of P/B; this is the valuation score (ADR-042) |
| Quality | return on capital, cash from operations / total assets, equity / total assets; Financials: return on equity alone. From the latest annual report (ADR-050) |
| Growth | EPS growth, revenue growth, 3-year EPS growth a year |
| Momentum | 12-1 month and 6-month price return, split-adjusted |
| Earnings momentum | EPS acceleration (this year's growth less last year's), results reaction (two-day move after the latest results, less the watchlist's median move) |

- Earnings come from half-year reports (below) and annual ESEF statements built by builder v3 or later,
  which keeps each per-share amount with its currency. EPS is basic EPS
  from continuing operations where the report tags it, else total basic
  EPS, and a year is compared with the year before on the same basis.
- **Shares** (`lib/shareCount.js`, ADR-048) come from each company's latest Total Voting Rights announcement, read before each
  night's statement builds into `share_counts`. Without a clear one, they are implied as profit attributable / total basic EPS
  (not where EPS is printed so coarsely that rounding could move it over 10%). The Valuation tab says which.
- EPS tagged in the wrong unit (3i: 539.4 pence as £539.4) is corrected, with a warning on the statement.
- **`eligible`** is false, with `issues` shown on the Valuation and Factors tabs, when today's figures aren't fit to choose a
  share on: accounts over 18 months old, a statement not read, no price for 10 days, no share count or one that conflicts
  with EPS, a compulsory redemption, market value under £100m, or under £250,000 traded on the median of 60 days.
- Valuation multiples (`lib/valuation.js`) are for information, not ranked
  into a factor. EV = market value + borrowings + leases + minority
  interests - cash and short-term deposits; pensions are left out. Operating
  profit is as reported. EBITDA needs depreciation and amortisation in the
  cash flow or income statement, so it is blank for about half of companies,
  EBITA for two thirds. Financials get no EV multiples. Dividend yield is
  dividends paid in the year / market value.
- Prices are converted to the reporting currency (GBX / 100, then GBP/USD or
  GBP/EUR from EODHD). No rate, no value figures.
- Each figure is ranked as a percentile **within the sector** (100 = most of
  the factor; for value, cheapest). A factor's rank is the mean of its
  figures' ranks. Where fewer than 5 companies in a sector have a figure,
  it is ranked across the watchlist, marked `*`.
- Trusts are not ranked (ADR-038).
- A blank (—) means a figure is missing: no ESEF annual, no price, or no rate.
- The table is recalculated after each price update and each statement build
  run (`GET /api/factors`), with each company's returns and beta.

#### Half-year reports and history (ADR-046)

- **Half-year reports** (`lib/halfYear.js`) are untagged, so figures are read from their HTML tables after each night's
  statement builds (and at startup), about one a second, into `half_year_figures`. The first run is about 2,200 reports,
  an hour or so, and carries on after a restart. Reports without full statements, and PDFs, are skipped with the reason.
- One is used only if the year-end equity it prints matches the tagged annual report; each figure then has its own check,
  or the annual one is kept. Profits, revenue and dividends become the latest twelve months; the balance sheet is the
  half-year's; the page names any measure still from the annual report. A corrected report replaces the first from the day
  it was filed. They don't appear on the Financials tab.
- **History** (`lib/factorHistory.js`, `GET /api/factor-history?lei=`): every company's figures and ranks at each month end
  of the last five years, in `factor_history`, using only reports, prices and exchange rates out by then. Worked out again
  only when statements, half-years, results filings, older prices, splits or the watchlist change.
- Limits: reported figures begin around 2022, when ESEF did. The watchlist was chosen today, so past ranks still flatter the
  past even with the de-listed companies in: careful with back-tests.
- **De-listed companies (ADR-049):** 122 drafted in `config/delisted.js`, listed under De-listed in Edit companies and
  counted in past months up to their last trading day, only once **Include in factor history** is on. Their closes come
  from EODHD's de-listed list (1 call, then 2 a company, once) and must end near that day, or the company isn't counted.

### The address bar

The URL keeps the current page in readable params: `view` (`filings` or
`indices`; left out for Companies), `group`, `trust` (an LEI: a company's
page) with `tab`, `market` (`eu`, on Filings), `type`, `days` and `q`, so bookmarks, new tabs and Back all
work. Links from before the redesign still open: `trust=`, and `type`, `days`
or `q` alone, which open Filings. Older links carrying
`leis`/`days`/`categories` or an encrypted `v` token add their companies to
your watchlist (never removed).

### Alerts and Settings

**Alerts**

- **Email digests**: [automatic email digests](#automatic-email-digests).
- **Push notifications: on/off**: see [Push notifications](#push-notifications).
- **RSS feed**: `/api/feed` for the current view (companies, period and type;
  All and Other both give every type). Paste it into a feed reader
  (`lib/buildFeed.js`). With [encrypted view links](#encrypted-view-links)
  enabled, it carries one opaque token instead of readable LEIs.

**Settings**

- **Theme**: Auto, Light or Dark.
- **Data integrity** (ADR-040, ADR-043): first whether anything is missing, with the button to request it, then each check
  (with detail only when something is wrong), then a folded list of the companies concerned. It covers whether the FCA and EODHD answer now (checked at most once a minute; EODHD costs 1 call),
  how many companies' filings are up to date, and the share of historical dates with a close. A company's dates run
  from its first stored close (at most 5 years back), on days the market traded. **Request missing data** refreshes the
  filings that need it and asks EODHD once per company with a gap, up to 2,000 calls. Dates EODHD has no close for (a
  suspended share) are noted and not asked for again, but still count against the percentage. Exchange rates
  aren't covered; the FTSE All-Share fund appears only when its last update failed.
- **Download filings in this view (CSV)**: company, ticker, title, type,
  date, link.
- **Background jobs** (ADR-043): each job's state (Running, Paused, Up to date, failed) and what it is doing. The FCA filing refresh and
  the ESEF statement builds (ADR-026/027) each show progress while running, otherwise the last and next runs. Failures
  are in a folded list grouped by reason (failed builds come from the build log, so they survive restarts).
  **Pause**, shown during a run, lets the filing being built finish, then holds the run (and any
  run due meanwhile) until **Resume** (ADR-028).
  **Retry all**, inside the failed list when no run is going, runs the failed filings again, straight from the log
  (paused or removed companies included). The builder has a version
  (`BUILDER_VERSION` in `lib/esef.js`, recorded with each ESEF statement and
  shown in the statement picker); after it goes up, the panel offers
  **Rebuild** (when no run is going) for statements built by an older version (ADR-030),
  rebuilt by their own filing link. One ESEF build runs at a time: Claude's
  `build_statements` waits for the filing being built. A rebuild cut short
  by a restart is finished by the next startup or nightly run.
  A pause is saved in Postgres and still holds after a restart (the startup
  run waits for Resume). Updates every 3 seconds while open.
- **Edit companies** (name, ticker, group, sector, on/off, remove, export/import) and **Diagnostics** (the last request's metadata, for
  troubleshooting the NSM integration).

## Notifications

There are three ways this app can tell you about a filing, each with its
own requirements:

| | Fires | Needs | Works with the tab/browser closed? |
|---|---|---|---|
| [Automatic email digests](#automatic-email-digests) | On a schedule you set | `RESEND_API_KEY`, `NOTIFY_EMAIL_FROM`, `DATABASE_URL` | Yes — `server.js` only |
| [Push notifications](#push-notifications) | After each FCA refresh that finds something new | `DATABASE_URL`, VAPID keys | Yes — `server.js` only |

### Automatic email digests

Alerts → **Email digests** opens a subscription manager: each email address gets its own
schedule, its own matrix of which companies and report types to watch, and
an optional **keyword filter** (e.g. "delisting", "merger") — a filing
mentioning that word is included even for a company/type combination the
matrix hasn't otherwise selected (OR'd with the category match — see
`matchesKeyword` in `lib/fetchReports.js`).

- Every digest that isn't paused also covers the companies in the saved
  portfolio (ADR-053): their annual and half-year results, and once each,
  any that can't be kept at the next rebalance.
- **Daily** / **Monthly** send one collated email of everything matched
  since the last send, at a GMT time of day you choose (monthly always
  fires on the 1st). Each digest (and each push check) covers filings up
  to when its companies' filings were last refreshed, less an hour, and
  the next one starts there: a filing that reaches the cache after a send
  (published 07:30, refreshed at 13:15) goes in the next one, not nowhere.
- **As they occur** sends the moment a new Half-year or Annual Financial
  Report is found for a watched company — the only two categories with an
  actual filing deadline worth hearing about immediately — with no fixed
  heartbeat, and never an empty email.

Every digest email's footer links back to the Notifications overlay when
`APP_URL` is set. A brand-new subscription's first send covers exactly one
cycle back (not its entire history), so turning one on doesn't dump a
backlog.

This needs `DATABASE_URL` — subscriptions live in Postgres
(`lib/subscriptionStore.js`), not `localStorage`, because a subscription
has to survive process restarts and free-tier spin-downs to mean anything
as "automatic". New filings only arrive with an FCA refresh (ADR-031), so
"as they occur" digests and [push notifications](#push-notifications) are
checked once at the end of each refresh; daily and monthly digests are
checked every 5 minutes (`lib/digestScheduler.js`'s `runDueDigests()`,
driven from `server.js`, ADR-032). Without
`DATABASE_URL`, the Notifications overlay explains that a database is
needed and `/api/subscriptions` is a no-op.

Same recipient policy as manual sends: without `APP_PASSWORD`, only the
fixed `NOTIFY_EMAIL_TO` address can be subscribed. This only runs on
`server.js`'s own background loop, so a restart pauses it until the
process is back (it catches up on anything due at startup).

### Push notifications

The **Push** button (header, next to Diagnostics) turns on real
browser/OS push notifications. It goes through a service worker (`sw.js`)
and the browser vendor's own push service, so it keeps working with this
site closed entirely.

- **What it notifies for**: whichever companies are currently enabled in
  your watchlist, with the report types and keyword this browser last
  saved (annual and half-year reports by default; since the redesign
  these are no longer editable in the page). Changing your watchlist
  re-syncs an already-active subscription automatically
  (`maybeSyncPushSubscription()` in `app.js`). It does **not** follow the
  group or type shown.
- **Setup**: needs `DATABASE_URL` (subscriptions stored in Postgres, same
  database as digests — see `lib/pushStore.js`) plus a VAPID key pair:
  ```
  npx web-push generate-vapid-keys
  ```
  Set `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`. Without both, the Push
  button never appears. `VAPID_SUBJECT` (a `mailto:`/`https:` contact URI,
  required by the VAPID spec, never shown to a subscriber) defaults to a
  placeholder if unset.
- **How it's checked**: the same digest-scheduler loop checks every push
  subscription on every tick, since a push subscription has no schedule of
  its own to be "due" against — any push subscription existing at all
  forces the loop's fastest cadence.
- A subscription that goes stale (permission revoked, site data cleared,
  the push endpoint expired) is detected the next time a push actually
  fails to deliver with a 404/410 (`lib/webPush.js`) and removed
  automatically, rather than retried forever.

Only relevant on `server.js` deployments, same as automatic digests.

## Authentication

By default the whole app — every page and API route, including
is open to anyone with the URL. Set `APP_PASSWORD` to
require an HTTP Basic Auth login (the browser's native prompt) before
anything loads. Username defaults to `admin`; set `APP_USERNAME` to
change it.

`server.js` checks it on every request, before any routing
(`lib/basicAuth.js`). The one exception is `/mcp`, which has
its own token and IP check (see [Connecting Claude (MCP)](#connecting-claude-mcp)).

Credentials are compared as SHA-256 digests in constant time, so response
timing doesn't reveal how close a guess was. Every JSON POST route also
rejects a `Content-Type` other than `application/json`: browsers resend
cached Basic Auth credentials automatically, so without that check a hidden
cross-site form could act as a logged-in visitor. A JSON content type
forces a CORS preflight, which this app never approves.

## Encrypted view links

By default the RSS feed URL carries your companies and settings as readable query params. Anyone who
sees the URL can read them — including through browser history, hosting
request logs, and link previews. Set `VIEW_TOKEN_SECRET` (at least 32
characters, e.g. `openssl rand -base64 32`) to replace them with a single
encrypted `?v=<token>` param instead.

- **How it works** (`lib/viewToken.js`, `/api/view`): the browser POSTs its
  current view, and the server returns it compressed and encrypted with
  AES-256-GCM under a key derived (via HKDF) from `VIEW_TOKEN_SECRET`. The
  key never leaves the server. An edited or truncated token is rejected
  rather than opening a different view. The keyword field is never part of
  the encrypted payload — it's a transient search term, not data worth
  hiding, so it always stays a plain, readable param.
- **What it doesn't do**: anyone who opens a link still sees that view —
  `APP_PASSWORD` is what controls actual access, not this. A token's length
  also hints at roughly how many companies it holds.
- **Changing the secret breaks every existing encrypted RSS subscription
  and old encrypted bookmark** — they'll show "Invalid view link" and need
  re-copying.
- **Without it**, nothing changes: the link stays readable, and readable
  links keep working after you enable it later.
- **The address bar isn't encrypted.** Since the redesign it holds only
  `trust`, `type`, `days` and `q` (see [The address bar](#the-address-bar)),
  not your watchlist.

## Sharing data across browsers and devices (Postgres)

Three independent features share the same `DATABASE_URL` — a single
Postgres database, three separate tables — each answering a different
question, and each degrading gracefully with a clear explanation when
`DATABASE_URL` isn't set:

| Feature | Table | Falls back to |
|---|---|---|
| [NSM cache](#the-persistent-nsm-cache) | `nsm_filings`, `nsm_refresh` | An in-memory `Map`, wiped on restart |
| [Shared watchlist](#the-shared-watchlist) | `watchlist_companies` | That browser's own `localStorage` |
| [Key figures](#key-figures) | `filing_figures` | Not available (tools say so; page hides the section) |
| [Shared "seen" tracking](#shared-seen-tracking) | `seen_reports` | That browser's own `localStorage` |

Automatic email digests and push notifications also require `DATABASE_URL`,
but for their own dedicated tables — see [Notifications](#notifications)
above.

### The persistent NSM cache

**When the server goes to the NSM** (ADR-031): only in the FCA filing
refresh, at startup (each redeploy) and at 07:15 and 13:15 UK on weekdays.
At startup, companies refreshed within the last hour are skipped (ADR-036).
It brings every company on the watchlist up to date, 8 at a time: what's
new since its last refresh, or its whole history back 8 years (to the NSM's
start in April 2020) when never cached. While it runs, the page shows a
splash screen with a progress bar and "N of M companies refreshed" and
can't be used; a page left open is covered too (it checks every 30 seconds)
and reloads its data afterwards. Everything else (the feed, one company's
page, digests, push, RSS, MCP) reads the cache as it is. A company added on
the page or by MCP `add_company` is fetched at once; any company still not
cached when asked for is fetched then. If the FCA throttles the refresh
(403 or 429 after many searches), every FCA request pauses and the page
is tried again after 15 s, 30 s, 1 min and 2 min before the company counts
as failed. A timeout or 5xx is an outage, not throttling: that company fails
at once; the Background jobs panel lists why companies failed. `GET /api/refresh` gives the refresh
status; the Background jobs panel shows it too. The startup statement build
waits for the startup refresh, but not for the closing prices, which carry on
behind the splash while digests, push and builds run (ADR-036).

**Memory**: with `DATABASE_URL`, filings aren't held in memory; each request reads its date window from
Postgres (ADR-032). Without a database, memory is the only copy and holds everything.

**Background jobs** (`lib/backgroundJobs.js`, UK time):
- **FCA filing refresh**, at startup and 07:15 and 13:15 on weekdays (above).
- **ESEF statements**, at startup and 02:30 daily (needs `DATABASE_URL`):
  operating companies' ESEF annual reports not yet built, one at a time, as
  `build_statements` would, each saved before the next starts. Every company
  is planned once a week; in between, only companies with an annual or
  half-year report filed since shortly before the last plan, and companies
  never planned (e.g. just added). Filings already saved are never rebuilt,
  except statements from an older builder version, which are rebuilt by their
  filing link. What can't be completed goes in the `build_log` table (read
  with MCP `get_build_log`): a filing that fails isn't retried automatically
  until the builder version goes up (**Retry all**, or ask Claude), and
  filings only Claude can read are listed there too. The factors are
  recalculated once after a run that built something.
  Each run logs a one-line summary.
- `BACKGROUND_JOBS=0` turns both off.

Whatever asks (the feed, digests, push, MCP), at most 8 NSM requests run at
once across the whole server (`NSM_CONCURRENCY` in `lib/fetchReports.js`);
the rest queue. A large watchlist therefore refreshes in waves instead of
sending hundreds of searches to the FCA at the same moment.

Each watched company's NSM filings are cached until the next refresh, one row per filing (ADR-032,
`lib/cacheStore.js`) — see [the NSM section](#api-integration-notes-the-nsm-search) for how they're fetched.
Without `DATABASE_URL` the cache is an in-memory `Map`, wiped every time the process restarts (every
redeploy), so the startup refresh fetches every company's 8 years again.

Setting `DATABASE_URL` keeps it in Postgres instead, created automatically:
`nsm_filings` (`lei`, `key`, `filed_at`, `item` JSONB; one row per filing) and `nsm_refresh` (`lei`, `size`,
`fetched_at`: how deep and how recently each company was fetched). A page asks for its companies' filings
inside its date window in one query, so a week's feed reads a week of rows however long the history.
If Postgres can't be read, a request fetches its window straight from the FCA instead (slower, nothing saved).

What reaches the FCA, per company:
- **A page, digest, push check or MCP search:** nothing, once the company is cached. A company never
  cached is fetched (its 8 years) the first time it's asked for.
- **A refresh:** one small request for the newest filings; only new or changed ones are written. A company
  never cached (or cached shallower) gets one full fetch, a few pages of 1,000.


This is a plain `pg.Pool` connection over TLS with the server's certificate
verified by default. If your provider's certificate isn't in Node's
default trust store, set `DATABASE_SSL_CA` to its CA certificate (PEM
text). As a last resort, `DATABASE_SSL_VERIFY=false` skips verification
(still encrypted, but open to interception). An `sslmode` in `DATABASE_URL`
itself overrides both.

### The shared watchlist

Without `DATABASE_URL`, the watchlist (companies, names, enabled state,
group tags) lives entirely in that one browser's `localStorage` — nobody
else sees your edits, and a cleared browser loses them. Setting
`DATABASE_URL` makes it a single shared list instead
(`lib/watchlistStore.js`, table `watchlist_companies`), visible and
editable from any browser or device pointed at the same deployment:

- `GET /api/companies` returns the shared list; `PUT /api/companies`
  upserts the whole list the client has and deletes only the LEIs it sends
  in `removed` (the ones the page itself removed), so a company added by
  Claude's `add_company` since the page loaded isn't lost. A body without
  `removed` replaces the list wholesale, as before.
- `app.js` reads `enabled: false` from `GET /api/companies` on a deployment
  with no database and falls back to `localStorage` itself — the shared
  watchlist is either fully on or fully off, never partially degraded.
- There's deliberately no in-memory fallback: a "shared" watchlist that
  resets on every restart would be worse than no sharing at all.
- `config/watchlist.js`'s defaults are unaffected either way — they're
  merged into whichever watchlist (shared or local) is active on every
  load, same as always.

### Shared "seen" tracking

The **New** list (see [Companies](#companies)) is normally
per-browser: what counts as "seen" lives in that browser's `localStorage`
only. Setting `DATABASE_URL` makes it shared instead
(`lib/seenStore.js`, table `seen_reports`) — a report one visitor has
already looked at stops showing "NEW" for everyone on the same
deployment, which matters once the watchlist itself is shared and more
than one person is actually looking at the same list.

- `GET /api/seen` returns the shared set of seen report keys; `POST
  /api/seen` marks more of them seen — additively, since the client only
  ever reports what's currently on screen, never an accumulated history.
- Rows older than 400 days are pruned automatically on a small fraction of
  writes, rather than needing a separate scheduled cleanup job.
- Same all-or-nothing behaviour as the shared watchlist: `app.js` falls
  back to `localStorage` itself when this is disabled, and there's no
  in-memory fallback when `DATABASE_URL` is unset — a "shared" seen-state
  that resets on every restart would just relabel things "NEW" again for
  everyone at once.

## Configuration reference

Every variable below is optional; the app runs with none of them set. Each
one only unlocks the specific feature listed — see that feature's own
section for full setup steps. Any of these can also be provided as a
**secret file** instead of an environment variable — see
["Secret files instead of secret variables"](#secret-files-instead-of-secret-variables).

| Variable | Unlocks | Notes |
|---|---|---|
| `PORT` | — | Local dev server port. Default `3000`. |
| `APP_USERNAME`, `APP_PASSWORD` | [Authentication](#authentication) | Username defaults to `admin`. |
| `VIEW_TOKEN_SECRET` | [Encrypted view links](#encrypted-view-links) | ≥ 32 characters. |
| `DATABASE_URL` | [Persistent cache, shared watchlist/seen tracking](#sharing-data-across-browsers-and-devices-postgres), [automatic digests](#automatic-email-digests), [push](#push-notifications) | Postgres connection string. |
| `DATABASE_SSL_CA`, `DATABASE_SSL_VERIFY` | — | Only if your Postgres provider's TLS cert isn't in Node's default trust store. |
| `BACKGROUND_JOBS` | — | `0` turns off the FCA filing refresh and the ESEF statements build (ADR-026, ADR-031). |
| `RESEND_API_KEY`, `NOTIFY_EMAIL_FROM` | [Automatic email digests](#automatic-email-digests) | Resend account + verified sender. |
| `NOTIFY_EMAIL_TO` | Email recipient fallback | Required if `APP_PASSWORD` is unset. |
| `APP_URL` | — | Adds a "manage preferences" link to digest email footers. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | [Push notifications](#push-notifications) | Generate with `npx web-push generate-vapid-keys`. |
| `MCP_TOKEN` | [Connecting Claude (MCP)](#connecting-claude-mcp) | Long random value, sent by Claude in a header. |
| `MCP_ALLOW_WRITES` | [Key figures](#key-figures) | `1` (or `true`) lets Claude save key figures through MCP. Off by default. Needs `DATABASE_URL`. Env var or secret file; the startup log says "MCP figure saving: on". |
| `MCP_ALLOWED_IPS` | [Connecting Claude (MCP)](#connecting-claude-mcp) | IPs/CIDRs allowed to call `/mcp`. Default: Anthropic's outbound ranges. `any` turns the check off. |
| `EODHD_API_KEY` | Closing prices (ADR-034) | EODHD key with bulk downloads (not on the free plan). Env var or secret file. Prices are filled behind the splash screen at each filing refresh: every empty weekday of the last 5 years (about 100 calls a weekday), 2 calls per new company for 5 years of history and splits, and a split check on any 20% move; moves are split-adjusted; a pence price given in pounds is put back into pence (ADR-055); each company's history is fetched once (logged in `price_codes`), and a run stops at 2,000 calls (ADR-035) and shown on the company pages, group tables and MCP `get_prices`. Each run also fetches GBP/USD and GBP/EUR (2 calls) for the factors (ADR-037), and the FTSE All-Share fund, `FTAL.LSE` (1 call, ADR-054). Coverage shows in Background jobs. |
| `SECRET_FILE_DIR` | — | Default `/etc/secrets`; see [secret files](#secret-files-instead-of-secret-variables). |

## API integration notes: the NSM search

This is **not a documented public API** — there is no official developer
API for the NSM. The request shape below was captured by watching the
actual browser network traffic on data.fca.org.uk (DevTools → Network tab)
while performing a real search, not from any published reference. That
means it could change, add rate limiting, or start blocking non-browser
traffic without notice, with no changelog to warn us. Treat this
integration as inherently more fragile than a documented API, and revisit
it if reports stop showing up.

**How a report reaches the app, step by step** (`fetchReports()` in
`lib/fetchReports.js`, run once per watched company):

1. **Build the request** — assemble the one confirmed-working JSON body
   below for that company's LEI, the requested day window, and a page size.
2. **Size the request** — turn the day window into a `size` (items to ask
   for) and attach browser-like headers.
3. **Check the cache** — fresh → skip straight to step 6; stale-but-present
   → step 4 asks for what's new (back to 2 days before the last refresh,
   first page 100); cold → step 4 asks for everything. Two requests for the
   same company at once share one fetch.
4. **Call NSM** — POST the request, one company at a time (never a
   multi-company batch — batching is untested, see below), paging 1,000
   filings per call until the window is covered.
5. **Merge into the cache** — a delta fetch's results are merged with
   what was already cached, with the fresh copy winning on collision (e.g.
   an amended filing).
6. **Normalise** — map NSM's raw field names (`headline`, `type`,
   `publication_date`, ...) onto the app's report shape, via `normalise()`.
7. **Filter** — keep items inside the requested day window, then keep ones
   matching a report category **or** a keyword (OR'd, not AND'd, so a
   keyword like "delisting" surfaces a filing even under an untracked
   report type).
8. **Handle failure** — one company's request failing doesn't fail the
   batch; only returning a hard error when *every* company's request has
   failed, since an all-failed result shouldn't be silently reported as "0
   reports found".

```
POST https://api.data.fca.org.uk/search?index=nsm-search
Content-Type: application/json

{
  "from": 0, "size": 100, "sort": "submitted_date", "sortorder": "desc",
  "criteriaObj": {
    "criteria": [
      { "name": "company_lei", "value": ["", "<LEI>", "disclose_org", "related_org"] },
      { "name": "latest_flag", "value": "Y" }
    ],
    "dateCriteria": [
      { "name": "publication_date", "value": { "from": "<iso>", "to": "<iso>" } },
      { "name": "submitted_date", "value": { "from": "<iso>", "to": "<iso>" } }
    ]
  }
}
```

- **`company_lei` genuinely filters server-side** — confirmed by a real
  response where every hit matched the requested LEI. That's why the app
  makes **one request per watched company** (`fetchForLei()` in
  `lib/fetchReports.js`) instead of paginating the whole market feed.
- The response is a raw Elasticsearch result (`hits.hits[]._source`), also
  confirmed from a real capture. Report type is the `type` field — exact
  values `"Half-year Financial Report"` and `"Annual Financial Report"`
  (see `REPORT_TYPES` in `lib/fetchReports.js`) rather than a keyword guess
  against free text.
- `download_link` in the response is a path relative to
  `https://data.fca.org.uk/artefacts/` (confirmed by comparing a CSV
  export's full download URL against the API's relative one for the same
  document).
- The four-element `company_lei` value array (`["", "<LEI>", "disclose_org",
  "related_org"]`) is used exactly as captured from a real browser request
  — the leading empty string and the two flag strings are unexplained
  (there's no documentation to explain them) and kept as-is rather than
  guessed at.
- No API key, and no documented rate limit — meaning also no documented
  *allowance*. Keep usage light and don't assume it can take sustained/bulk
  traffic.
- **Batching multiple LEIs into a single request is untested.** The
  `company_lei` value array has only ever been sent/confirmed with one LEI;
  whether NSM's search accepts several at once (which would cut a
  21-company refresh down to 1–3 requests) is unconfirmed and not relied
  on.
- A handful of filings come through a different shape (seen once: a "Direct
  Upload" PDF factsheet with `ContentVersionId`/`html_link` fields instead
  of the usual RNS/PRN shape). `normalise()` handles this by only relying on
  fields both shapes share.
- **Paging**: each company's filings are fetched 1,000 at a time using the
  request's `from` offset (`fetchForLei()` in `lib/fetchReports.js`),
  newest first, stopping at the end of the company's history or once a page
  reaches back past the start of the requested window. NSM refuses offsets
  beyond 10,000 filings per query; when a fetch reaches that limit before
  the window start, it starts again with `submitted_date.to` set to the
  oldest filing seen, so busy issuers still get the full window. If any page
  fails, the whole company fetch fails rather than caching a partial
  history. A long window's first fetch can take 2–3 requests per company;
  the cache absorbs repeats.
- **NAV filings and takeover dealing disclosures are excluded**: `Net
  Asset Value(s)`, `Form 8.3`, `Form 8.5 (EPT/NON-RI)`, `Form 8.5
  (EPT/RI)`, `Irish Takeover Panel` and `Disclosure Table (Takeover Panel
  use only)` are dropped as they arrive from NSM and when read back from the
  cache (`EXCLUDED_TYPES` in `lib/fetchReports.js`), so they never reach the
  feed, digests, RSS or MCP. Banks file thousands of Form 8.3s a year about
  other companies' shares.
- **Name search**: the first element of the `company_lei` criterion is a
  company name. `/api/lookup` posts one such search (newest 200 filings),
  counts filings per single LEI and returns the top 8, cached for 10
  minutes per query. `/api/reports` and `/api/feed` also take `exclude`, a
  comma-separated list of types to leave out (used by the RSS link to match
  the hidden routine filings).
- **`POST /api/reports`** takes the same fields as a JSON body (`leis` as an
  array or comma-separated string). The page uses it so a large watchlist
  doesn't make the URL too long; GET still works, and the RSS link stays a
  GET URL because feed readers can only follow links.
- **Report-type matching is exact and case-insensitive**, not a substring
  match.
- CORS headers in the real captured request (`Origin`/`Referer`) are
  browser-only concerns and don't apply to this server-to-server call, but
  the server sends browser-like headers anyway (`BROWSER_LIKE_HEADERS` in
  `lib/fetchReports.js`) in case the endpoint also enforces them
  server-side as informal bot filtering — unconfirmed either way.

## Connecting Claude (MCP)

`server.js` exposes a small [MCP](https://modelcontextprotocol.io)
server (`lib/mcpServer.js`, Streamable HTTP, stateless) so Claude can pull
watchlist and report data directly. Tools:

- `list_companies` - the watchlist with LEI, name, ticker, country and kind (`trust`
  or `company`; the database one when `DATABASE_URL` is set, otherwise
  `config/watchlist.js`).
- `search_reports` - same search as `/api/reports`: optional `leis` and/or
  `tickers` (watchlist tickers; an unknown one is an error), or `kind` to
  search every trust or every company on the watchlist, `days`
  (1-1825, default 7), `categories`, `keyword`, plus `all_types: true` to get
  every filing in the window regardless of category. `country` (GB, FR, NL)
  keeps one country's companies; `source_warnings` lists companies whose last
  check failed or is over 3 days old.
- `get_document` - one filing as plain text, by its `url` from
  `search_reports`. Only `https://data.fca.org.uk/artefacts/...` links are
  fetched (no redirects followed; 5 MB for HTML, 40 MB for PDF; cached 10
  minutes). PDFs are read too, and long documents come 200,000 characters at
  a time via `offset` or `find` (see [Statements as written](#statements-as-written)).
  An ESEF `.zip` or `.xbri` returns its three statements rebuilt as printed.
  French and Dutch links work too, from an exact list of hosts checked again
  after every redirect.
- `get_factors` - factor figures and sector ranks (see
  [Sectors and factors](#sectors-and-factors)), by `leis`, `tickers`,
  `kind` or `sector`; with `factor` (value, growth, momentum,
  earnings_momentum) sorted by that rank, and `top` to keep the first N.
  `list_companies` returns each sector; `add_company` takes an optional one.
- `get_portfolio` - the saved portfolio by quarter, its track record and any rebalance waiting for
  you, with an optional `amount` in pounds (see [Portfolio](#portfolio)). Claude
  can't accept one.
- `get_prices` - London closing prices stored from EODHD (ADR-034): latest
  close and day move per company, or with `from`/`to` every daily close in
  the range (up to 5,000). GBX is pence; USD and EUR are whole units. Reads
  the database only; never calls EODHD.
- `find_company` - search the NSM register by company name or LEI: up to 8
  filers with LEI, registered name and whether they file as a listed share
  issuer.
- `add_company` - only offered when `MCP_ALLOW_WRITES=1`, needs
  `DATABASE_URL`. Adds an LEI to the watchlist with a `kind` (trust or
  company) and optional ticker; the LEI must file on the NSM and its
  registered name is used. Already listed: left unchanged (ADR-025).
  Both take `country` for [European filings](#european-filings-france-and-the-netherlands).
- `get_figures` - key figures saved with `save_figures`, newest period first,
  by `leis`, `tickers` or `kind`.
- `save_figures` - only offered when `MCP_ALLOW_WRITES=1`. Stores the key
  figures Claude extracted from one filing (see [Key figures](#key-figures)).
- `get_extraction_plan` - an operating company's annual and half-year
  reports since April 2020 and which still need statements (see
  [Statements as written](#statements-as-written)).
- `get_statements` - saved statements, by `leis` or `tickers` (one is needed).
- `get_statement_grades` - how far to trust each saved statement, across all
  companies or by `leis` / `tickers`: counts by grade and reason, and what
  needs checking (see [Statements as written](#statements-as-written)).
- `get_build_log` - what the server's statement builds couldn't complete,
  by company: `failed` (an ESEF filing it couldn't read, with the error),
  `needs_claude` (PDF annual reports and half-years) and `plan_failed`
  (filing list unavailable). Filings with saved statements are left out
  (ADR-029).
- `build_statements`, `save_statements` - only offered when
  `MCP_ALLOW_WRITES=1`: the server builds an ESEF filing's statements, or
  stores the ones Claude read.

MCP calls are answered from the cache, which the FCA filing refresh keeps
current (ADR-031).

### Key figures

Claude can read filings and save the key figures it finds (ADR-012), for
example: "read Merchants' last four results announcements and save their key
figures". Stored in Postgres (`filing_figures`), so `DATABASE_URL` is needed.

- **Core figures** per kind. Trusts: `nav_per_share`, `share_price`,
  `discount` (negative for a discount, positive for a premium),
  `dividend_per_share`, `gearing`, `ongoing_charge`, `nav_total_return`,
  `share_price_total_return`, and (ADR-014) `net_assets`,
  `benchmark_total_return`, `revenue_return_per_share`, `dividend_yield`,
  `revenue_reserve_per_share`, `borrowings`, `shares_bought_back` (cost in the
  period). Companies: `revenue`, `operating_profit`,
  `pre_tax_profit`, `eps`, `dividend_per_share`, `net_debt`. Up to 20 named
  extras on top. Every value has a unit, given to the tool as a plain code
  (`pct`, `p`, `c`, `GBP`, `USD`, `EUR`, `GBPm`, `USDm`, `EURm`) and stored and
  shown as `%`, `p`, `c`, `£`, `$`, `€`, `£m`, `$m`, `€m`. `figures` is a list
  of `{ id, value, unit }`; the tool definition is kept plain ASCII with flat
  lists so every MCP client accepts it.
- Each save names its filing, period end (YYYY-MM-DD) and period type
  (`annual`, `half-year`, `quarter`). The company must be on the watchlist.
- Saving again for the same filing overwrites its values; no history is kept
  (ADR-015). To fix a bad extraction, have Claude re-save the filing.
- **Writes are off** until `MCP_ALLOW_WRITES=1` is set; they use the same
  token and IP check as the rest of `/mcp`, and can't change the watchlist.
- On the site: a company's **Financials** tab shows them under Key figures: one
  column per period, newest in bold, each value linking to its filing, with a
  trend line per figure (amounts over a period only join periods of the same
  type). Trust figures are grouped as Performance, Income, Gearing, Discount &
  buybacks, then ongoing charge and Claude's extras under "Other reported
  figures" (ADR-014); companies as Results, Shareholder returns, Balance sheet.
  Dividend cover (revenue return ÷ dividend, same period) and revenue reserve
  cover (reserve per share ÷ that year's dividend, or the latest annual one for
  a half-year) are calculated on the page, shown in grey italics, and not
  stored or exported. Settings
  → **Download key figures (CSV)** exports them. Figures are read-only on the page (`GET /api/figures?leis=`).

### Statements as written

For operating companies, Claude builds a library of each company's income
statement, balance sheet and cash flow statement exactly as printed, for every
annual and half-year report on the NSM (from April 2020) (ADR-024). For
example: "extract statements for TSCO". Stored in Postgres
(`reported_statements`, one row per filing), so `DATABASE_URL` is needed;
saving needs `MCP_ALLOW_WRITES=1` like key figures.

- **The plan**: `get_extraction_plan` lists the company's annual and
  half-year reports since April 2020 (one per period: the ESEF zip for an
  annual report where there is one, the HTML announcement for a half-year)
  and marks each `done`, `server_can_build` or `claude_must_read`.
- **ESEF annual reports** (`.zip`, from about 2022, or `.xbri`, the newer package name, e.g. BAT 2025): `build_statements` makes
  the server rebuild the three statements from the filing itself
  (`lib/esef.js`): the presentation linkbase says which concepts belong to
  each statement, the report's own tables give the printed rows, labels,
  columns (including "before / after adjusting items" columns) and signs, and
  the calculation linkbase marks totals and what they add up. Reports that are
  converted PDFs (positioned text instead of tables, e.g. Tesco 2022 and 2023)
  are read by grouping text on each page by its printed line.
  A statement with under 8 lines, or without its key totals, gets a "looks
  incomplete" warning (ADR-044): check it against the report.
- **Grades** (ADR-045): each statement is 1 (passed every automatic check), 2
  (needs checking) or 3 (couldn't be read), shown beside its title and by
  `get_statement_grades`. The checks: complete, adds up, balances, signs agree
  with the tags and with the next report, sizes agree with the next report, no
  year split over two columns, no footnotes read as lines. 1 means nothing
  disagreed, not that it is right. Rows from a reader before v6 are ungraded
  until rebuilt. The factors use every grade.
- **Everything else** (PDF annual reports before ESEF, half-years): Claude
  reads the document with `get_document` and sends the statements with
  `save_statements`: title, columns, and lines in printed order, each a
  heading, line, subtotal or total, with values as printed (brackets
  negative). Subtotals and totals say which lines they add up (`sum_of`, and
  `minus` for lines printed without brackets but taken away); the server
  refuses a statement that doesn't add up.
- **Saving again** replaces that filing's statements.
- **On the page**: a company's Financials tab shows the saved statements,
  one filing at a time (picker), as printed, with any build warnings.

`get_document` on an ESEF `.zip` or `.xbri` returns the rebuilt statements. Long PDFs
come 200,000 characters at a time: use `offset`, or `find` to jump to the
first match (e.g. "Group income statement"). Up to 40 MB; scanned PDFs with
no text layer can't be read.

## European filings (France and the Netherlands)

Annual and half-year reports of watchlist companies that file in France or
the Netherlands (ADR-041). A bridge until the European Single Access Point
(ESAP) opens, due by July 2027. When it does, test it against these sources
and delete what it replaces, but keep the filings and documents already
collected: national filings are likely to start there from about July 2026.

**Adding a company** is done through Claude, not the page: `find_company`
with `country` `FR` or `NL`, confirm the match, then `add_company` with the
`lei`, `country` and `source_id` (France: the share's ISIN, or the AMF's company ID; ADR-047). No company is matched on
its name alone.
The page lists European companies and their filings like any other.

| | France: AMF | France: info-financiere | Netherlands: AFM |
|---|---|---|---|
| Used for | Registration documents, for companies added with an AMF ID: it also has them as PDFs | Every annual and half-year report | Annual and half-year reports |
| Address | `bdif.amf-france.org/back/api/v1/informations` | `www.info-financiere.gouv.fr/api/explore/v2.0`, dataset `flux-amf-new-prod` | `www.afm.nl/export.aspx` (XML), then each filing's page |
| Status | The site's own search; public but undocumented, so it could change | Official open API | Official export |
| Documents from | `bdif.amf-france.org` | `fr.ftp.opendatasoft.com` | `www.afm.nl` |
| Matched on | AMF company ID | LEI, or the share's ISIN: about 1 report in 11 has no LEI | Exact filed name; the LEI is checked against the company's latest ESEF package when it is added |
| Period end | Not given | Not given | From an ESEF file's name, else not given |
| Language | Given | Given | Not given |

**Terms and robots.txt**, read December 2026:

- **AMF:** may be used "only for personal, educational, non-profit or
  professional purposes"; commercial and advertising use is not allowed.
  Reproduction must name the source with the last update date and "©Autorité
  des marchés financiers – droits réservés". It has no robots.txt.
- **info-financiere:** the official listing on data.gouv.fr says the API is
  open to everyone, to list the archived documents and to download them, up
  to 10,000 calls a day per IP address. Site content is under Open Licence
  2.0. Its robots.txt disallows `/api/`, and that of
  `fr.ftp.opendatasoft.com` disallows everything. The published permission
  was relied on, a decision the owner made knowing this.
- **AFM:** may be copied and distributed if the AFM is named as the source.
  robots.txt allows everything but `/sitecore`.
- **Norway is left out:** Oslo Børs allows copying for private use only
  without its written consent.

**Limits**

- One request at a time per site, a second apart, at most 3 attempts, with an
  honest User-Agent (`lib/politeFetch.js`). A document read once is kept in
  the `eu_documents` table and not downloaded again.
- A scheduled refresh asks info-financiere once for the last few days of all French reports, however many companies are
  watched. A company's first fetch, and one with an AMF ID, asks on its own.
- Needs `DATABASE_URL`, like the shared watchlist.
- LVMH files its audited annual accounts under the half-year code every
  year, so filings called "consolidated financial statements" are given as
  annual, unless the title mentions a half-year.
- French notices that a report is available elsewhere are left out: they
  carry no report.
- A registration document is an ESEF package (figures only). With an AMF ID it is listed twice, the second its
  PDF (text). Amendments to one are not included.
- The AFM and AMF give no time zone; their times are read as local.
- Statements, factors, prices and nightly builds stay UK only.
- A failed or changed source never looks like "no filings": `search_reports`
  returns `source_warnings` with the reason and the last successful refresh,
  and cached filings stay.

**Checking the live sites by hand:** `node scripts/check-eu-sources.js`, with
`--documents` to read the latest reports too. Behind a proxy, set
`NODE_USE_ENV_PROXY=1`.

**Removing it.** One country: delete `lib/filingsFR.js` or
`lib/filingsNL.js`, its line in `SOURCES` and its hosts in `DOCUMENTS` in
`lib/euFilings.js`, and its tests; remove its companies from the watchlist
first. All of it: also delete `lib/euFilings.js`, `lib/politeFetch.js`,
`scripts/check-eu-sources.js` and `test/euFilings.test.js`, then everything
marked `ADR-041` or using `eu.` in `lib/fetchReports.js`,
`lib/mcpServer.js`, `lib/cacheStore.js`, `lib/watchlistStore.js` and
`server.js`. Keep the `eu_documents` table and the saved filings.

## Deploying

### Deploying (Northflank)

1. **New → Service → Combined service**, connect this GitHub repo.
2. **Build**: Northflank's Buildpack should auto-detect this as a standard
   Node app (build `npm install`, start `npm start`). If detection has
   trouble, choose **Dockerfile** as the build type instead — this repo has
   a working one.
3. **Ports**: Northflank does **not** auto-inject `PORT`. Either leave `PORT` unset and add a port for **3000** (HTTP,
   public) in Ports & DNS, or set `PORT` yourself and match it there.
   Skipping this is the most likely way a first deploy here ends up "build
   succeeded, site unreachable."
4. Add `RESEND_API_KEY`/`NOTIFY_EMAIL_FROM` and/or
   `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY` (service → Environment) for those
   optional features.

#### Secret files instead of secret variables

Some Northflank plans/projects only offer **Secret Files** (mounted into
the container), not individual **Secret Variables**. `server.js` handles
this itself: for every variable in [Configuration
reference](#configuration-reference) except `PORT` and `SECRET_FILE_DIR`,
if the real environment variable isn't set, it falls back to reading a
file named exactly after that variable under `SECRET_FILE_DIR` (default
`/etc/secrets`) and uses its trimmed contents as the value.

To use this: create a secret file per credential, with the mount path set
to `/etc/secrets/<VARIABLE_NAME>` (exact name, no extension) and the
file's content set to just the raw value (`NAME=value` also works: the
`NAME=` part is dropped). A real environment variable, if
you're later able to set one, always takes priority over the file for the
same name.

#### Optional: Postgres addon for the persistent features

If you want any of the `DATABASE_URL`-backed features on Northflank rather
than provisioning Postgres separately, its own addon is more directly
integrated than copying a connection string by hand: **Addons →
PostgreSQL**, then link its generated `DATABASE_URL` secret to the service
as an environment variable. Northflank's addon already names it
`DATABASE_URL` in exactly the `postgresql://user:pass@host:5432/dbname`
shape this app expects.

This wasn't build-tested from this environment — the sandbox this was
written in blocks Docker Hub registry pulls even through its own network
proxy, so the `Dockerfile` couldn't actually be built and run here. It
follows the standard, widely-used Node Docker pattern; the same "first
real deploy is the real test" caveat applies here as everywhere else
unverifiable from this sandbox.

#### Database backups

Backups use the Northflank Postgres addon's own scheduled backups (addon →
**Backups**); nothing in this app takes them. The policy:

| Schedule | Type | Time (UTC) | Retention |
|---|---|---|---|
| Daily | Native dump | 03:00 | 30 days |
| Weekly | Native dump | Sunday 03:30 | 90 days |

- **Native dumps**, not disk snapshots, so a backup can be downloaded and
  imported into any Postgres, not only restored in place.
- **Before any manual change to the data** (a `DROP`, a bulk edit), take a
  one-off backup from the same page first.
- **Restore once after setting this up** to prove it works: import the
  latest dump into a new, temporary addon and check the tables are there,
  then delete that addon.
- Restoring over the live addon causes downtime while it runs.

What's worth protecting: `watchlist_companies`, `filing_figures`,
`notification_subscriptions`, `push_subscriptions` and `seen_reports`.
`filing_figures` can't be rebuilt without re-running Claude's extraction. `nsm_filings` and `nsm_refresh`
rebuild themselves from NSM, so losing them only costs a slower first refresh.

To run SQL against the addon by hand, forward it with the Northflank CLI
(`northflank forward addon --projectId <project> --addonId <addon>`, also
shown on the addon's overview page) and connect with `psql` using the
connection string from the addon's connection details.

## Testing

```
npm test
```

Runs `node --test` over `test/` (Node's
built-in test runner, no extra dependency). The root suite covers the
automatic email digest system end to end, including the push-notification
scheduler that shares its check loop:

- `test/digestScheduler.test.js` — the due-check/send loop for both email
  (`runDueDigests`, including the "as they occur" split) and push
  (`runDuePush`), against a fake in-memory store and a fake sender. No network, no
  database.
- `test/sendDigest.test.js` — digest-window calculation, per-company/
  per-category matching (including the keyword-filter OR-relationship),
  HTML building, and the recipient security gate, all pure functions in
  `lib/sendDigest.js`.
- `test/subscriptionsApi.test.js` — the real `/api/subscriptions*` routes
  in `server.js`, hit as real HTTP requests against a real in-process
  server; only `lib/subscriptionStore.js` is swapped for an in-memory fake,
  so this never touches Postgres.
- `test/subscriptionStore.test.js` — real CRUD against Postgres.
  **Skipped by default.** Set `TEST_DATABASE_URL` to a disposable database
  to run it — deliberately a separate env var from `DATABASE_URL`, so this
  suite can never accidentally run against a real database just because
  one happens to be configured for the app itself. The database suites share
  tables, so run them one file at a time: `node --test --test-concurrency=1`.
- `test/fetchReports.test.js` — the NSM caching/delta-fetch logic as pure
  functions with no network dependency.
- `test/frontend.test.js` — the page itself in headless Chromium against a
  real in-process server with a fake NSM: every page, the chart, search, stars,
  new/seen, old links, a phone width and console errors.
- `test/hardening.test.js`, `test/mcpServer.test.js` and the rest — security
  headers, limits, removed routes, MCP auth and the smaller modules.
- `test/euFilings.test.js` — the French and Dutch sources against saved
  responses in `test/fixtures/`, never the network.

Nothing else in the app (the NSM integration beyond what's unit-tested
above, CSV/RSS export, the overlays) has
automated coverage yet — this suite is scoped specifically to the
recurring-notification systems and the pure logic modules that are cheap
to test in isolation. `lib/watchlistStore.js`, `lib/seenStore.js`,
`lib/pushStore.js`'s real Postgres CRUD, `lib/webPush.js`'s actual delivery
through a push service, and digest sending through Resend have no automated test of their own — the same "first real deploy/click is
the real test" caveat as elsewhere in this document applies.

## Project layout

```
index.html, style.css, app.js   Frontend: Companies, Screener, Portfolio, Filings, Indices and company pages (localStorage-backed unless the shared features below are enabled)
score.js                        The combined score, used by both the page and the server (ADR-051)
chart.js                        The share price and index chart (no library)
archivo.woff2                   The page font, served by the app (SIL OFL, archivo-LICENSE.txt)
lib/integrity.js                Data integrity report: live checks, stored and missing data
lib/fetchReports.js             NSM search call + filtering + caching logic
lib/viewToken.js                AES-256-GCM view tokens for the RSS feed link (and older shared links)
lib/buildFeed.js                Builds the RSS 2.0 XML for /api/feed
lib/cacheStore.js               Optional Postgres-backed NSM cache (see "The persistent NSM cache")
lib/watchlistStore.js           Optional Postgres-backed shared watchlist (see "The shared watchlist")
lib/seenStore.js                Optional Postgres-backed shared "seen" tracking (see "Shared 'seen' tracking")
lib/subscriptionStore.js        Postgres-backed automatic email digest subscriptions
lib/sendDigest.js               Builds/sends one email digest - server.js only
lib/digestScheduler.js          Due-check/send loop for both email digests and push - server.js only
lib/pushStore.js                Postgres-backed Web Push subscriptions - server.js only, no in-memory fallback
lib/webPush.js                  Thin VAPID/web-push wrapper - sends one push notification
lib/sendPush.js                 Checks one push subscription for anything new and sends a push if so
lib/basicAuth.js                HTTP Basic Auth check used by server.js
lib/ticker.js                   Ticker validation shared by the API
sw.js                            Service worker behind Web Push - handles 'push'/'notificationclick', nothing else
server.js                       Plain persistent Node server: static files + every /api/* route + the digest/push scheduler + /mcp
config/tickers.js               Default LSE ticker per LEI (ADR-009)
config/sectors.js               GICS sector list and default sector per LEI (ADR-037)
config/watchlist.js             Default company list - seeds a fresh browser/shared watchlist, and the fallback for /api/reports called with no leis param
lib/mcpServer.js                Read-only MCP endpoint for Claude (see "Connecting Claude (MCP)")
lib/valuation.js                Debt, cash, EBITDA and dividends from one report; the multiples (ADR-042)
lib/portfolio.js                Builds the portfolio and its trades from the ranks and the rules (ADR-052)
lib/portfolioStore.js           Postgres storage for accepted rebalances, one a quarter, never changed
lib/halfYear.js                 Reads the figures in a half-year report's tables (ADR-046)
lib/factorHistory.js            Half-year figures and month-end factor history in Postgres (ADR-046)
lib/factors.js                  Value, quality, growth and momentum figures and sector ranks (ADR-037, ADR-050)
lib/shareCount.js               Shares in issue from Total Voting Rights announcements, and EPS checked against them (ADR-048)
lib/esef.js                     ESEF zip/iXBRL reader: rebuilds the three statements as printed (ADR-024)
lib/reportedStatements.js       Checks statements: Claude's (shape, dates, that totals add up), and sizes between a company's reports (ADR-039)
lib/euFilings.js                European filings: picks the national source, reads its documents (ADR-041)
lib/filingsFR.js, filingsNL.js  French (AMF, info-financiere) and Dutch (AFM) sources
lib/politeFetch.js              The only code that calls those sites: spacing, retries, redirect checks
lib/pdfText.js                  PDF filing -> text for get_document (ADR-019)
lib/statementsStore.js          Postgres storage for saved statements (shares figuresStore's pool)
Dockerfile, .dockerignore       Fallback build path for Northflank (or anywhere else that wants a container)
```

## Known limitations

- **Push notifications need both a database and a VAPID key pair** —
  without either, the Push button never appears rather than failing when
  clicked. Like automatic digests, the scheduler that checks and sends
  pushes only runs on `server.js` deployments.
- **A push subscription mirrors your enabled watchlist and the stored
  report types, not the group or type shown.**
- **"New since last visit" starts per browser.** The tracking start date
  lives in `localStorage`, so a new browser or device starts with an empty
  "new" section even when seen tracking is shared.
- **The keyword digest filter matches only the filing's title** (NSM's
  `headline` field) — not the linked document's full text, which this app never downloads or
  parses.
- A stale browser `localStorage` entry from before the ISIN→LEI switch (an
  `isin` field instead of `lei`) is silently dropped on load rather than
  migrated, since there's no way to derive an LEI from an old ISIN entry
  automatically.
- **Factor earnings are statutory.** ESEF tags statutory basic EPS, not a
  company's "adjusted" EPS, so one-offs still move P/E and growth: BAT's
  2025 EPS growth reads +157% (351.0p against 136.7p, a 2024 hit by
  one-offs). Continuing-operations EPS is used where tagged, which removes
  disposals (Unilever's 2025 ice-cream demerger) but not impairments or
  other exceptional items. No forecasts, dividend yield or half-year EPS.
- **Value and growth need builder v3 statements.** After the deploy they stay
  blank until the nightly run rebuilds the older statements.
- **Default sectors are a hand-drafted guess** (`config/sectors.js`); check
  them in Edit companies.
- Nothing goes back more than 5 years (`MAX_WINDOW_DAYS` in
  `lib/fetchReports.js`), and the cache drops filings older than that.
- See also [the NSM section](#api-integration-notes-the-nsm-search)'s own
  list of caveats specific to that integration (untested batching, the
  the occasional differently-shaped filing).
