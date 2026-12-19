// Default London Stock Exchange tickers by LEI. The NSM has no ticker field,
// so these are maintained by hand (ADR-009). A ticker set in Edit companies
// overrides the default; a blank one falls back to it.
module.exports = {
  '5299008VJFXCUD2EG312': 'MRCH', // Merchants Trust
  '549300HV0VXCRONER808': 'EDIN', // Edinburgh Investment Trust
  '213800F3NOTF47H6AO55': 'CTY', // City of London Investment Trust
  '549300XODK7D2K2KYV43': 'FSV', // Fidelity Special Values
  '549300PXALXKUMU9JM18': 'JUGI', // JPMorgan UK Small Cap Growth & Income
  '549300QNAI4XRPEB4G65': 'JAM', // JPMorgan American Investment Trust
  '5493007GCUW7G2BKY360': 'NAIT', // North American Income Trust
  '549300UC0QPP7Y0W8056': 'FEV', // Fidelity European Trust
  '213800G37DCS3Q9IJM38': 'SMT', // Scottish Mortgage Investment Trust
  '529900S0Y9ZINCHB3O93': 'BUT', // Brunner Investment Trust
  '5493007C3I0O5PJKR078': 'JGGI', // JPMorgan Global Growth & Income
  '549300NF03XVC5IFB447': 'SAIN', // Scottish American Investment Trust
  '5493003YBCY4W1IMJU04': 'WWH', // Worldwide Healthcare Trust
  '549300TN1O5392UC4K19': 'PCT', // Polar Capital Technology Trust
  '549300OMDPMJU23SSH75': 'ATT', // Allianz Technology Trust
  '2138008U8QPGAESFYA48': 'PAC', // Pacific Assets Trust
  '5493006R74BNJSJKCB17': 'JAGI', // JPMorgan Asia Growth & Income
  'VLGEI9B8R0REWKB0LN95': 'PHI', // Pacific Horizon Investment Trust
  '549300SSPK3AXNJOC673': 'SJG', // Schroder Japan Trust
  '5493002NMTB70RZBXO96': 'TEM', // Templeton Emerging Markets Investment Trust
  '213800K6BRTXR7RNG709': 'RKW', // Rockwood Strategic
  'P31Q1NLTW35JJGHA4667': 'RCP', // RIT Capital Partners
  '213800GCWBY7VAU5ZI70': 'MYI', // Murray International
  // 549300OPJXU72JMCYU09 (JPMorgan Emerging Markets Dividend Income): left
  // blank until the user confirms which listed trust this is.
};
