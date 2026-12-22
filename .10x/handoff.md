# Handoff: eu-filings, 2026-12-22

France and the Netherlands built (ADR-040) on `claude/brave-rubin-lks0td`, not merged or deployed. Next: user merges and deploys, refreshes the MCP
connector, adds LVMH (FR, RS00001689) and ASML (NL, "ASML Holding N.V."). Rebuild UK statements once, with builder v5.
Don't call the Norwegian hosts. README "European filings" has terms, limits and removal.

# Handoff — as-written-statements (ADR-024), 2026-12-21

Built, verified, pushed to main. Next: user deploys on Northflank, refreshes the MCP connector in Claude (new tools:
get_extraction_plan, build_statements, save_statements, get_statements), then asks Claude "extract statements for TSCO".
Watch: build_statements memory on the largest zips (~350 MB peak); converted-PDF labels.
Paused: built-in "Extract key figures" MCP prompt. Parked: backups + test restore, `gilt_plans` drop, Murray International LEI.
