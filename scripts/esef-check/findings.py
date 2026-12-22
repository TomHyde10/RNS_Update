import json,sys,collections as C,contextlib,io
R='/tmp/claude-0/s/367161095277/scratchpad/run/'; sys.path.insert(0,R)
from final import bad,split,eps,P,res,K,V
T=json.load(open(R+'tally.json')); full={i[:9]:i for i in P}; F=C.defaultdict(set)
for (i,s),v in bad.items():
  if v[0][0]=='shifted' and len(v)>15: continue
  for k,l,a,b in v: F[i,s].add('nominal value per share shown as EPS' if i.startswith('AZN') else 'signs wrong' if k=='sign' else 'figure missing or in wrong column: '+l.strip())
for i,s,w in T['cut']:
  if i[:8] not in('VOD_2024','VOD_2026','XAR_2021'): F[i,s].add('cut off: '+w)
for e in eps:
  if e[0][:4] not in('FORT','EXPN'): F[full[e[0]],'income'].add('earnings per share missing')
for i,s in T['op']: 
  if (i,s) in F: F[i,s].add('opening cash in wrong year')
  else: print('op only',i,P[i]['grades'][s])
for pre,s,w in (('SHAW_2025','income','comprehensive income statement saved instead of income statement'),('HTWS_2021','income','associate figures on the impairment row'),('CSN_2022','cashflow','exchange rate effect in stray column'),('LUCE_2024','cashflow','exchange rate effect -0.1 shown as 0')):
  F[[i for i in P if i.startswith(pre+'_')][0],s].add(w)
g=C.Counter((P[i]['grades'][s],s) for i,s in F); n=C.Counter((P[i]['grades'][s],s) for i in P for s in P[i]['grades'])
for k in sorted(n,key=str): print(k,g[k],'of',n[k])
print('G1',sum(v for k,v in g.items() if k[0]==1),'in',len({i for i,s in F if P[i]['grades'][s]==1}),'filings; other',sum(v for k,v in g.items() if k[0]!=1))
cat=C.Counter()
for (i,s),v in F.items(): cat[P[i]['grades'][s],'cut' if any('cut off' in x for x in v) else 'opening' if any('opening' in x.lower() or 'beginning' in x or 'begin' in x for x in v) else 'EPS' if any('earnings per share m' in x or 'nominal' in x for x in v) else 'sign' if 'signs wrong' in v else 'other']+=1
print(cat)
un=C.Counter(); r1=C.Counter()
for i,x in res.items():
  for s in('income','balance','cashflow'):
    have={round(abs(v),4) for l in json.load(open(R+f'live/{i}.json'))['statements'][s]['lines'] for v in l['values'] if v} if json.load(open(R+f'live/{i}.json'))['statements'].get(s) else set()
    if any(r[0]==s and r[1]=='ONLY SONNET' and not (r[2]or'').strip() and any(v and round(abs(v),4) not in have for v in r[3]) for r in x['rows']): un[P[i]['grades'][s],s]+=1
print('unlabelled subtotals missing',un)
print('first figures right rate', )
json.dump({f'{i} {s}':dict(grade=P[i]['grades'][s],problems=sorted(v)) for (i,s),v in sorted(F.items())},open('/home/user/RNS_Update/scripts/esef-check/findings.json','w'),indent=1,ensure_ascii=False)
json.dump({k:dict(id=x['id'],statement=x['st'],row=x['label'],app=x['app'],sonnet=x['son'],verdict=V[k]['right'] if V[k]['right'] in('both','neither') else 'app' if V[k]['right']==x['app_is'] else 'sonnet',printed=V[k].get('printed'),note=V[k].get('note','')) for k,x in K.items()},open('/home/user/RNS_Update/scripts/esef-check/disputes2.json','w'),indent=0,ensure_ascii=False)
for (i,s),v in sorted(F.items()):
  if P[i]['grades'][s]==1: print(i[:9],s[:3],'; '.join(sorted(v))[:90])
