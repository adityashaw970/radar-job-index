import { createHash } from 'node:crypto';
import { parquetMetadataAsync, parquetReadObjects } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';

export const digest = data => createHash("sha256").update(data).digest("hex");
export function identity(raw) {
  const u=new URL(raw);
  if (u.protocol!=="https:"||u.port||u.username||u.password||u.href.length>4000||
    !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname)||/\.(local|localhost|internal)$/i.test(u.hostname))throw Error("Invalid public URL");
  for(const key of [...u.searchParams.keys()])if(/^(utm_.*|gh_src|ref|source|lever-source)$/i.test(key))u.searchParams.delete(key);
  u.searchParams.sort();
  u.pathname=u.pathname.replace(/\/+$/,"");
  if(!u.hash.startsWith("#/"))u.hash="";
  return digest(u.href).slice(0,32);
}
export function project(j,key){
  if(j.is_stale)return null;
  const url=/^http:\/\/(?:job-)?boards(?:\.eu)?\.greenhouse\.io\//i.test(j.url)?"https:"+j.url.slice(5):
    /^https:\/\//i.test(j.url)?j.url:j.apply_url||j.url;
  return {title:j.title,company:j.company?.trim()||"Employer not listed",url,
    atsId:key==="paylocity"?j.ats_id:undefined,website:j.company_website,
    location:j.location,country:j.country_iso,workplace:j.workplace_type||(j.is_remote===true?"remote":""),
    employment:j.employment_type,department:j.department,experience:j.experience,
    postedDate:j.posted_at,deadline:j.application_deadline};
}
export async function* readRows(buffer,columns,expected,companies=false){
  const file={byteLength:buffer.length,async slice(a,b=buffer.length){
    return buffer.buffer.slice(buffer.byteOffset+a,buffer.byteOffset+b);
  }};
  const metadata=await parquetMetadataAsync(file);
  if(!Number(metadata.num_rows)||(expected!=null&&Number(metadata.num_rows)!==expected))throw Error("Unexpected row count");
  const available=columns.filter(k=>metadata.schema.some(s=>s.name===k));
  if(companies?available.length!==columns.length:!available.includes("title")||(!available.includes("url")&&!available.includes("apply_url")))throw Error("Missing job columns");
  let rowStart=0;
  for(const g of metadata.row_groups){
    const rowEnd=rowStart+Number(g.num_rows);
    const rows=await parquetReadObjects({file,metadata,compressors,columns:available,rowStart,rowEnd});
    if(rows.length!==rowEnd-rowStart)throw Error("Short row group");
    yield* rows;
    rowStart=rowEnd;
  }
  if(rowStart!==Number(metadata.num_rows))throw Error("Truncated file");
}
export const columns="url apply_url title company company_website country_iso location is_remote employment_type department posted_at experience workplace_type is_stale application_deadline".split(" ");
export function diffRow(old,next,job){
  if(!job?.title?.trim()||!job.company?.trim())throw Error("Missing job identity");
  const id=identity(job.url);
  if(next.has(id))return;
  const line=JSON.stringify(job,(_,v)=>typeof v==="bigint"?String(v):v);
  const fp=digest(line).slice(0,24);
  const changed=old.get(id)!==fp;
  old.delete(id);next.set(id,fp);
  return changed?line:null;
}