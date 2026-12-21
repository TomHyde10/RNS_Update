# ESEF build memory (2026-12-21)

User report: statement building uses too much memory.

Cause: `entryText` inflated the whole report entry, then cut out base64 images. Shell 2025's report is
57 MB compressed, 106 MB inflated, 16 MB without images, so one build peaked at ~340 MB RSS.

Fix:
- `readZip` / `entryText` are async and stream-inflate (`zlib.createInflateRaw`). `dataUriDropper` drops base64
  payloads chunk by chunk (keeps a 7-byte carry for a `;base64,` marker split across chunks). MAX_REPORT_BYTES
  is still enforced on inflated bytes.
- The one-at-a-time queue moved from `mcpServer.buildEsef` into `esef.readEsef`, so MCP `get_document` on an
  ESEF link waits its turn too (it previously bypassed the queue).

Measured peak RSS (process baseline ~39 MB): Shell 340 -> 168 MB, Unilever 132 -> 95, Tesco 2022-26 86-141.
Report text and built statements are byte-identical to before on all 7 filings, so BUILDER_VERSION stays 1.
Left: the downloaded zip (up to 60 MB) is still held whole; the zip format needs its end directory first.
