# Security — key-figures (ADR-012)
- First MCP write path: opt-in (`MCP_ALLOW_WRITES=1`), same header token + Anthropic IP check (ADR-007). Writes can
  only insert/supersede figure rows for watchlist companies; no deletes, no watchlist changes; old values kept.
- `get_document` is not an open fetch proxy: https, host exactly `data.fca.org.uk`, no port/credentials, path under
  `/artefacts/`, redirects not followed, timeout, 5 MB cap, cache bounded.
- Input validation server-side (closed unit list, finite numbers, real past dates, name lengths, extras cap).
- Output: figures, extra names and links rendered via `escapeHtml`/`safeHref`; CSV formula injection guarded (also
  fixes the pre-existing filings CSV).
- `/api/figures` behind the existing Basic auth; LEIs validated and capped.
- No new secrets or outbound hosts.
