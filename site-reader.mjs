import https from 'node:https';
import {lookup} from 'node:dns/promises';
import {setTimeout as wait} from 'node:timers/promises';
import {getDomain} from 'tldts';
import ip from 'ipaddr.js';
import robots from 'robots-parser';

const agent="RadarJobIndex";
const ua=agent+"/1.0 (+https://github.com/adityashaw970/radar-job-index)";
const suffix=host=>getDomain(host,{allowPrivateDomains:true});
export function publicLink(raw,base){
  const u=new URL(raw,base);
  if(u.protocol!=="https:"||u.port||u.username||u.password||u.href.length>1500||
    !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(u.hostname)||!suffix(u.hostname)||
    /(?:^|\.)(?:internal|test|local|localhost|invalid|onion|example|example\.com|github\.io|github\.com|facebook\.com|linkedin\.com|instagram\.com|youtube\.com|twitter\.com|x\.com|blogspot\.com|wordpress\.com|bit\.ly|google\.com|sites\.google\.com|azurewebsites\.net|amazonaws\.com|vercel\.app|netlify\.app|pages\.dev)$/.test(u.hostname)||
    /(?:^|\/)(?:login|auth|sign-?in|register|logout|unsubscribe|account|apply)(?:\/|$)/i.test(u.pathname)||
    [...u.searchParams.keys()].some(k=>/token|session|secret|password|auth|code|key|email|signature|redirect|returnurl/i.test(k)))throw Error("Not a public page");
  u.hash="";
  for(const k of [...u.searchParams.keys()])if(/^utm_|^ref$|^source$|^gh_src$/i.test(k))u.searchParams.delete(k);
  return u;
}
export function localTo(host,u){
  return !!suffix(host)&&suffix(host)===suffix(u.hostname);
}
export function permittedIp(addr){
  const v=ip.process(addr);
  return v.kind()==="ipv4"&&v.range()==="unicast";
}
export function reader(budget){
  const rules=new Map(),next=new Map();
  async function get(u,max,signal,delay=700){
    if(signal.aborted||budget.remaining<=0||budget.requests--<=0)throw Error("Budget reached");
    const at=Math.max(Date.now(),next.get(u.hostname)||0);
    next.set(u.hostname,at+delay);
    if(at>Date.now())await wait(at-Date.now(),null,{signal});
    // Do not resolve a second time after checking the destination.
    const answers=await lookup(u.hostname,{family:4,all:true});
    if(!answers.length||!answers.every(a=>permittedIp(a.address)))throw Error("Non-public address");
    return new Promise((resolve,reject)=>{
      const req=https.get(u,{agent:false,signal:AbortSignal.any([signal,AbortSignal.timeout(8500)]),family:4,
        lookup(_host,_options,cb){cb(null,answers[0].address,4)},
        headers:{"User-Agent":ua,"Accept":"text/html, application/ld+json, application/json, text/plain, */*;q=0.1","Accept-Encoding":"identity"}
      },res=>{
        const {statusCode:status,headers}=res;
        if(status!==200){res.destroy();resolve({status,headers});return}
        if(Number(headers["content-length"])>max||!/(?:html|json|text\/plain|xml)/i.test(headers["content-type"]||"")){
          res.destroy();reject(Error("Unexpected page type or size"));return;
        }
        const chunks=[];let n=0;
        res.on("data",b=>{
          budget.remaining-=b.length;
          if((n+=b.length)>max||budget.remaining<0){res.destroy(Error("Page limit"));return}
          chunks.push(b);
        }).on("error",reject).on("end",()=>{
          if(!res.complete||!n)return reject(Error("Incomplete response"));
          resolve({status,headers,body:Buffer.concat(chunks,n).toString("utf8")});
        });
      });
      req.on("error",reject);
    })
  }
  async function policy(origin,signal){
    const url=origin+"/robots.txt";
    let target=new URL(url);
    for(let n=0;n<3;n++){
      const res=await get(target,512000,signal);
      if([404,410].includes(res.status))return robots(url,"");
      if(res.status===200){
        if(/^\s*<(?:!doctype|html)/i.test(res.body))throw Error("No readable policy");
        return robots(url,res.body);
      }
      if(![301,302,307,308].includes(res.status)||!res.headers.location)break;
      const redir=publicLink(res.headers.location,target);
      if(!localTo(target.hostname,redir)||redir.pathname!=="/robots.txt")break;
      target=redir;
    }
    throw Error("Policy unavailable");
  }
  return async function read(raw,allow,signal,max=1300000){
    let u=publicLink(raw);
    for(let n=0;n<4;n++){
      if(!allow(u))throw Error("Unrelated host");
      if(!rules.has(u.origin))rules.set(u.origin,policy(u.origin,signal));
      const rule=await rules.get(u.origin);
      if(rule.isAllowed(u.href,agent)!==true)throw Error("Disallowed");
      const delay=Math.max(700,1000*(rule.getCrawlDelay(agent)||0));
      if(delay>8000)throw Error("Slow site");
      const res=await get(u,max,signal,delay);
      if([301,302,303,307,308].includes(res.status)&&res.headers.location){
        u=publicLink(res.headers.location,u);continue;
      }
      if(res.status!==200)throw Error("Page unavailable");
      return {url:u.href,body:res.body};
    }
    throw Error("Redirect limit");
  }
}