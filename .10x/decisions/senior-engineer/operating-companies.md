# Senior: operating-companies
- Continuation: in fetchForLei, when `from + pageSize` reaches NSM_MAX_RESULTS and the
  oldest item is still inside the window, restart paging at from=0 with `to` = oldest
  submitted_date; dedupe by itemKey (boundary items repeat).
- Chips: TYPE_CHIPS becomes per-kind; chipFor/shortTypeLabel take kind.
- Routine filter applied in chipAndGroupFiltered so counts, new section and feed agree.
- Kind switch resets trust/type; loadFeed uses activeLeis() filtered by kind.
