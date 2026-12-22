# python3 -I check.py [idprefix]: parses ans/*.out, checks every figure is in the report's text and that totals add up -> par/ID.json, checks.json
import json,re,sys,os,glob,datetime
R=os.path.dirname(os.path.abspath(__file__))+'/'; L=json.load(open(R+'list.json')); os.makedirs(R+'par',exist_ok=True)
def date(d): datetime.date.fromisoformat(d); return d
def num(x):
  x=re.sub(r'[,\s%£$€*]','',x).replace('−','-').replace('–','-')
  if x in('-','(-)','—'): return 0.0
  if re.fullmatch(r'\d\.\d{3}\.\d+',x): x=x.replace('.','',1) # a misprinted thousands comma
  if x=='' or re.fullmatch(r'(?i)n\/?[am]\.?',x): return None
  return -abs(float(x.strip('()'))) if x.startswith('(') else float(x)
def parse(t):
  o={'st':{}}; s=None
  for n,l in enumerate(t.split('\n')):
    l=l.strip()
    if not l or l.startswith('```'): continue
    m=re.match(r'(currency|scale|period_end|none|problem)\b:? *(.*)',l) if not s or l.startswith('problem') else None
    if m: o[m[1]]=m[2].strip(); continue
    m=re.match(r'eps +(\w+) *([A-Z]{3})?$',l) if not s else None
    if m: o['eps']=m[1]; o['eps_cur']=m[2]; continue
    m=re.match(r'== *(income|balance|cashflow)',l)
    if m: s=o['st'][m[1]]={'cols':None,'lines':[]}; continue
    if s is None: raise ValueError('stray: '+l[:60])
    m=re.match(r'eps +(pence|pounds|cents?|dollars|eurocents|euros|lari|)\b *([A-Z]{3})?$',l)
    if m and not s['cols']: o['eps']={'cent':'cents','lari':'units','':'units'}.get(m[1],m[1]) if m[2]!='GEL' else 'units'; o['eps_cur']=m[2]; continue
    if l.startswith('@'):
      if s['cols']: raise ValueError('second @')
      s['cols']=[]
      for c in l[1:].split('|'):
        c=c.strip(); m=re.match(r'(?:(\d{4}-\d\d-\d\d)\.\.)?(\d{4}-\d\d-\d\d)\s*(?:·\s*(.+))?$',c)
        if not m: raise ValueError('column '+c)
        s['cols'].append([m[1] and date(m[1]),date(m[2]),m[3]])
      continue
    if not s['cols']: raise ValueError('no @ before '+l[:50])
    p=[x.strip() for x in re.split(r'\s*\|',l)]; lab=p[0]; v=p[1:]
    k=lab.startswith('='); lab=lab.lstrip('= ').strip()
    if v and len(v)!=len(s['cols']):
      if len(v)<len(s['cols']) or any(v[len(s['cols']):]): raise ValueError(f"{len(v)} values for {len(s['cols'])} columns: {l[:80]}")
      v=v[:len(s['cols'])]
    vals=[None if x=='' else num(x) for x in v] or [None]*len(s['cols'])
    vals=[int(x) if x is not None and x==int(x) else x for x in vals]
    s['lines'].append([('' if lab=='(no label)' else lab),k,vals])
  return o
def digits(o,txt):
  T=set(re.findall(r'\d+(?:\.\d+)?',re.sub(r'(?<=\d)[, \xa0](?=\d{3}(?!\d))','',txt))); T|=set(re.findall(r'\d+(?:\.\d+)?',txt.replace(',',''))); N={float(x) for x in T}; bad=[]
  for k,s in o['st'].items():
    for l in s['lines']:
      for v in l[2]:
        if v and abs(v) not in N: bad.append((k,l[0][:40],v))
  return bad
def sums(s):
  """for each '=' line: (indexes added, indexes taken away) that make it in every column, or None"""
  Ls=s['lines']; out={}; n=len(s['cols'])
  dec=max([len(str(v).split('.')[1]) if isinstance(v,float) else 0 for l in Ls for v in l[2] if v is not None and abs(v)>0] or [0]); u=10**-min(dec,1)
  used=set()
  for i,(lab,k,v) in enumerate(Ls):
    if not k or not any(x is not None for x in v): continue
    tol=lambda c:u*(0.5+0.5*max(c,1))+1e-6
    def ok(A,M): return len(A)+len(M)>0 and all(x is None or abs(sum(Ls[a][2][j] or 0 for a in A)-sum(Ls[a][2][j] or 0 for a in M)-x)<=tol(len(A)+len(M)) for j,x in enumerate(v)) 
    # top-level items above: a total stands for what it adds
    top=[]; a=i-1
    while a>=0 and len(top)<45:
      if any(x is not None for x in Ls[a][2]):
        top.append(a)
        if a in out and out[a]: a=min(out[a][0]+out[a][1])-1; continue
      a-=1
    hit=None
    for m in range(1,len(top)+1):
      A=top[:m][::-1]
      if m>=2 or True:
        if ok(A,[]): hit=(A,[]); break
        if m>=2:
          for M in ([[A[-1]]] if m<=2 else [[A[-1]],[A[-2]],[A[-2],A[-1]],A[1:]]):
            if ok([a for a in A if a not in M],M): hit=([a for a in A if a not in M],M); break
          if hit: break
          neg=[a for a in A if re.search(r'cost|expense|tax|charge|liabilit|creditor|payable|less',Ls[a][0],re.I)]
          if neg and len(neg)<m and ok([a for a in A if a not in neg],neg): hit=([a for a in A if a not in neg],neg); break
    if not hit: # any two or three earlier totals or lines
      T=[a for a in range(i) if any(x is not None for x in Ls[a][2]) and (Ls[a][1] or a in top[:3])][-14:]
      for x in range(len(T)):
        for y in range(x+1,len(T)):
          if ok([T[x],T[y]],[]): hit=([T[x],T[y]],[])
          elif ok([T[x]],[T[y]]): hit=([T[x]],[T[y]])
          elif i-x<30:
            for z in range(y+1,len(T)):
              for sg in ((1,1,1),(1,-1,-1),(1,1,-1),(1,-1,1)):
                A=[t for t,g in zip((T[x],T[y],T[z]),sg) if g>0]; M=[t for t,g in zip((T[x],T[y],T[z]),sg) if g<0]
                if ok(A,M): hit=(A,M); break
              if hit: break
          if hit: break
        if hit: break
    out[i]=hit
  return out
if __name__=='__main__':
  C={}; pre=sys.argv[1] if len(sys.argv)>1 else ''; tot=dict(ok=0,none=0,bad=0,digit=0,sumok=0,sumno=0)
  for f in sorted(glob.glob(R+'ans/'+pre+'*.out')):
    i=os.path.basename(f)[:-4]; r={}
    try:
      o=parse(open(f).read())
      if 'none' in o: r['none']=o['none']; tot['none']+=1
      else:
        miss=[k for k in('income','balance','cashflow') if k not in o['st'] or len(o['st'][k]['lines'])<4]
        if miss: r['missing']=miss
        if o.get('problem'): r['problem']=o['problem']
        b=digits(o,open(R+'txt/'+i+'.txt').read()); 
        if b: r['digits']=b; tot['digit']+=len(b)
        for k,s in o['st'].items():
          h=sums(s); s['sum']={a:x for a,x in h.items() if x}; n=[s['lines'][a][0] or a for a,x in h.items() if not x]; tot['sumok']+=len(s['sum']); tot['sumno']+=len(n)
          if n: r.setdefault('sums',{})[k]=n
          pl=[c for c in s['cols'] if not c[2] and c[1]==o['period_end']]
          if len(pl)!=1: r.setdefault('cols',[]).append((k,len(pl)))
        json.dump(o,open(R+'par/'+i+'.json','w')); tot['ok']+=1
    except Exception as e: r['error']=repr(e)[:200]; tot['bad']+=1
    C[i]=r
  json.dump(C,open(R+'checks.json','w'),indent=0); print(tot)
