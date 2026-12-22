"""Real disputes only: Sonnet cells whose value the app does not hold anywhere under a matching label, or holds in another column. Layout splits dropped."""
import json,re,collections as C
R='/tmp/claude-0/s/367161095277/scratchpad/run/'
P=json.load(open(R+'progress.json')); res=json.load(open(R+'res.json'))
norm=lambda s:set(w[:5] for w in re.findall(r'[a-z]{3,}',(s or '').lower().replace('ﬁ','fi').replace('ﬂ','fl')))
near=lambda a,b:(not norm(a) and not norm(b)) or len(norm(a)&norm(b))>=.4*max(1,len(norm(a)|norm(b)))
out=[]
for i,x in res.items():
  for st in('income','balance','cashflow'):
    rr=[r for r in x['rows'] if r[0]==st]; colS=[r[2] for r in rr if r[1]=='COLUMN ONLY SONNET']
    ro=[r for r in rr if r[1]=='ONLY READER']
    for r in rr:
      if r[1] not in('VALUE','SIGN'): continue
      a,b=r[4],r[7]; bad=[(p,q) for p,q in zip(a,b) if abs(p-q)>1e-6]
      kind='sign' if r[1]=='SIGN' else None
      if not kind:
        if all(q==0 for p,q in bad) and colS: kind='layout'        # Sonnet kept it in a separate table's columns
        elif all(p==0 and any(near(o[2],r[2]) and any(v is not None and abs(abs(v)-abs(q))<1e-6 for v in o[3]) for o in ro) for p,q in bad): kind='split'
        elif all(p==0 for p,q in bad): kind='missing_cell'
        else: kind='wrong_cell'
        if kind=='missing_cell' and all(any(abs(q-z)<1e-6 for z in a) for p,q in bad): kind='shifted'
        if kind=='wrong_cell' and all(any(abs(q-z)<1e-6 for z in a) or p==0 for p,q in bad): kind='shifted'
      out.append(dict(id=i,st=st,g=P[i]['grades'].get(st),kind=kind,label=r[2],app=a,son=b,slabel=r[6]))
json.dump(out,open(R+'cand.json','w'))
n=C.Counter((o['g'],o['kind']) for o in out); f=C.defaultdict(set)
for o in out: f[o['g'],o['kind']].add((o['id'],o['st']))
for k in sorted(n,key=str): print(k,n[k],'rows',len(f[k]),'statements')
