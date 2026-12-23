cd /tmp/claude-0/s/367161095277/scratchpad/r2; for d in b/T* b/A* b/H* b/X* b/Y* b/Z* b/P*; do cp $d/*.out ans/ 2>/dev/null; done; python3 -I check.py
python3 -I - <<'P'
import json,glob
C=json.load(open('checks.json'));print('errors',[(i,q['error'][:70]) for i,q in C.items() if 'error' in q])
for k in('A','H','X','Y'):
  a=[i for f in glob.glob(f'b/{k}*/IDS') for i in open(f).read().split()];print(k,len(a),'done',sum(i in C for i in a),'none',sum('none' in C.get(i,{}) for i in a),'gaps',sum('missing' in C.get(i,{}) or 'problem' in C.get(i,{}) for i in a))
P
