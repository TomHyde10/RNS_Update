# Security — data-integrity (ADR-040)
Both routes sit behind the sign-in. The request takes no input, so it can only fetch for watched companies; one run at a
time, 2,000 calls at most. Live checks once a minute. EODHD errors never hold the URL (it has the key). Text is escaped.
