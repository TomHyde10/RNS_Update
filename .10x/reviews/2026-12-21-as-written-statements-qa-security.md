# Review — as-written-statements (ADR-024), 2026-12-21

**QA:** pass. 179/183 unit tests (4 DB skips), DB suites 10/11 (1 skip). Seven live ESEF builds clean, including two
converted-PDF reports. Bug found and fixed during review: prior-year closing cash dropped on every cash flow.
**Security:** pass. Writes gated by MCP_ALLOW_WRITES; FCA-only fetch with size cap; input validated; no new HTML sinks.
**Release risks:** memory peak ~350 MB per large build; converted-PDF label heuristics (note-number strip).
**Needs after deploy:** refresh the MCP connector in Claude (new tools), then "extract statements for TSCO".
