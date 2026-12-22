import {test} from "node:test";
import assert from "node:assert/strict";
import {identity,diffRow,project} from "./records.mjs";
test("URL identity and delta round trip",()=>{
  const row={url:"https://jobs.example/1",title:"Engineer",company:"Example"};
  const key=identity(row.url);
  assert.equal(identity(row.url+"/?utm_campaign=x"),key);
  assert.throws(()=>identity("http://jobs.example/1"));
  const a=new Map(),b=new Map(),c=new Map();
  assert.deepEqual(JSON.parse(diffRow(a,b,row)),row);
  b.set("removed","stale");
  assert.equal(diffRow(b,c,row),null);
  assert.deepEqual([...b.keys()],["removed"]);
  assert.equal(JSON.parse(diffRow(c,new Map(),{...row,title:"New"})).title,"New");
  assert.equal(project({is_stale:true}),null);
  assert.equal(project({...row,description:"not exported"}).description,undefined);
});
import {compare,deadlineBatch} from "./deadline.mjs";
test("common deadline batches leave edits, fixed dates, new jobs and closures explicit",()=>{
  const batch=deadlineBatch("successfactors",{snapshot:"2026-12-22"},"2026-12-23");
  assert.equal(batch.from,"2027-01-21T00:00:00.000Z");
  const job=(i,deadline,title="Engineer")=>({company:"Example",url:"https://example.org/"+i,title,deadline});
  const old=new Map(),next=new Map(),direct=new Map();
  for(const i of [1,2,3,4])diffRow(new Map(),old,job(i,batch.from));
  assert.equal(compare(old,next,job(1,new Date(batch.to)),batch),null);
  assert.equal(compare(old,next,job(2,batch.from),batch),null);
  assert.ok(compare(old,next,job(3,batch.to,"New title"),batch));
  assert.ok(compare(old,next,job(5,batch.to),batch));
  assert.equal(batch.fixed.length,1);
  assert.equal(batch.count,1);
  assert.deepEqual([...old.keys()],[identity(job(4).url)]);
  diffRow(new Map(),direct,job(1,batch.to));
  assert.equal(next.get(identity(job(1).url)),direct.get(identity(job(1).url)));
});

import {matchedJob} from "./employers.mjs";
test("supplement requires a matching company, ATS and tenant and recent evidence",()=>{
  const c={name:"Example",slug:"org",ats:"lever"};
  const db=new Map([["12",c]]);
  const row={company_id:12,posting_id:"lever:org/role",title:"Engineer",last_seen_at:"2026-12-19",apply_url:"https://example.org/job"};
  const match=(fields,known=[])=>matchedJob({...row,...fields},db,new Set(known),"2026-12-22");
  assert.equal(match({}).company,"Example");
  assert.equal(match({},["example"]),undefined);
  assert.equal(match({posting_id:"lever:org2/role"}),undefined);
  assert.equal(match({posting_id:"ashby:org/role"}),undefined);
  assert.equal(match({company_id:13}),undefined);
  assert.equal(match({last_seen_at:"2025-10-01"}),undefined);
});
