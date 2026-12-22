# ADR-056: Push, RSS, encrypted links and European filings removed

**Status:** Accepted, the owner's choice (ends ADR-041, ADR-047)
**Date:** 2026-12-22
**Feature:** all
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
The owner was losing track of what the app does. It is now a UK stock screener for one person, and these four features
don't serve that. France and the Netherlands had one company each.

## Decision
1. Remove their code, tests, settings and the `web-push` package.
2. Delete no stored data. French and Dutch companies stay in `watchlist_companies` but are never read or deleted;
   `push_subscriptions` and `eu_documents` stay too.
3. Email digests stay (portfolio alerts), and so do trusts (Claude's trust reviews).
4. The README has one table of every feature, and only what is needed to use, set up and mend the app.

## Consequences
- An old encrypted link opens the start page. A browser that had push on hears nothing more.
- To bring one back, take it from git at `8574a5b`.
