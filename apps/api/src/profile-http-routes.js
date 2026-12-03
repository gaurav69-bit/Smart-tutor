import { createAvailabilityService } from './tutor-availability-service.js';
import express from 'express';
import {profileSessionContext} from './profile-session-adapter.js';
import {createTutorProfileService} from './tutor-profile-service.js';
import {createProfilePhotoService} from './profile-photo-service.js';
import {authenticateProfileUser} from './profile-session-adapter.js';
const errors={FORBIDDEN:403,VALIDATION_ERROR:400,INVALID_IMAGE:400,NOT_FOUND:404,SERVICE_UNAVAILABLE:503};
const sendError=(res,status,code)=>res.status(status).json({error:{code,message:({FORBIDDEN:'Access denied',NOT_FOUND:'Not found',INVALID_IMAGE:'Invalid image',VALIDATION_ERROR:'Invalid input',SERVICE_UNAVAILABLE:'Service unavailable',INVALID_ORIGIN:'Request not allowed',RATE_LIMITED:'Please try again later',JSON_REQUIRED:'JSON required',INVALID_MULTIPART:'Invalid photo upload'})[code]||'Invalid request'}});
const fail=code=>Object.assign(new Error(code),{code});
const id=value=>{if(typeof value!=='string'||!/^\d+$/.test(value)||!Number.isSafeInteger(Number(value))||Number(value)<1)throw fail('VALIDATION_ERROR');return Number(value);};
const query=req=>Object.fromEntries(Object.entries(req.query).map(([k,v])=>[k,['subject','page','limit'].includes(k)?id(v):v]));
// Strict single-file multipart envelope, bounded by express.raw before parsing.
// Use bytes for the file; reject additional parts, malformed headers and ambiguous boundaries.
function parsePhoto(req){
  const type=req.headers['content-type']||'';
  const m=/^multipart\/form-data;\s*boundary=(?:"([A-Za-z0-9'()+_,.\/:=?-]{1,70})"|([A-Za-z0-9'()+_,.\/:=?-]{1,70}))$/i.exec(type);
  if(!m||!Buffer.isBuffer(req.body))throw fail('INVALID_IMAGE');
  const boundary=m[1]||m[2],bytes=req.body;
  const start=Buffer.from('--'+boundary+'\r\n'),end=Buffer.from('\r\n--'+boundary+'--\r\n'),endNoCrlf=Buffer.from('\r\n--'+boundary+'--');
  if(!bytes.subarray(0,start.length).equals(start))throw fail('INVALID_IMAGE');
  const tail=bytes.subarray(-end.length).equals(end)?end:bytes.subarray(-endNoCrlf.length).equals(endNoCrlf)?endNoCrlf:null;
  if(!tail)throw fail('INVALID_IMAGE');
  const split=bytes.indexOf('\r\n\r\n',start.length);
  if(split<0||split-start.length>2048)throw fail('INVALID_IMAGE');
  const headers=bytes.subarray(start.length,split).toString('latin1').split('\r\n');
  if(headers.length!==2)throw fail('INVALID_IMAGE');
  const disposition=headers.find(x=>/^content-disposition:/i.test(x));
  const mime=headers.find(x=>/^content-type:/i.test(x))?.slice(13).trim().toLowerCase();
  if(!disposition||!/^content-disposition:\s*form-data;\s*name="file";\s*filename="[^"\r\n]{1,255}"$/i.test(disposition)||!['image/jpeg','image/png','image/webp'].includes(mime))throw fail('INVALID_IMAGE');
  const data=bytes.subarray(split+4,bytes.length-tail.length);
  if(data.indexOf(Buffer.from('\r\n--'+boundary))!==-1||data.length>3*1024*1024||!data.length)throw fail('INVALID_IMAGE');
  return {data,mime};
}
export function mountProfileRoutes(app,db,{allowedOrigin,checkRateLimit,includeAvailability = false}){
  if(!allowedOrigin||typeof checkRateLimit!=='function')throw Error('Trusted profile configuration required');
  const profiles=createTutorProfileService(db,{authenticateUser:authenticateProfileUser});
  const photos=createProfilePhotoService(db,{authenticateUser:authenticateProfileUser});
  const guard=async(req,res,next)=>{
    res.set('Cache-Control','no-store');res.set('X-Content-Type-Options','nosniff');
    if(req.method!=='GET'&&req.headers.origin!==allowedOrigin)return sendError(res,403,'INVALID_ORIGIN');
    if(req.method==='PATCH'&&!req.is('application/json'))return sendError(res,415,'JSON_REQUIRED');
    if(!await checkRateLimit('profile:'+req.method+':'+req.route.path,req.ip||'unknown',req.method==='POST'?10:60))return sendError(res,429,'RATE_LIMITED');
    next();
  };
  const wrap=fn=>async(req,res,next)=>{
    try{const result=await fn(req,profileSessionContext(req.headers.cookie));if(result?.data&&Buffer.isBuffer(result.data))return res.type(result.mime).send(result.data);return res.json(result);}
    catch(e){if(errors[e.code])return sendError(res,errors[e.code],e.code);next(e);}
  };
  app.get('/api/subjects',guard,wrap(()=>profiles.listSubjects()));
  app.get('/api/tutors',guard,wrap(req=>profiles.listTutors(query(req))));
  const availability = includeAvailability ? createAvailabilityService(db) : null;
  app.get('/api/tutors/:id',guard,wrap(async req => {
    const tutor = await profiles.getTutor(id(req.params.id));
    if (!availability) return tutor;
    const now = Date.now();
    const slots = await availability.listPublic(tutor.id, {
      starts_at: new Date(now).toISOString(),
      ends_at: new Date(now + 30 * 24 * 60 * 60_000).toISOString()
    });
    return { ...tutor, availability: slots };
  }));
  app.get('/api/profile',guard,wrap((_req,ctx)=>profiles.getProfile(ctx)));
  app.patch('/api/profile',guard,wrap((req,ctx)=>profiles.updateProfile(ctx,req.body)));
  app.post('/api/profile/photo',guard,express.raw({type:'multipart/form-data',limit:3*1024*1024+4096}),wrap((req,ctx)=>{const photo=parsePhoto(req);return photos.upload(ctx,photo.data,photo.mime);}));
  app.get('/api/profile/photo',guard,wrap((_req,ctx)=>photos.getOwn(ctx)));
  app.get('/api/users/:id/photo',guard,wrap(req=>photos.getPublic(id(req.params.id))));
}
