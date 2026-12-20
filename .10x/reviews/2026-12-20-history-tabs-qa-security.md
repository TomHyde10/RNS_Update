# History tabs — QA and security review (2026-12-20, ADR-013)

QA: root cause (non-shrinking header holding the table) fixed by moving the table into its own tab panel. Tests above
in `decisions/qa/history-tabs.md`; all pass. Security: no new surface; output escaping unchanged. Ready to ship.
