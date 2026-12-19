# Operating companies — QA and security review (2026-12-19, ADR-011)

**Verdict:** ready to deploy.

QA: see `decisions/qa/operating-companies.md`. 143 tests, 142 pass, 1 skipped; browser suite 10/10.
Security: see `decisions/security/operating-companies.md`. No findings needing change.

Residual risks
- Some company chip and routine type names are guesses; a wrong one only moves filings into Other (or leaves a routine
  type visible).
- Name search depends on the same undocumented register API as the rest of the app.
- A busy issuer's first 5-year fetch can take several register calls per year slice.
