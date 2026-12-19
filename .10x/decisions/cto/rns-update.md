# rns-update — CTO [DISCOVERED]
- Problem: track UK regulatory filings (half-year/annual reports etc.) for a watchlist of companies, mainly investment trusts.
- Build vs buy: built on the free NSM search instead of a paid RNS feed. Risk: NSM is reverse-engineered and could change or block non-browser traffic.
- Stack: Node ≥18, CommonJS, vanilla HTML/CSS/JS, optional Postgres.
- Hosting: Northflank (user-confirmed), custom domain rns.tomhyde.co.uk. Render blueprint and Vercel functions also exist (status unclear).
