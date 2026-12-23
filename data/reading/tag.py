# label -> tag, learned from the 1,547 tagged reports. python3 -I tag.py measures it on them.
import json,gzip,re,collections as C,random,sys
D=json.load(gzip.open('/home/user/RNS_Update/data/statements.json.gz'))
K=re.compile(r'full:(Revenue|ProfitLoss|ProfitLossBeforeTax|ProfitLossAttributableToOwnersOfParent|ProfitLossAttributableToNoncontrollingInterests|ProfitLossFromOperatingActivities|BasicEarningsLossPerShare|DilutedEarningsLossPerShare|BasicEarningsLossPerShareFromContinuingOperations|Assets|Equity|EquityAttributableToOwnersOfParent|NoncontrollingInterests|CurrentAssets|NoncurrentAssets|CurrentLiabilities|Liabilities|CashFlowsFromUsedIn\w+Activities)$')
def norm(s):
  s=s.lower().replace('’',"'").replace('–','-').replace('—','-'); s=re.sub(r'\([^)]*\)|\*|\bnotes?\b.*$|\b(group|the|its|of|to|a|an|for|in|on|and|by|from|used|generated|with)\b|[^a-z ]',' ',s); s=re.sub(r'\b(year|period|months?|weeks?|half|six|ended|financial|january|february|march|april|may|june|july|august|september|october|november|december|continuing operations)\b',' ',s) if len(s)>25 else s
  s=re.sub(r'(?<=[a-z]{4})s\b','',s); return re.sub(r'\s+',' ',s).strip()
def ctx(k,lines):
  """a rough place for each line: which part of the statement it stands in"""
  out=[];st=0;h=''
  for lab,head,_ in lines:
    n=lab.lower()
    if head: h=norm(lab)
    if k=='income':
      if re.search(r'comprehensive|per (ordinary )?share|items that (may|will)',n): st=max(st,2 if re.search('per (ordinary )?share',n) else 1)
      if re.search(r'attributable',n) and head: h='attrib'
      p=(st,h=='attrib',bool(re.search('discontinued',h)),bool(re.search('dilut',h)))
    elif k=='balance':
      if re.search(r'^(total )?non-? ?current liabilities',n): st=5
      elif re.search(r'^(total )?current liabilities|within one year',n): st=4
      elif re.search(r'more than one year|after (more than )?one year',n): st=5
      elif re.search(r'^(total )?non-? ?current assets|^fixed assets',n): st=1
      elif re.search(r'^(total )?current assets',n): st=2
      elif re.search(r'^(total )?(shareholders.? )?equity|capital and reserves',n): st=6
      elif re.search(r'^(total )?liabilities$',n) and head: st=3
      p=(st,)
    else:
      if re.search('operating',n) and head: st=1
      if re.search('invest',n) and re.search('activit',n): st=2
      if re.search('financ',n) and re.search('activit',n): st=3
      if re.search(r'(in|de)crease\)?.{0,20} (in|of) (net )?cash',n): st=4
      p=(st,)
    out.append((p,h))
  return out
def lines_of(s): return [(l['label'],l['kind']=='heading',l) for l in s['lines']]
class Model:
  def __init__(m,rows):
    m.own=C.defaultdict(C.Counter); m.a=C.defaultdict(C.Counter)
    for r in rows:
      for k,s in r['statements'].items():
        L=lines_of(s)
        for (lab,hd,l),(p,h) in zip(L,ctx(k,L)):
          if hd: continue
          c=l.get('concept') or ''; n=norm(lab)
          for key in ((k,n,p,h),(k,n,p),(k,n)): m.own[(r['lei'],)+key][c]+=1
          if c.startswith('ifrs-full:') or not c: 
            for key in ((k,n,p,h),(k,n,p),(k,n)): m.a[key][c]+=1
  def tag(m,lei,k,lab,p,h):
    n=norm(lab)
    if not n: return None
    for key in ((k,n,p,h),(k,n,p),(k,n)):
      x=m.own.get((lei,)+key)
      if x:
        c,t=x.most_common(1)[0]
        if t/sum(x.values())>=.6: return c or None
    for key,mn in (((k,n,p,h),2),((k,n,p),2),((k,n),3)):
      x=m.a.get(key)
      if x and sum(x.values())>=mn:
        c,t=x.most_common(1)[0]
        if t/sum(x.values())>=(.6 if t>3 else .75): return c or None
    return None

F='ifrs-full:'
EPSB,EPSD=F+'BasicEarningsLossPerShare',F+'DilutedEarningsLossPerShare'
def tagall(M,lei,k,s):
  """tags for a statement's lines: the learned ones, then what the layout says about the lines the screener needs"""
  L=lines_of(s); X=ctx(k,L); V=[None if h else l['values'] for _,h,l in L]; n=len(L)
  T=[None if hd else M.tag(lei,k,lab,p,h) for (lab,hd,_),(p,h) in zip(L,X)]
  low=[re.sub(r'\s+',' ',lab.lower().replace('’',"'")) for lab,_,_ in L]
  num=[v is not None and any(x is not None for x in v) for v in V]
  first={}
  def one(tag,i):   # a total has one line
    for j in range(n):
      if T[j]==tag and j!=i: T[j]=None
    T[i]=tag
  has=lambda t:any(x==t for x in T)
  same=lambda a,b:all((x or 0)==(y or 0) or abs((x or 0)-(y or 0))<1e-9 for x,y in zip(V[a],V[b]))
  if k=='income':
    oci=False; disc=False; sec=''
    prof=None
    for i in range(n):
      if not num[i]:
        sec=low[i] if low[i] else sec
        continue
      t=T[i]; w=low[i]; 
      sh=re.search(r'per (ordinary |a )?share|\bbasic\b|\bdiluted\b|\beps\b',w)
      if sh and not re.search(r'adjusted|underlying|headline|epra|dividend|normali[sz]ed|before|weighted|number of|net asset|nav\b',w+' '+(sec if not re.search('per share|earnings|loss',w) else '')):
        z=w+' '+sec; d='diluted' in w or ('dilut' in sec and 'basic' not in w); b='basic' in w or not d
        e=(EPSD if d and not ('basic' in w) else EPSB)
        both='basic' in w and 'diluted' in w
        cont=re.search(r'continuing',z) and not re.search(r'discontinued',w) and not re.search(r'continuing (and|&) discontinued|total',z); dis=re.search('discontinued',w) and not re.search(r'continuing (and|&) discontinued',z) or (re.search('discontinued',sec) and not re.search('continuing (and|&)|total',z))
        T[i]=e+('FromDiscontinuedOperations' if dis else 'FromContinuingOperations' if cont else '')
        if both and not dis and not cont: T[i]=EPSB
        continue
      if t and re.search(r'EarningsLossPerShare$',t) : T[i]=None if re.search(r'adjusted|underlying|headline|epra|normali[sz]ed',w+' '+sec) else t
      if re.search(r'^(total )?(other )?comprehensive|total comprehensive|comprehensive (income|loss|expense)',w): oci=True
      att=re.search('attribut|equity holders|owners|shareholders|minority|non-controlling',w)
      if att and (re.search('comprehensive',sec) or re.search('comprehensive',w) or (oci and not re.search('profit|loss',sec))):
        if t in(F+'ProfitLossAttributableToOwnersOfParent',F+'ProfitLossAttributableToNoncontrollingInterests',F+'ProfitLoss'):
          T[i]=t.replace('ProfitLoss','ComprehensiveIncome')
      elif att and prof is not None and not T[i]:
        if re.search('non-? ?controlling|minority',w): T[i]=F+'ProfitLossAttributableToNoncontrollingInterests'
        elif re.search(r'owners|holders|shareholders|parent|company|group',w) and not re.search('preference|perpetual|other equity|dividend|earnings',w): T[i]=F+'ProfitLossAttributableToOwnersOfParent'
      if re.search(r'^(\(?loss\)?|\(?profit\)?|net (income|profit|loss|\()|income|result)',w) and re.search(r'for the|after (income )?tax|net (income|profit|loss)|for (year|period)',w) and not re.search(r'before|discontinued|attribut|comprehensive|adjusted|underlying',w):
        if 'continuing' in w and T[i]==F+'ProfitLoss': T[i]=F+'ProfitLossFromContinuingOperations'
        if not re.search('continuing',w) and not oci and T[i] in(None,F+'ProfitLossFromContinuingOperations'): T[i]=F+'ProfitLoss'
        if T[i] in(F+'ProfitLoss',F+'ProfitLossFromContinuingOperations'): prof=i
      if re.search(r'(profit|loss|income|result)\)?s?( for the (year|period|half year))? before (income |corporation )?tax',w) and not re.search(r'adjusted|underlying|headline|exceptional|amorti|before .* before|discontinued',w) and not has(F+'ProfitLossBeforeTax'): T[i]=F+'ProfitLossBeforeTax'
    if not has(F+'ProfitLoss'):
      c=[i for i in range(n) if T[i]==F+'ProfitLossFromContinuingOperations' and num[i]]
      own=[i for i in range(n) if T[i]==F+'ProfitLossAttributableToOwnersOfParent']
      un=[i for i in range(n) if num[i] and not low[i] and any(same(i,c_) for c_ in c)] 
      dis=any(num[i] and 'discontinued' in low[i] and 'per share' not in low[i] for i in range(n))
      if c and not dis: T[c[0]]=F+'ProfitLoss'
    # wording no other rule knows: the first total after profit before tax that is the period's result
    if not has(F+'ProfitLoss'):
      b=[i for i in range(n) if T[i]==F+'ProfitLossBeforeTax']; nci=any(num[i] and re.search('non-? ?controlling|minority',low[i]) for i in range(n))
      for i in range(b[-1]+1 if b else 0,n):
        w=low[i]
        if re.search('comprehensive|per (ordinary )?share',w) and not re.search(r'^net (comprehensive )?(income|earnings|loss|profit)',w): break
        if num[i] and L[i][2]['kind']!='line' and re.search('profit|loss|earnings|net income|result',w) and re.search(r'after (income |statutory )?tax|for the|^net |attribut|for (year|period)',w) and not re.search('before|adjusted|underlying|headline|discontinued|operating|continuing',w) and not (nci and re.search('attribut|owners|holders',w)):
          one(F+'ProfitLoss',i); break
    # an unlabelled line that repeats the profit is the attribution's total
    P=[i for i in range(n) if T[i]==F+'ProfitLoss']
    if P:
      for i in range(n):
        if num[i] and not low[i] and not T[i] and same(i,P[0]): T[i]=F+'ProfitLoss'
    # total EPS where only one kind is given and nothing was discontinued
    for e in(EPSB,EPSD):
      if not has(e) and has(e+'FromContinuingOperations') and not any(num[i] and 'discontinued' in low[i] for i in range(n)):
        i=T.index(e+'FromContinuingOperations'); T[i]=e
  if k=='balance':
    KEY=dict(nca='NoncurrentAssets',ca='CurrentAssets',cl='CurrentLiabilities',ncl='NoncurrentLiabilities',a='Assets',l='Liabilities',e='Equity')
    R=[(r'^total non-? ?current assets|^total fixed assets','nca'),(r'^total current assets','ca'),(r'^total current liabilities','cl'),(r'^total non-? ?current liabilities','ncl'),(r'^total assets$','a'),(r'^total liabilities$','l'),(r'^total (shareholders.? )?equity$|^total (shareholders|equity shareholders).? funds$|^total capital and reserves$','e'),(r'^total (equity,? (and )?(total )?(reserves and )?liabilities|liabilities,? (and|&) (shareholders.? )?(total )?(equity|funds))','el')]
    KEY['el']='EquityAndLiabilities'
    for i in range(n):
      if not num[i]: continue
      for r,q in R:
        if re.search(r,low[i]): one(F+KEY[q],i)
      if re.search(r'^net (assets|liabilities)|^net \(?(liabilities|assets)\)?/',low[i]) and not T[i] and not re.search('per share|current',low[i]): T[i]=F+'NetAssetsLiabilities' 
    # unlabelled subtotals: the section heading above names them
    sec=None
    for i in range(n):
      w=low[i]
      if not num[i]:
        if re.search(r'^non-? ?current assets|^fixed assets',w): sec='nca'
        elif re.search(r'^current assets',w): sec='ca'
        elif re.search(r'^current liabilities|creditors.*within one year',w): sec='cl'
        elif re.search(r'^non-? ?current liabilities|creditors.*after',w): sec='ncl'
        elif re.search(r'equity|capital and reserves',w): sec='eq'
        continue
      if not w and L[i][2]['kind']!='line' and sec in('nca','ca','cl','ncl') and not T[i] and not has(F+KEY[sec]): T[i]=F+KEY[sec]; sec=None
    # equity: with minority interests the owners' part and the whole are two lines
    eq=[i for i in range(n) if T[i]==F+'Equity']; ow=[i for i in range(n) if T[i]==F+'EquityAttributableToOwnersOfParent']
    nci=[i for i in range(n) if num[i] and re.search(r'^(equity )?(attributable to )?(non-? ?controlling|minority)',low[i])]
    if not eq:
      if ow and not nci: T[ow[-1]]=F+'Equity'
      else:
        c=[i for i in range(n) if num[i] and T[i]==F+'NetAssetsLiabilities'] 
        u=[i for i in range(n) if num[i] and not low[i] and nci and i>nci[-1]]
        if u: T[u[0]]=F+'Equity'
        elif c: T[c[-1]]=F+'Equity'
    if nci and not ow:
      c=[i for i in range(n) if num[i] and i<nci[0] and nci[0]-i<=2 and (L[i][2]['kind']!='line' or re.search('attribut|owners|holders|shareholders',low[i]))]
      if c and T[c[-1]] in(None,F+'Equity') and c[-1] not in eq[-1:]: T[c[-1]]=F+'EquityAttributableToOwnersOfParent'
    for i in nci:
      if not T[i]: T[i]=F+'NoncontrollingInterests'
  if k=='cashflow':
    for q,r in(('Operating','operating'),('Investing','invest'),('Financing','financ')):
      g=F+f'CashFlowsFromUsedIn{q}Activities'
      c=[i for i in range(n) if num[i] and re.search(r'^(total )?(net )?\(?cash|^net \(?(decrease|increase|outflow|inflow)',low[i]) and re.search(r+r'\w* activit',low[i]) and not re.search('before|discontinued|adjust|excluding',low[i])]
      if c:
        w=[i for i in c if 'continuing' not in low[i]] or c; pick=w[-1] if q=='Operating' else w[0]
        if q=='Operating':
          net=[i for i in w if re.search(r'^(total )?net',low[i])]; pick=(net or w)[-1]
        one(g,pick)
      elif not has(g):
        sec=False
        for i in range(n):
          if not num[i]:
            if re.search(r+r'\w* activit',low[i]): sec=True
            elif re.search('activit',low[i]): sec=False
          elif sec and not low[i] and L[i][2]['kind']!='line': T[i]=g; break
  return T
if __name__=='__main__':
  random.seed(1); leis=sorted({r['lei'] for r in D}); test=set(random.sample(leis,60)); M=Model([r for r in D if r['lei'] not in test])
  R=C.Counter(); miss=C.defaultdict(C.Counter); wrong=C.defaultdict(C.Counter)
  for r in D:
    if r['lei'] not in test: continue
    for k,s in r['statements'].items():
      L=lines_of(s)
      TT=tagall(M,r['lei'],k,s)
      for (lab,hd,l),t in zip(L,TT):
        if hd or not l.get('concept'): continue
        c=l['concept']; key=bool(K.search(c)); R[(key,'same' if t==c else 'none' if not t else 'other')]+=1
        if key and t!=c: (miss if not t else wrong)[c[10:]][lab[:50]+(' -> '+t[10:] if t else '')]+=1
        if t and K.search(t) and t!=c: R['false key']+=1; wrong['FALSE '+t[10:]][lab[:50]+' was '+c[-50:]]+=1
  # what the screener sees: the figure for each key tag, right, wrong or absent
  Q=C.defaultdict(C.Counter)
  for r in D:
    if r['lei'] not in test: continue
    for k,s in r['statements'].items():
      TT=tagall(M,r['lei'],k,s); a={};b={}
      for l,t in zip(s['lines'],TT):
        if l['kind']=='heading': continue
        if K.search(l.get('concept') or ''): a.setdefault(l['concept'],l['values'])
        if t and K.search(t): b.setdefault(t,l['values'])
      for c in set(a)|set(b): Q[c[10:]]['ok' if a.get(c)==b.get(c) else 'absent' if c not in b else 'extra' if c not in a else 'WRONG']+=1
  for c in Q: print(c,dict(Q[c]))
  print(R)
  for n,d in(('MISS',miss),('WRONG',wrong)):
    for c in sorted(d,key=lambda c:-sum(d[c].values()))[:12]: print(n,c,sum(d[c].values()),d[c].most_common(4))
