"""One verdict per statement: which hold a figure that is wrong, missing or in the wrong column."""
import json,re,glob,collections as C
R='/tmp/claude-0/s/367161095277/scratchpad/run/'
P=json.load(open(R+'progress.json')); res=json.load(open(R+'res.json')); cand=json.load(open(R+'cand.json')); K=json.load(open(R+'ekey.json')); V={}
for f in glob.glob(R+'blind/e*/verdicts.json'): V.update(json.load(open(f)))
who={}
for k,x in K.items():
  r=V[k]['right']; who.setdefault((x['id'],x['st'],x['kind']),[]).append(r if r in('both','neither') else 'app' if r==x['app_is'] else 'sonnet')
bad=C.defaultdict(list); split=set()
for x in cand:
  if x['id'].startswith('HILS_2021') : continue
  k=(x['id'],x['st'],x['kind']); w=who.get(k,['sonnet'])
  W=json.load(open(R+f"live/{x['id']}.json"))['statements'][x['st']]['lines']
  have={round(abs(v),4) for l in W for v in l['values'] if v}
  absent=[q for p,q in zip(x['app'],x['son']) if abs(p-q)>1e-6 and q and round(abs(q),4) not in have]
  if set(w)<={'app','both'}: continue
  if x['kind']=='sign' or (x['kind']=='wrong_cell') or (x['kind']=='missing_cell' and absent) or (x['kind']=='shifted' and 'sonnet' in w): bad[x['id'],x['st']].append((x['kind'],x['label'][:34],x['app'],x['son']))
  elif x['kind'] in('missing_cell','shifted','split'): split.add((x['id'],x['st']))
# whole rows Sonnet read that the app lacks: per-share rows and labelled rows (not comprehensive income)
OCI=r'comprehensive|actuarial|remeasure|re-measure|hedg|translation|exchange|attributable|owners|shareholders|equity holders|non.controlling|revaluation|reclass|parent|defined benefit|retirement|pension|recognised|underlying|adjusted|fair value|tax|ebitda|foreign'
eps=[]
for i,x in res.items():
  have={round(abs(v),4) for l in json.load(open(R+f'live/{i}.json'))['statements']['income']['lines'] for v in list(l['values'])+list((l.get('per_share')or{}).get('values')or[]) if v}
  r=[r for r in x['rows'] if r[0]=='income' and r[1]=='ONLY SONNET' and re.search(r'basic|diluted|per share',r[2] or '',re.I) and not re.search('dividend|adjusted|underlying|headline|epra',r[2],re.I) and any(v and round(abs(v),4) not in have for v in r[3])]
  if r: eps.append((i[:9],P[i]['grades']['income'],[(q[2][:28],q[3][:3]) for q in r][:2]))
if __name__=='__main__':
  n=C.Counter(P[i]['grades'].get(s) for i,s in bad); print('wrong statements by grade',n,'by st',C.Counter((s,P[i]['grades'].get(s)) for i,s in bad)); print('split only',C.Counter(P[i]['grades'].get(s) for i,s in split-set(bad)))
  for (i,s),v in sorted(bad.items()):
    if P[i]['grades'].get(s)==1: print(i[:9],s,len(v),v[0])
  print('EPS rows missing',len(eps)); [print(*e) for e in eps]
