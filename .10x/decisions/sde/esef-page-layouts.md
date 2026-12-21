# ESEF page layouts (builder v2)

**Date:** 2026-12-21
**Trigger:** 175 failed filings in the live build log, mostly "tables not laid out".

## What was built (lib/esef.js)
- Page reading now depends on where the tagged numbers sit, not on whether the report has any `<table>`. A report with a few real tables (ATG) but statements as positioned text used to fail.
- New converter formats read as pages:
  - pdf2htmlEX with page-suffixed classes (`pf1_12`, `t_12`, `x23_9`), as in Clarkson.
  - DataTracks 3.0 (`class="pf w0 h0" id="pf8b"`), with nested inline divs, div spacers and private-use characters used as spaces.
  - DataTracks Rainbow 3.5 (`class="page" id="pageN"`), with positions in inline `left`/`bottom` styles.
- A cell is cut at every `ix:nonFraction`, so a label that shares one div with its numbers is split off. The cut moves back over a preceding `(`.
- `splitSpread`: two statements side by side on one page are read as two halves. The split needs at least 3 label starts right of the first number column, agreeing within 40px, past a third of the page width, with numbers on both sides.
- toStatement: a number row whose label is empty or a lowercase continuation is merged into the heading above it.
- cleanText decodes entities after UTF-8 repair, so `&#163;` keeps its £.
- BUILDER_VERSION 2, so v1 statements are offered for rebuild.

## Results (one failing filing for each of 59 companies, from the live log)
- Read: 0 → 46. Unlabelled lines fell in 27 reports; no report gained warnings.
- Still failing (13): GEN, ENQ, CVSG (other DataTracks pages); HWDN, AJB (pdf2htmlEX variants); GDWN; GMS (no presentation role); BARC, HSBA, ECOR (no structure recognised); HOC, AAL, AV (tables only).
- Alfa reads with 7 warnings (some lines missing).

## Not done
- The 22 "too large" filings (60 MB zip / 150 MB report limits): raising these risks memory on Northflank.
- Running page headers (report section, company name) can show as heading lines.

## Tests
- Fixtures trimmed from real filings: `test/fixtures/atg-2026-esef-pages.json.gz` (DataTracks spread) and `clarkson-2021-esef-pages.json.gz` (suffixed pdf2htmlEX). Both fail on the v1 reader.
