# Handoff: eu-filings, 2026-12-22

Phase 0 done, no adapters written. Read `reviews/2026-12-22-eu-filings-phase0.md`. Waiting for the user's go-ahead per country.
Don't call the French or Norwegian hosts again until the user has decided.

# Handoff — as-written-statements (ADR-024), 2026-12-21

Built, verified, pushed to main. Next: user deploys on Northflank, refreshes the MCP connector in Claude (new tools:
get_extraction_plan, build_statements, save_statements, get_statements), then asks Claude "extract statements for TSCO".
Watch: build_statements memory on the largest zips (~350 MB peak); converted-PDF labels.
Paused: built-in "Extract key figures" MCP prompt. Parked: backups + test restore, `gilt_plans` drop, Murray International LEI.
