import {digest,identity,diffRow} from "./records.mjs";

const day=86400000;
const horizon=snapshot=>new Date((Math.floor(Date.parse(snapshot)/day)+30)*day).toISOString();

// A platform may roll a common date on many jobs. Treat the move as a
// candidate only. Prove each record matches the previous fingerprint when
// the date is switched back. All other changes travel as ordinary upserts.
export function deadlineBatch(key,prior,snapshot){
  if(key!=="successfactors"||!prior)return null;
  const from=horizon(prior.snapshot),to=horizon(snapshot);
  if(to<=from)return null;
  return {from,to,count:0,fixed:[]};
}
export function compare(old,next,job,batch){
  if(!batch)return diffRow(old,next,job);
  const previous=old.get(identity(job.url));
  const line=diffRow(old,next,job);
  if(line===undefined)return;
  if(!line){
    // Reassert jobs which keep the old date after a bulk move.
    if(String(job.deadline instanceof Date?job.deadline.toISOString():job.deadline)===batch.from)
      batch.fixed.push(JSON.stringify(job,(_,v)=>typeof v==="bigint"?String(v):v));
    return null;
  }
  if(previous&&line.includes('"deadline":"'+batch.to+'"')){
    const restored=line.replace('"deadline":"'+batch.to+'"','"deadline":"'+batch.from+'"');
    if(digest(restored).slice(0,24)===previous){batch.count++;return null}
  }
  return line;
}
