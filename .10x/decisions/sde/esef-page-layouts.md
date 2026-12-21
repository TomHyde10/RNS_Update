# ESEF page layouts (builder v2)

**Date:** 2026-12-21
**Trigger:** 175 failed filings in the live build log, mostly "tables not laid out".

## How it was judged (not overfitting to the failures)
`scripts/esef-eval.js` scores the reader over a folder of real filings against each filing itself, with no hand
labels: coverage (share of the statement's tagged concepts on a line), label match (printed label shares a word with
the concept's filed or IFRS label), presentation order, blank labels, sum warnings. `--save`/`--compare` diff the
output of two versions filing by filing.

Corpus (459 filings, kept outside the repo):
- dev/fail: the 153 readable failures from the build log (all from companies seen while developing).
- dev/ok, held/ok: 168 filings that already build, split by company; the regression check.
- held/unseen: the latest ESEF filing of 138 watchlist companies the nightly build had not reached. Never opened
  while developing; only their scores were looked at.

| set | v1 read | v2 read |
|-----|---------|---------|
| dev/fail (153) | 0% | 99% |
| dev/ok + held/ok (168) | 100% | 100% |
| held/unseen (138) | 88% | 99% |

On every filing v1 already read, v2 has the same or fewer sum warnings (no filing worse, none lost). Changed
lines were reviewed by diff; changes found were fixes (signs, labels, spreads), after the regressions below were fixed.

## What was built (lib/esef.js)
- Page reading follows where the tagged numbers are, not whether any `<table>` exists.
- Converter pages: pdf2htmlEX with page-suffixed classes; DataTracks 3.0 (nested inline divs, any depth, matched by
  counting divs) and Rainbow 3.5 (inline left/bottom styles).
- A cell is cut at each outermost `ix:nonFraction` (nested facts, one number tagged twice, stay whole).
- Two-page spreads split when 3+ rows have a word label, followed by numbers, at one x past a third of the page.
- Private-use glyphs: per word, the reading (ligature, then a letter or nothing, then a space) that makes words the
  filing uses or IFRS label words (`lib/esef-words.txt`, 15 KB); ambiguous words follow the glyph's earlier readings.
- Printed sign: a bracket before the number's first digit, not anywhere in the cell.
- Labels: one left of its own row's numbers is kept; a footnote or footer (ends in . or :, or names a year) is not
  merged into the label above.
- Fallback for any other layout (INTEGIX spans, absolutely placed boxes): the statement's facts in document order;
  words between numbers start a line; the last text before a line's numbers is its label. A converter that writes a
  line's first number before its label (Goodwin) is handled for one-number lines.
- Role names: "StatementOfIncome" recognised; "US$000" and "Year ended ..." are column headings, not headings.

## Regressions found by the scoring and fixed
False spread split on EPS rows ("132.7p"); left-half labels blanked after a split; nested facts losing their cell;
glyphs read as spaces ("Pro t"); footers merged into labels once the number-column test loosened.

## Not done
- 22 "too large" filings (60 MB zip / 150 MB report limits): raising them risks memory on Northflank.
- GMS and one unseen filing have no presentation role for the income statement.
- Running page headers ("Strategic report") can still appear as headings.
- A glyph for a letter that pdf2htmlEX dropped entirely ("ttributable") can't be recovered.
- Cost: up to ~30 MB more peak memory and up to 2x build time (about 1 s) on converted-PDF reports.

## Tests
- Fixtures trimmed from real filings: ATG 2026 (DataTracks spread), Clarkson 2021 (suffixed pdf2htmlEX).
- Made-up pages: glyph reading, nested facts, bracket rule; positioned boxes read in document order.
