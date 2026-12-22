import glob,json,os,re,collections,time
R='/tmp/claude-0/s/367161095277/scratchpad/run/'
D='/root/.claude/projects/-home-user-RNS-Update/d8e43068-751d-5e36-b1dc-7743f158603f/tool-results/'
fs=sorted(glob.glob(D+'*get_statements*'),key=os.path.getmtime)[-10:]
M={};src=collections.Counter();gr=collections.Counter()
for f in fs:
    for s in json.load(open(f))['statements']:
        src[s['source'],s.get('builder_version')]+=1
        if s['source']!='esef': continue
        i=re.search(r'(NI-\d+)',s['filing_url']); k=(s.get('ticker') or s['lei']).replace('.','_')+'_'+s['period_end'][:4]+'_'+(i[1] if i else str(len(M)))
        g={a:(b['grade'] if isinstance(b,dict) else b) for a,b in (s.get('grades') or {}).items()}
        for v in g.values(): gr[v]+=1
        assert k not in M,k
        M[k]=dict(id=k,lei=s['lei'],name=s.get('name'),period=s['period_end'],url=s['filing_url'],grades=g,worst=max(g.values(),default=1),status='waiting')
        json.dump(s,open(R+'live/'+k+'.json','w'))
print(src);print(gr);print(len(M),len({m['lei'] for m in M.values()}),collections.Counter(m['worst'] for m in M.values()))
if not os.path.exists(R+'progress.json'): json.dump(M,open(R+'progress.json','w'),indent=0)
print(list(M.values())[0]); print(list(s.keys()))
