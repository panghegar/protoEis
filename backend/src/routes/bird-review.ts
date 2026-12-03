import {Router} from 'express';
import {z} from 'zod';
import {prisma} from '../config/prisma.js';
import {requireUser,requireAdmin,type AuthRequest} from '../middleware/auth.js';
import {ApiError} from '../services/jobs.js';
import {audioOf,partPath,requireLiveAudio,requireAudioStorage} from '../services/bird.js';
import {correctSegment,reviewPage,reviewSummary,verifySegments} from '../services/bird-review.js';

const router=Router(),id=z.string().uuid(),ordinal=z.coerce.number().int().min(0).max(999999);
const filters=z.object({page:z.coerce.number().int().min(0).max(40000).default(0),limit:z.coerce.number().int().min(1).max(100).default(25),query:z.string().trim().max(200).optional(),species:z.string().trim().max(300).optional(),status:z.enum(['identified','unknown','unresolved']).optional(),confidence:z.enum(['low','medium','high']).optional(),checked:z.enum(['yes','no']).optional()}).strict();
async function owned(jobId:string,userId:string){
 const job=await prisma.job.findFirst({where:{id:jobId,ownerId:userId,kind:'bird'}});
 if(!job)throw new ApiError(404,'Identifikasi tidak ditemukan.');return job;
}
router.get('/bird-jobs/:id/review',requireUser,async(req:AuthRequest,res)=>{
 const job=await owned(id.parse(req.params.id),req.userId!);
 const {page,limit,...filter}=filters.parse(req.query);
 res.json({...await reviewPage(job.id,filter,page,limit),simulation:(job.config as {mode?:string}).mode!=='inference'});
});
router.get('/bird-jobs/:id/review-summary',requireUser,async(req:AuthRequest,res)=>{
 const job=await owned(id.parse(req.params.id),req.userId!);
 const query=z.object({sort:z.enum(['duration','confidence','count']).default('duration'),page:z.coerce.number().int().min(0).max(100000).default(0)}).strict().parse(req.query);
 res.json(await reviewSummary(job.id,query.sort,query.page));
});
router.post('/bird-jobs/:id/review/verify',requireUser,requireAdmin,async(req:AuthRequest,res)=>{
 const b=z.object({rows:z.array(z.object({ordinal:ordinal,version:z.number().int().nonnegative()}).strict()).min(1).max(100),verified:z.boolean(),confirmRestore:z.boolean().optional()}).strict().parse(req.body);
 if(!b.verified&&b.confirmRestore!==true)throw new ApiError(400,'Konfirmasikan pembatalan dan pengembalian prediksi model.');
 res.json(await verifySegments(id.parse(req.params.id),req.userId!,b.rows,b.verified));
});
router.post('/bird-jobs/:id/review/:ordinal',requireUser,requireAdmin,async(req:AuthRequest,res)=>{
 const b=z.object({version:z.number().int().nonnegative(),species:z.array(z.object({scientificName:z.string().trim().min(1).max(300),commonName:z.string().trim().max(300).optional()}).strict()).min(1).max(20)}).strict().parse(req.body);
 res.json(await correctSegment(id.parse(req.params.id),req.userId!,ordinal.parse(req.params.ordinal),b.version,b.species));
});
// Private direct-to-Storage media reads. No audio bytes are routed through
// Vercel; the browser requests only the parts needed for a preview.
router.get('/bird-jobs/:id/audio-part-ticket',requireUser,async(req:AuthRequest,res)=>{
 const job=await owned(id.parse(req.params.id),req.userId!);requireLiveAudio(job);
 const {index}=z.object({index:z.coerce.number().int().min(0).max(34)}).strict().parse(req.query);
 const audio=audioOf(job);if(index>=audio.hashes.length)throw new ApiError(400,'Bagian audio tidak tersedia.');
 const seconds=Math.max(1,Math.min(120,Math.floor((job.audioExpiresAt!.getTime()-Date.now())/1000)));
 const {data,error}=await requireAudioStorage().createSignedUrl(partPath(job,index),seconds);
 if(error||!data?.signedUrl)throw new ApiError(502,'Gagal menyiapkan preview audio.');
 res.json({url:data.signedUrl,expiresIn:seconds,sha256:audio.hashes[index]});
});
export default router;
