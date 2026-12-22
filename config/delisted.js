// UK main-market operating companies that left the London market since December 2021, for the factor history (ADR-049),
// oldest first. Drafted by Claude: found from the cancellation and scheme notices in the FCA archive, with the last trading
// day worked out from them (the day before the shares were suspended or cancelled); tickers and GICS sectors from memory.
// Check them in Edit companies, where a change overrides this.
module.exports = [
  { lei: '2138006V9ZT2KO6PZY81', name: 'Studio Retail Group', ticker: 'STU', sector: 'Consumer Discretionary', last_day: '2022-02-11' }, // administration
  { lei: '5493005B7DAN39RXLK23', name: 'Evraz', ticker: 'EVR', sector: 'Materials', last_day: '2022-03-09' }, // suspended (sanctions)
  { lei: '213800R1TLR536P8YJ67', name: "McColl's Retail Group", ticker: 'MCLS', sector: 'Consumer Staples', last_day: '2022-05-05' }, // administration
  { lei: '213800H9ZTUCXHVD1E79', name: 'Clipper Logistics', ticker: 'CLG', sector: 'Industrials', last_day: '2022-05-24' }, // taken over
  { lei: '2138005C7REHURGWHW31', name: 'River and Mercantile Group', ticker: 'RIV', sector: 'Financials', last_day: '2022-06-13' }, // taken over
  { lei: '4L663LRNTBQ008OK2N07', name: 'Stagecoach Group', ticker: 'SGC', sector: 'Industrials', last_day: '2022-06-27' }, // taken over
  { lei: '213800ZZOU5P76L8XB92', name: 'Petropavlovsk', ticker: 'POG', sector: 'Materials', last_day: '2022-07-11' }, // suspended, then administration; date approximate
  { lei: '213800TR7V9QN896AU56', name: 'Vivo Energy', ticker: 'VVO', sector: 'Consumer Discretionary', last_day: '2022-07-22' }, // taken over
  { lei: '213800E68EATZGAJIP64', name: 'Ultra Electronics Holdings', ticker: 'ULE', sector: 'Industrials', last_day: '2022-07-29' }, // taken over
  { lei: '2138005UBLKEZRITH576', name: 'Sanne Group', ticker: 'SNN', sector: 'Financials', last_day: '2022-08-03' }, // taken over
  { lei: '5493008LNN1X4R79PJ89', name: 'John Menzies', ticker: 'MNZS', sector: 'Industrials', last_day: '2022-08-03' }, // taken over; date approximate
  { lei: '213800IR8G8LCZH4BO27', name: 'Avast', ticker: 'AVST', sector: 'Information Technology', last_day: '2022-09-09' }, // taken over
  { lei: 'YMFO3TKB4UAWQTDZJJ31', name: 'Meggitt', ticker: 'MGGT', sector: 'Industrials', last_day: '2022-09-09' }, // taken over
  { lei: '213800PS7FS5UYOWAC49', name: 'Brewin Dolphin Holdings', ticker: 'BRW', sector: 'Financials', last_day: '2022-09-26' }, // taken over
  { lei: '2138009TF1SYOMQLBJ60', name: 'Go-Ahead Group', ticker: 'GOG', sector: 'Industrials', last_day: '2022-10-07' }, // taken over
  { lei: '549300HN14450OU4IL77', name: 'Ted Baker', ticker: 'TED', sector: 'Consumer Discretionary', last_day: '2022-10-20' }, // taken over
  { lei: '2138008NUMXRMIEDF538', name: 'Lamprell', ticker: 'LAM', sector: 'Energy', last_day: '2022-10-21' }, // taken over; date approximate
  { lei: '213800HTMSVKO71K6O71', name: 'Made.com Group', ticker: 'MADE', sector: 'Consumer Discretionary', last_day: '2022-10-31' }, // administration
  { lei: '213800J3U1EMU8XMB493', name: 'Countryside Partnerships', ticker: 'CSP', sector: 'Consumer Discretionary', last_day: '2022-11-09' }, // taken over
  { lei: '213800PZU2RGHMHE2S67', name: 'Euromoney Institutional Investor', ticker: 'ERM', sector: 'Communication Services', last_day: '2022-11-23' }, // taken over
  { lei: '213800YB4G7YN21NLL72', name: 'Allied Minds', ticker: 'ALM', sector: 'Financials', last_day: '2022-11-29' }, // left the market
  { lei: '5493002I3A4J5TFOR115', name: 'ContourGlobal', ticker: 'GLO', sector: 'Utilities', last_day: '2022-12-19' }, // taken over
  { lei: '213800A53AOVH3FCGG44', name: 'Home REIT', ticker: 'HOME', sector: 'Real Estate', last_day: '2022-12-30' }, // suspended, then wound down
  { lei: '213800EKBJTGNMXEDF11', name: 'Homeserve', ticker: 'HSV', sector: 'Industrials', last_day: '2023-01-03' }, // taken over
  { lei: '213800XHATUM2LFMKG16', name: 'AVEVA Group', ticker: 'AVV', sector: 'Information Technology', last_day: '2023-01-17' }, // taken over
  { lei: '213800BHEVF3ZB6NG750', name: 'RPS Group', ticker: 'RPS', sector: 'Industrials', last_day: '2023-01-20' }, // taken over
  { lei: '2138008RB4WDK7HYYS91', name: 'Biffa', ticker: 'BIFF', sector: 'Industrials', last_day: '2023-01-26' }, // taken over
  { lei: '213800F8E4X648142844', name: 'Micro Focus International', ticker: 'MCRO', sector: 'Information Technology', last_day: '2023-01-30' }, // taken over
  { lei: '213800N7LHKFNTDKAT98', name: 'Shaftesbury', ticker: 'SHB', sector: 'Real Estate', last_day: '2023-03-03' }, // merged
  { lei: '254900CQ8TMKUDD0L296', name: 'Seraphine Group', ticker: 'BUMP', sector: 'Consumer Discretionary', last_day: '2023-04-05' }, // taken over
  { lei: '549300Z9YLY7LEMLJ904', name: 'Devro', ticker: 'DVO', sector: 'Consumer Staples', last_day: '2023-04-13' }, // taken over
  { lei: '549300ZOQOW485BCD047', name: 'Hyve Group', ticker: 'HYVE', sector: 'Communication Services', last_day: '2023-05-19' }, // taken over
  { lei: '21380049687CNAYKV483', name: 'Dignity', ticker: 'DTY', sector: 'Consumer Discretionary', last_day: '2023-05-24' }, // taken over
  { lei: '2138002S5BSBIZTD5I60', name: 'Mediclinic International', ticker: 'MDC', sector: 'Health Care', last_day: '2023-05-25' }, // taken over
  { lei: '5493004JYL71EMLTB211', name: 'Industrials REIT', ticker: 'MLI', sector: 'Real Estate', last_day: '2023-06-20' }, // taken over
  { lei: '213800B8XE5FUSZF5Z16', name: 'Medica Group', ticker: 'MGP', sector: 'Health Care', last_day: '2023-07-05' }, // taken over
  { lei: '213800DVBNIJ1J2OF119', name: 'Non-Standard Finance', ticker: 'NSF', sector: 'Financials', last_day: '2023-07-06' }, // restructured
  { lei: '213800J2J3TOOI176M73', name: 'Cineworld Group', ticker: 'CINE', sector: 'Communication Services', last_day: '2023-07-27' }, // administration
  { lei: '213800JKJ5HJWYS4GR61', name: 'Polymetal International', ticker: 'POLY', sector: 'Materials', last_day: '2023-07-31' }, // moved to Kazakhstan
  { lei: '213800PGBG84J8GM6F95', name: 'Civitas Social Housing', ticker: 'CSH', sector: 'Real Estate', last_day: '2023-07-31' }, // taken over; date approximate
  { lei: '2138001XRCB89W6XTR23', name: 'CT Property Trust', ticker: 'CTPT', sector: 'Real Estate', last_day: '2023-08-04' }, // taken over
  { lei: '213800O9QREOHTOGQ266', name: 'DWF Group', ticker: 'DWF', sector: 'Industrials', last_day: '2023-10-02' }, // taken over
  { lei: '213800TSB8PJEACDAV33', name: 'Lookers', ticker: 'LOOK', sector: 'Consumer Discretionary', last_day: '2023-10-05' }, // taken over
  { lei: '213800V4LJ2FXMQKKA46', name: 'The Restaurant Group', ticker: 'RTN', sector: 'Consumer Discretionary', last_day: '2023-12-20' }, // taken over
  { lei: '213800JRL87EGX9TUI28', name: 'Ediston Property Investment Company', ticker: 'EPIC', sector: 'Real Estate', last_day: '2024-01-10' }, // wound up
  { lei: '213800J4UVB5OWG8VX82', name: 'Dechra Pharmaceuticals', ticker: 'DPH', sector: 'Health Care', last_day: '2024-01-15' }, // taken over
  { lei: '213800SL9HJUQ5BGPX17', name: 'Ten Entertainment Group', ticker: 'TEG', sector: 'Consumer Discretionary', last_day: '2024-01-22' }, // taken over
  { lei: '213800LOXNVJIB4C7B98', name: 'ScS Group', ticker: 'SCS', sector: 'Consumer Discretionary', last_day: '2024-01-29' }, // taken over
  { lei: '213800BHW8PKOQW21X96', name: 'DP Eurasia', ticker: 'DPEU', sector: 'Consumer Discretionary', last_day: '2024-02-27' }, // taken over
  { lei: '2138008YZGXOKAXQVI45', name: 'LXI REIT', ticker: 'LXI', sector: 'Real Estate', last_day: '2024-03-04' }, // taken over
  { lei: '213800BINQVRZFKA3E89', name: 'Esken', ticker: 'ESKN', sector: 'Industrials', last_day: '2024-03-20' }, // administration
  { lei: '213800B32KQM8CENCR16', name: 'Kin and Carta', ticker: 'KCT', sector: 'Information Technology', last_day: '2024-04-25' }, // taken over
  { lei: '213800Z5WTW8QKOHWQ82', name: 'Wincanton', ticker: 'WIN', sector: 'Industrials', last_day: '2024-04-26' }, // taken over
  { lei: '213800JN4FQ1A9G8EU25', name: 'UK Commercial Property REIT', ticker: 'UKCM', sector: 'Real Estate', last_day: '2024-05-15' }, // taken over
  { lei: '529900SL2WSPV293B552', name: 'TUI', ticker: 'TUI', sector: 'Consumer Discretionary', last_day: '2024-06-21' }, // moved to Frankfurt
  { lei: '213800OIP8MU5I7BK123', name: 'TClarke', ticker: 'CTO', sector: 'Industrials', last_day: '2024-06-24' }, // taken over
  { lei: '635400CPLP8H5ITDVT56', name: 'Smurfit Kappa Group', ticker: 'SKG', sector: 'Materials', last_day: '2024-07-02' }, // taken over
  { lei: '213800F71LW7L4Y7QL29', name: 'Gresham Technologies', ticker: 'GHT', sector: 'Information Technology', last_day: '2024-07-08' }, // taken over
  { lei: '213800GAQMT2WL7BW361', name: 'Superdry', ticker: 'SDRY', sector: 'Consumer Discretionary', last_day: '2024-07-12' }, // left the market
  { lei: '213800AAFUV5PKGQU848', name: 'Tyman', ticker: 'TYMN', sector: 'Industrials', last_day: '2024-07-31' }, // taken over
  { lei: '213800BMNG6351VR5X06', name: 'Global Ports Holding', ticker: 'GPH', sector: 'Industrials', last_day: '2024-08-08' }, // left the market
  { lei: '2138008WJZBBA7EYEL28', name: 'Redrow', ticker: 'RDW', sector: 'Consumer Discretionary', last_day: '2024-08-22' }, // taken over
  { lei: '213800XVRNKWENNLKK60', name: 'Network International Holdings', ticker: 'NETW', sector: 'Financials', last_day: '2024-09-16' }, // taken over
  { lei: '2138008IAVFFCVTG1L66', name: 'Hostmore', ticker: 'MORE', sector: 'Consumer Discretionary', last_day: '2024-09-18' }, // administration; date approximate
  { lei: '213800ZK9VGCYYR6O495', name: 'Virgin Money UK', ticker: 'VMUK', sector: 'Financials', last_day: '2024-09-27' }, // taken over
  { lei: '213800PC5S5P9CSNFC89', name: 'Darktrace', ticker: 'DARK', sector: 'Information Technology', last_day: '2024-09-30' }, // taken over
  { lei: '213800VDXQDA7KD2IQ21', name: 'Ascential', ticker: 'ASCL', sector: 'Communication Services', last_day: '2024-10-08' }, // taken over
  { lei: '213800A2B1H4ULF3K397', name: 'Balanced Commercial Property Trust', ticker: 'BCPT', sector: 'Real Estate', last_day: '2024-11-14' }, // taken over
  { lei: '213800PDI9G7OUKLPV84', name: 'Centamin', ticker: 'CEY', sector: 'Materials', last_day: '2024-11-21' }, // taken over
  { lei: '21380097W74N9OYF5Z25', name: 'Capital & Regional', ticker: 'CAL', sector: 'Real Estate', last_day: '2024-12-09' }, // taken over
  { lei: '213800HK59N7H979QU33', name: 'Tritax EuroBox', ticker: 'EBOX', sector: 'Real Estate', last_day: '2024-12-09' }, // taken over
  { lei: '724500FVZIBSSQ7SHI95', name: 'Just Eat Takeaway.com', ticker: 'JET', sector: 'Consumer Discretionary', last_day: '2024-12-24' }, // left London
  { lei: '635400L3NVMYD4BVCI53', name: 'Britvic', ticker: 'BVIC', sector: 'Consumer Staples', last_day: '2025-01-15' }, // taken over
  { lei: '39RSBE4RCI4M15BLWH36', name: 'DS Smith', ticker: 'SMDS', sector: 'Materials', last_day: '2025-01-31' }, // taken over
  { lei: '2138008ZCE93ZDSESG90', name: 'Hargreaves Lansdown', ticker: 'HL.', sector: 'Financials', last_day: '2025-03-21' }, // taken over
  { lei: '5493001T9RXVD6OAWY46', name: 'TI Fluid Systems', ticker: 'TIFS', sector: 'Consumer Discretionary', last_day: '2025-04-14' }, // taken over
  { lei: '2138004624W8CKCSJ177', name: 'Petrofac', ticker: 'PFC', sector: 'Energy', last_day: '2025-04-30' }, // suspended, then administration
  { lei: '213800AX3FHPMJL4IJ53', name: 'Care REIT', ticker: 'CRT', sector: 'Real Estate', last_day: '2025-05-08' }, // taken over
  { lei: '213800NL4ICLKYSYU749', name: 'National World', ticker: 'NWOR', sector: 'Communication Services', last_day: '2025-05-26' }, // taken over
  { lei: '213800TCZZU84G8Z2M70', name: 'International Distribution Services', ticker: 'IDS', sector: 'Industrials', last_day: '2025-05-30' }, // taken over; date approximate
  { lei: '213800CNEIDZBL17KU22', name: 'Renewi', ticker: 'RWI', sector: 'Industrials', last_day: '2025-06-05' }, // taken over
  { lei: '213800P6ODJW2UFNDC37', name: 'Urban Logistics REIT', ticker: 'SHED', sector: 'Real Estate', last_day: '2025-06-20' }, // taken over
  { lei: '213800DH741LZWIJXP78', name: 'De La Rue', ticker: 'DLAR', sector: 'Industrials', last_day: '2025-07-01' }, // taken over
  { lei: '213800FF2R23ALJQOP04', name: 'Direct Line Insurance Group', ticker: 'DLG', sector: 'Financials', last_day: '2025-07-02' }, // taken over
  { lei: '213800V3NCQTY7IED471', name: 'Indivior', ticker: 'INDV', sector: 'Health Care', last_day: '2025-07-24' }, // moved to Nasdaq
  { lei: '213800MY9U5MEDG21D89', name: 'Pod Point Group Holdings', ticker: 'PODP', sector: 'Industrials', last_day: '2025-07-31' }, // taken over
  { lei: '549300OHAH2GL1DP0L61', name: 'Adriatic Metals', ticker: 'ADT1', sector: 'Materials', last_day: '2025-09-02' }, // taken over
  { lei: '984500F6537F74DDEE77', name: 'Deliveroo', ticker: 'ROO', sector: 'Consumer Discretionary', last_day: '2025-10-01' }, // taken over
  { lei: '21380026T19N2Y52XF72', name: 'Assura', ticker: 'AGR', sector: 'Real Estate', last_day: '2025-10-03' }, // taken over
  { lei: '213800ZNYAY35F4XB814', name: 'Ricardo', ticker: 'RCDO', sector: 'Industrials', last_day: '2025-10-08' }, // taken over
  { lei: '213800BQUD83TYQCWN28', name: 'Warehouse REIT', ticker: 'WHR', sector: 'Real Estate', last_day: '2025-10-08' }, // taken over
  { lei: '213800HKCUNWP1916L38', name: 'Spirent Communications', ticker: 'SPT', sector: 'Information Technology', last_day: '2025-10-16' }, // taken over
  { lei: '213800RESM1FPUXY6K31', name: 'Alpha Group International', ticker: 'ALPH', sector: 'Financials', last_day: '2025-10-30' }, // taken over
  { lei: '635400L2CWET7ONOBJ04', name: 'Dalata Hotel Group', ticker: 'DAL', sector: 'Consumer Discretionary', last_day: '2025-11-06' }, // taken over
  { lei: '213800HTCF8A7XM22A32', name: 'Petershill Partners', ticker: 'PHLL', sector: 'Financials', last_day: '2025-12-03' }, // taken over
  { lei: '213800Z4CO2CZO3M3T10', name: 'Spectris', ticker: 'SXS', sector: 'Information Technology', last_day: '2025-12-03' }, // taken over
  { lei: '213800U1K395G8PK4I21', name: 'Ocean Wilsons Holdings', ticker: 'OCN', sector: 'Industrials', last_day: '2025-12-09' }, // taken over
  { lei: '213800ZXTO21EU4VMH37', name: 'Alphawave IP Group', ticker: 'AWE', sector: 'Information Technology', last_day: '2025-12-17' }, // taken over
  { lei: '213800COL7AD54YU9949', name: 'Bakkavor Group', ticker: 'BAKK', sector: 'Consumer Staples', last_day: '2026-01-15' }, // taken over
  { lei: '213800FPF38IBPRFPU87', name: 'Empiric Student Property', ticker: 'ESP', sector: 'Real Estate', last_day: '2026-01-27' }, // taken over
  { lei: '213800XM8WOFLY6VPC92', name: 'Dowlais Group', ticker: 'DWL', sector: 'Consumer Discretionary', last_day: '2026-02-02' }, // taken over
  { lei: '213800HGFADQBMIEVI76', name: 'SolGold', ticker: 'SOLG', sector: 'Materials', last_day: '2026-03-03' }, // taken over
  { lei: '549300PLYY6I10B6S323', name: 'John Wood Group', ticker: 'WG.', sector: 'Energy', last_day: '2026-03-09' }, // taken over
  { lei: '5493006456YEZEELRR90', name: 'Just Group', ticker: 'JUST', sector: 'Financials', last_day: '2026-03-31' }, // taken over
  { lei: '549300MIDJNNTH068E74', name: 'CRH', ticker: 'CRH', sector: 'Materials', last_day: '2026-04-17' }, // moved to New York
  { lei: '213800RG7JNX7K8F7525', name: 'Life Science REIT', ticker: 'LABS', sector: 'Real Estate', last_day: '2026-04-17' }, // taken over; date approximate
  { lei: '213800G4OJM9F7G9LG39', name: 'Treatt', ticker: 'TET', sector: 'Materials', last_day: '2026-07-01' }, // taken over
  { lei: '635400EG4YIJLJMZJ782', name: 'Flutter Entertainment', ticker: 'FLTR', sector: 'Consumer Discretionary', last_day: '2026-07-31' }, // moved to New York
  { lei: '213800II1O44IRKUZB59', name: 'International Personal Finance', ticker: 'IPF', sector: 'Financials', last_day: '2026-08-03' }, // taken over
  { lei: '213800DVUG4KLF2ASK33', name: 'JTC', ticker: 'JTC', sector: 'Financials', last_day: '2026-08-19' }, // taken over
  { lei: '213800RYE59K9CKR4497', name: 'Picton Property Income', ticker: 'PCTN', sector: 'Real Estate', last_day: '2026-09-09' }, // taken over
  { lei: '213800VTOMUWD41GIT12', name: 'Beazley', ticker: 'BEZ', sector: 'Financials', last_day: '2026-09-30' }, // taken over
  { lei: '2138001YYBULX5SZ2H24', name: 'Schroders', ticker: 'SDR', sector: 'Financials', last_day: '2026-09-30' }, // taken over
  { lei: '5493002HQHWN5JQHKQ51', name: 'Senior', ticker: 'SNR', sector: 'Industrials', last_day: '2026-10-07' }, // taken over
  { lei: '213800VRSPZFOGMMIS18', name: 'Pinewood Technologies Group', ticker: 'PINE', sector: 'Information Technology', last_day: '2026-10-08' }, // taken over
  { lei: '213800R8JSSGK2KPFG21', name: 'Harworth Group', ticker: 'HWG', sector: 'Real Estate', last_day: '2026-11-11' }, // taken over
  { lei: '635400FQKB6QXERQOC74', name: 'Irish Continental Group', ticker: 'ICGC', sector: 'Industrials', last_day: '2026-11-19' }, // taken over
  { lei: '2138007VWEP4MM3J8B29', name: 'Nostrum Oil & Gas', ticker: 'NOG', sector: 'Energy', last_day: '2026-11-27' }, // left the market
  { lei: '213800IBJPW3SE2RA350', name: 'Spire Healthcare Group', ticker: 'SPI', sector: 'Health Care', last_day: '2026-12-04' }, // taken over
  { lei: '213800ZJEUQ8ZOC9AL24', name: 'Capricorn Energy', ticker: 'CNE', sector: 'Energy', last_day: '2026-12-14' }, // taken over
  { lei: '213800LHEWVY66RPGR58', name: 'Ashtead Technology Holdings', ticker: 'AT.', sector: 'Energy', last_day: '2026-12-15' }, // taken over
  { lei: '213800H84UJQYSVF9750', name: 'Evoke', ticker: 'EVOK', sector: 'Consumer Discretionary', last_day: '2026-12-17' }, // taken over
];
