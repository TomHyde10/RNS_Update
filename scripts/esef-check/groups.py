import json,sys,os,shutil
from PIL import Image
R='/tmp/claude-0/s/367161095277/scratchpad/run/'
ids=open(R+sys.argv[1]).read().split(); pre=sys.argv[2]; os.makedirs(R+'blind',exist_ok=True)
for g in range(0,len(ids),4):
    d=R+f'blind/{pre}{g//4+1:02d}/'; os.makedirs(d+'pages',exist_ok=True); os.makedirs(d+'answers',exist_ok=True); shutil.copy(R+'TASK.md',d); names=[]
    for i in ids[g:g+4]:
        j=json.load(open(R+f'pages/{i}.json')); fs=[]
        for k in ('income','balance','cashflow'):
            for f in j[k]['files']:
                if f not in fs: fs.append(f)
        n=0; s=i.replace('_NI-','-'); s=i.split('_NI')[0]+'-'+i[-4:]; names.append((s,i))
        for f in fs:
            im=Image.open(R+'img/'+f).convert('RGB'); w,h=im.size
            parts=[im.crop((0,0,w//2+10,h)),im.crop((w//2-10,0,w,h))] if w>1700 and w>1.25*h else [im]
            for p in parts: n+=1; p.save(d+f'pages/{s}-{n}.png')
    open(d+'NAMES','w').write('\n'.join(s for s,_ in names)); json.dump(dict(names),open(R+f'blind/{pre}{g//4+1:02d}.map','w'))
