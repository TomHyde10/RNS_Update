// rows.json -> the data file, through the app's own checks
const fs=require('fs'),zlib=require('zlib'),R='/home/user/RNS_Update/';
const rs=require(R+'lib/reportedStatements'),fa=require(R+'lib/factors');
const old=JSON.parse(zlib.gunzipSync(fs.readFileSync(R+'data/statements.json.gz')));
const rows=JSON.parse(fs.readFileSync('rows.json'));
const cnt=(m,k)=>{m[k]=(m[k]||0)+1};const bad={},ex=[];
for(const r of rows){
  r.warnings=[...new Set([...r.warnings,...rs.checkStatements(r.statements)])];
  // would save_statements take it?
  const eps=Object.values(r.statements).flatMap(s=>s.lines).find(l=>l.per_share);
  const arg={...r,...r.statements,eps_scale:eps?1:undefined,eps_currency:eps?eps.per_share.currency:undefined};
  for(const k of ['income','balance','cashflow'])if(arg[k])arg[k]={...arg[k],lines:arg[k].lines.map(l=>l.kind==='subtotal'||l.kind==='total'?(l.sum_of?l:{...l,kind:'line'}):l)};
  const v=rs.validateStatements(arg);
  if(v.error){const e=v.error.replace(/".*?"/g,'"…"').replace(/\d+/g,'n').slice(0,95);cnt(bad,r.period_type+' '+e);ex.push([r.id,v.error.slice(0,230)])}
}
console.log(rows.length,'refused by save_statements:',ex.length,bad);
const g={};for(const r of rows)for(const [k,x] of Object.entries(rs.gradeStatements(r)))cnt(g,r.period_type+' '+x.grade);
console.log('grades',g);
const all=rs.checkSizes([...old,...rows]).slice(old.length);
const sz=all.flatMap((r,i)=>r.warnings.filter(w=>/check the size|lost minus/.test(w)).map(w=>[rows[i].id,w]));
console.log('size/sign warnings',sz.length,sz.slice(0,14));
let n=0,eq=0,ep=0,rev=0;for(const r of rows)if(r.period_type==='half-year'){n++;const h=fa.halfFigures(r);if(Number.isFinite(h.now.equityOwners??h.now.equityTotal))eq++;if(h.now.eps!==undefined||h.now.epsContinuing!==undefined)ep++;if(h.now.revenue!==undefined)rev++}
console.log('half-years',n,'equity',eq,'eps',ep,'revenue',rev);
fs.writeFileSync('refused.json',JSON.stringify(ex,null,1));
const out=rows.map(({id,...r})=>r);
if(process.argv[2])fs.writeFileSync(process.argv[2],zlib.gzipSync(JSON.stringify(out),{level:9}));
