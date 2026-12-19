# Key figures — QA and security review (2026-12-19, ADR-012)

**Verdict:** ready to deploy; writes stay off until the user sets `MCP_ALLOW_WRITES=1`.

QA: `decisions/qa/key-figures.md`. Security: `decisions/security/key-figures.md`.

Found and fixed during review
- CSV formula injection: Claude-supplied extra names (and FCA headlines in the existing CSV) could start with `=`.
  `toCsvField` now quotes such text; numbers untouched. Test added.
- Trend lines mixed half-year and annual amounts (dividend zig-zag); period amounts now join same-type periods.

Residual risks
- Wrong extraction is stored as given (mitigated: source links, kept history).
- A leaked MCP token, with writes on, could add or supersede figures (not delete).
- PDF-only figures unreachable until PDF conversion.
