# ADR-055: Closes given in pounds are put back into pence

**Status:** Accepted (extends ADR-034)
**Date:** 2026-12-22
**Feature:** prices
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
From 8 July to 10 August 2026 EODHD gave Living REIT's closes in pounds, still marked as pence. Its beta came out at -37.8,
and from January its six-month return would have read about +9,500%. A scan of 424,776 closes over five years found no
other company with this, but a holding hit by it today would look worthless and be marked for sale.

## Decision
After every price update, a pence close about a hundredth (0.8% to 1.25%) of the one before, with no split, starts a
spell in pounds. Every close in it is multiplied by 100 in the database, up to the jump back or the latest close.
Each correction is logged. Past months are worked out again when a close they rest on changes.

## Consequences
- A real fall of about 99% in one day would be undone too. None was found in five years.
- A history that starts in pounds isn't recognised: a jump up first is left alone.
