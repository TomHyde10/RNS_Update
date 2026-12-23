// Puts a report in the store through its front door: two readings that agree (ADR-069).
module.exports = async (store, lei, row) => {
  await store.saveReading(lei, row.filing_url, 1, row);
  const { status } = await store.saveReading(lei, row.filing_url, 2, row);
  if (status !== 'saved') throw new Error(`not saved: ${status}`);
};
