# Senior Engineer — key-figures (ADR-012)
- URL check: `new URL()`, protocol `https:`, hostname exactly `data.fca.org.uk`, no port, pathname starts
  `/artefacts/`; fetch with `redirect: 'manual'` and treat 3xx as an error; read at most ~5 MB.
- HTML to text: drop `<script>/<style>` blocks, turn block tags into newlines, strip tags, decode common entities
  and numeric ones, collapse whitespace.
- Save: `BEGIN; UPDATE ... SET superseded_at = now() WHERE lei=$1 AND filing_url=$2 AND superseded_at IS NULL
  RETURNING id; INSERT ...; COMMIT`.
- Page: fetch figures in `loadHistory` alongside filings; render only when rows exist; trend line only for 2+ values
  sharing a unit.
