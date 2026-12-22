import {employer,collect} from "./employers.mjs";
import {watch} from "./watch.mjs";
import fs from "node:fs";
import {createHash} from "node:crypto";
import {gzipSync} from "node:zlib";
import {setTimeout as wait} from "node:timers/promises";
import {compare,deadlineBatch} from "./deadline.mjs";
import {columns,digest,identity,project,readRows} from "./records.mjs";

const base="https://storage.stapply.ai/jobs/v1/";
const hf="https://huggingface.co/";
const open="edwarddgao/open-apply-jobs";
const out="out",previous="previous";
const tag=process.env.INDEX_TAG||"local";
const bootstrap=process.env.BOOTSTRAP==="true";
const fullTextSources=new Set(["apple","google","meta","eightfold","wellfound","ycombinator","weworkremotely","uber","tiktok","amazon"]);
const filter=process.env.SAMPLE?.split(",").filter(Boolean);
if(filter && process.env.GITHUB_ACTIONS)throw Error("Sample builds cannot publish");
fs.mkdirSync(out+"/state",{recursive:true});
const previousFile=previous+"/manifest.json";
const prior=fs.existsSync(previousFile)?JSON.parse(fs.readFileSync(previousFile)):null;
if(prior && prior.format!==1)throw Error("Unsupported prior release");
const result={format:1,tag,previous:prior?.tag||null,created:new Date().toISOString(),feeds:{},errors:[]};
let budget=8*1024**3;
async function download(url,size,sha){
  if(size!=null && (!Number.isSafeInteger(size)||size<1||size>1400*1024**2))throw Error("Unexpected dataset size");
  for(let i=0;i<3;i++){
    try{
      const res=await fetch(url,{signal:AbortSignal.timeout(180000)});
      if(!res.ok)throw Error("HTTP "+res.status);
      const limit=size||8*1024**2;
      let bytes=0;
      const chunks=[];
      for await(const b of res.body){
        bytes+=b.length;budget-=b.length;
        if(bytes>limit||budget<0)throw Error("Exceeded byte budget");
        chunks.push(b);
      }
      const data=Buffer.concat(chunks,bytes);
      if((size&&size!==bytes)||(sha&&digest(data)!==sha))throw Error("Changed or incomplete dataset");
      return data;
    }catch(error){if(i===2||budget<0)throw error;await wait(1000*(i+1))}
  }
}
const json=async url=>JSON.parse(await download(url));
const manifest=await json(base+"manifest.json");
const snapshot=manifest.generated_at;
const current=date=>{
  const age=Date.now()-Date.parse(date);
  return Number.isFinite(age)&&age<4*86400000&&age>=-86400000;
};
if(!current(snapshot)||!manifest.by_ats?.apple)throw Error("Missing or stale upstream");
const hfParts=new Map();
try{
  const hfMeta=await json(hf+"api/datasets/"+open+"?blobs=true");
  const date=hfMeta.siblings.map(f=>/^data\/date=(\d{4}-\d\d-\d\d)\//.exec(f.rfilename)?.[1]).filter(Boolean).sort().pop();
  if(!current(date))throw Error("Stale supplement");
  for(const f of hfMeta.siblings){
    const m=/^data\/date=(\d{4}-\d\d-\d\d)\/source=(ashby|lever|greenhouse|gem|workday|smartrecruiters|rippling)\/part-\d+\.parquet$/.exec(f.rfilename);
    if(m&&m[1]===date) {
      if(!hfParts.has(m[2]))hfParts.set(m[2],[]);
      hfParts.get(m[2]).push({...f,date});
    }
  }
}catch{console.log("Supplement unavailable; no closures inferred")}
const statePath=(dir,k)=>dir+"/state/"+k+".bin";
function loadState(key){
  const old=new Map();
  const p=prior?.feeds[key];
  if(!p)return old;
  const bytes=fs.readFileSync(statePath(previous,key));
  if(digest(bytes)!==p.stateHash||bytes.length!==p.count*28)throw Error("Corrupt baseline");
  for(let i=0;i<bytes.length;i+=28)old.set(bytes.toString("hex",i,i+16),bytes.toString("hex",i+16,i+28));
  return old;
}
function state(key,rows){
  const buf=Buffer.allocUnsafe(rows.size*28);
  let i=0;
  for(const [id,fp] of rows){buf.write(id+fp,i,28,"hex");i+=28}
  fs.writeFileSync(statePath(out,key),buf);
  return digest(buf);
}
function asset(key,lines){
  const gzip=gzipSync(lines.length?lines.join("\n")+"\n":"",{level:4});
  if(gzip.length>128*1024**2)throw Error("Oversized patch");
  fs.writeFileSync(out+"/"+key+".jsonl.gz",gzip);
  return {bytes:gzip.length,sha256:digest(gzip)};
}
function retain(key,reason){
  const p=prior?.feeds[key];
  if(p&&fs.existsSync(statePath(previous,key))){
    fs.copyFileSync(statePath(previous,key),statePath(out,key));
    result.feeds[key]={revision:p.revision,snapshot:p.snapshot,count:p.count,stateHash:p.stateHash,held:true};
    if(key.startsWith("extra_")&&fs.existsSync(previous+"/"+key+".full.jsonl.gz")){
      fs.copyFileSync(previous+"/"+key+".full.jsonl.gz",out+"/"+key+".full.jsonl.gz");
      result.feeds[key].full=p.full;
    }
  }
  result.errors.push(key);console.warn(key,String(reason).slice(0,160));
}
// A one-time sorted baseline lets old readers merge their existing keys with
// the current source, without rebuilding every local database row.
function baseline(key,records){
  const file=out+"/"+key+".base.jsonl.gz";
  const sum=createHash("sha256");
  const ids=[...records.keys()].sort();
  const fd=fs.openSync(file,"w");
  try{
    for(let i=0;i<ids.length;i+=8192){
      const lines=ids.slice(i,i+8192).map(id=>id+" "+records.get(id));
      const chunk=gzipSync(lines.length?lines.join("\n")+"\n":"",{level:3});
      fs.writeFileSync(fd,chunk);sum.update(chunk);
    }
  }finally{fs.closeSync(fd)}
  return {bytes:fs.statSync(file).size,sha256:sum.digest("hex")};
}
function nativeKey(platform,url){
  try{
    const u=new URL(url);
    if(platform==="smartrecruiters")return u.pathname.match(/\/(\d{8,})/)?.[1];
    if(platform==="workday") {
      const id=u.pathname.match(/_([^/]+)\/?$/)?.[1];
      if(id)return u.hostname.split(".")[0]+":"+id.toLowerCase();
    }
    if(platform==="greenhouse")return u.searchParams.get("gh_jid")||u.pathname.match(/\/jobs\/(\d+)/)?.[1];
  }catch{}
}
async function build(key,revision,date,rows,extra=false){
  const p=prior?.feeds[key];
  if(p&&Date.parse(p.snapshot)>Date.parse(date))throw Error("Snapshot rollback");
  const firms=extra?null:new Set();
  const batch=deadlineBatch(key,p,date);
  const old=loadState(key),next=new Map(),changes=[],full=[];
  const all=bootstrap&&!extra&&!fullTextSources.has(key)?new Map():null;
  let skipped=0;
  for await(const row of rows){
    if(!row)continue;
    let line;
    try{line=compare(old,next,row,batch)}catch{skipped++;continue}
    if(line===undefined)continue;
    if(firms)firms.add(employer(row.company));
    if(all)all.set(identity(row.url),line||JSON.stringify(row,(_,v)=>typeof v==="bigint"?String(v):v));
    if(extra)full.push(line||JSON.stringify(row));
    if(line&&p)changes.push(line);
  }
  if((!next.size&&key!=="extra_direct")||skipped>Math.max(5,next.size/20))throw Error("Invalid snapshot");
  const entry={snapshot:date,revision,count:next.size,skipped,stateHash:state(key,next)};
  if(firms){
    const data=JSON.stringify([...firms].sort());
    fs.writeFileSync(out+"/state/"+key+".names",data);
    entry.firms=digest(data);
  }
  if(all)entry.base=baseline(key,all);
  if(extra)entry.full=asset(key+".full",full);
  if(p&&revision!==p.revision){
    if(old.size>Math.max(100,p.count*0.5)){
      // Require a fresh upstream bootstrap instead of shipping suspect mass closures.
      entry.reset=true;
    }else{
      if(batch?.count){
        entry.deadlineShift={from:batch.from,to:batch.to,count:batch.count};
        for(const line of batch.fixed)changes.push(line);
      }
      entry.from=p.revision;entry.upserts=changes.length;entry.closed=old.size;
      for(const id of old.keys())changes.push(JSON.stringify({closed:id}));
      if(changes.length)Object.assign(entry,asset(key,changes));
    }
  }
  result.feeds[key]=entry;
  console.log(key,entry.count,"changed",entry.upserts||0,"closed",entry.closed||0);
  return next;
}
async function* primary(key,info,native){
  const data=await download(base+key+"/jobs.parquet",info.parquet_size_bytes,info.parquet_sha256);
  for await(const j of readRows(data,key==="paylocity"?[...columns,"ats_id"]:columns,info.rows)){
    const row=project(j,key);
    if(row&&native){
      const id=nativeKey(key,row.url);
      if(id)native.add(id);
    }
    yield row;
  }
}
async function* supplemental(parts,known,native,key){
  for(const f of parts){
    const data=await download(hf+"datasets/"+open+"/resolve/main/"+f.rfilename,f.size,f.lfs?.sha256);
    for await(const j of readRows(data,["apply_url","title","source_slug","department","employment_type","posted_at","locations","remote"])){
      let id;
      try{id=identity(j.apply_url)}catch{continue}
      if(!known.has(id)&&!native?.has(nativeKey(key,j.apply_url)))yield {url:j.apply_url,title:j.title,company:j.source_slug,
        department:j.department,employment:j.employment_type,postedDate:j.posted_at,
        workplace:j.remote?"remote":"",location:(j.locations||[]).join(", ")};
    }
  }
}
const keys=Object.keys(manifest.by_ats).filter(k=>/^[a-z0-9_]+$/.test(k)&&(!filter||filter.includes(k))).sort((a,b)=>manifest.by_ats[a].rows-manifest.by_ats[b].rows);
for(const k of keys){
  try{
    if(manifest.stale_sources?.[k])throw Error("Source marked stale");
    const info=manifest.by_ats[k],p=prior?.feeds[k];
    if(!/^[a-f0-9]{64}$/.test(info.parquet_sha256))throw Error("No upstream checksum");
    let known;
    const native=hfParts.has(k)?new Set():null;
    if(!bootstrap&&!native&&p?.firms&&p.revision===info.parquet_sha256) {
      fs.copyFileSync(previous+"/state/"+k+".names",out+"/state/"+k+".names");
      fs.copyFileSync(statePath(previous,k),statePath(out,k));
      result.feeds[k]={snapshot,revision:p.revision,count:p.count,stateHash:p.stateHash,firms:p.firms};
      if(hfParts.has(k))known=loadState(k);
    }else known=await build(k,info.parquet_sha256,snapshot,primary(k,info,native));
    if(hfParts.has(k)){
      const parts=hfParts.get(k);
      const rev=digest(JSON.stringify(["native-v1",info.parquet_sha256,...parts.map(f=>f.lfs?.sha256||f.rfilename)]));
      try{await build("extra_"+k,rev,parts[0].date,supplemental(parts,known,native,k),true)}
      catch(e){retain("extra_"+k,e.message)}
    }
  }catch(e){retain(k,e.message)}
  if(budget<0)throw Error("Daily transfer cap reached");
}
if(!filter){
  // Keep optional failures isolated from the primary providers.
  try{
    if(result.errors.some(k=>!k.startsWith("extra_")))throw Error("Primary source unavailable");
    const {revision,date,rows}=await collect({json,download,current,out,feeds:result.feeds});
    await build("extra_openjobs",revision,date,rows,true);
  }catch(e){retain("extra_openjobs",e.message)}
}
if(!filter){
  try{
    const direct=await watch({prior,feeds:result.feeds,out,previous,scheduled:process.env.DAILY_WATCH==="true"});
    await build("extra_direct",direct.revision,direct.date,direct.jobs,true);
    result.watch=direct.metrics;
  }catch(e){
    if(prior?.watch?.sha256){
      fs.copyFileSync(previous+"/state/watch.json.gz",out+"/state/watch.json.gz");
      result.watch={...prior.watch,held:true};
    }
    retain("extra_direct",e.message);
  }
}
for(const key of Object.keys(prior?.feeds||{}))if(!result.feeds[key]&&!result.errors.includes(key))retain(key,"Provider omitted");
if(!keys.length||keys.filter(k=>result.feeds[k]&&!result.feeds[k].held).length<keys.length*0.8)throw Error("Too few verified feeds to publish");
fs.writeFileSync(out+"/manifest.json",JSON.stringify(result,null,2));