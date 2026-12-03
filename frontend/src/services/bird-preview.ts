// Preview reads private 20 MiB transfer parts on demand, with a two-part cache.
// Only a short MP3 fragment is decoded; long recordings are never decoded whole.
export type PartTicket=(index:number)=>Promise<{url:string;sha256:string}>;
const ascii=(bytes:Uint8Array,start:number,length:number)=>String.fromCharCode(...bytes.subarray(start,start+length));
type Frame={offset:number;length:number;start:number;duration:number};

export class BirdAudioSource{
 private parts=new Map<number,Uint8Array>();
 private frames:Frame[]=[];
 private cursor=0;
 private frameTime=0;
 private initialized=false;
 private stopped=new AbortController();
 constructor(public size:number,private chunkBytes:number,private ticket:PartTicket){}
 dispose(){this.stopped.abort();this.parts.clear();this.frames=[];}
 async read(start:number,end:number):Promise<Uint8Array>{
  if(start<0||end>this.size||end<start||end-start>2*this.chunkBytes)throw Error('Rentang preview audio tidak valid.');
  const result=new Uint8Array(end-start);
  for(let cursor=start;cursor<end;){
   const index=Math.floor(cursor/this.chunkBytes),offset=cursor%this.chunkBytes;
   let part=this.parts.get(index);
   if(!part){
    const {url,sha256}=await this.ticket(index);
    const response=await fetch(url,{signal:this.stopped.signal});
    if(!response.ok||!response.body)throw Error('Audio belum dapat diunduh. Periksa apakah masa penyimpanannya sudah berakhir.');
    const expected=Math.min(this.chunkBytes,this.size-index*this.chunkBytes),reader=response.body.getReader(),buffers:Uint8Array[]=[];
    let bytes=0;
    try{for(;;){const block=await reader.read();if(block.done)break;bytes+=block.value.length;if(bytes>expected)throw Error('Ukuran bagian audio melebihi metadata.');buffers.push(block.value);}}
    finally{await reader.cancel().catch(()=>{});}
    if(bytes!==expected)throw Error('Bagian audio tidak lengkap. Coba preview kembali.');
    part=new Uint8Array(bytes);let position=0;for(const buffer of buffers){part.set(buffer,position);position+=buffer.length;}
    const digest=await crypto.subtle.digest('SHA-256',part.slice().buffer);
    const actual=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
    if(actual!==sha256)throw Error('Checksum audio berbeda dari rekaman yang dianalisis. Preview dibatalkan.');
    this.parts.set(index,part);while(this.parts.size>2)this.parts.delete(this.parts.keys().next().value!);
   }else{this.parts.delete(index);this.parts.set(index,part);}
   const length=Math.min(end-cursor,part.length-offset);if(length<=0)throw Error('Bagian audio tidak sesuai metadata.');
   result.set(part.subarray(offset,offset+length),cursor-start);cursor+=length;
  }
  return result;
 }
 private async indexMp3(until:number){
  if(!this.initialized){
   const first=await this.read(0,Math.min(10,this.size));
   if(ascii(first,0,3)==='ID3'){
    if(first.length<10||first.subarray(6,10).some(v=>v>127))throw Error('Header MP3 tidak didukung untuk preview.');
    const length=(first[6]<<21)|(first[7]<<14)|(first[8]<<7)|first[9];
    this.cursor=10+length+((first[5]&16)?10:0);
   }
   this.initialized=true;
  }
  let skipped=0;
  while(this.frameTime<until&&this.cursor+4<=this.size){
   const h=await this.read(this.cursor,this.cursor+4),version=(h[1]>>3)&3,layer=(h[1]>>1)&3,rateIndex=(h[2]>>2)&3,bitIndex=(h[2]>>4)&15;
   if(h[0]!==255||(h[1]&224)!==224||version===1||layer!==1||rateIndex===3||!bitIndex||bitIndex===15){
    if(this.frames.length){if(this.size-this.cursor<512)break;throw Error('Frame MP3 tidak berurutan. Preview belum dapat dibentuk.');}
    if(++skipped>1024*1024)throw Error('Frame MP3 tidak ditemukan.');this.cursor++;continue;
   }
   const rates=[44100,48000,32000],sampleRate=rates[rateIndex]/(version===3?1:version===2?2:4);
   const bitrates=version===3?[0,32,40,48,56,64,80,96,112,128,160,192,224,256,320]:[0,8,16,24,32,40,48,56,64,80,96,112,128,144,160];
   const length=Math.floor((version===3?144000:72000)*bitrates[bitIndex]/sampleRate)+((h[2]>>1)&1),duration=(version===3?1152:576)/sampleRate;
   if(this.cursor+length>this.size)break;
   this.frames.push({offset:this.cursor,length,start:this.frameTime,duration});this.cursor+=length;this.frameTime+=duration;
  }
 }
 async clip(format:'wav'|'mp3',start:number,end:number):Promise<Blob>{
  if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start||end-start>3.01)throw Error('Rentang preview maksimal 3 detik.');
  if(format==='wav')return this.wav(start,end);
  await this.indexMp3(end+1);
  const from=this.frames.findIndex(f=>f.start+f.duration>Math.max(0,start-2));
  if(from<0)throw Error('Rentang MP3 tidak ditemukan.');
  let to=this.frames.findIndex(f=>f.start>=end+1);if(to<0)to=this.frames.length;
  const first=this.frames[from],last=this.frames[Math.max(from,to-1)];
  const bytes=await this.read(first.offset,last.offset+last.length),context=new AudioContext();
  try{
   const decoded=await context.decodeAudioData(bytes.slice().buffer);
   const offset=Math.max(0,Math.round((start-first.start)*decoded.sampleRate));
   const frames=Math.round((end-start)*decoded.sampleRate);
   if(decoded.length-offset<frames-decoded.sampleRate*.12)throw Error('Potongan MP3 belum lengkap. Coba kembali atau gunakan WAV.');
   const channels=decoded.numberOfChannels,data=new Uint8Array(frames*channels*2),view=new DataView(data.buffer);
   const samples=Array.from({length:channels},(_,i)=>decoded.getChannelData(i));
   for(let i=0;i<frames;i++)for(let c=0;c<channels;c++){
    const value=Math.max(-1,Math.min(1,samples[c][offset+i]||0));view.setInt16((i*channels+c)*2,Math.round(value*(value<0?32768:32767)),true);
   }
   return waveBlob(data,channels,decoded.sampleRate,16);
  }finally{await context.close();}
 }
 private async wav(start:number,end:number){
  const header=await this.read(0,12),v=new DataView(header.buffer);
  if(ascii(header,0,4)!=='RIFF'||ascii(header,8,4)!=='WAVE'||v.getUint32(4,true)+8!==this.size)throw Error('Header WAV tidak valid.');
  let offset=12,channels=0,sampleRate=0,bits=0,dataOffset=0,dataSize=0,steps=0;
  while(offset+8<=this.size&&steps++<4096){
   const block=await this.read(offset,offset+8),n=new DataView(block.buffer).getUint32(4,true),kind=ascii(block,0,4);
   if(offset+8+n>this.size)throw Error('Isi WAV terpotong.');
   if(kind==='fmt '){
    if(n<16||n>65536)throw Error('Format WAV tidak valid.');
    const format=await this.read(offset+8,offset+8+n),f=new DataView(format.buffer);let encoding=f.getUint16(0,true);
    if(encoding===65534&&n>=40)encoding=f.getUint16(24,true);
    channels=f.getUint16(2,true);sampleRate=f.getUint32(4,true);bits=f.getUint16(14,true);
    if(encoding!==1||![1,2].includes(channels)||![8,16,24,32].includes(bits)||sampleRate<8000||sampleRate>192000)throw Error('Preview membutuhkan WAV PCM yang didukung.');
   }
   if(kind==='data'){dataOffset=offset+8;dataSize=n;if(channels)break;}
   offset+=8+n+n%2;
  }
  if(!channels||!dataOffset)throw Error('Data WAV tidak ditemukan.');
  const align=channels*bits/8,first=Math.round(start*sampleRate)*align,last=Math.min(dataSize,Math.round(end*sampleRate)*align);
  if(first>=last)throw Error('Rentang preview melebihi audio.');
  return waveBlob(await this.read(dataOffset+first,dataOffset+last),channels,sampleRate,bits);
 }
}

export function waveBlob(data:Uint8Array,channels:number,sampleRate:number,bits:number){
 const header=new ArrayBuffer(44),view=new DataView(header);
 const string=(offset:number,value:string)=>{for(let i=0;i<value.length;i++)view.setUint8(offset+i,value.charCodeAt(i));};
 string(0,'RIFF');view.setUint32(4,36+data.length,true);string(8,'WAVE');string(12,'fmt ');view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,channels,true);view.setUint32(24,sampleRate,true);view.setUint32(28,sampleRate*channels*bits/8,true);view.setUint16(32,channels*bits/8,true);view.setUint16(34,bits,true);string(36,'data');view.setUint32(40,data.length,true);
 return new Blob([header,data.slice().buffer],{type:'audio/wav'});
}
