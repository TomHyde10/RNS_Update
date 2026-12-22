# DBA — data-integrity (ADR-040)
New table `price_unavailable (code, date)`, created on first use; nothing else reads it, so rolling back is safe. To ask
again for a code: `DELETE FROM price_unavailable WHERE code = ...`.
