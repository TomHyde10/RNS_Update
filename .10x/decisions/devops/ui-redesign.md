# DevOps — ui-redesign (ADR-038)
- One release. `watchlist_companies.starred` is added on first use; the old version ignores it, so rolling back is a
  redeploy of the previous commit.
- After deploying: Background jobs, Closing prices shows the FTSE All-Share dates or its error. No index, no Indices page.
