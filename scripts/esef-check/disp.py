import json,random,os,shutil,glob,collections as C
R='/tmp/claude-0/s/367161095277/scratchpad/run/'; random.seed(7)
o=[x for x in json.load(open(R+'cand.json')) if x['kind'] in('missing_cell','wrong_cell','sign','shifted') and not x['id'].startswith(('HILS_2021',))]
first=set()
for m in glob.glob(R+'blind/a[0-2]*.map'):
  first|=set(json.load(open(m)).values())
w={}
for m in glob.glob(R+'blind/[ab]*.map'):
  for s,i in json.load(open(m)).items():
    if os.path.exists(m[:-4]+f'/answers/{s}.json'): w[i]=(s,m[:-4])
F=C.defaultdict(list); n=C.Counter()
for x in o:
  if x['id'] in first: continue
  k=(x['id'],x['st'],x['kind'])
  if n[k]<2: n[k]+=1; F[x['id']].append(x)
ids=sorted(F,key=lambda i:-len(F[i])); N=16; G=[[] for _ in range(N)]; L=[0]*N
for i in ids: g=L.index(min(L)); G[g].append(i); L[g]+=len(F[i])+4
key={}
for g,ii in enumerate(G):
  d=R+f'blind/e{g+1:02d}/'; os.makedirs(d+'pages',exist_ok=True); shutil.copy('/home/user/RNS_Update/scripts/esef-check/TASK-disputes.md',d+'TASK.md'); D={}
  for i in ii:
    s,src=w[i]
    for p in glob.glob(src+f'/pages/{s}-*.png'): shutil.copy(p,d+'pages/')
    D[s]=[]
    for q,x in enumerate(F[i],1):
      sw=random.random()<.5; a,b=(x['app'],x['son']) if sw else (x['son'],x['app'])
      D[s].append(dict(id=f'{s}#{q}',statement=x['st'],row=x['slabel'] or x['label'] or '(row without a label)',A=a,B=b)); key[f'{s}#{q}']=dict(x,app_is='A' if sw else 'B')
  json.dump(D,open(d+'disputes.json','w'),ensure_ascii=False,indent=1)
json.dump(key,open(R+'ekey.json','w')); print(len(ids),'filings',len(key),'disputes',L,'skipped first-100 filings',len({x['id'] for x in o}&first))
