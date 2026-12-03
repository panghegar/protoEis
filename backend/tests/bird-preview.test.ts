import {test,mock} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {BirdAudioSource,waveBlob} from '../../frontend/src/services/bird-preview.js';

test('WAV preview reads across private parts and preserves only the requested PCM samples',async()=>{
 const sampleRate=16000,frames=sampleRate*7.5,data=new Uint8Array(frames*2),values=new DataView(data.buffer);
 for(let i=0;i<frames;i++)values.setInt16(i*2,i%30000,true);
 const original=new Uint8Array(await waveBlob(data,1,sampleRate,16).arrayBuffer()),chunk=64000,calls:number[]=[];
 mock.method(globalThis,'fetch',async(input:string|URL|Request)=>{const i=Number(String(input).split('/').pop());calls.push(i);return new Response(original.slice(i*chunk,Math.min(original.length,(i+1)*chunk)));});
 const source=new BirdAudioSource(original.length,chunk,async index=>({url:'https://fixture.invalid/'+index,sha256:createHash('sha256').update(original.slice(index*chunk,(index+1)*chunk)).digest('hex')}));
 try{
  const clip=new Uint8Array(await (await source.clip('wav',3,6)).arrayBuffer());
  assert.equal(clip.length,44+sampleRate*3*2);assert.equal(new DataView(clip.buffer).getUint32(40,true),sampleRate*3*2);
  assert.deepEqual(clip.slice(44),data.slice(sampleRate*3*2,sampleRate*6*2));
  const tail=await source.clip('wav',6,7.5);assert.equal(tail.size,44+sampleRate*1.5*2);
  assert.ok(calls.length<10,'Parts are reused rather than fetched per PCM sample.');
  await assert.rejects(()=>source.clip('wav',0,4),/maksimal 3 detik/);
 }finally{source.dispose();mock.restoreAll();}
});

test('Preview rejects truncated private parts instead of playing incorrect audio',async()=>{
 mock.method(globalThis,'fetch',async()=>new Response(new Uint8Array(10)));
 const source=new BirdAudioSource(100,100,async()=>({url:'https://fixture.invalid/0',sha256:'a'.repeat(64)}));
 try{await assert.rejects(()=>source.read(0,12),/tidak lengkap/);}finally{source.dispose();mock.restoreAll();}
});

test('Preview verifies that stored bytes match the recording analyzed by the model',async()=>{
 mock.method(globalThis,'fetch',async()=>new Response(new Uint8Array(100)));
 const source=new BirdAudioSource(100,100,async()=>({url:'https://fixture.invalid/0',sha256:'a'.repeat(64)}));
 try{await assert.rejects(()=>source.read(0,12),/Checksum audio berbeda/);}finally{source.dispose();mock.restoreAll();}
});
