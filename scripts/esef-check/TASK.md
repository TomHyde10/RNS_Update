# Task: transcribe financial statements from page images

`NAMES` lists your four names. `pages/NAME-1.png`, `NAME-2.png`... are the pages of one company's annual report holding its income statement (and statement
of comprehensive income, if shown), balance sheet and cash flow statement. For each NAME, view every one of its
images with the Read tool and write `answers/NAME.json`:

{"income": S, "balance": S, "cashflow": S}   with S =
{"currency": "GBP", "scale": 1000000, "columns": ["2023 Total", "2022 Total"], "eps_unit": "pence",
 "lines": [{"label": "Revenue", "values": [657.5, 913.6]}, ...]}

Rules
- Work only from the images. Do not open, search for or read any other file, and do not use the web.
- One entry for every printed row that has at least one number, top to bottom, including subtotals and rows printed with no
  label (label ""). Leave out headings without numbers, note numbers and footnotes. Skip statements of changes in equity.
- `income` includes the statement of comprehensive income if there is one, after the income statement.
- `columns`: every printed column of GROUP (consolidated) figures, left to right. Leave out parent company columns.
  Each `values` has exactly one item per column; if two tables have different columns, use the fuller set and null.
- Copy numbers exactly as printed: brackets or a minus = negative, no brackets = positive, a dash = 0, blank = null. Don't
  fix, round, rescale or work out anything, even if a total looks wrong.
- `scale`: 1000000 for millions, 1000 for thousands. `eps_unit` (income only): what per-share figures are printed in:
  "pence", "pounds", "cents", "dollars", "eurocents", "euros".
- A statement may run over two images, and an image may be half of a two-page spread: ignore anything that is not one of the three
  statements (notes, audit report). Add "problem": "..." at the top level only if a statement is missing, cut off, or is the
  parent company's rather than the group's.
- If a digit is hard to read, look again rather than guess. Add "unsure": true to that line if still in doubt.
- Write JSON yourself from what you see; you may run a short check that it parses and each values list has the right length.
- View all of one name's images together in one step, write its file with the Write tool, then move to the next name. Keep any
  commentary to a minimum and don't re-read images unless a digit was unclear.
