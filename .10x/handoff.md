# Handoff

**From:** QA + Security (frontend-refresh) — 2026-12-19
**To:** DevOps/SRE: deploy and live check

Built and verified: ADR-008 feed + watchlist page. What changed and why:
`decisions/sde/frontend-refresh.md`. Review: `reviews/2026-12-19-frontend-refresh-qa-security.md`.
Deploy/rollback: `decisions/devops/frontend-refresh.md`. Watch items: `decisions/sre/frontend-refresh.md`.

Live check: site is behind APP_PASSWORD, so from outside only check headers, that
the new `index.html` is served (`id="type-chips"`), and that removed routes give
401 (auth first), not 500. The user checks the page itself.

Still parked: backup schedules, `gilt_plans` drop, Murray International LEI.
