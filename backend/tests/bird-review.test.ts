import 'dotenv/config';
import {test,mock} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {inflateRawSync} from 'node:zlib';
import jwt from 'jsonwebtoken';
import request from 'supertest';

import {requireTestDatabase} from './test-database.js';
requireTestDatabase();
process.env.SUPABASE_URL='http://127.0.0.1:54321';process.env.SUPABASE_SERVICE_ROLE_KEY='fixture-only';
const {prisma}=await import('../src/config/prisma.js');
const {default:app}=await import('../src/app.js');
const {audioStorage}=await import('../src/config/storage.js');
const sign=(id:string)=>jwt.sign({},process.env.JWT_SECRET!,{subject:id,issuer:'eis-prototype',audience:'dashboard',expiresIn:'1h'});
function workbookSheet(bytes:Buffer){
 let offset=0;while(bytes.readUInt32LE(offset)===0x04034b50){
  const method=bytes.readUInt16LE(offset+8),size=bytes.readUInt32LE(offset+18),nameLength=bytes.readUInt16LE(offset+26),extraLength=bytes.readUInt16LE(offset+28);
  const name=bytes.subarray(offset+30,offset+30+nameLength).toString(),start=offset+30+nameLength+extraLength,body=bytes.subarray(start,start+size);
  if(name==='xl/worksheets/sheet1.xml')return (method===8?inflateRawSync(body):body).toString();offset=start+size;
 }throw Error('Result worksheet missing.');
}

test('Bird review enforces admin ownership, retains predictions, handles undo/additions, counts unique time, filters and exports',async()=>{
 const users:string[]=[];
 mock.method(audioStorage!,'createSignedUrl',async(path:string,seconds:number)=>{assert.ok(seconds>0&&seconds<=120);return {data:{signedUrl:'http://127.0.0.1:54321/fixture/'+path},error:null};});
 try{
  async function user(role:string){const u=await prisma.user.create({data:{name:'Review fixture',email:randomUUID()+'@review.local',password:'unused',role}});users.push(u.id);return u;}
  const admin=await user('admin'),viewer=await user('viewer'),foreign=await user('admin');
  const token=sign(admin.id),viewerToken=sign(viewer.id),foreignToken=sign(foreign.id);
  const worker=await prisma.worker.create({data:{ownerId:admin.id,name:'Review fixture',tokenHash:'unused'}});
  const job=await prisma.job.create({data:{ownerId:admin.id,workerId:worker.id,kind:'bird',status:'completed',config:{mode:'inference',model:{id:'fixture'}},audio:{name:'test.wav',size:240044,wav:{channels:1,sampleRate:16000,bits:16,frames:120000,duration:7.5},hashes:['a'.repeat(64)]},audioExpiresAt:new Date(Date.now()+86400000)}});
  await prisma.birdSegment.createMany({data:[
   {jobId:job.id,ordinal:0,windowIndex:0,startSeconds:0,endSeconds:3,species:'Species A',commonName:'Bird A',confidence:.9},
   {jobId:job.id,ordinal:1,windowIndex:0,startSeconds:0,endSeconds:3,species:'Species B',confidence:.7},
   {jobId:job.id,ordinal:2,windowIndex:1,startSeconds:3,endSeconds:6,species:'Hidden at exactly fifty',confidence:.5},
   {jobId:job.id,ordinal:3,windowIndex:2,startSeconds:6,endSeconds:7.5,species:'Tidak ada deteksi',confidence:0,status:'no_detection'},
   {jobId:job.id,ordinal:4,windowIndex:1,startSeconds:3,endSeconds:6,species:'unknown',confidence:.2,status:'unknown'}
  ]});
  const get=(path:string,key=token)=>request(app).get('/api'+path).auth(key,{type:'bearer'});
  const post=(path:string,body:unknown,key=token)=>request(app).post('/api'+path).auth(key,{type:'bearer'}).send(body);
  const root='/bird-jobs/'+job.id;
  assert.equal((await request(app).get('/api'+root+'/review')).status,401);
  assert.equal((await get(root+'/review',foreignToken)).status,404);
  assert.equal((await get('/bird/config')).body.canReview,true);
  assert.equal((await get('/bird/config',viewerToken)).body.canReview,false);
  assert.equal((await post(root+'/review/0',{version:0,species:[{scientificName:'Denied'}]},viewerToken)).status,403);
  assert.equal((await post(root+'/review/0',{version:0,species:[{scientificName:'Denied'}]},foreignToken)).status,404);
  const initial=await get(root+'/review-summary');assert.equal(initial.status,200,JSON.stringify(initial.body));
  assert.equal(initial.body.total,5);assert.equal(initial.body.checked,0);assert.equal(initial.body.speciesCount,2);assert.equal(initial.body.duration,3);
  assert.equal(initial.body.groups.find((g:{species:string})=>g.species==='Species A').duration,3);
  assert.equal(initial.body.groups.find((g:{species:string})=>g.species==='Species B').duration,3);
  const list=await get(root+'/review?limit=2&page=1');assert.equal(list.body.total,5);assert.equal(list.body.items.length,2);
  const all=(await get(root+'/review')).body.items;
  assert.equal(all.find((r:{ordinal:number})=>r.ordinal===2).displaySpecies,null,'Exactly 50% must not expose a species name.');
  assert.equal(all.find((r:{ordinal:number})=>r.ordinal===3).reviewStatus,'unresolved','No score is not proof of no birds.');
  assert.equal(all.find((r:{ordinal:number})=>r.ordinal===4).reviewStatus,'unknown','Only explicit model unknown is retained.');
  assert.equal((await get(root+'/review?query=Hidden')).body.total,0);
  assert.equal((await get(root+'/review?query='+encodeURIComponent("' OR 1=1 --"))).body.total,0);
  assert.equal((await get(root+'/review?status=identified')).body.total,2);
  assert.equal((await get(root+'/review?status=unresolved')).body.total,2);
  assert.equal((await get(root+'/review?confidence=medium')).body.total,1);
  assert.equal((await get(root+'/review?confidence=high')).body.total,1);
  assert.equal((await get(root+'/review?confidence=low')).body.total,1);
  assert.equal((await get(root+'/review-summary?sort=confidence')).status,200);
  assert.equal((await get(root+'/review-summary?sort=count')).status,200);
  assert.equal((await post(root+'/review/0',{version:0,species:[{scientificName:'unknown'}]})).status,400,'A status label cannot create a falsely identified species.');
  assert.equal((await post(root+'/review/0',{version:0,species:[{scientificName:'Species C',commonName:'Nama lokal C'}]})).status,200);
  let row=await prisma.birdSegment.findUniqueOrThrow({where:{jobId_ordinal:{jobId:job.id,ordinal:0}}});
  assert.equal(row.species,'Species A');assert.equal(row.confidence,.9);assert.equal(row.adminSpecies,'Species C');assert.equal(row.verifiedBy,admin.id);
  let shown=(await get(root+'/review')).body.items.find((r:{ordinal:number})=>r.ordinal===0);
  assert.equal(shown.displaySpecies,'Species C');assert.equal(shown.displayConfidence,null,'Model score must not be reassigned to a corrected species.');
  assert.equal((await get(root+'/review?checked=yes')).body.total,1);
  const excel=await get(root+'/xlsx').buffer(true).parse((res,cb)=>{const chunks:Buffer[]=[];res.on('data',c=>chunks.push(Buffer.from(c)));res.on('end',()=>cb(null,Buffer.concat(chunks)));});
  assert.equal(excel.status,200);const sheet=workbookSheet(excel.body);
  assert.match(sheet,/Prediksi oleh admin/);assert.match(sheet,/Prediksi model/);assert.match(sheet,/Species A/);assert.match(sheet,/Species C/);assert.match(sheet,/Sudah dicek/);assert.ok(!sheet.includes('<f>'));
  assert.match(sheet,/<c r="C4"[^>]*><is><t[^>]*>Belum ada nama spesies<\/t>/,'A low score is not exported as an identified main result.');
  assert.match(sheet,/Hidden at exactly fifty/,'The raw prediction remains in its separate provenance column.');
  const {birdWorkbook}=await import('../src/services/bird-xlsx.js');
  const demo=workbookSheet(birdWorkbook('demo.wav',[row],job.id,true,{}));
  assert.match(demo,/SIMULASI/);assert.match(demo,/Prediksi oleh admin/);assert.match(demo,/Species C/);assert.match(demo,/Species A/);
  assert.equal((await post(root+'/review/verify',{rows:[{ordinal:0,version:1}],verified:false})).status,400);
  assert.equal((await post(root+'/review/verify',{rows:[{ordinal:0,version:1}],verified:false,confirmRestore:true})).status,200);
  row=await prisma.birdSegment.findUniqueOrThrow({where:{jobId_ordinal:{jobId:job.id,ordinal:0}}});
  assert.equal(row.adminSpecies,null);assert.equal(row.adminCommonName,null);assert.equal(row.verifiedAt,null);assert.equal(row.species,'Species A');
  assert.equal((await post(root+'/review/0',{version:1,species:[{scientificName:'Stale'}]})).status,409);
  assert.equal((await post(root+'/review/0',{version:2,species:[{scientificName:'Species D'},{scientificName:'Species E'}]})).status,200);
  let added=await prisma.birdSegment.findFirstOrThrow({where:{jobId:job.id,addedByAdmin:true}});
  assert.equal(added.species,'');assert.equal(added.adminSpecies,'Species E');assert.equal(added.sourceOrdinal,0);
  assert.equal((await get(root+'/review-summary')).body.duration,3,'A third simultaneous species cannot add time.');
  assert.equal((await get(root+'/review-summary')).body.total,6);
  assert.equal((await post(root+'/review/verify',{rows:[{ordinal:added.ordinal,version:1}],verified:false,confirmRestore:true})).status,200);
  added=await prisma.birdSegment.findUniqueOrThrow({where:{jobId_ordinal:{jobId:job.id,ordinal:added.ordinal}}});
  assert.equal(added.adminSpecies,null);assert.equal(added.verifiedAt,null);assert.equal((await get(root+'/review-summary')).body.total,6,'Undo cannot delete manually-added rows.');
  const before=await prisma.birdSegment.findUniqueOrThrow({where:{jobId_ordinal:{jobId:job.id,ordinal:1}}});
  assert.equal((await post(root+'/review/verify',{rows:[{ordinal:0,version:0},{ordinal:1,version:before.reviewVersion}],verified:true})).status,409);
  assert.equal((await prisma.birdSegment.findUniqueOrThrow({where:{jobId_ordinal:{jobId:job.id,ordinal:1}}})).verifiedAt,null,'A stale batch is atomic.');
  assert.equal((await post(root+'/review/verify',{rows:[{ordinal:1,version:0},{ordinal:2,version:0}],verified:true})).status,200);
  const racing=await Promise.all([post(root+'/review/1',{version:1,species:[{scientificName:'Race 1'}]}),post(root+'/review/1',{version:1,species:[{scientificName:'Race 2'}]})]);
  assert.deepEqual(racing.map(r=>r.status).sort(),[200,409]);
  assert.equal((await get(root+'/audio-part-ticket?index=0')).status,200);
  assert.equal((await get(root+'/audio-part-ticket?index=1')).status,400);
  assert.equal((await get(root+'/audio-part-ticket?index=0',foreignToken)).status,404);
  await prisma.job.update({where:{id:job.id},data:{audioDeletedAt:new Date()}});
  assert.equal((await get(root+'/audio-part-ticket?index=0')).status,410);
  assert.equal((await get(root+'/review-summary')).status,200);assert.equal((await get(root+'/xlsx')).status,200,'Audio removal preserves corrections and exports.');
 }finally{
  await prisma.job.deleteMany({where:{ownerId:{in:users}}});await prisma.worker.deleteMany({where:{ownerId:{in:users}}});await prisma.user.deleteMany({where:{id:{in:users}}});mock.restoreAll();await prisma.$disconnect();
 }
});
