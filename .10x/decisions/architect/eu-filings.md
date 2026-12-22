# eu-filings (architect), 2026-12-22
Design and trade-offs: ADR-041. Failure rule: a source that errors, refuses or changes shape raises an error; the company's cached filings stay,
its last successful refresh time stays, and search_reports returns `source_warnings`.
