import json,glob,os,shutil
X=json.load(open('x/list.json'));B=json.load(open('x/best.json'));C=json.load(open('checks.json'));best={}
W={i:f.split('/')[1] for f in glob.glob('b/H*/IDS') for i in open(f).read().split()}
for n in X:
  i=n.split('~')[0]
  if i in B: continue
  try:o=json.load(open(f'x/info/{n}.json'))
  except Exception: continue
  p=o.get('pick',{});s=sum(v[0] for v in p.values());k=sum(1 for v in p.values() if v[0])
  if k==3 and s>best.get(i,(0,))[0]: best[i]=(s,n)
re=[];sw=0
for i,(s,n) in best.items():
  h=json.load(open(f'info/{i}.json')); hs=sum(v[0] for v in h['pick'].values()); hk=sum(1 for v in h['pick'].values() if v[0])
  if i in C: re.append(i); shutil.copy(f'x/txt/{n}.txt',f'txt/{i}.txt')
  elif hk<3 or s>hs+1:
    d=f'b/{W[i]}'
    if glob.glob(d+'/*.out'): print('busy',i,W[i]); re.append(i)
    else: shutil.copy(f'x/txt/{n}.txt',f'{d}/{i}.txt'); sw+=1
    shutil.copy(f'x/txt/{n}.txt',f'txt/{i}.txt')
  else: print('kept',i,round(hs,1),round(s,1)); continue
  B[i]=n
json.dump(B,open('x/best.json','w'))
d='b/X007';os.makedirs(d,exist_ok=True);shutil.copy('b/H002/TASK.md',d);open(d+'/IDS','w').write('\n'.join(re)+'\n')
for i in re: shutil.copy(f'txt/{i}.txt',f'{d}/{i}.txt')
print('swapped',sw,'reread',re)
