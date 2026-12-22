# ADR-061: Four repeating reader faults, found by reading 1,547 printed reports

**Status:** Superseded by ADR-062 (the reader is gone)
**Date:** 2026-12-22
**Feature:** statements

## Context
Sonnet read the printed statements of every filing without seeing the app's figures (`scripts/esef-check/`). 81 of 4,073
grade 1 statements held a wrong, missing or misplaced figure. Four causes came up again and again.

## Decision
In `lib/esef.js` (builder version 7):
1. **Cut-off statements** (Glencore, Speedy Hire, Capital): a statement goes on past a small table of something else, and
   onto a page it shares with the changes in equity, when the next table is mostly its concepts not yet seen.
2. **Two halves side by side** in one HTML table (ASA International) are read left then right, as page spreads already were.
3. **Earnings per share** printed after the comprehensive income (Persimmon, THG, Vanquis, Vistry) join the income statement.
4. **Wrong dates**: a row of one concept that fills every printed column, but whose tags put it elsewhere than over 70% of such
   rows, is read by position. Mostly opening cash. AstraZeneca's nominal value inside its EPS label is ignored.

## Consequences
- Every saved statement is out of date and is offered for rebuilding.
- Not fixed: EPS the company didn't tag (Oxford Nanopore, Mears), and single slips in one filing.
