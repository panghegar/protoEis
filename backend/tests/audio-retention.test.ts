import 'dotenv/config';
import {test,mock} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import {requireTestDatabase} from './test-database.js';
requireTestDatabase();
process.env.SUPABASE_URL='http://127.0.0.1:54321';
process.env.SUPABASE_SERVICE_ROLE_KEY='fixture-only';
const {prisma}=await import('../src/config/prisma.js');
const {default:app}=await import('../src/app.js');
const {audioStorage}=await import('../src/config/storage.js');
const {cleanupAudio,partPath}=await import('../src/services/bird.js');
const {AUDIO_RETENTION_MS,PENDING_AUDIO_RETENTION_MS}=await import('../src/services/audio-retention.js');
const DAY=86400000;
const migration=readFileSync(new URL('../prisma/migrations/202612040002_audio_retention_30_days/migration.sql',import.meta.url),'utf8');

test('Retention migration extends existing terminal audio without reviving deleted objects or renewing pending uploads',async()=>{
 await prisma.$transaction(async tx=>{
  // The migration runs against a transaction-local table, never other tests' jobs.
  await tx.$executeRaw`CREATE TEMP TABLE "Job" (id TEXT PRIMARY KEY,kind TEXT,status TEXT,"audioDeletedAt" TIMESTAMPTZ,"finishedAt" TIMESTAMPTZ,"createdAt" TIMESTAMPTZ,"audioExpiresAt" TIMESTAMPTZ) ON COMMIT DROP`;
  const end=new Date('2026-12-04T00:00:00Z'),created=new Date(end.getTime()-DAY),oldExpiry=new Date(end.getTime()+DAY);
  for(const [id,status,kind,deleted,finished,expiry] of [
   ['complete','completed','bird',null,end,oldExpiry],['failed','failed','bird',null,end,oldExpiry],
   ['cancelled','cancelled','bird',null,end,oldExpiry],['interrupted','interrupted','bird',null,end,oldExpiry],
   ['deleted','completed','bird',end,end,oldExpiry],['upload','uploading','bird',null,null,oldExpiry],
   ['queued','queued','bird',null,null,oldExpiry],['running','running','bird',null,null,oldExpiry],
   ['training','completed','training',null,end,oldExpiry],['longer','completed','bird',null,end,new Date(end.getTime()+40*DAY)],
   ['legacy','completed','bird',null,null,oldExpiry],['no-expiry','completed','bird',null,end,null],
  ] as const){await tx.$executeRaw`INSERT INTO pg_temp."Job" VALUES (${id},${kind},${status},${deleted},${finished},${created},${expiry})`;}
  await tx.$executeRawUnsafe(migration);
  const rows=await tx.$queryRaw<{id:string;audioExpiresAt:Date|null;audioDeletedAt:Date|null}[]>`SELECT id,"audioExpiresAt","audioDeletedAt" FROM pg_temp."Job"`;
  const expiry=(id:string)=>rows.find(r=>r.id===id)!.audioExpiresAt?.getTime();
  for(const id of ['complete','failed','cancelled','interrupted'])assert.equal(expiry(id),end.getTime()+30*DAY);
  for(const id of ['deleted','upload','queued','running','training'])assert.equal(expiry(id),oldExpiry.getTime());
  assert.equal(expiry('longer'),end.getTime()+40*DAY);
  assert.equal(expiry('legacy'),created.getTime()+30*DAY);
  assert.equal(expiry('no-expiry'),undefined);
  assert.equal(rows.find(r=>r.id==='deleted')!.audioDeletedAt!.getTime(),end.getTime());
 },{timeout:10000});
});

test('Audio remains previewable through day 29, expires at day 30, and all job endings use the same retention',async()=>{
 let ownerId='';const removed:string[]=[];
 const audio={name:'retention.wav',size:96044,wav:{channels:1,sampleRate:16000,bits:16,frames:48000,duration:3},hashes:['a'.repeat(64)]};
 mock.method(audioStorage!,'info',async()=>({data:{size:audio.size},error:null}));
 mock.method(audioStorage!,'createSignedUrl',async(path:string,seconds:number)=>{assert.ok(seconds>0&&seconds<=120);return {data:{signedUrl:'http://127.0.0.1:54321/private-fixture/'+path},error:null};});
 mock.method(audioStorage!,'remove',async(paths:string[])=>{removed.push(...paths);return {data:[],error:null};});
 try{
  assert.equal(AUDIO_RETENTION_MS,30*DAY);assert.equal(PENDING_AUDIO_RETENTION_MS,DAY);
  const user=await prisma.user.create({data:{email:randomUUID()+'@retention.local',password:'unused',name:'Retention fixture',role:'admin'}});ownerId=user.id;
  const token=jwt.sign({},process.env.JWT_SECRET!,{subject:ownerId,issuer:'eis-prototype',audience:'dashboard',expiresIn:'1h'});
  const post=(path:string,body:unknown,key=token)=>request(app).post('/api'+path).auth(key,{type:'bearer'}).send(body);
  const get=(path:string)=>request(app).get('/api'+path).auth(token,{type:'bearer'});
  const worker=(await post('/workers',{name:'Retention fixture'})).body;
  await prisma.worker.update({where:{id:worker.id},data:{capabilities:{bird_audio_version:1}}});
  async function create(){const r=await post('/bird-jobs',{workerId:worker.id,audio,mode:'simulation'});assert.equal(r.status,201,JSON.stringify(r.body));return r.body;}
  async function endJob(status:'completed'|'failed'){
   const j=await create();assert.ok(Math.abs(new Date(j.audioExpiresAt).getTime()-new Date(j.createdAt).getTime()-DAY)<2000,'Pending uploads retain their one-day reservation.');
   assert.equal((await post('/bird-jobs/'+j.id+'/finalize',{})).status,200);
   const claim=(await post('/worker/claim',{},worker.token)).body.job;assert.equal(claim.id,j.id);
   if(status==='completed')assert.equal((await post('/worker/bird-jobs/'+j.id+'/segments',{lease:claim.lease,segments:[{ordinal:0,startSeconds:0,endSeconds:3,species:'Contoh spesies A',confidence:.9}]},worker.token)).status,200);
   assert.equal((await post('/worker/bird-jobs/'+j.id+'/complete',{lease:claim.lease,status,message:'Fixture result'},worker.token)).status,200);
   return prisma.job.findUniqueOrThrow({where:{id:j.id}});
  }
  function thirtyDays(job:{finishedAt:Date|null;audioExpiresAt:Date|null}){assert.ok(job.finishedAt&&job.audioExpiresAt);assert.ok(Math.abs(job.audioExpiresAt.getTime()-job.finishedAt.getTime()-30*DAY)<2000);}
  const completed=await endJob('completed');thirtyDays(completed);thirtyDays(await endJob('failed'));
  const cancel=await create();assert.equal((await post('/jobs/'+cancel.id+'/cancel',{})).status,200);thirtyDays(await prisma.job.findUniqueOrThrow({where:{id:cancel.id}}));
  const now=new Date();
  async function aged(days:number,deleted=false){const finishedAt=new Date(now.getTime()-days*DAY);return prisma.job.create({data:{ownerId,workerId:worker.id,kind:'bird',status:'completed',config:{mode:'simulation'},audio,finishedAt,audioExpiresAt:new Date(finishedAt.getTime()+30*DAY),...(deleted?{audioDeletedAt:now}:{})}});}
  const twoDays=await aged(2),day29=await aged(29),day30=await aged(30),deleted=await aged(2,true);
  for(const j of [twoDays,day29])assert.equal((await get('/bird-jobs/'+j.id+'/audio-part-ticket?index=0')).status,200,'Audio must remain previewable beyond one day.');
  for(const j of [day30,deleted])assert.equal((await get('/bird-jobs/'+j.id+'/audio-part-ticket?index=0')).status,410,'Expired/deleted audio cannot receive a preview ticket.');
  await prisma.birdSegment.create({data:{jobId:day30.id,ordinal:0,startSeconds:0,endSeconds:3,species:'Saved prediction',confidence:.9}});
  await cleanupAudio(ownerId,25,now);
  assert.equal((await prisma.job.findUniqueOrThrow({where:{id:day29.id}})).audioDeletedAt,null,'Cleanup must preserve audio before its thirtieth day.');
  assert.ok(!removed.includes(partPath(day29,0)));
  assert.ok(removed.includes(partPath(day30,0)));
  assert.equal(await prisma.birdSegment.count({where:{jobId:day30.id}}),1,'Audio cleanup preserves identification results.');
  const interrupted=await prisma.job.create({data:{ownerId,workerId:worker.id,kind:'bird',status:'running',config:{mode:'simulation'},audio,leaseExpiresAt:new Date(Date.now()-1000),audioExpiresAt:new Date(Date.now()+DAY)}});
  await get('/bird-jobs');const ended=await prisma.job.findUniqueOrThrow({where:{id:interrupted.id}});assert.equal(ended.status,'interrupted');thirtyDays(ended);
  const revokeQueued=await prisma.job.create({data:{ownerId,workerId:worker.id,kind:'bird',status:'queued',config:{mode:'simulation'},audio,audioExpiresAt:new Date(Date.now()+DAY)}});
  const revokeRunning=await prisma.job.create({data:{ownerId,workerId:worker.id,kind:'bird',status:'running',config:{mode:'simulation'},audio,leaseExpiresAt:new Date(Date.now()+DAY),audioExpiresAt:new Date(Date.now()+DAY)}});
  const train=await prisma.job.create({data:{ownerId,workerId:worker.id,kind:'training',status:'queued',config:{}}});
  assert.equal((await post('/workers/'+worker.id+'/revoke',{})).status,200);
  for(const j of [revokeQueued,revokeRunning])thirtyDays(await prisma.job.findUniqueOrThrow({where:{id:j.id}}));
  const revokedTrain=await prisma.job.findUniqueOrThrow({where:{id:train.id}});assert.equal(revokedTrain.status,'cancelled');assert.equal(revokedTrain.audioExpiresAt,null);
 }finally{
  if(ownerId){await prisma.job.deleteMany({where:{ownerId}});await prisma.worker.deleteMany({where:{ownerId}});await prisma.user.deleteMany({where:{id:ownerId}});}
  mock.restoreAll();await prisma.$disconnect();
 }
});
