# Security — operating-companies (ADR-011)

- `/api/lookup` is behind the same Basic-auth gate as every route; `q` trimmed and limited to 3–60 chars; sent to the
  register as a JSON string value, never interpolated into a URL. Cache keyed by lowercased `q`, cleared at 500 entries,
  so memory is bounded. Cached answers mean repeated queries don't reach the register.
- Register answers are untrusted: only LEIs matching `LEI_RE` are returned; names are rendered through `escapeHtml` (text
  and `data-name`); the click path re-validates the LEI in `addCompany`.
- `exclude` is capped at 20 names of ≤100 chars, matched as exact strings; it can only remove filings.
- `kind` is coerced server-side; MCP `kind` is an enum.
- No new secrets, env vars or outbound hosts.
