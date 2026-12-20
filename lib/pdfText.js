// PDF filing -> plain text for get_document. Text items on one baseline become
// one line; a wide gap between items becomes a tab, so statement tables keep
// their columns. pdfjs-dist is ESM-only, hence the dynamic import.
let pdfjs = null;

async function pdfToText(buf) {
  if (!pdfjs) pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, disableFontFace: true, verbosity: 0 });
  let doc;
  try {
    doc = await task.promise;
  } catch (err) {
    throw new Error(`This PDF couldn't be read: ${err.message || err}`);
  }
  try {
    const pages = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const { items } = await (await doc.getPage(n)).getTextContent();
      const rows = new Map();
      for (const it of items) {
        if (!it.str || !it.str.trim()) continue;
        const y = Math.round(it.transform[5]);
        if (!rows.has(y)) rows.set(y, []);
        rows.get(y).push(it);
      }
      const lines = [...rows.entries()].sort((a, b) => b[0] - a[0]).map(([, row]) => {
        row.sort((a, b) => a.transform[4] - b.transform[4]);
        let out = '';
        let end = null;
        for (const it of row) {
          const x = it.transform[4];
          if (end !== null) out += x - end > 10 ? '\t' : x - end > 1 ? ' ' : '';
          out += it.str;
          end = x + it.width;
        }
        return out;
      });
      pages.push(`[page ${n}]\n${lines.join('\n')}`);
    }
    const text = pages.join('\n');
    // Scanned PDFs have pages but no text layer.
    if (text.replace(/\[page \d+\]/g, '').trim().length < 20 * doc.numPages) throw new Error('This PDF has no readable text (it may be scanned images).');
    return text;
  } finally {
    task.destroy();
  }
}

module.exports = { pdfToText };
