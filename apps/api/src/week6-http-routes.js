// ST-118 candidate HTTP boundary. Explicit opt-in; never trusts caller identity.
import express from 'express';
import {profileSessionContext,authenticateProfileUser} from './profile-session-adapter.js';
import {createSchedulingService} from './scheduling-service.js';
import {createResourceService} from './resource-service.js';
import {createResourceFileService,verifyResourceFileReady} from './resource-file-service.js';
const codes={VALIDATION_ERROR:400,INVALID_FILE:400,FORBIDDEN:403,NOT_FOUND:404,CONFLICT:409,SERVICE_UNAVAILABLE:503};
const error=(res,status,code)=>res.status(status).json({error:{code,message:({VALIDATION_ERROR:'Invalid input',INVALID_FILE:'Invalid file',FORBIDDEN:'Access denied',NOT_FOUND:'Not found',CONFLICT:'State or scheduling conflict',SERVICE_UNAVAILABLE:'Service unavailable',INVALID_ORIGIN:'Request not allowed',RATE_LIMITED:'Please try again later',JSON_REQUIRED:'JSON required'})[code]||'Invalid request'}});
const fail=()=>Object.assign(new Error('Invalid input'),{code:'VALIDATION_ERROR'});
const id=v=>{if(typeof v!=='string'||!/^\d+$/.test(v)||!Number.isSafeInteger(Number(v))||Number(v)<1)throw fail();return Number(v);};
function body(req){if(!req.body||typeof req.body!=='object'||Array.isArray(req.body)||Buffer.isBuffer(req.body))throw fail();return req.body;}
function query(req){return Object.fromEntries(Object.entries(req.query).map(([k,v])=>{if(typeof v!=='string')throw fail();return [k,['subject_id','tutor_id','page','limit'].includes(k)?id(v):v];}));}
export function mountWeek6Routes(app,db,{allowedOrigin,checkRateLimit,authenticateAdmin,inspectPdf,storage,clock=Date.now}={}){
 if(!allowedOrigin||typeof checkRateLimit!=='function'||typeof authenticateAdmin!=='function')throw Error('Trusted Week 6 configuration required');
 const options={authenticateUser:authenticateProfileUser,authenticateAdmin,clock};
 const scheduling=createSchedulingService(db,options);
 const resources=createResourceService(db,{...options,verifyFileReady:verifyResourceFileReady});
 const files=createResourceFileService(db,{...options,inspectPdf,storage});
 const guard=async(req,res,next)=>{
  res.set('Cache-Control','no-store');res.set('X-Content-Type-Options','nosniff');
  if(req.method!=='GET'&&req.headers.origin!==allowedOrigin)return error(res,403,'INVALID_ORIGIN');
  if(!await checkRateLimit('week6:'+req.method+':'+req.route.path,req.ip||'unknown',req.method==='GET'?60:15))return error(res,429,'RATE_LIMITED');
  next();
 };
 const json=(req,res,next)=>req.is('application/json')?next():error(res,415,'JSON_REQUIRED');
 const wrap=fn=>async(req,res,next)=>{try{
  const result=await fn(req,profileSessionContext(req.headers.cookie));
  if(Buffer.isBuffer(result?.data)){res.set('Content-Disposition','attachment');return res.type(result.mime).send(result.data);}
  return res.json(result);
 }catch(e){if(codes[e?.code])return error(res,codes[e.code],e.code);next(e);}};
 app.post('/api/admin/booking-requests/:id/assign',guard,json,wrap((r,c)=>scheduling.assign(c,id(r.params.id),body(r))));
 app.post('/api/sessions/:id/changes',guard,json,wrap((r,c)=>scheduling.requestChange(c,id(r.params.id),body(r))));
 app.post('/api/admin/sessions/:id/changes/:changeId/review',guard,json,wrap((r,c)=>scheduling.reviewChange(c,id(r.params.id),id(r.params.changeId),body(r))));
 app.post('/api/admin/sessions/:id/complete',guard,json,wrap((r,c)=>scheduling.complete(c,id(r.params.id),body(r))));
 app.get('/api/resources',guard,wrap((r,c)=>resources.list(c,query(r))));
 app.post('/api/resources',guard,json,wrap((r,c)=>resources.createDraft(c,body(r))));
 app.get('/api/resources/:id',guard,wrap((r,c)=>resources.get(c,id(r.params.id))));
 app.post('/api/resources/:id/views',guard,json,wrap((r,c)=>resources.get(c,id(r.params.id),{recordView:true})));
 app.patch('/api/resources/:id',guard,json,wrap((r,c)=>resources.update(c,id(r.params.id),body(r))));
 app.post('/api/resources/:id/publish',guard,json,wrap((r,c)=>resources.publish(c,id(r.params.id),body(r).version)));
 app.post('/api/resources/:id/delete',guard,json,wrap((r,c)=>resources.remove(c,id(r.params.id),body(r).version)));
 app.put('/api/resources/:id/file',guard,express.raw({type:['application/pdf','image/png','image/jpeg','image/webp'],limit:3*1024*1024}),wrap((r,c)=>files.upload(c,id(r.params.id),id(r.headers['x-resource-version']),r.body,r.headers['content-type'])));
 app.post('/api/resources/:id/uploads',guard,json,wrap((r,c)=>files.beginPdf(c,id(r.params.id),body(r).version,body(r))));
 app.post('/api/resources/:id/uploads/:intent/finish',guard,json,wrap((r,c)=>files.finishPdf(c,id(r.params.id),body(r).version,r.params.intent)));
 app.get('/api/resources/:id/file',guard,wrap((r,c)=>files.download(c,id(r.params.id))));
}
