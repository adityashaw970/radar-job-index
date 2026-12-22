import fs from "node:fs";
import {gzipSync,gunzipSync} from "node:zlib";
import {digest,identity} from "./records.mjs";
import {publicLink,reader} from "./site-reader.mjs";
import {inspectSite} from "./career-sites.mjs";
import {employer} from "./employers.mjs";

const day=86400000,ttl=3*day;
// Public careers pages published by the employers. The entry must stay
// within its own site. Verified listings still go through canonical deduplication.
const entries={
  "deshaw.com":"https://www.deshaw.com/careers",
  "sarvam.ai":"https://www.sarvam.ai/careers",
  "allenai.org":"https://allenai.org/careers",
  "zerodha.com":"https://careers.zerodha.com/",
  "deepmind.google":"https://deepmind.google/careers/"
};
const sources=[
  "https://yc-oss.github.io/api/companies/all.json",
  "https://raw.githubusercontent.com/Hipo/university-domains-list/master/world_universities_and_domains.json",
  "https://huggingface.co/datasets/company-enrich/saas-companies/resolve/main/dataset.jsonl"
];
async function directory(covered){
  const sites=new Map();
  function add(name,raw,priority){
    if(!name||typeof name!=="string"||name.length>200||!raw||covered.has(employer(name)))return;
    let host;
    try{host=publicLink(raw).hostname}catch{return}
    const site=sites.get(host)||{host,names:[],priority:0,key:digest(host).slice(0,20)};
    if(!site.names.includes(name)&&site.names.length<20)site.names.push(name);
    site.priority=Math.max(priority,site.priority);
    sites.set(host,site);
  }
  const rows=gunzipSync(fs.readFileSync("domains.tsv.gz")).toString().trim().split("\n");
  for(const line of rows){
    const [host,name,p]=line.split("\t");add(name,"https://"+host,+p);
  }
  let unavailable=0;
  for(const [i,src] of sources.entries()){
    try{
      const res=await fetch(src,{signal:AbortSignal.timeout(20000)});
      if(!res.ok)throw Error("No directory");
      const parts=[];let bytes=0;
      for await(const b of res.body){
        if((bytes+=b.length)>20000000)throw Error("Large directory");
        parts.push(b);
      }
      const s=Buffer.concat(parts).toString();
      if(i===0){for(const c of JSON.parse(s))if(["Active","Public"].includes(c.status))add(c.name,c.website,3)}
      if(i===1){for(const c of JSON.parse(s))for(const u of c.web_pages||[])add(c.name,u.replace(/^http:/,"https:"),0)}
      if(i===2){for(const line of s.trim().split("\n")){const c=JSON.parse(line);add(c.Name,c.URL,2)}}
    }catch{unavailable++}
  }
  for(const [host,entry] of Object.entries(entries)){
    const site=sites.get(host);
    if(site){site.entry=entry;site.key=digest(entry).slice(0,20)}
  }
  return {sites:[...sites.values()],unavailable};
}

export function schedule(sites,state,now){
  // Reserve capacity for both discovery and return visits. A sorted hash
  // avoids alphabetical bias. The next run resumes at the first unseen site.
  const pinned=[];
  const lanes=Array.from({length:6},()=>[]);
  for(const s of sites){
    const last=state[s.key];
    if(last?.next>now)continue;
    if(s.entry){pinned.push(s);continue}
    lanes[last?(last.live?.length?4:5):s.priority].push(s);
  }
  for(const lane of lanes)lane.sort((a,b)=>(state[a.key]?.next||0)-(state[b.key]?.next||0)||(a.key<b.key?-1:1));
  const slots=[4,3,4,0,5,4,1,4,3,2,4,5,0,4,1,3];
  const offsets=lanes.map(()=>0);let step=0;
  return ()=>{
    if(pinned.length)return pinned.pop();
    for(let i=0;i<slots.length;i++){
      const k=slots[step++%slots.length];
      if(offsets[k]<lanes[k].length)return lanes[k][offsets[k]++];
    }
  };
}
export function update(previous,result,now){
  const live=new Map();
  if(!result?.complete){
    for(const entry of previous?.live||[])if(entry.until>now)live.set(identity(entry.job.url),entry);
  }
  for(const job of result?.jobs||[])live.set(identity(job.url),{job,until:now+ttl});
  const failures=result?0:Math.min(6,(previous?.failures||0)+1);
  const delay=live.size?1:!result?Math.min(60,2**failures):result.career?10:30;
  return {next:now+delay*day-day/8,failures,live:live.size?[...live.values()]:undefined};
}
export function activeRows(state,now){
  const rows=new Map();
  for(const entry of Object.values(state)){
    if(!entry.live)continue;
    entry.live=entry.live.filter(({job,until})=>until>now&&(!job.deadline||Date.parse(job.deadline)>now));
    for(const {job} of entry.live)rows.set(identity(job.url),job);
    if(!entry.live.length)delete entry.live;
  }
  return rows;
}
export async function watch({prior,feeds,out,previous,scheduled}){
  const file="/state/watch.json.gz";
  let state={};
  if(prior?.watch?.sha256){
    const buf=fs.readFileSync(previous+file);
    if(digest(buf)!==prior.watch.sha256)throw Error("Bad watcher state");
    state=JSON.parse(gunzipSync(buf));
  }
  const covered=new Set();
  for(const [k,e] of Object.entries(feeds)){
    if(!e.firms||e.held)continue;
    const data=fs.readFileSync(out+"/state/"+k+".names");
    if(digest(data)!==e.firms)throw Error("Bad employer lookup");
    for(const n of JSON.parse(data))covered.add(n);
  }
  const {sites,unavailable}=await directory(covered);
  const now=Date.now(),next=schedule(sites,state,now);
  const metrics={eligible:sites.length,attempted:0,read:0,career:0,withJobs:0,unavailable};
  const cap=scheduled?4500:180;
  const budget={remaining:scheduled?1200000000:95000000,requests:cap*6};
  const stop=AbortSignal.timeout((scheduled?900:140)*1000);
  const read=reader(budget);
  async function processNext(){
    while(metrics.attempted<cap&&!stop.aborted&&budget.remaining>0&&budget.requests>0){
      const site=next();
      if(!site)return;
      metrics.attempted++;
      let result;
      try{
        result=await inspectSite(site,read,now,AbortSignal.any([stop,AbortSignal.timeout(25000)]));
        metrics.read++;
        if(result.career)metrics.career++;
        if(result.jobs.length)metrics.withJobs++;
      }catch{}
      if(stop.aborted||budget.remaining<=0||budget.requests<=0)return;
      state[site.key]=update(state[site.key],result,now);
    }
  }
  await Promise.all(Array.from({length:10},processNext));
  const instant=Date.now();
  const eligibleKeys=new Set(sites.map(s=>s.key));
  for(const [key,last] of Object.entries(state)){
    if(!eligibleKeys.has(key)&&last.next<instant-14*day)delete state[key];
  }
  metrics.visited=sites.reduce((n,s)=>n+Number(!!state[s.key]),0);
  const rows=activeRows(state,instant);
  const buf=gzipSync(JSON.stringify(state),{level:3});
  if(buf.length>80000000)throw Error("Watch state exceeds size budget");
  fs.writeFileSync(out+file,buf);
  metrics.sha256=digest(buf);
  // Skip URLs already supplied by another index. The desktop additionally
  // merges canonical duplicates with manual and independent local sources.
  if(rows.size)for(const [key,e] of Object.entries(feeds)){
    const data=fs.readFileSync(out+"/state/"+key+".bin");
    if(data.length!==28*e.count||digest(data)!==e.stateHash)throw Error("Unverified URL index");
    for(let i=0;i<data.length;i+=28)rows.delete(data.toString("hex",i,i+16));
  }
  const jobs=[...rows].sort(([a],[b])=>a<b?-1:1).map(x=>x[1]);
  const revision=digest(JSON.stringify(jobs));
  console.log("Direct watch",metrics,"new index size",jobs.length);
  return {metrics,revision,jobs,date:new Date(instant).toISOString()};
}