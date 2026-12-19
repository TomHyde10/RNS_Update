// One rule for tickers everywhere (ADR-009): upper case, letters, digits and
// dots, up to 12 characters. Anything else becomes '' rather than an error,
// so one bad value can't block saving the whole watchlist.
const TICKER_RE = /^[A-Z0-9.]{1,12}$/;

function normaliseTicker(value) {
  const t = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return TICKER_RE.test(t) ? t : '';
}

module.exports = { normaliseTicker, TICKER_RE };
