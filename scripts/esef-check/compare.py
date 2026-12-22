import json,glob,os,re,itertools,collections as C
B='/tmp/claude-0/s/367161095277/scratchpad/'
UNIT={'pence':100,'cents':100,'eurocents':100,'pounds':1,'dollars':1,'euros':1}
norm=lambda s:set(w[:5] for w in re.findall(r'[a-z]{3,}',(s or '').lower().replace('ﬁ','fi').replace('ﬂ','fl')))
def sim(a,b):
    a,b=norm(a),norm(b); return len(a&b)/len(a|b) if a|b else .3
eq=lambda a,b:a==b or (a is not None and b is not None and abs(a-b)<1e-6)
z=lambda v:0 if v is None else v          # blank and dash count as the same
def colmap(R,S,nr,ns):
    # each reader column -> the second_read column sharing most rows' values
    m=[]; 
    for c in range(nr):
        sc=[]
        rv=C.Counter(abs(l['values'][c]) for l in R if l['values'][c])
        for d in range(ns):
            sv=C.Counter(abs(l['values'][d]) for l in S if d<len(l['values']) and l['values'][d]); sc.append((sum((rv&sv).values())-(5 if d in m else 0),-d))
        m.append(-max(sc)[1] if sc and max(sc)[0]>0 else None)
    return m
def align(R,S,m):
    cols=[(c,d) for c,d in enumerate(m) if d is not None]
    def pair(r,s):
        p=[(z(r['values'][c]),z(s['values'][d]) if d<len(s['values']) else 0) for c,d in cols]
        nz=[(a,b) for a,b in p if a or b]
        same=sum(eq(abs(a),abs(b)) for a,b in nz)/len(nz) if nz else 0
        l=sim(r['label'],s['label'])
        return (3*same+l) if same>=.5 or l>=.5 else -1
    n,k=len(R),len(S); D=[[0]*(k+1) for _ in range(n+1)]
    P=[[pair(r,s) for s in S] for r in R]
    for i in range(n-1,-1,-1):
        for j in range(k-1,-1,-1): D[i][j]=max(D[i+1][j],D[i][j+1],P[i][j]+D[i+1][j+1] if P[i][j]>0 else -9)
    i=j=0; out=[]
    while i<n and j<k:
        if P[i][j]>0 and D[i][j]==P[i][j]+D[i+1][j+1]: out.append((R[i],S[j])); i+=1;j+=1
        elif D[i][j]==D[i+1][j]: out.append((R[i],None)); i+=1
        else: out.append((None,S[j])); j+=1
    return out+[(r,None) for r in R[i:]]+[(None,s) for s in S[j:]],cols
tot=C.Counter(); per={}
R0=B+'run/'; import sys
MAP={}
for m in glob.glob(R0+'blind/a*.map'):
    for s0,i in json.load(open(m)).items():
        p=m[:-4]+'/answers/'+s0+'.json'
        if os.path.exists(p): MAP[i]=p
RES={}
for n in sorted(MAP):
    f=MAP[n]; A=json.load(open(f)); W=json.load(open(R0+f'live/{n}.json')); t=C.Counter(); rows=[]
    for k in ('income','balance','cashflow'):
        st=W['statements'].get(k) or {'lines':[],'columns':[]}; a=A[k]
        R=[l for l in st['lines'] if l['kind']!='heading' and any(v is not None for v in l['values'])]; S=a['lines']
        m=colmap(R,S,len(st['columns']),len(a['columns'])); al,cols=align(R,S,m)
        if W.get('scale')!=a['scale']: rows.append((k,'SCALE',W.get('scale'),a['scale']))
        un=[c for c in range(len(a['columns'])) if c not in [d for _,d in cols]]
        if un: rows.append((k,'COLUMN ONLY SECOND READ',[a['columns'][c] for c in un]))
        if None in m: rows.append((k,'COLUMN ONLY READER',[st['columns'][i].get('label') for i,x in enumerate(m) if x is None]))
        for r,s in al:
            if r and s:
                p=[(z(r['values'][c]),z(s['values'][d]) if d<len(s['values']) else 0) for c,d in cols]; t['values']+=len(p); t['rows']+=1
                bad=[(x,y) for x,y in p if not eq(x,y)]
                if not bad: t['match']+=1
                elif all(eq(abs(x),abs(y)) for x,y in bad): t['sign']+=1; rows.append((k,'SIGN',r['label'],'reader',[x for x,_ in p],'second_read',s['label'],[y for _,y in p]))
                else: t['value']+=1; rows.append((k,'VALUE',r['label'],'reader',[x for x,_ in p],'second_read',s['label'],[y for _,y in p]))
                ps=(r.get('per_share') or {}).get('values')
                if ps and a.get('eps_unit') in UNIT:
                    for c,d in cols:
                        y=s['values'][d] if d<len(s['values']) else None
                        if ps[c] and y and abs(abs(ps[c])/(abs(y)/UNIT[a['eps_unit']])-1)>.02: t['eps']+=1; rows.append((k,'EPS UNIT',r['label'],'reader',ps[c],'second_read',y,a['eps_unit'])); break
                if norm(r['label']) and norm(s['label']) and sim(r['label'],s['label'])<.2: t['label']+=1; rows.append((k,'LABEL',r['label'],'|',s['label'],[y for _,y in p]))
                if s.get('unsure'): t['unsure']+=1
            elif r: t['only_reader']+=1; rows.append((k,'ONLY READER',r['label'],r['values']))
            else: t['only_second_read']+=1; rows.append((k,'ONLY SECOND READ',s['label'],s['values']))
    per[n]=t; RES[n]=dict(t=t,rows=rows,problem=A.get('problem')); tot+=t
    print('##',n,dict(t))
    for r in rows: print('   ',*r)
print('TOTAL',dict(tot))
json.dump(RES,open(R0+'res.json','w'))
