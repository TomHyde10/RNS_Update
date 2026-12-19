# ADR-007: MCP auth — token in a header, Anthropic IP allowlist

**Status:** Accepted (supersedes the URL-token part of ADR-001)
**Date:** 2026-12-19
**Feature:** mcp-auth
**Author:** 10x-Team (Architect + Security)

## Context
The MCP endpoint's only protection was a secret in the URL (`/mcp/<MCP_TOKEN>`).
URLs end up in proxy access logs (Northflank's Envoy) and anywhere else
addresses are recorded; Claude's connector docs say "Never accept it in the
URL". The user asked for auth beyond the token. Claude.ai custom connectors
can send a static `Authorization`, `X-Api-Key` or `X-Auth-Token` header, and
Anthropic publishes the fixed outbound ranges connectors call from
(160.79.104.0/21, 153.61.208.0/20; platform.claude.com/docs/en/api/ip-addresses).

## Decision
- Endpoint moves to the fixed path `/mcp`. The token is accepted only in
  `Authorization: Bearer <MCP_TOKEN>` or `X-Api-Key: <MCP_TOKEN>`; wrong or
  missing → 401. The old `/mcp/<token>` path is gone (it now falls through
  to the password prompt), so a token can no longer appear in a URL.
- Before the token check, the caller's IP must be inside `MCP_ALLOWED_IPS`
  (comma-separated IPs/CIDRs; default = Anthropic's outbound ranges; `any`
  turns the check off). Outside → 403 and one log line with the IP seen.
- Caller IP = rightmost `X-Forwarded-For` entry (same as the login throttle,
  `clientKey`), falling back to the socket address. If Northflank's proxy
  chain made that something other than the real client, every request is
  refused: the check fails closed, never open. Verified live after deploy
  from an address inside Anthropic's range.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|---|---|---|---|
| Full OAuth 2.1 (DCR/CIMD, PKCE, refresh rotation) | Short-lived revocable tokens, login with the app password | Several hundred lines of hand-written auth code, token table, a new login surface | Endpoint is read-only and returns public filings + watchlist names; user chose header + IPs |
| Keep `/mcp/<token>` during a transition | No connector downtime | Leaves the URL secret working | The point is to remove it; reconnecting takes a minute |
| IP allowlist only | No secret | Ranges are shared by every Anthropic customer (docs: "don't use them as your only access control") | Not access control on its own |

## Consequences
- Positive: the token never appears in a URL or access log; callers outside
  Anthropic's network are refused before the token is checked.
- Negative: the existing connector breaks at deploy until it is re-added with
  URL `/mcp` and the header. Claude Code users must pass `--header`.
- Risks: Anthropic adds ranges (docs: "don't change without notice") → set
  `MCP_ALLOWED_IPS`. Proxy hop change → all MCP calls 403; rollback is
  `MCP_ALLOWED_IPS=any`.
