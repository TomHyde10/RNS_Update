# python3 -I asm.py: par/ID.json -> rows.json, the app's rows; tags learned (tag.py), then checked against the reports already tagged
import json,re,sys,datetime,collections as C,glob,os
sys.path.insert(0,'/tmp/claude-0/s/367161095277/scratchpad/r2')
import tag as T
from tag import K,tagall,D,Model,F
L=json.load(open('list.json'));CH=json.load(open('checks.json'));M=Model(D)
TI={'income':'Income statement','balance':'Balance sheet','cashflow':'Cash flow statement'}
TOT=re.compile(r':(ProfitLoss|ComprehensiveIncome|Assets|Liabilities|Equity|EquityAndLiabilities|NetAssetsLiabilities)$')
UNIT={'pence':.01,'cents':.01,'eurocents':.01,'pounds':1,'dollars':1,'euros':1,'units':1}
PS=re.compile(r'^ifrs-full:(Basic|Diluted|BasicAndDiluted)EarningsLossPerShare')
day=datetime.date.fromisoformat
def months(a,b): return round(((day(b)-day(a)).days+1)/30.44)
def plain(c): return ' · ' not in c['label']
def per(c): return (c['period_end'],months(c['period_start'],c['period_end']) if c['period_start'] else 0)
def columns(k,cols,end,kind):
  out=[]; full=6 if kind=='half-year' else 12
  for a,b,h in cols:
    lab=f'At {b}' if k=='balance' else f'{months(a,b)} months to {b}' if a else b
    out.append({'label':lab+(f' · {h}'[:150] if h else ''),'period_start':a if k!='balance' else None,'period_end':b})
  # beside the half or the year, a quarter to the same date is a part
  for c in out:
    if k!='balance' and plain(c) and c['period_start'] and any(plain(d) and d['period_end']==c['period_end'] and d['period_start'] and d['period_start']<c['period_start'] and months(d['period_start'],d['period_end'])-months(c['period_start'],c['period_end'])>=2 for d in out): c['label']+=' · Quarter'
  return out
def key(row,k,s,n,l):
  """(statement, period, tag) -> amount for the key lines, first one of each"""
  o={}
  for j,c in enumerate(s['columns']):
    if not plain(c): continue
    for x in s['lines']:
      t=x.get('concept')
      if t and K.search(t) and x['kind']!='heading' and x['values'][j] is not None:
        v=x['per_share']['values'][j] if x.get('per_share') else x['values'][j]*row['scale']
        o.setdefault((k,)+per(c)+(t,),v)
  return o
def figures(r):
  o={}
  for k,s in r['statements'].items(): o.update(key(r,k,s,0,0))
  return o
def build(i):
  x=L[i];p=json.load(open(f'par/{i}.json'));why=[];q=CH.get(i,{})
  row={'lei':x['lei'],'filing_url':x['url'],'period_end':p['period_end'],'period_type':x['kind'],'currency':p['currency'],'scale':int(float(p['scale'])),'statements':{},'warnings':[]}
  bad=C.defaultdict(list)
  for k,lab,v in q.get('digits',[]): bad[k].append((lab,v))
  for k,s in p['st'].items():
    if not s['cols'] or not any(any(v is not None for v in l[2]) for l in s['lines']): continue
    cols=columns(k,s['cols'],p['period_end'],x['kind']); lines=[]
    for n,l in enumerate(s['lines']):
      lab,tot,v=l[0],l[1],l[2]; hd=all(a is None for a in v); sm=s.get('sum',{}).get(str(n))
      o={'label':lab[:200],'kind':'heading' if hd else 'subtotal' if tot else 'line','values':v}
      if sm and tot and not hd:
        o['sum_of']=sorted(sm[0]); 
        if sm[1]: o['minus']=sorted(sm[1])
      lines.append(o)
    st={'title':TI[k],'columns':cols,'lines':lines}
    TT=tagall(M,x['lei'],k,st)
    for l,t in zip(lines,TT):
      if not t or l['kind']=='heading': continue
      if PS.search(t):
        if p.get('eps') not in UNIT: why.append('eps unit'); continue
        l['per_share']={'currency':p.get('eps_cur') or p['currency'],'values':[None if a is None else float(f"{a*UNIT[p['eps']]:.12g}") for a in l['values']]}
      elif re.search(r'per\w*(share|unit)\b|PerShare|WeightedAverage|NumberOfShares',t+' '+l['label'],re.I) and not K.search(t): continue # in pence, thousands or millions: nobody reads them by tag
      l['concept']=t
      if l['kind']=='subtotal' and TOT.search(t): l['kind']='total'
    row['statements'][k]=st
    for lab,v in bad[k]: row['warnings'].append(f'{TI[k]}: "{lab}" reads {v}, which was not found in the report\'s text; check it against the report.')
  if 'problem' in q:
    w=q['problem']; hit=[k for k,r in (('income',r'income|EPS|earnings'),('balance',r'balance|financial position|net assets'),('cashflow',r'cash ?flow')) if re.search(r,w,re.I) and k in row['statements']]
    for k in hit or list(row['statements']): row['warnings'].append(f'{TI[k]}: looks incomplete ({w[:160]}); check it against the report.')
  return row,why
def retag(row,known,S):
  """where a report already tagged prints the same period, its figure says which line the tag belongs to"""
  for k,s in row['statements'].items():
    here=figures({**row,'statements':{k:s}})
    tags={t for (kk,e,m,t) in known if kk==k}
    for t in sorted(tags):
      cs=[(j,known[(k,)+per(c)+(t,)]) for j,c in enumerate(s['columns']) if plain(c) and (k,)+per(c)+(t,) in known]
      cs=[(j,v) for j,v in cs if v]
      if not cs: continue
      ps=bool(PS.search(t)); short=t[10:]
      f=lambda l,j:(l['per_share']['values'][j] if l.get('per_share') else None) if ps else (None if l['values'][j] is None else l['values'][j]*row['scale'])
      big=row.get('big',0)
      tol=lambda v:abs(v)*1e-6+(max(row['scale'],big if abs(v)>200*big else 0)*.51 if not ps else .0006)
      near=lambda l:l['kind']!='heading' and all(f(l,j) is not None and abs(f(l,j)-v)<=tol(v) for j,v in cs)
      cur=next((l for l in s['lines'] if l.get('concept')==t),None)
      if cur is not None and near(cur): S[short]['right']+=1; continue
      hits=[l for l in s['lines'] if near(l)]
      if not hits: S[short]['restated or absent' if cur is None else 'restated']+=1; continue
      if ps: S[short]['left']+=1; continue
      free=[l for l in hits if not K.search(l.get('concept') or '')]
      if cur is None and not free: S[short]['same line has another tag']+=1; continue
      ok=[l for l in (free or hits) if not l['label'] or re.search(LAB.get(short,'.'),l['label'],re.I)]
      if not ok: S[short]['left']+=1; continue
      pick=ok[0]
      S[short]['FIXED wrong' if cur is not None else 'FIXED missing']+=1; EX[short].append((row['filing_url'][-30:],cur and cur['label'],pick['label'],pick.get('concept')))
      if cur is not None: 
        for l in s['lines']:
          if l.get('concept')==t: del l['concept']
      pick['concept']=t
EX=C.defaultdict(list)
LAB={'ProfitLoss':r'^(?!.*(before|add back|net (loss|gain) on|operating|property|attribut)).*(profit|loss|income|result|earnings)','ProfitLossAttributableToOwnersOfParent':r'owners|holders|shareholders|parent|company|attributable','ProfitLossAttributableToNoncontrollingInterests':r'non-? ?controlling|minorit',
'ProfitLossBeforeTax':r'before.*tax','ProfitLossFromOperatingActivities':r'operating|operations|trading profit|ebit','Revenue':r'revenue|turnover|sales|income','NoncontrollingInterests':r'non-? ?controlling|minorit','Assets':r'^total (group )?assets','Liabilities':r'^total (group )?liabilities$',
'CurrentAssets':r'^total current assets|current assets$','NoncurrentAssets':r'^total non-? ?current|^non-? ?current assets','CurrentLiabilities':r'current liabilities$|within one year','Equity':r'^(?!.*liabilities).*(equity|funds|reserves)|^net assets','EquityAttributableToOwnersOfParent':r'^(?!.*liabilities).*(equity|funds|owners|holders|parent)|^net assets',
'CashFlowsFromUsedInOperatingActivities':r'operating activ|operations','CashFlowsFromUsedInInvestingActivities':r'investing activ|investment','CashFlowsFromUsedInFinancingActivities':r'financing'}
def dist(a,b): return abs((day(a)-day(b)).days)
if __name__=='__main__':
  old=C.defaultdict(dict)
  for r in sorted(D,key=lambda r:r['period_end']): # the later report's figure for a period is kept beside the earlier: first wins below
    for a,v in figures(r).items(): old[(r['lei'],r['currency'])].setdefault(a,v)
  S=C.defaultdict(C.Counter);rows=[];W=C.Counter();drop=[]
  scale={(r['lei'],r['currency']):r['scale'] for r in D}
  have=C.defaultdict(list)
  for r in D: have[r['lei']].append(r['period_end'])
  SK={'BRBY_A_2020-10-16_NI-00001':'accounts of a subsidiary, not the group','NG_A_2020-08-19_NI-00000':'accounts of a finance subsidiary, not the group'}
  for i in sorted(CH):
    if 'none' in CH[i] or 'error' in CH[i]: continue
    if i in SK: drop.append((i,SK[i])); continue
    r,why=build(i); f=L[i]['filed']
    if not r['statements']: drop.append((i,'empty')); continue
    e=r['period_end']; gap=(day(f)-day(e)).days
    if not 0<=gap<=(330 if r['period_type']=='half-year' else 600): drop.append((i,f'period end {e}, filed {f}')); continue
    # how long is the period to the period end?
    n=[months(c['period_start'],e) for k in('income','cashflow') if k in r['statements'] for c in r['statements'][k]['columns'] if plain(c) and c['period_end']==e and c['period_start']]
    if any(sum(plain(c) and c['period_end']==e for c in s['columns'])!=1 for s in r['statements'].values()): drop.append((i,'no single column to the period end')); continue
    if n and r['period_type']=='half-year' and max(n)>=11: r['period_type']='annual'; W['half-year that is a full year']+=1
    elif n and r['period_type']=='half-year' and not 5<=max(n)<=7: W['odd half']+=1; drop.append((i,f'{max(n)} months')); continue
    elif n and r['period_type']=='annual' and max(n)<9: drop.append((i,f'annual of {max(n)} months')); continue
    if r['period_type']=='annual' and any(dist(e,x)<=10 for x in have[r['lei']]): drop.append((i,'year already read')); continue
    for w in why[:1]: W[w]+=1
    known=old.get((r['lei'],r['currency']),{}); r['big']=scale.get((r['lei'],r['currency']),0)
    retag(r,known,S); r.pop('big')
    far=[(a[0],a[3][10:],v,known[a]) for a,v in figures(r).items() if a in known and a[3] in(F+'Assets',F+'Equity',F+'Revenue') and v and known[a] and not .3<v/known[a]<3.3]
    if len(far)>=2 or any(x[1]=='Assets' for x in far): drop.append((i,'far from the tagged figure: '+str(far[0]))); continue
    r['id']=i; rows.append(r)
  # one row per company, period and kind: most statements, fewest warnings, latest
  G=C.defaultdict(list)
  for r in rows: G[(r['lei'],r['period_type'])].append(r)
  out=[]
  for g in G.values():
    g.sort(key=lambda r:(-len(r['statements']),len(r['warnings']),-day(L[r['id']]['filed']).toordinal())); kept=[]
    for r in g:
      if any(dist(r['period_end'],x['period_end'])<=10 for x in kept): drop.append((r['id'],'same period twice'))
      else: kept.append(r)
    out+=kept
  out.sort(key=lambda r:r['id']); json.dump(out,open('rows.json','w')); json.dump(drop,open('drop.json','w'))
  print(len(out),C.Counter(r['period_type'] for r in out),'three statements',sum(len(r['statements'])==3 for r in out),'with warnings',sum(bool(r['warnings']) for r in out),dict(W))
  print('dropped',C.Counter(re.sub(r'[\d-]{4,}.*|:.*','',w) for _,w in drop)); print([d for d in drop if 'twice' not in d[1] and 'already' not in d[1]][:25])
  tot=C.Counter()
  for t in S: tot.update(S[t]); print(t,dict(S[t]))
  print(dict(tot))
