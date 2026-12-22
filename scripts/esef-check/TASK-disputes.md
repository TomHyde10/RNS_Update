Two transcriptions, A and B, of the same rows of printed financial statements disagree. `disputes.json` lists them by report NAME; the printed
pages are `pages/NAME-1.png`, ... View the pages (Read tool), find each row, read it afresh and decide. Values are in column order (oldest last); 0 may
mean a dash or a blank; brackets are negative. A and B can both be wrong. Compare group figures, not parent company ones.
Write `verdicts.json`: {"NAME#n": {"printed": [values as printed, in the page's column order], "unit": "only for per-share rows", "right": "A"|"B"|"both"|"neither", "note": "a few words, optional"}} for every id.
"both" = they mean the same thing. Use nothing outside this folder and no web. Reply only: done, plus any id you could not settle.
