# European filings, Phase 0: source tests (2026-12-22)

No adapter code written. Waiting for the user's decisions. Slug: `eu-filings`.

| | France | Netherlands | Norway |
|---|---|---|---|
| Result | Partly works | Works | Stopped on terms |
| Source | Dataset `flux-amf-new-prod` | AFM register XML export (not CSV: no ID or filename) | `POST /v1/newsreader/list` (GET gives an empty list or 405) |
| Filing ID | `uin_idt_uin` | `id` | not tested |
| LEI | Yes from 2019; about 97% of 2026 reports, none before 2019 | No. No issuer ID either, only the name as filed | not tested |
| Period | No | Reporting year only | not tested |
| Published | UTC timestamp | Local-looking time, no zone stated | not tested |
| Language | Yes | No | not tested |
| Document link | `url_de_recuperation` (fr.ftp.opendatasoft.com) | Encrypted link on each entry's page; same on two loads | not tested |
| History | October 2008 | 2007 (ASML back to April 2007) | not tested |

## France
- Terms: Licence Ouverte 2.0 (etalab-2.0) in the site footer. The legal page's own text did not load without JavaScript, so it is unread.
- robots.txt, `www.info-financiere.gouv.fr`: `/api/` disallowed for `*`; Googlebot is allowed the API except exports.
- robots.txt, `fr.ftp.opendatasoft.com` (all documents): `Disallow: /` for `*`. Four documents were downloaded in the same script run
  that fetched this file, before it had been read. Nothing has been requested from either host since.
- Codes: `003000` annual, `004000` half-year, `002002`/`002009`/`002003` notices that a report is available. The notices share the
  annual/half-year labels in `sous_type_d_information`, so use the code, not the label.
- LVMH files no annual report here: a one-page notice (`002009`, 2026-04-01) says it went to the AMF. Its 2025 audited accounts
  (84-page PDF, opens) are filed under the half-year code `004000`, and have been each year since the 2019 accounts.
- Of 29 names the dataset tags as CAC 40 (its list is out of date), 3 filed a `003000` in 2026: Orange, Sanofi, Vivendi.
- Sanofi's `003000` zip is a US 20-F; `lib/esef.js` rejects it ("No inline XBRL report found"), which is the wanted behaviour.
- Dates in queries: `date'2026-01-01'`, single quotes.

## Netherlands
- Terms (About this website): may be copied or distributed in whole or part with the AFM named as source. robots.txt allows all but `/sitecore`.
- ASML annual 2025 (`A2510-03564`, .xbri, 20 MB) and half-year 2026 (`A2510-03845`, PDF, 28 pages) downloaded from `www.afm.nl` and opened.
- `lib/esef.js` reads the ASML package (income 22 lines, balance 43, cash flow 46, no warnings) but returns `period_end` 2023-12-31
  instead of 2025-12-31: it takes the first column, and ASML prints the oldest year first. Must be fixed before use; the same
  would happen to any UK company that prints oldest first (not checked).
- ASML's LEI (724500Y6DUVHQD6OXN27) is inside the package, so a name match can be confirmed from it.
- One export (3.4 MB, 9,738 entries) covers every company, so a refresh is one request plus one page per new filing.

## Norway
- Disclaimer on newsweb.oslobors.no: the database is protected under the Norwegian Copyright Act; contents may not be copied except for
  private use, or made available to others, without Oslo Bors' prior written consent. Downloading and storing count as copying.
- api3.oslo.oslobors.no has no robots.txt (404). The feed is undocumented.
- From the site's own script: parameters `category`, `issuer`, `fromDate`, `toDate` (YYYY-MM-DD), `market`, `messageTitle`; documents
  through `message?messageId=` and `attachment?messageId=`. Not called. Half-year category code unknown.
- No Equinor report fetched and no fixture saved, because of these terms.

## Fixtures (cut down from real responses)
- `test/fixtures/fr-lvmh-reports.json` (Licence Ouverte 2.0, DILA)
- `test/fixtures/nl-afm-register.xml`, `test/fixtures/nl-asml-entry.html` (source: AFM)
