# eu-filings (sde), 2026-12-22
Built as ADR-041. Changes from the first plan: the AMF search answers per company and document type in one request, so its RSS feed is not used
(its fixture is removed); `dateMiseEnLigne` is the publication date, because `datePublication` moves when an entry is re-issued.
- `lib/esef.js`: `period_end` is now the latest column, not the first (ASML prints the oldest year first). BUILDER_VERSION 5, so saved UK statements
  are offered for rebuilding; the v4 rebuild was still pending, so this is one rebuild, not two.
- Limits: a company removed on the page and added again there becomes a UK one; add it back through add_company.
- AFM document links carry a token; unchanged across fetches the same day, not tested over weeks. A dead one gives an error, never a wrong document.
- 2026-12-22: the Filings page has a UK / EU menu (`market=eu`), UK by default; Companies' New list and company pages still show both.
- 2026-12-22, ADR-047: France matched on LEI or ISIN, one shared query per refresh. The Data integrity window's "No ticker" list is UK companies only.
