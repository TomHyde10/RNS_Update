# SRE — operating-companies (ADR-011)

- New outbound load: one register call per uncached name search (debounced, cached 10 min), plus company feeds.
- Failure: lookup returns 502 with "Paste the LEI instead."; the LEI box keeps working. Feed failures behave as before
  (`failedLeis`, stale cache served).
- If a busy company's first long fetch is slow, it is the 10k continuation running; later loads come from `nsm_cache`.
