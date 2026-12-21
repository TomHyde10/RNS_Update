# EM — as-written-statements (ADR-024)
1. Remove template/bridge/ratios/valuation/prices code paths and tests (keep esef zip + iXBRL fact reader).
2. ESEF builder (linkbases → statements) with Tesco fixture test.
3. Shape validation + sum checks (shared) with tests.
4. Store: `reported_statements`, drop old tables; tests.
5. MCP tools: get_extraction_plan, build_statements, save_statements, get_statements; tests.
6. Page: Statements tab filing picker + as-printed tables; browser test. README.
7. Live probe: build several real ESEF filings (Tesco, Shell, Unilever) and inspect.
