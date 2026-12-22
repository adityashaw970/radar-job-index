import fs from "node:fs";
import {digest,identity,readRows} from "./records.mjs";

export const employer=name=>String(name||"").normalize("NFKC").trim().replace(/\s+/g," ").toLowerCase();
const dataset="scholarweave/Jobs-Dataset-v2";
const day=86400000;
export function matchedJob(j,lookup,known,asOf){
  const c=lookup.get(String(j.company_id));
  if(!c?.name?.trim()||!c.slug||!c.ats||known.has(employer(c.name)))return;
  const prefix=(c.ats+":"+c.slug).toLowerCase(),key=String(j.posting_id).toLowerCase();
  if(!key.startsWith(prefix+"/")&&!key.startsWith(prefix+":"))return;
  const age=Date.parse(asOf)-Date.parse(j.last_seen_at);
  if(!Number.isFinite(age)||age>14*day||age< -day||!j.title?.trim())return;
  return {url:j.apply_url,title:j.title,company:c.name,location:[j.location_city,j.location_region,j.country].filter(Boolean).join(", "),
    country:j.location_country_code||j.country,department:j.department,employment:j.employment_type,
    postedDate:j.posted_at,workplace:j.workplace_type||(j.is_remote?"remote":"")};
}

export async function collect({json,download,current,out,feeds}){
  const known=new Set();
  for(const [key,e] of Object.entries(feeds)){
    if(key.startsWith("extra_"))continue;
    if(e.held||!e.firms)throw Error("Incomplete employer lookup");
    const data=fs.readFileSync(out+"/state/"+key+".names");
    if(digest(data)!==e.firms)throw Error("Corrupt employer lookup");
    for(const n of JSON.parse(data))known.add(n);
  }
  const info=await json("https://huggingface.co/api/datasets/"+dataset+"?blobs=true");
  if(!/^[0-9a-f]{40}$/.test(info.sha))throw Error("Invalid source version");
  const base="https://huggingface.co/datasets/"+dataset+"/resolve/"+info.sha+"/";
  const m=await json(base+"data/manifests/current.json");
  const parts=Object.values(m.active.minimal.shards),date=m.active.as_of;
  if(!current(date)||parts.length!==m.active.shard_count||parts.length>128||
    !m.companies?.length||m.companies.length>10||!Number.isSafeInteger(m.totals.active_jobs)||
    new Set(parts.map(p=>p.path)).size!==parts.length)throw Error("Incomplete source manifest");
  const lookup=new Map();
  for(const path of m.companies){
    const meta=info.siblings.find(f=>f.rfilename===path);
    if(!/^data\/companies\/snapshot_date=\d{4}-\d\d-\d\d\/part-\d+\.parquet$/.test(path)||!meta?.lfs?.sha256)throw Error("Invalid employer file");
    const data=await download(base+path,meta.size,meta.lfs.sha256);
    for await(const row of readRows(data,["id","name","ats","slug"],undefined,true)){
      const id=String(row.id);
      lookup.set(id,lookup.has(id)?null:row);
    }
  }
  const candidates=new Map();
  let count=0,matched=0;
  const projection="company_id title apply_url posting_id location_city location_region country location_country_code last_seen_at department employment_type workplace_type is_remote posted_at".split(" ");
  for(const part of parts){
    if(!/^data\/active\/minimal\/current\/shard_\d+\.parquet$/.test(part.path)||!/^[a-f0-9]{64}$/.test(part.sha256))
      throw Error("Invalid job shard");
    const data=await download(base+part.path,part.bytes,part.sha256);
    for await(const j of readRows(data,projection)){
      count++;
      if(lookup.get(String(j.company_id)))matched++;
      const row=matchedJob(j,lookup,known,date);
      if(!row)continue;
      let id;
      try{id=identity(row.url)}catch{continue}
      candidates.set(id,row);
    }
  }
  if(count!==m.totals.active_jobs||matched<count*0.8)throw Error("Unexpected jobs or employer IDs");
  // Only candidates occupy memory. Scan compact published URL keys one provider at a time.
  for(const [key,e] of Object.entries(feeds)){
    const buf=fs.readFileSync(out+"/state/"+key+".bin");
    if(buf.length!==28*e.count||digest(buf)!==e.stateHash)throw Error("Corrupt provider state");
    for(let i=0;i<buf.length;i+=28)candidates.delete(buf.toString("hex",i,i+16));
  }
  const revision=digest(JSON.stringify(["employers-v1",info.sha,Object.values(feeds).map(e=>[e.stateHash,e.firms])]));
  console.log(count,"active rows examined,",candidates.size,"additional URLs");
  return {revision,date,rows:candidates.values()};
}