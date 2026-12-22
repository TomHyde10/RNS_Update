# ADR-059: Dividends of companies held are checked against their announcements

**Status:** Accepted, asked for by the owner (extends ADR-053, ADR-057)
**Date:** 2026-12-22
**Feature:** portfolio
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
EODHD had four companies' dividends wrong when looked at in December 2026: cents given as pence, only one part of a REIT's dividend, dollars
turned into pounds twice, and one stored twice. Two of the four are held, and a wrong dividend goes into the record.

## Decision
1. At startup and each night, every new dividend of a company held in either record is looked for in its results, dividend
   and AGM announcements from 130 days before the ex-date to 45 days after. The result is kept in `dividend_checks`.
2. Pence must match to 0.2%. Other currencies get 5%, as the company sets its own rate, and only the first four amounts in an
   announcement count, as last year's comes later and could fit by chance.
3. What can't be confirmed is listed on the Portfolio page with a link, under **Dividends to check**, and in `get_portfolio`.
   The record goes on counting it. Nothing is corrected by itself.
4. A wrong one is corrected in `DIVIDEND_FIXES` (`lib/priceStore.js`). Adding a right one there with its own amount takes it off
   the list. A listed one also goes when a later announcement confirms it, or EODHD changes the amount.

## Consequences
- Tried on 156 real dividends of 59 companies since June 2025: it caught all seven wrong amounts known, and confirmed 146.
  Nine of the other ten looked right or couldn't be told (lari, figures only in tables, results missing from the NSM). The
  tenth was a new error, Johnson
  Matthey's special. The rules were tuned on all but 19 of these; of those 19 it confirmed 18 and found that error.
- So about one dividend in fifteen will be listed for a look.
- A dividend EODHD leaves out altogether isn't noticed: there is nothing to check.
- Announcements only in PDF aren't read, nor are amounts given only in a table or in currencies other than pounds, dollars and euros.
- A special dividend on the day of a share consolidation is stored a share after it, so a right one is listed too.
- Only companies held are checked, so ranks of others can still rest on a wrong dividend.
