# QA — trust-figure-sections (ADR-014)
- Browser test: five trust sections in order; dividend cover 1.2x / 1.04x / blank on unit mismatch; reserve cover for
  a half-year uses the latest annual dividend (0.75x), annual uses its own (0.69x); ongoing charge leads Other.
- figures.test.js: new trust ids accepted. npm test: 164 tests, 161 pass, 0 fail, 3 skipped (DB-only).
- Visual check with Merchants-like data (1440×1200): all sections readable, calculated cells distinct.
