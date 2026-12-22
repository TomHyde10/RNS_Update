"""Figures second reader read that appear nowhere in the saved statement (signed), and the reverse. Row splits do not count."""
import json,glob,collections
R='/tmp/claude-0/s/367161095277/scratchpad/run/'
M=json.load(open(R+'progress.json')); out={}
def cnt(ls,k=1): return collections.Counter(round(v*k,4) for l in ls for v in l['values'] if isinstance(v,(int,float)) and v)
n=collections.Counter()
for m in sorted(glob.glob(R+'blind/a*.map')):
    for s,i in json.load(open(m)).items():
        try: A=json.load(open(m[:-4]+f'/answers/{s}.json'))
        except FileNotFoundError: continue
        W=json.load(open(R+f'live/{i}.json'))
        for st in('income','balance','cashflow'):
            w=W['statements'].get(st)
            if not w: continue
            g=M[i]['grades'].get(st); n['g',g]+=1
            a=cnt(A[st]['lines']); b=cnt(w['lines']); a1,b1=set(a),set(b)
            mis=[v for v in a1-b1]; sg=[v for v in mis if -v in b1]
            ext=[v for v in b1-a1 if -v not in a1]
            L={v:l['label'] for l in A[st]['lines'] for v in l['values'] if isinstance(v,(int,float)) for v in [round(v,4)]}
            LW={round(v,4):l['label'] for l in w['lines'] for v in l['values'] if isinstance(v,(int,float))}
            if mis or ext: out[i,st]=1; print(i.split('_NI')[0],st,'G',g,'of',len(a1),'| sign',[(v,L[v][:30]) for v in sg][:5],'| MISSING',len(mis)-len(sg),[(v,L[v][:34]) for v in mis if v not in sg][:7],'| EXTRA',len(ext),[(v,LW[v][:34]) for v in ext][:4])
print(n,len(out))
