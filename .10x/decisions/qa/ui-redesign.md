# QA — ui-redesign (ADR-038)
- Browser tests rewritten: 26 (were 19). New: chart hover, zoom, drag, keys and compare; growth moves nothing; star saved
  and a failed star put back; betas; Try again; old links; phone width on nine pages; removing a company on a phone.
- Checked by eye with sample data at 1440 and 390 px, light on every page, dark on four.
- Run once against a real Postgres with made-up prices and statements: chart, five years, star after a reload, betas.
- Found and fixed: Edit companies hid names and the remove button on a phone; key figures misaligned on a phone.
- Not checked: Safari and Firefox; real EODHD index data; real email and push.
