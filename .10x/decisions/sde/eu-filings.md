# eu-filings (sde), 2026-12-22
Built as ADR-040. Changes from the first plan: the AMF search answers per company and document type in one request, so its RSS feed is not used
(its fixture is removed); `dateMiseEnLigne` is the publication date, because `datePublication` moves when an entry is re-issued.
- `lib/esef.js`: `period_end` is now the latest column, not the first (ASML prints the oldest year first). BUILDER_VERSION 5, so saved UK statements
  are offered for rebuilding; the v4 rebuild was still pending, so this is one rebuild, not two.
- Limits: a company removed on the page and added again there becomes a UK one; add it back through add_company.
- AFM document links carry a token; unchanged across fetches the same day, not tested over weeks. A dead one gives an error, never a wrong document.
