# Operating companies alongside trusts — design

**Date:** 2026-12-19 · **Feature slug:** `operating-companies` · **Status:** approved in brainstorming

## Goal
Follow regular UK-listed operating companies as well as investment trusts, and switch
between the two. Same page, same feed engine (ADR-008); only the list, the type chips and
the treatment of routine filings differ.

## Evidence (FCA register, 2026-12-19)
- A year of filings from 12 companies (Tesco, Unilever, BP, Halma, Rolls-Royce,
  AstraZeneca, Barclays, Glencore, Compass, Persimmon, Sage, Rentokil): 7,300 filings.
  5,600 are takeover dealing disclosures (Form 8.3, Form 8.5, Irish Takeover Panel) filed
  by Barclays and Glencore about *other* companies' shares.
- Buybacks ("Transaction in Own Shares") were 99 of Tesco's 173 filings.
- The register's own search takes a company name (first element of the `company_lei`
  criterion) and returns the filing entities: "tesco" → TESCO PLC, "rolls-royce" →
  Rolls-Royce Holdings plc. GLEIF was tried and rejected: subsidiaries and pension schemes
  outrank the listed parent.
- The register returns at most 10,000 results per query, but filters `submitted_date`
  server-side: Barclays has 23,340 filings in all, 5,875 in 2025.

## Design
### 1. Kind per company
- `kind`: `trust` | `company` on every watchlist entry. Postgres: `watchlist_companies.kind
  TEXT NOT NULL DEFAULT 'trust'` (`ADD COLUMN IF NOT EXISTS`). Existing rows and
  localStorage entries without a kind are trusts. `PUT /api/companies` accepts only those
  two values, else `trust`.
- `config/watchlist.js` defaults are trusts.

### 2. Switch
- Top bar: a two-button switch **Trusts | Companies** (`aria-pressed`). Stored in
  localStorage `rns-kind` and the URL as `kind=company` (trust is the default and omitted).
- Each kind has its own watchlist ("All trusts" / "All companies"), feed load (only that
  kind's enabled LEIs), chips, history and empty states. Switching resets `trust` and
  `type`, keeps `days` and `q`.
- The group selector, unseen counts and "Mark all as seen" apply within the current kind.
- An LEI is one entry with one kind; adding an LEI that's already watched under the other
  kind says so and offers to move it.

### 3. Chips
- Trusts: unchanged (All, Results, Dividends, Portfolio, Other).
- Companies: All · Results · Trading updates · Dividends · Deals · Board · Other, matched
  exactly (case-insensitive) on the NSM `type`:
  - Results: Annual Financial Report, Half-year Financial Report, Final Results,
    Preliminary Results, Interim Results, 1st Quarter Results, 3rd Quarter Results,
    Quarterly Results, Notice of Results
  - Trading updates: Trading Statement, Strategy/Company/ Operations Update, Interim
    Management Statement, Drilling/Production Report
  - Dividends: Dividend Declaration
  - Deals: Acquisition, Disposal, Agreement, Offer for, Statement re Possible Offer,
    Scheme of Arrangement, Rule 2.7 Announcement, Form 8 (Opening Position Disclosure),
    Form 8 (DD)
  - Board: Directorate change, Director Declaration, Company Secretary Change
  - Other: everything else
  Names not seen in the survey (Interim Results, Quarterly Results, Interim Management
  Statement, Offer for, Statement re Possible Offer, Scheme of Arrangement, Rule 2.7
  Announcement) are unverified guesses at RNS type names; a wrong one is harmless (it
  never matches) and the filing falls into Other.

### 4. Routine filings (Companies only)
- Transaction in Own Shares, Total Voting Rights, Director/PDMR Shareholding are hidden
  from the feed, history and new section, and don't count as unseen.
- A "Show routine filings" checkbox next to the period select brings them back (stored in
  localStorage, not the URL). Trusts are unaffected.

### 5. Takeover dealing disclosures dropped everywhere
- Form 8.3, Form 8.5 (EPT/NON-RI), Form 8.5 (EPT/RI), Irish Takeover Panel and Disclosure
  Table (Takeover Panel use only) join `EXCLUDED_TYPES`, so they are dropped on arrival and
  from cached rows, like NAV announcements: feed, digests, push, RSS and MCP.
- Deep fetches no longer stop at 10,000: when a fetch reaches the register's limit before
  the window start, it continues with `submitted_date.to` set to the oldest filing seen.

### 6. Adding companies
- The + dialog gets a Trust / Company choice (defaults to the current view) and a search
  box: 3+ characters, debounced 300 ms, calling `GET /api/lookup?q=`.
- `GET /api/lookup`: `q` trimmed, 3–60 characters, else 400. Posts one name search to the
  register (newest 200 filings), counts filings per single LEI (joint filings with `;`
  skipped), returns the top 8 `{ lei, name, filings, lastFiled }`, name tidied as in the
  feed. Cached in memory 10 minutes per lowercased query. Errors return 502 with a message;
  the LEI box still works.
- Pasting an LEI works as now.

### 7. Elsewhere
- MCP: `list_companies` returns `kind`; `search_reports` takes optional `kind`
  (`trust` | `company`), applied when no `leis`/`tickers` are given.
- RSS link and CSV export follow the current view (kind, chip, routine toggle).
- Push and email digests: unchanged, covering every enabled company of both kinds; the
  digest overlay shows a Trust/Company label per row.
- Tickers (ADR-009) apply to both kinds; companies get no default tickers.

## Out of scope
Sector classification, price data, a separate companies page, per-kind push settings.

## Testing
- Unit: kind validation; chip mapping per kind; routine filter; Form 8 exclusion (fresh
  and cached rows); fetch continuation past 10,000 with a fake register; lookup
  aggregation, validation and caching.
- Browser: switch shows the right list, chips and feed; URL `kind=company` restores;
  routine toggle; add-by-name flow against a fake register; trusts view unchanged.
- MCP: `kind` returned and filtered.

## Risks
- Name search relies on the same undocumented register API as everything else.
- Busy issuers' first 5-year fetch takes several register calls per year slice.
