# Architect — as-written-statements (ADR-024)
- Modules: `lib/esef.js` (zip, iXBRL facts, + new linkbase readers and `buildStatements`), `lib/reportedStatements.js`
  (shape validation + sum checks, shared by ESEF and Claude paths), `lib/statementsStore.js` (new table),
  `lib/mcpServer.js` (4 tools), `server.js` (`GET /api/statements` returns rows), `app.js` (tab).
- ESEF statements found by presentation role name (ProfitOrLoss / IncomeStatement, FinancialPosition / BalanceSheet,
  CashFlows), consolidated facts = no dimensions, columns = distinct contexts used by the statement's facts.
- Failure modes: no role found → build refused with reason; check failures stored as warnings (ESEF) or refused (Claude).
