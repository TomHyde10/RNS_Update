# Handoff

**From:** SDE (ADR-004 delivered) — 2026-12-19
**To:** User, then whichever role the next request needs

Confirmed by the user: Northflank is the only deployment. Render and Vercel
files are gone (ADR-004); `server.js` is the only runtime.

Also confirmed: Postgres (`DATABASE_URL`) is set on Northflank.

Still open for the user:
1. Is the Gilt Ladder in active use, and should it stay in this repo?

Remaining `[DISCOVERED]` items are listed in `status.md` under "Open items".
Next feature work starts at Phase 0 (Brainstorming) with a new `<feature-slug>`.
