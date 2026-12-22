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