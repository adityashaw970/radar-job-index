import {test} from "node:test";
import assert from "node:assert/strict";
import {permittedIp,publicLink,localTo} from "./site-reader.mjs";
import {inspectSite,parsePage,readBoard} from "./career-sites.mjs";
import {update,activeRows,schedule} from "./watch.mjs";
const site={host:"acme.org",names:["Acme"]};
const home="https://acme.org/",now=Date.parse("2026-12-01");
const role={title:"Junior AI Engineer",url:home+"jobs/9",company:"Acme"};
const ld=fields=>'<script type="application/ld+json">'+JSON.stringify({"@graph":[{"@type":"JobPosting",hiringOrganization:{name:"Acme"},datePosted:"2026-11-12",...role,...fields}]})+"</script>";
test("schedule keeps active and failed sites in rotation without starving unseen domains",()=>{
 const sites=Array.from({length:12},(_,i)=>({key:"a"+i,priority:i%4}));
 const state={a0:{next:now+1},a1:{next:now-1},a2:{next:now-1,live:[{}]}};
 const next=schedule(sites,state,now),keys=[];
 for(let item;(item=next());)keys.push(item.key);
 assert.equal(keys.length,11);assert.equal(keys[0],"a2");assert.ok(!keys.includes("a0"));assert.equal(new Set(keys).size,11);
});
test("only current structured jobs from the expected employer qualify",()=>{
 const parse=fields=>parsePage(site,home,ld(fields),now).jobs;
 assert.equal(parse({}).length,1);
 for(const x of [{datePosted:"2025-08-01"},{validThrough:"2026-10-01"},{url:"https://unrelated.org/jobs/12"},{title:"No open positions"},{hiringOrganization:{name:"Other"}}])assert.equal(parse(x).length,0);
});
test("discover a published board without loading unrelated links",async()=>{
 const pages=new Map([[home,"<title>Acme</title><a href='/careers'>Jobs</a><a href='https://unrelated.org'>Jobs</a>"],[home+"careers","<a href='https://jobs.lever.co/acme'>Open positions</a>"],["https://api.lever.co/v0/postings/acme?mode=json",JSON.stringify([{text:"SWE",hostedUrl:"https://jobs.lever.co/acme/123"}])]]);
 const result=await inspectSite(site,async(url,accept)=>{assert.ok(accept(new URL(url)));assert.ok(pages.has(url));return {url,body:pages.get(url)}},now);
 assert.equal(result.jobs.length,1);assert.equal(result.jobs[0].title,"SWE");assert.equal(result.complete,true);
});
test("failures have a short grace interval, successful empty responses clear listings, no placeholder rows",()=>{
 const original=update(null,{complete:true,jobs:[role]},now);
 const failed=update(original,null,now+100);
 assert.equal(activeRows({failed},now+200).size,1);
 assert.equal(activeRows({failed},now+3*86400000).size,0);
 assert.equal(activeRows({s:update(original,{complete:true,jobs:[]},now+100)},now+101).size,0);
 assert.equal(activeRows({s:update(null,null,now)},now).size,0);
});
test("public pages only and no redirects to an unrelated domain",()=>{
 for(const ip of ["127.0.0.1","10.1.0.5","169.254.169.254","192.168.1.6","::1","100.64.0.1"])assert.equal(permittedIp(ip),false);
 for(const bad of ["http://acme.org","https://acme.org:442/","https://acme.org/?token=a","https://127.0.0.1","https://foo.local","https://foo:bar@acme.org"])assert.throws(()=>publicLink(bad));
 assert.equal(localTo("acme.org",new URL("https://acme.org.bogus.org/")),false);
 assert.equal(localTo("acme.org",new URL("https://jobs.acme.org/")),true);
});