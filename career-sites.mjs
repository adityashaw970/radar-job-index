import {Parser} from "htmlparser2";
import {publicLink,localTo} from "./site-reader.mjs";
import {identity} from "./records.mjs";

const day=86400000;
const clean=(v,n=250)=>typeof v==="string"?v.replace(/\s+/g," ").trim().slice(0,n):"";
const canon=s=>clean(s).normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu,"");
const vacancy=/\b(?:no (?:current |open |available )?(?:jobs|vacancies|positions|openings)|no longer (?:available|accepting)|position (?:has been )?(?:closed|filled)|job (?:has )?expired|all jobs|talent (?:pool|community)|job alerts?|general application|open application|unsolicited application)\b/i;
const careers=/\b(?:careers?|jobs?|join(?: our team| us)|work (?:with|for) us|openings|open (?:roles|positions)|vacancies|employment|karriere|stellenangebote|empleos|recrutement|carrières|carreiras|trabalhe conosco|lavora con noi|recruitment|求人|採用)\b|招聘|채용|採用/i;
function date(value,end=false){
  if(!value)return 0;
  if(typeof value==="number")return value;
  return Date.parse(end&&/^\d{4}-\d\d-\d\d$/.test(value)?value+"T23:59:59.999Z":value);
}
function safe(raw,base){
  if(!raw||raw.startsWith("#"))return;
  try{return publicLink(raw,base)}catch{}
}
export function board(u){
  const h=u.hostname,first=u.pathname.split("/")[1];
  const code=u.pathname.startsWith("/embed/")?u.searchParams.get("for"):first;
  if(h.endsWith(".bamboohr.com")&&first==="careers")return ["bamboohr",u.origin+"/careers/list"];
  if(h.endsWith(".recruitee.com"))return ["recruitee",u.origin+"/api/offers/"];
  if(!/^[a-zA-Z0-9_-]{1,100}$/.test(code||""))return null;
  if(/^(job-)?boards(\.eu)?\.greenhouse\.io$/.test(h))return ["greenhouse","https://boards-api.greenhouse.io/v1/boards/"+code+"/jobs"];
  if(/^jobs(\.eu)?\.lever\.co$/.test(h))return ["lever","https://"+h.replace("jobs.","api.")+"/v0/postings/"+code+"?mode=json"];
  if(h==="jobs.ashbyhq.com")return ["ashby","https://jobs.ashbyhq.com/"+code];
  if(h==="careers.smartrecruiters.com"||h==="jobs.smartrecruiters.com")return ["smartrecruiters","https://api.smartrecruiters.com/v1/companies/"+code+"/postings?limit=100"];
  return null;
}

function valid(row,now,structured=false){
  const start=date(row.postedDate),end=date(row.deadline,true);
  if(!row.title||!row.company||vacancy.test(row.title)||!row.url||!Number.isFinite(start)||!Number.isFinite(end)||
      start>now||end&&end<=now||structured&&(!start||(!end&&start<now-45*day)))return;
  if(end)row.deadline=new Date(end).toISOString();
  if(start)row.postedDate=new Date(start).toISOString();
  return row;
}
function schema(obj,site,page,now){
  const org=clean(obj.hiringOrganization?.name);
  if(!org||!site.names.some(n=>canon(n)===canon(org)))return;
  const link=safe(obj.url||obj.mainEntityOfPage?.["@id"]||page,page);
  if(!link||(!localTo(site.host,link)&&!board(link))||link.pathname==="/")return;
  const loc=[].concat(obj.jobLocation||[])[0]?.address;
  const country=clean(loc?.addressCountry?.name||loc?.addressCountry);
  return valid({company:org,title:clean(obj.title),url:link.href,
    postedDate:obj.datePosted,deadline:obj.validThrough,employment:clean([].concat(obj.employmentType||[])[0]),
    location:clean([loc?.addressLocality,loc?.addressRegion,country].filter(Boolean).join(", ")),
    country,workplace:obj.jobLocationType==="TELECOMMUTE"?"remote":""},now,true);
}
export function parsePage(site,page,body,now){
  const links=new Map(),jobs=[],boards=new Map();
  let anchor=null,script=null,orgText="",bad=false,jobNodes=0;
  function inspect(raw,text){
    const u=safe(raw,page);
    if(!u||u.href===page)return;
    const b=board(u);
    if(b){boards.set(b[1],u.href);return}
    if(!localTo(site.host,u))return;
    const label=clean(text,90),path=u.pathname.replace(/[-_/]/g," ");
    if(!careers.test(label+" "+path)&&!/^jobs?\.|^careers?\./.test(u.hostname))return;
    if(/\.(pdf|png|jpe?g|zip|css|js|svg)$/i.test(u.pathname))return;
    const score=careers.test(label)?3:careers.test(path)?2:1;
    links.set(u.href,Math.max(score,links.get(u.href)||0));
  }
  function visit(o,depth=0){
    if(!o||typeof o!=="object"||depth>9)return;
    if(Array.isArray(o)){for(const v of o)visit(v,depth+1);return}
    if([].concat(o["@type"]).includes("JobPosting")){
      jobNodes++;
      const row=schema(o,site,page,now);
      if(row)jobs.push(row);
    }
    for(const k of ["@graph","itemListElement","item","mainEntity"])visit(o[k],depth+1);
  }
  const cards=[];
  let depth=0,card=null,field=null;
  new Parser({
    onopentag(tag,a){
      depth++;
      if(!card&&/^[\w-]{3,90}$/.test(a["data-job-id"]||""))card={depth,id:a["data-job-id"]};
      if(card){
        if(tag==="a"){
          const u=safe(a.href,page);
          if(u&&localTo(site.host,u)&&u.href!==page&&u.pathname.split(/[-/.]/).includes(card.id))card.url=u.href;
        }
        const labels=(a.class||"").split(/\s+/);
        const key=labels.some(c=>/^(?:job-display-name|job-title|job-name|posting-title)$/.test(c))?"title":
          labels.some(c=>/^(?:job-)?location$/.test(c))?"location":labels.includes("category")?"department":"";
        if(key)field={depth,key,value:""};
      }
      if(tag==="a")anchor={href:a.href,text:""};
      if(tag==="iframe"||tag==="script")inspect(a.src,"");
      if(tag==="script"&&/^application\/ld\+json/i.test(a.type||""))script="";
      if(tag==="meta"&&a.property==="og:site_name")orgText+=" "+clean(a.content);
    },
    ontext(t){
      if(field&&field.value.length<250)field.value+=t.slice(0,250);
      if(script!==null)script+=t;
      if(anchor&&anchor.text.length<100)anchor.text+=t.slice(0,100);
      if(orgText.length<10000&&script===null&&t.length<250)orgText+=" "+t;
    },
    onclosetag(tag){
      if(field?.depth===depth&&card){card[field.key]=clean(field.value);field=null}
      if(card?.depth===depth){cards.push(card);card=null}
      depth--;
      if(tag==="a"&&anchor){inspect(anchor.href,anchor.text);anchor=null}
      if(tag==="script"&&script!==null){
        try{visit(JSON.parse(script))}catch{if(/JobPosting/.test(script))bad=true}
        script=null;
      }
    }
  }).end(body);
  if(/domain (?:is )?for sale|buy this domain|this domain (?:is )?parked|sedoparking|domain has expired|verify you are human|captcha challenge/i.test(orgText))throw Error("Unavailable");
  if(careers.test(new URL(page).pathname.replace(/[-_/]/g," "))){
    for(const m of body.matchAll(/https:\/\/(?:jobs\.ashbyhq\.com|jobs\.lever\.co|(?:job-)?boards\.greenhouse\.io)\/[a-zA-Z0-9_-]{1,100}(?=\/)/g))inspect(m[0],"");
  }
  const title=canon(orgText.slice(0,250));
  const company=site.names.find(n=>canon(n).length>=3&&title.includes(canon(n)));
  if(company&&careers.test(new URL(page).pathname.replace(/[-_/]/g," "))){
    for(const {url,title,location,department} of cards){
      if(!url||!title||!location){bad=true;continue}
      const job=valid({company,url,title,location,department},now);
      if(job){jobs.push(job);jobNodes++}
    }
  }
  if(/^(?:jobexpired|positionclosed|jobnolongeravailable|vacancyclosed)/.test(title))jobs.length=0;
  if(jobs.length>1){
    // A listing page is not a direct application link for every job in a list.
    const distinct=jobs.filter(j=>j.url!==page);
    jobs.length=0;jobs.push(...distinct);
  }
  return {jobs,company,boards:[...boards.values()],bad,jobNodes,
    links:[...links].sort((a,b)=>b[1]-a[1]).map(x=>x[0])};
}
export function readBoard(raw,site,link,company,now){
  let data;
  if(link.hostname==="jobs.ashbyhq.com"){
    const json=raw.match(/window\.__appData\s*=\s*(\{[^\n]+\})\s*;?\s*\n/);
    if(!json)throw Error("Unreadable public job board");
    const page=JSON.parse(json[1]);
    const org=page.organization;
    if(canon(org?.name)!==canon(company)&&!localTo(site.host,publicLink(org?.publicWebsite)))throw Error("Employer mismatch");
    data=page.jobBoard.jobPostings.map(j=>{
      if(!/^[a-z0-9-]{36}$/i.test(j.id))throw Error("Invalid job");
      return {title:j.title,location:j.locationName,workplaceType:j.workplaceType,employmentType:j.employmentType,jobUrl:board(link)[1]+"/"+j.id}
    });
  }else data=JSON.parse(raw);
  if(link.hostname.endsWith(".bamboohr.com")&&Array.isArray(data?.result)){
    data=data.result.map(j=>({title:j.jobOpeningName,jobUrl:/^\d+$/.test(j.id)?link.origin+"/careers/"+j.id:null,
      department:j.departmentLabel,employmentType:j.employmentStatusLabel,isRemote:j.isRemote,
      location:[j.location?.city,j.location?.state].filter(Boolean).join(", ")}));
  }
  if(link.hostname.endsWith(".smartrecruiters.com")&&Array.isArray(data?.content)){
    if(data.totalFound!==data.content.length)throw Error("Incomplete listings");
    data=data.content.map(j=>({title:j.name,publishedAt:j.releasedDate,
      jobUrl:/^\d+$/.test(j.id)?"https://jobs.smartrecruiters.com/"+link.pathname.split("/")[1]+"/"+j.id:null,
      location:[j.location?.city,j.location?.region,j.location?.country].filter(Boolean).join(", ")}));
  }
  const rows=Array.isArray(data)?data:data?.jobs||data?.offers;
  if(!Array.isArray(rows)||rows.length>2500||data?.meta?.total>rows.length)throw Error("Incomplete board");
  const jobs=[];
  for(const j of rows){
    if(j.isListed===false||j.status==="closed")continue;
    const u=safe(j.absolute_url||j.hostedUrl||j.jobUrl||j.careers_url);
    const title=clean(j.title||j.text);
    if(!u||(!localTo(site.host,u)&&!localTo(link.hostname,u))||!title)throw Error("Invalid board entry");
    const loc=j.location?.name||j.categories?.location||j.location;
    const row=valid({company,title,url:u.href,location:clean(loc),department:clean(j.department||j.categories?.team),
      workplace:clean(j.workplaceType||j.workplace_type)||(j.isRemote?"remote":""),
      employment:clean(j.employmentType||j.categories?.commitment||j.employment_type_code),
      postedDate:j.publishedAt||j.first_published||j.createdAt||j.published_at,
      deadline:j.validThrough||j.expires_at},now);
    if(row)jobs.push(row);
  }
  return jobs;
}
export async function inspectSite(site,read,now,signal){
  const home=site.entry||"https://"+site.host+"/";
  let owner,checked=0;
  const jobs=new Map(),seen=new Set(),queue=[home];
  let complete=true,authoritative=false,career=false;
  while(queue.length&&checked<5){
    const raw=queue.shift();
    if(seen.has(raw))continue;
    seen.add(raw);checked++;
    const u=publicLink(raw),api=board(u);
    try{
      if(api&&owner){
        const {body}=await read(api[1],v=>v.origin===new URL(api[1]).origin,signal,2200000);
        const rows=readBoard(body,site,u,owner,now);
        for(const row of rows)jobs.set(identity(row.url),row);
        authoritative=true;career=true;continue;
      }
      if(!localTo(site.host,u))continue;
      const {url,body}=await read(raw,v=>localTo(site.host,v),signal,site.entry?2100000:1300000);
      seen.add(url);
      const page=parsePage(site,url,body,now);
      owner ||= page.company;
      if(page.bad)complete=false;
      if(page.jobNodes||page.links.length||page.boards.length)career=true;
      for(const row of page.jobs)jobs.set(identity(row.url),row);
      if(page.jobNodes)authoritative=true;
      queue.unshift(...page.boards.slice(0,2));
      if(!page.jobs.length&&!page.boards.length){
        const fresh=page.links.filter(x=>!seen.has(x)).slice(0,4);
        if(checked===1)queue.push(...fresh);else queue.unshift(...fresh);
      }
    }catch{
      if(raw===home)throw Error("Home unavailable");
      complete=false;
    }
  }
  return {jobs:[...jobs.values()],career,complete:authoritative&&complete&&!queue.some(v=>!seen.has(v))};
}