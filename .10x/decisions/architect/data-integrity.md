# Architect — data-integrity (ADR-040)
Extends the existing price run (`fillGaps`) and filing refresh; no second fetcher, scheduler or lock. `lib/integrity.js`
only reads.
