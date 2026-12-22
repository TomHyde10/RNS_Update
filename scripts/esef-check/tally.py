import json,re,collections as C,contextlib,io
R='/tmp/claude-0/s/367161095277/scratchpad/run/'
import sys; sys.path.insert(0,R)
from final import bad,split,eps,P,res,V,K
live={i:json.load(open(R+f'live/{i}.json'))['statements'] for i in P}
con=lambda i,s:[str(l.get('concept') or '').split(':')[-1] for l in (live[i].get(s)or{}).get('lines',[]) if any(v is not None for v in l['values'])]
lab=lambda i,s:' | '.join(l['label'].lower() for l in (live[i].get(s)or{}).get('lines',[]) if any(v is not None for v in l['values']))
cut=[]
for i in P:
  b,c=con(i,'balance'),con(i,'cashflow'); bl,cl=lab(i,'balance'),lab(i,'cashflow')
  if not any(re.search(r'Liabilit',x) and x not in('EquityAndLiabilities','NetAssetsLiabilities') for x in b) and not re.search('liabilit|payable|creditor',bl): cut.append((i,'balance','no liabilities'))
  if not any(re.search(r'^Equity(Attrib\w*)?$|IssuedCapital|RetainedEarn',x) for x in b) and not re.search('share capital|retained|total equity|reserves',bl): cut.append((i,'balance','no equity section'))
  if 'EquityAndLiabilities' in b and not any(x in('CurrentLiabilities','Liabilities','NoncurrentLiabilities') for x in b) and not re.search('total liabilit|current liabilit',bl): cut.append((i,'balance','no liabilities total'))
  if not any(x=='CurrentLiabilities' or x=='Liabilities' for x in b) and any(x=='NoncurrentLiabilities' for x in b) and not re.search(r'total current liab|total liab|current liab',bl.replace('non-current','').replace('non current','')): cut.append((i,'balance','no current liabilities'))
  if not any('FinancingAct' in x for x in c) and 'financing' not in cl: cut.append((i,'cashflow','no financing'))
  if not any('InvestingAct' in x for x in c) and 'invest' not in cl: cut.append((i,'cashflow','no investing'))
print('CUT'); [print(i[:9],s,'G',P[i]['grades'].get(s),w) for i,s,w in cut]
op=[]
for i in P:
  for l in (live[i].get('cashflow')or{}).get('lines',[]):
    if re.search(r'open|begin|start|at 1 |brought',l['label'],re.I) and 'cash' in l['label'].lower() and len(l['values'])>1 and l['values'][0] is None and any(l['values']): op.append((i,'cashflow')); break
print('OPENING CASH BLANK',len(op),C.Counter(P[i]['grades'].get('cashflow') for i,_ in op),[i[:9] for i,_ in op])
par=[(i,'income') for i in P if any('ParValue' in x for x in con(i,'income'))]; print('PAR',[i[:9] for i,_ in par])
json.dump(dict(cut=cut,op=op,par=par),open(R+'tally.json','w'))
rows=C.Counter()
for i,x in res.items():
  for r in x['rows']: pass
print('G2 wrong'); print(sorted((i[:9],s,len(v),v[0][0]) for (i,s),v in bad.items() if P[i]['grades'].get(s)!=1))
print(C.Counter(P[i]['grades'].get(s) for (i,s),v in bad.items() if not(v[0][0]=='shifted' and len(v)>15)))
