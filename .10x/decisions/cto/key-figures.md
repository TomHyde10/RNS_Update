# CTO — key-figures (ADR-012)
- Build: yes. Small server surface (3 tools, 1 table, 1 endpoint) on existing patterns; no paid data, no new runtime
  dependency (PDF conversion deferred to keep it that way).
- Accepting the first MCP write path, opt-in via `MCP_ALLOW_WRITES`, append-only.
