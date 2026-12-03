import {Prisma,type BirdSegment} from '../generated/prisma/client.js';
import {prisma} from '../config/prisma.js';
import {ApiError} from './jobs.js';

export const DISPLAY_CONFIDENCE=.5;
export type ReviewStatus='identified'|'unknown'|'unresolved';
export type ReviewRow=BirdSegment&{displaySpecies:string|null;displayCommonName:string|null;reviewStatus:ReviewStatus;displayConfidence:number|null};
export type ReviewFilters={query?:string;species?:string;status?:ReviewStatus;confidence?:'low'|'medium'|'high';checked?:'yes'|'no'};

// Keep low scores and the old no_detection output neutral until Syafiq confirms
// a bird-presence detector. They are never relabeled as unknown based on score.
function base(jobId:string){return Prisma.sql`WITH review AS (
 SELECT s.*,
 CASE WHEN "verifiedAt" IS NOT NULL AND "adminSpecies" IS NOT NULL THEN "adminSpecies"
      WHEN status='detected' AND confidence>${DISPLAY_CONFIDENCE} THEN species
      WHEN status='unknown' THEN 'unknown' ELSE NULL END AS "displaySpecies",
 CASE WHEN "verifiedAt" IS NOT NULL AND "adminSpecies" IS NOT NULL THEN "adminCommonName"
      WHEN status='detected' AND confidence>${DISPLAY_CONFIDENCE} THEN "commonName" ELSE NULL END AS "displayCommonName",
 CASE WHEN "verifiedAt" IS NOT NULL AND "adminSpecies" IS NOT NULL THEN 'identified'
      WHEN status='detected' AND confidence>${DISPLAY_CONFIDENCE} THEN 'identified'
      WHEN status='unknown' THEN 'unknown' ELSE 'unresolved' END AS "reviewStatus",
 CASE WHEN NOT "addedByAdmin" AND status='detected'
       AND ("adminSpecies" IS NULL OR "verifiedAt" IS NULL OR "adminSpecies"=species)
      THEN confidence ELSE NULL END AS "displayConfidence"
 FROM "BirdSegment" s WHERE "jobId"=${jobId}
 )`;}

function where(f:ReviewFilters){
 const conditions:Prisma.Sql[]=[Prisma.sql`TRUE`];
 if(f.query){const q='%'+f.query.replace(/[\\%_]/g,'\\$&')+'%';conditions.push(Prisma.sql`("displaySpecies" ILIKE ${q} OR "displayCommonName" ILIKE ${q})`);}
 if(f.species)conditions.push(Prisma.sql`"displaySpecies"=${f.species}`);
 if(f.status)conditions.push(Prisma.sql`"reviewStatus"=${f.status}`);
 if(f.checked)conditions.push(f.checked==='yes'?Prisma.sql`"verifiedAt" IS NOT NULL`:Prisma.sql`"verifiedAt" IS NULL`);
 if(f.confidence==='low')conditions.push(Prisma.sql`"displayConfidence"<=0.5`);
 if(f.confidence==='medium')conditions.push(Prisma.sql`"displayConfidence">0.5 AND "displayConfidence"<0.8`);
 if(f.confidence==='high')conditions.push(Prisma.sql`"displayConfidence">=0.8`);
 return Prisma.join(conditions,' AND ');
}

export async function reviewPage(jobId:string,filters:ReviewFilters,page=0,limit=25){
 const cte=base(jobId),filter=where(filters);
 const [items,count]=await prisma.$transaction([
  prisma.$queryRaw<ReviewRow[]>`${cte} SELECT * FROM review WHERE ${filter} ORDER BY "startSeconds",ordinal LIMIT ${limit} OFFSET ${page*limit}`,
  prisma.$queryRaw<{total:bigint}[]>`${cte} SELECT COUNT(*) AS total FROM review WHERE ${filter}`
 ],{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
 return {items,total:Number(count[0].total),page,limit};
}

type Group={key:string;species:string|null;commonName:string|null;status:ReviewStatus;duration:number;detections:bigint;maxConfidence:number|null;rows:bigint;checked:bigint};
export async function reviewSummary(jobId:string,sort:'duration'|'confidence'|'count'='duration',page=0){
 const cte=base(jobId),order=sort==='confidence'?Prisma.sql`"maxConfidence" DESC NULLS LAST`:sort==='count'?Prisma.sql`detections DESC`:Prisma.sql`duration DESC`;
 const [metrics,groups,totalGroups]=await prisma.$transaction([
  prisma.$queryRaw<{total:bigint;checked:bigint;unresolved:bigint;species:bigint;duration:number}[]>`${cte}
   SELECT COUNT(*) AS total,COUNT(*) FILTER(WHERE "verifiedAt" IS NOT NULL) AS checked,
   COUNT(*) FILTER(WHERE "reviewStatus"<>'identified') AS unresolved,
   COUNT(DISTINCT "displaySpecies") FILTER(WHERE "reviewStatus"='identified') AS species,
   COALESCE((SELECT SUM(w."endSeconds"-w."startSeconds") FROM
    (SELECT DISTINCT "startSeconds","endSeconds" FROM review WHERE "reviewStatus"='identified') w),0)::float8 AS duration FROM review`,
  prisma.$queryRaw<Group[]>`${cte}, windows AS (
   SELECT "reviewStatus", "displaySpecies",MIN("displayCommonName") AS "displayCommonName","startSeconds","endSeconds",
    MAX("displayConfidence") AS confidence,COUNT(*) AS rows,COUNT(*) FILTER(WHERE "verifiedAt" IS NOT NULL) AS checked
   FROM review GROUP BY "reviewStatus","displaySpecies","startSeconds","endSeconds"
  ) SELECT "reviewStatus"||':'||COALESCE("displaySpecies",'') AS key,"displaySpecies" AS species,
   MIN("displayCommonName") AS "commonName","reviewStatus" AS status,
   SUM("endSeconds"-"startSeconds")::float8 AS duration,COUNT(*) AS detections,
   MAX(confidence) AS "maxConfidence",SUM(rows)::bigint AS rows,SUM(checked)::bigint AS checked
   FROM windows GROUP BY "reviewStatus","displaySpecies"
   ORDER BY ${order},"reviewStatus","displaySpecies" NULLS FIRST LIMIT 10 OFFSET ${page*10}`,
  prisma.$queryRaw<{total:bigint}[]>`${cte} SELECT COUNT(*) AS total FROM
   (SELECT DISTINCT "reviewStatus","displaySpecies" FROM review) g`
 ],{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
 const m=metrics[0];
 return {total:Number(m.total),checked:Number(m.checked),unresolved:Number(m.unresolved),speciesCount:Number(m.species),duration:m.duration,
  groups:groups.map(g=>({...g,detections:Number(g.detections),rows:Number(g.rows),checked:Number(g.checked)})),totalGroups:Number(totalGroups[0].total),page,limit:10};
}

export async function lockReviewJob(tx:Prisma.TransactionClient,jobId:string,userId:string){
 const rows=await tx.$queryRaw<{status:string}[]>`SELECT status FROM "Job" WHERE id=${jobId} AND "ownerId"=${userId} AND kind='bird' FOR UPDATE`;
 if(!rows.length)throw new ApiError(404,'Identifikasi tidak ditemukan.');
 if(rows[0].status!=='completed')throw new ApiError(409,'Pemeriksaan tersedia setelah identifikasi selesai.');
}

export async function correctSegment(jobId:string,userId:string,ordinal:number,version:number,names:{scientificName:string;commonName?:string}[]){
 const seen=new Set(names.map(n=>n.scientificName.toLocaleLowerCase('id-ID')));
 if(seen.size!==names.length)throw new ApiError(400,'Nama spesies pada koreksi tidak boleh berulang.');
 const placeholders=new Set(['unknown','tidak ada deteksi','perlu pemeriksaan','jenis burung belum diketahui','suara burung tidak terdeteksi']);
 if([...seen].some(name=>placeholders.has(name)))throw new ApiError(400,'Masukkan nama ilmiah spesies. Label status tidak dapat dijadikan nama spesies.');
 return prisma.$transaction(async tx=>{
  await lockReviewJob(tx,jobId,userId);
  const row=await tx.birdSegment.findUnique({where:{jobId_ordinal:{jobId,ordinal}}});
  if(!row)throw new ApiError(404,'Baris hasil tidak ditemukan.');
  if(row.reviewVersion!==version)throw new ApiError(409,'Baris telah berubah. Muat ulang hasil sebelum menyimpan.');
  const now=new Date(),first=names[0];
  await tx.birdSegment.update({where:{jobId_ordinal:{jobId,ordinal}},data:{adminSpecies:first.scientificName,adminCommonName:first.commonName||null,verifiedAt:now,verifiedBy:userId,reviewVersion:{increment:1}}});
  if(names.length>1){
   const max=await tx.birdSegment.aggregate({where:{jobId},_max:{ordinal:true}});
   const next=(max._max.ordinal??-1)+1;
   if(next+names.length-2>999999)throw new ApiError(409,'Batas jumlah baris hasil tercapai.');
   await tx.birdSegment.createMany({data:names.slice(1).map((n,i)=>({jobId,ordinal:next+i,startSeconds:row.startSeconds,endSeconds:row.endSeconds,windowIndex:row.windowIndex,
    species:'',confidence:0,status:'admin_added',addedByAdmin:true,sourceOrdinal:row.ordinal,
    adminSpecies:n.scientificName,adminCommonName:n.commonName||null,verifiedAt:now,verifiedBy:userId,reviewVersion:1,evidence:'Tambahan admin'}))});
  }
  return {ok:true};
 });
}

export async function verifySegments(jobId:string,userId:string,items:{ordinal:number;version:number}[],verified:boolean){
 const ordinals=items.map(i=>i.ordinal);
 if(new Set(ordinals).size!==ordinals.length)throw new ApiError(400,'Daftar baris berulang.');
 return prisma.$transaction(async tx=>{
  await lockReviewJob(tx,jobId,userId);
  const rows=await tx.birdSegment.findMany({where:{jobId,ordinal:{in:ordinals}}});
  if(rows.length!==items.length)throw new ApiError(404,'Sebagian baris tidak ditemukan.');
  const versions=new Map(items.map(i=>[i.ordinal,i.version]));
  if(rows.some(r=>r.reviewVersion!==versions.get(r.ordinal)))throw new ApiError(409,'Sebagian baris telah berubah. Muat ulang hasil sebelum memeriksa lagi.');
  // Manual additions survive undo as unchecked, unnamed rows. They have no
  // model prediction to restore. The admin correction is cleared as requested.
  await tx.birdSegment.updateMany({where:{jobId,ordinal:{in:ordinals}},data:verified?
   {verifiedAt:new Date(),verifiedBy:userId,reviewVersion:{increment:1}}:
   {adminSpecies:null,adminCommonName:null,verifiedAt:null,verifiedBy:null,reviewVersion:{increment:1}}});
  return {ok:true,updated:rows.length};
 });
}
