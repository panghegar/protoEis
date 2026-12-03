import {useEffect,useRef,useState,type FormEvent} from 'react';
import {api,API_BASE_URL} from '../services/api';
import {BirdAudioSource} from '../services/bird-preview';

type Status='identified'|'unknown'|'unresolved';
type Row={ordinal:number;startSeconds:number;endSeconds:number;species:string;commonName:string|null;confidence:number;status:string;displaySpecies:string|null;displayCommonName:string|null;displayConfidence:number|null;reviewStatus:Status;adminSpecies:string|null;adminCommonName:string|null;verifiedAt:string|null;reviewVersion:number;addedByAdmin:boolean};
type Group={key:string;species:string|null;commonName:string|null;status:Status;duration:number;detections:number;maxConfidence:number|null;rows:number;checked:number};
type Summary={total:number;checked:number;unresolved:number;speciesCount:number;duration:number;groups:Group[];totalGroups:number;page:number;limit:number};
type Page={items:Row[];total:number;page:number;limit:number};
type ReviewJob={id:string;audio:{name:string;size:number};audioExpiresAt:string|null;audioDeletedAt:string|null;simulation:boolean};
type Filters={query:string;species:string;status:string;confidence:string;checked:string};
const empty:Filters={query:'',species:'',status:'',confidence:'',checked:''};
const statusName=(status:Status)=>status==='identified'?'Spesies teridentifikasi':status==='unknown'?'Label unknown dari model':'Belum ada nama spesies';
const clock=(value:number)=>{const n=Math.round(value*100),seconds=Math.floor(n%6000/100),fraction=n%100;return String(Math.floor(n/6000)).padStart(2,'0')+':'+String(seconds).padStart(2,'0')+(fraction?'.'+String(fraction).padStart(2,'0'):'');};
const number=(value:number)=>new Intl.NumberFormat('id-ID',{maximumFractionDigits:2}).format(value);
const errorText=(e:unknown)=>e instanceof Error?e.message:'Permintaan belum berhasil.';

export default function BirdReview({job,token,canReview}:{job:ReviewJob;token:string;canReview:boolean}){
 const [detail,setDetail]=useState(false),[filters,setFilters]=useState<Filters>(empty),[page,setPage]=useState(0),[groupPage,setGroupPage]=useState(0),[sort,setSort]=useState('duration');
 const [summary,setSummary]=useState<Summary|null>(null),[rows,setRows]=useState<Page|null>(null),[revision,setRevision]=useState(0),[loading,setLoading]=useState(false),[error,setError]=useState('');
 const [busy,setBusy]=useState(false),[selectMode,setSelectMode]=useState(false),[selected,setSelected]=useState<number[]>([]),[exportPage,setExportPage]=useState(0);
 const [editing,setEditing]=useState<Row|null>(null),[names,setNames]=useState<{scientificName:string;commonName:string}[]>([]),[editError,setEditError]=useState('');
 const dialog=useRef<HTMLDialogElement>(null),heading=useRef<HTMLHeadingElement>(null);
 const [mediaBusy,setMediaBusy]=useState<number|null>(null),[media,setMedia]=useState<{ordinal:number;url:string;label:string}|null>(null);
 const source=useRef<BirdAudioSource|null>(null),alive=useRef(true);
 const audioLive=!job.audioDeletedAt&&!!job.audioExpiresAt&&new Date(job.audioExpiresAt).getTime()>Date.now();
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;source.current?.dispose();};},[]);
 useEffect(()=>()=>{if(media)URL.revokeObjectURL(media.url);},[media]);
 useEffect(()=>{let stopped=false;void api<Summary>(`/bird-jobs/${job.id}/review-summary?sort=${sort}&page=${groupPage}`,token).then(result=>{if(!stopped)setSummary(result);}).catch(e=>{if(!stopped)setError(errorText(e));});return()=>{stopped=true;};},[job.id,token,sort,groupPage,revision]);
 useEffect(()=>{
  if(!detail)return;let stopped=false;setLoading(true);setSelected([]);
  const query=new URLSearchParams({page:String(page),limit:'25'});for(const [key,value]of Object.entries(filters))if(value)query.set(key,value);
  void api<Page>(`/bird-jobs/${job.id}/review?${query}`,token).then(result=>{if(!stopped){setRows(result);if(!result.items.length&&page>0)setPage(0);}}).catch(e=>{if(!stopped)setError(errorText(e));}).finally(()=>{if(!stopped)setLoading(false);});
  return()=>{stopped=true;};
 },[job.id,token,detail,filters,page,revision]);
 useEffect(()=>{if(editing&&!dialog.current?.open)dialog.current?.showModal();if(!editing&&dialog.current?.open)dialog.current.close();},[editing]);
 function open(group?:Group){setFilters(group?{...empty,species:group.species||'',status:group.status}:empty);setPage(0);setSelected([]);setDetail(true);setTimeout(()=>heading.current?.focus(),0);}
 function filter(key:keyof Filters,value:string){setPage(0);setFilters(f=>({...f,[key]:value}));}
 function edit(row:Row){setEditing(row);setEditError('');setNames([{scientificName:row.adminSpecies||(row.reviewStatus==='identified'?row.displaySpecies:'')||'',commonName:row.adminCommonName||row.displayCommonName||''}]);}
 async function save(e:FormEvent){
  e.preventDefault();if(!editing||busy)return;setBusy(true);setEditError('');
  try{await api(`/bird-jobs/${job.id}/review/${editing.ordinal}`,token,{version:editing.reviewVersion,species:names});setEditing(null);setRevision(n=>n+1);setSelected([]);}
  catch(e){setEditError(errorText(e));}finally{setBusy(false);}
 }
 async function verify(items:Row[],value:boolean){
  if(!items.length||busy)return;
  if(!value&&!window.confirm(items[0].addedByAdmin?'Batalkan verifikasi? Koreksi nama akan dikosongkan. Baris tambahan tetap tersimpan dan kembali belum dicek.':'Batalkan verifikasi? Koreksi admin akan dikosongkan dan nama kembali ke prediksi model.'))return;
  setBusy(true);setError('');
  try{await api(`/bird-jobs/${job.id}/review/verify`,token,{rows:items.map(r=>({ordinal:r.ordinal,version:r.reviewVersion})),verified:value,...(!value?{confirmRestore:true}:{})});setSelected([]);setRevision(n=>n+1);}
  catch(e){setError(errorText(e));setRevision(n=>n+1);}finally{setBusy(false);}
 }
 async function exportExcel(){
  if(busy)return;setBusy(true);setError('');
  try{
   const response=await fetch(`${API_BASE_URL}/bird-jobs/${job.id}/xlsx?offset=${exportPage*10000}`,{headers:{Authorization:'Bearer '+token}});
   if(!response.ok){const body=await response.json().catch(()=>({}));throw Error(body.error||'Excel belum dapat diunduh.');}
   const url=URL.createObjectURL(await response.blob()),link=document.createElement('a');link.href=url;link.download=`hasil-${job.id.slice(0,8)}${(summary?.total||0)>10000?'-bagian-'+(exportPage+1):''}.xlsx`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }catch(e){setError(errorText(e));}finally{setBusy(false);}
 }
 async function clip(row:Row,download=false){
  if(mediaBusy!==null||!audioLive)return;setError('');setMediaBusy(row.ordinal);
  try{
   source.current??=new BirdAudioSource(job.audio.size,20*1024*1024,index=>api(`/bird-jobs/${job.id}/audio-part-ticket?index=${index}`,token));
   const blob=await source.current.clip(/\.mp3$/i.test(job.audio.name)?'mp3':'wav',row.startSeconds,row.endSeconds);
   if(!alive.current)return;const url=URL.createObjectURL(blob);
   if(download){const a=document.createElement('a');a.href=url;a.download=`potongan-${job.id.slice(0,8)}-${row.startSeconds}-${row.endSeconds}.wav`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
   else setMedia({ordinal:row.ordinal,url,label:`${clock(row.startSeconds)}–${clock(row.endSeconds)}`});
  }catch(e){if(alive.current)setError(errorText(e));}finally{if(alive.current)setMediaBusy(null);}
 }
 const shown=rows?.items||[],chosen=shown.filter(r=>selected.includes(r.ordinal));
 return <section className="bird-review" aria-label="Pengelompokan dan verifikasi hasil">
  <p className="review-retention">Audio dapat terhapus otomatis sesuai masa penyimpanan. Hasil identifikasi dan koreksi tetap tersimpan.</p>
  <div className="review-metrics">
   <div><span>Spesies teridentifikasi</span><strong>{summary?number(summary.speciesCount):'—'}</strong></div>
   <div><span>Durasi hasil teridentifikasi</span><strong>{summary?number(summary.duration)+' dtk':'—'}</strong></div>
   <div><span>Tanpa nama spesies</span><strong>{summary?number(summary.unresolved)+' baris':'—'}</strong></div>
   <div><span>Sudah dicek</span><strong>{summary?`${number(summary.checked)}/${number(summary.total)}`:'—'}</strong></div>
  </div>
  <p className="hint review-explanation">Nama prediksi model tampil jika skornya &gt;50%. Durasi per spesies dapat bertumpang tindih. Total durasi menghitung rentang yang sama sekali. Skor model bukan ukuran akurasi atau skor koreksi admin.</p>
  {!canReview&&<p className="hint">Akses baca. Admin dapat mengoreksi dan memverifikasi hasil.</p>}
  {error&&<div className="alert" role="alert">{error}<button type="button" aria-label="Tutup pesan pemeriksaan" onClick={()=>setError('')}>×</button></div>}
  {!detail?<>
   <div className="review-heading"><h3>Ringkasan per spesies</h3><label>Urutkan<select value={sort} onChange={e=>{setSort(e.target.value);setGroupPage(0);}}><option value="duration">Total durasi terbesar</option><option value="confidence">Skor model tertinggi</option><option value="count">Jumlah deteksi</option></select></label></div>
   <div className="bird-table-wrap"><table><thead><tr><th>Spesies / kelompok</th><th>Total durasi (dtk)</th><th>Jumlah deteksi (segmen)</th><th>Skor model tertinggi</th><th><span className="sr-only">Pemeriksaan</span></th></tr></thead><tbody>
    {summary?.groups.map(g=><tr key={g.key}><td><strong>{g.species&&g.status==='identified'?g.species:statusName(g.status)}</strong>{g.commonName&&<small>{g.commonName}</small>}</td><td>{number(g.duration)}</td><td>{number(g.detections)}</td><td>{g.maxConfidence===null?'—':number(g.maxConfidence*100)+'%'}</td><td><button className="secondary" onClick={()=>open(g)}>{g.status==='identified'?'Dengarkan':'Cek & beri nama'}</button></td></tr>)}
    {summary&&!summary.groups.length&&<tr><td colSpan={5}>Belum ada baris hasil.</td></tr>}
   </tbody></table></div>
   <div className="bird-pagination"><button className="secondary" disabled={!groupPage} onClick={()=>setGroupPage(p=>p-1)}>Sebelumnya</button><small>Halaman {groupPage+1} / {Math.max(1,Math.ceil((summary?.totalGroups||0)/10))}</small><button className="secondary" disabled={(groupPage+1)*10>=(summary?.totalGroups||0)} onClick={()=>setGroupPage(p=>p+1)}>Berikutnya</button></div>
   <div className="actions"><button className="primary" onClick={()=>open()}>Lihat semua hasil</button><button className="secondary" disabled={busy} onClick={()=>void exportExcel()}>Unduh hasil (Excel)</button></div>
  </>:<>
   <h3 tabIndex={-1} ref={heading}>Detail dan verifikasi hasil</h3>
   <div className="review-filters"><label>Cari spesies<input value={filters.query} placeholder="Nama ilmiah atau lokal" onChange={e=>filter('query',e.target.value)}/></label>
    <label>Status<select value={filters.status} onChange={e=>filter('status',e.target.value)}><option value="">Semua</option><option value="identified">Spesies teridentifikasi</option><option value="unknown">Label unknown dari model</option><option value="unresolved">Belum ada nama spesies</option></select></label>
    <label>Skor model<select value={filters.confidence} onChange={e=>filter('confidence',e.target.value)}><option value="">Semua</option><option value="low">≤50%</option><option value="medium">&gt;50% sampai &lt;80%</option><option value="high">≥80%</option></select></label>
    <label>Pengecekan<select value={filters.checked} onChange={e=>filter('checked',e.target.value)}><option value="">Semua</option><option value="no">Belum dicek</option><option value="yes">Sudah dicek</option></select></label>
   </div>
   {filters.species&&<p className="review-group">Kelompok: <strong>{filters.species}</strong> <button className="text-button" onClick={()=>filter('species','')}>Hapus filter spesies</button></p>}
   <div className="review-actions">{canReview&&<button className="secondary" disabled={busy} onClick={()=>{setSelectMode(v=>!v);setSelected([]);}}>{selectMode?'Selesai memilih':'Pilih beberapa baris'}</button>}<button className="primary" disabled={busy} onClick={()=>void exportExcel()}>Unduh semua hasil (Excel)</button></div>
   {selectMode&&canReview&&<div className="review-selection"><label><input type="checkbox" aria-label="Pilih semua baris halaman ini" checked={!!shown.length&&selected.length===shown.length} disabled={busy||loading} onChange={e=>setSelected(e.target.checked?shown.map(r=>r.ordinal):[])}/> Pilih halaman ini</label><span>{selected.length} baris dipilih</span><button className="secondary" disabled={!chosen.length||busy} onClick={()=>void verify(chosen,true)}>Tandai sudah dicek</button><button className="text-button" disabled={busy} onClick={()=>setSelected([])}>Batal pilih</button></div>}
   {media&&<div className="review-player"><span>Preview {media.label}</span><audio key={media.url} src={media.url} controls autoPlay aria-label={'Preview segmen '+media.label}/><button className="text-button" onClick={()=>setMedia(null)}>Tutup preview</button></div>}
   {!audioLive&&<p className="hint">Audio telah kedaluwarsa atau dibersihkan. Preview dan unduhan potongan tidak tersedia. Hasil tetap dapat diperiksa dan diekspor.</p>}
   {mediaBusy!==null&&<p role="status" className="hint">Menyiapkan potongan audio dari penyimpanan privat. Rekaman MP3 panjang dapat membutuhkan pembacaan beberapa bagian.</p>}
   {loading&&<p className="hint" role="status">Memuat hasil sesuai filter…</p>}
   <div className="bird-table-wrap" aria-busy={loading}><table><thead><tr>{selectMode&&canReview&&<th>Pilih</th>}<th>Status</th><th>Spesies</th><th>Waktu</th><th>Skor model</th><th>Preview</th><th>Terverifikasi</th></tr></thead><tbody>
    {shown.map(r=><tr key={r.ordinal}>{selectMode&&canReview&&<td><input type="checkbox" aria-label={'Pilih baris '+(r.ordinal+1)} checked={selected.includes(r.ordinal)} disabled={busy||loading} onChange={e=>setSelected(ids=>e.target.checked?[...ids,r.ordinal]:ids.filter(i=>i!==r.ordinal))}/></td>}
     <td><span className={'review-status '+r.reviewStatus}>{statusName(r.reviewStatus)}</span>{r.addedByAdmin&&<small>Tambahan admin</small>}</td>
     <td><div className="review-species"><div><strong>{r.displaySpecies&&r.reviewStatus==='identified'?r.displaySpecies:statusName(r.reviewStatus)}</strong>{r.displayCommonName&&<small>{r.displayCommonName}</small>}{r.adminSpecies&&r.verifiedAt&&<small>Koreksi admin</small>}</div>{canReview&&<button className="secondary" disabled={busy||loading} onClick={()=>edit(r)}>Edit</button>}</div></td>
     <td>{clock(r.startSeconds)}–{clock(r.endSeconds)}</td><td>{r.displayConfidence===null?'—':number(r.displayConfidence*100)+'%'}</td>
     <td><div className="review-audio-buttons"><button className="secondary" disabled={!audioLive||mediaBusy!==null||loading} onClick={()=>void clip(r)} aria-label={`Putar segmen ${clock(r.startSeconds)}–${clock(r.endSeconds)}`}>▶ Putar</button><button className="secondary" disabled={!audioLive||mediaBusy!==null||loading} onClick={()=>void clip(r,true)} aria-label={`Unduh potongan ${clock(r.startSeconds)}–${clock(r.endSeconds)}`}>↓</button></div></td>
     <td>{canReview?<input type="checkbox" aria-label={'Verifikasi baris '+(r.ordinal+1)} checked={!!r.verifiedAt} disabled={busy||loading} onChange={e=>void verify([r],e.target.checked)}/>:r.verifiedAt?'Sudah dicek':'Belum dicek'}</td>
    </tr>)}
    {!loading&&!shown.length&&<tr><td colSpan={selectMode&&canReview?7:6}>Tidak ada hasil yang sesuai filter.</td></tr>}
   </tbody></table></div>
   <div className="bird-pagination"><button className="secondary" disabled={page===0||loading} onClick={()=>setPage(p=>p-1)}>Sebelumnya</button><small>{rows?.total||0} baris sesuai filter · Halaman {page+1} / {Math.max(1,Math.ceil((rows?.total||0)/25))}</small><button className="secondary" disabled={loading||(page+1)*25>=(rows?.total||0)} onClick={()=>setPage(p=>p+1)}>Berikutnya</button></div>
   <button className="secondary review-back" onClick={()=>{setDetail(false);setSelected([]);setMedia(null);}}>Kembali ke ringkasan</button>
  </>}
  {(summary?.total||0)>10000&&<label className="review-export">Bagian Excel<select value={exportPage} onChange={e=>setExportPage(Number(e.target.value))}>{Array.from({length:Math.ceil((summary?.total||0)/10000)},(_,i)=><option key={i} value={i}>Bagian {i+1}</option>)}</select><small>Setiap file maksimal 10.000 baris. Unduh seluruh bagian untuk memperoleh semua hasil, termasuk prediksi asli, koreksi admin, dan status verifikasi.</small></label>}
  <dialog ref={dialog} className="review-dialog" onCancel={e=>{if(busy)e.preventDefault();else setEditing(null);}} aria-labelledby="review-edit-title"><form onSubmit={e=>void save(e)}>
   <h3 id="review-edit-title">Edit spesies</h3><p className="hint">Simpan untuk mengganti hasil utama dan menandai sudah dicek. Prediksi model asli tetap tersimpan di Excel.</p>
   {names.map((n,i)=><fieldset key={i}><legend>Spesies {i+1}</legend><label>Nama ilmiah<input required maxLength={300} value={n.scientificName} onChange={e=>setNames(old=>old.map((v,j)=>j===i?{...v,scientificName:e.target.value}:v))}/></label><label>Nama lokal / umum<input maxLength={300} value={n.commonName} onChange={e=>setNames(old=>old.map((v,j)=>j===i?{...v,commonName:e.target.value}:v))}/></label>{i>0&&<button type="button" className="text-button" disabled={busy} onClick={()=>setNames(old=>old.filter((_,j)=>j!==i))}>Hapus isian spesies {i+1}</button>}</fieldset>)}
   <button type="button" className="secondary" disabled={busy||names.length>=20} onClick={()=>setNames(old=>[...old,{scientificName:'',commonName:''}])}>＋ Tambah spesies pada waktu yang sama</button>
   {editError&&<p className="alert" role="alert">{editError}</p>}
   <div className="actions"><button className="primary" disabled={busy} type="submit">{busy?'Menyimpan…':'Simpan dan tandai sudah dicek'}</button><button className="secondary" type="button" disabled={busy} onClick={()=>setEditing(null)}>Batal</button></div>
  </form></dialog>
 </section>;
}
