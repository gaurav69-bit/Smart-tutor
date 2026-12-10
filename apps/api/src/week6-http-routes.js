// ST-118 candidate HTTP boundary. Explicit opt-in; never trusts caller identity.
import express from 'express';
import {createStudentBookingService} from './student-booking-service.js';
import {profileSessionContext,authenticateProfileUser} from './profile-session-adapter.js';
import {createSchedulingService} from './scheduling-service.js';
import {createResourceService} from './resource-service.js';
import {createResourceFileService,verifyResourceFileReady} from './resource-file-service.js';
const codes={AUTH_REQUIRED:401,RECENT_AUTH_REQUIRED:428,VALIDATION_ERROR:400,INVALID_FILE:400,FORBIDDEN:403,NOT_FOUND:404,CONFLICT:409,SERVICE_UNAVAILABLE:503};
const error=(res,status,code)=>res.status(status).json({error:{code,message:({AUTH_REQUIRED:'Sign in required',RECENT_AUTH_REQUIRED:'Confirm your identity',VALIDATION_ERROR:'Invalid input',INVALID_FILE:'Invalid file',FORBIDDEN:'Access denied',NOT_FOUND:'Not found',CONFLICT:'State or scheduling conflict',SERVICE_UNAVAILABLE:'Service unavailable',INVALID_ORIGIN:'Request not allowed',RATE_LIMITED:'Please try again later',JSON_REQUIRED:'JSON required'})[code]||'Invalid request'}});
const fail=()=>Object.assign(new Error('Invalid input'),{code:'VALIDATION_ERROR'});
const id=v=>{if(typeof v!=='string'||!/^\d+$/.test(v)||!Number.isSafeInteger(Number(v))||Number(v)<1)throw fail();return Number(v);};
function body(req){if(!req.body||typeof req.body!=='object'||Array.isArray(req.body)||Buffer.isBuffer(req.body))throw fail();return req.body;}
function query(req){return Object.fromEntries(Object.entries(req.query).map(([k,v])=>{if(typeof v!=='string')throw fail();return [k,['subject_id','tutor_id','page','limit'].includes(k)?id(v):v];}));}

function multipart(req){
 const m=/^multipart\/form-data;\s*boundary=(?:"([A-Za-z0-9'()+_,.\/:=?-]{1,70})"|([A-Za-z0-9'()+_,.\/:=?-]{1,70}))$/i.exec(req.headers['content-type']||'');
 if(!m||!Buffer.isBuffer(req.body))throw fail();
 const boundary=Buffer.from('--'+(m[1]||m[2])),sep=Buffer.concat([Buffer.from('\r\n'),boundary]),b=req.body;
 if(!b.subarray(0,boundary.length).equals(boundary))throw fail();
 let pos=boundary.length,file,version;
 for(let n=0;n<2;n++){
  if(b.subarray(pos,pos+2).toString()!=='\r\n')throw fail();
  const start=pos+2,split=b.indexOf('\r\n\r\n',start);
  if(split<0||split-start>2048)throw fail();
  const headers=b.subarray(start,split).toString('latin1').split('\r\n');
  const end=b.indexOf(sep,split+4);if(end<0)throw fail();
  const data=b.subarray(split+4,end);
  if(headers.length===1&&/^content-disposition:\s*form-data;\s*name="version"$/i.test(headers[0])&&version===undefined)version=id(data.toString('ascii'));
  else if(headers.length===2&&!file&&headers.some(h=>/^content-disposition:\s*form-data;\s*name="file";\s*filename="[^"\r\n]{1,255}"$/i.test(h))){
   const mime=headers.find(h=>/^content-type:/i.test(h))?.slice(13).trim().toLowerCase();
   if(!['application/pdf','image/png','image/jpeg','image/webp'].includes(mime)||!data.length||data.length>3*1024*1024)throw fail();
   file={data,mime};
  }else throw fail();
  pos=end+sep.length;
 }
 if(!file||version===undefined||!['--','--\r\n'].includes(b.subarray(pos).toString('latin1')))throw fail();
 return {...file,version};
}

export function mountWeek6Routes(app,db,{allowedOrigin,checkRateLimit,authenticateAdmin,inspectPdf,storage,clock=Date.now}={}){
 if(!allowedOrigin||typeof checkRateLimit!=='function'||typeof authenticateAdmin!=='function')throw Error('Trusted Week 6 configuration required');
 const options={authenticateUser:authenticateProfileUser,authenticateAdmin,clock};
 const scheduling=createSchedulingService(db,options);
 const bookings=createStudentBookingService(db,{clock});
 const iso=n=>new Date(Number(n)).toISOString();
 async function list(ctx,table,filters){
  if(Object.keys(filters).some(k=>!['page','limit'].includes(k)))throw fail();
  const page=filters.page??1,limit=filters.limit??20;
  if(page>10000||limit>100)throw fail();
  return db.transaction(async trx=>{
  const admin=await authenticateAdmin(trx,ctx,{recent:false});
  const user=admin?.id?null:await authenticateProfileUser(trx,ctx);
  if(!admin?.id&&!user?.id)throw Object.assign(new Error('Access denied'),{code:'FORBIDDEN'});
  const role=user?await trx('users').where({id:user.id}).first('role'):null;
  let q=trx(table);
  if(user){if(role.role==='student')q=q.where({student_id:user.id});else if(table==='tutoring_sessions')q=q.where({tutor_id:user.id});else return {items:[],total:0,page,limit};}
  const total=Number((await q.clone().count({n:'*'}).first()).n);
  const rows=await q.orderBy('id','desc').limit(limit).offset((page-1)*limit);
  const items=[];for(const r of rows){const {starts_ms,ends_ms,created_ms,...rest}=r;const item={...rest,starts_at:iso(starts_ms),ends_at:iso(ends_ms)};if(table==='tutoring_sessions'&&admin?.id)item.changes=await trx('session_change_requests').where({session_id:r.id,status:'pending'}).select('id','kind','status','reason');items.push(item);}
  return {items,total,page,limit};
 });}
 const resources=createResourceService(db,{...options,verifyFileReady:verifyResourceFileReady});
 const files=createResourceFileService(db,{...options,inspectPdf,storage});
 const guard=async(req,res,next)=>{
  res.set('Cache-Control','no-store');res.set('X-Content-Type-Options','nosniff');
  if(req.method!=='GET'&&req.headers.origin!==allowedOrigin)return error(res,403,'INVALID_ORIGIN');
  if(!profileSessionContext(req.headers.cookie))return error(res,401,'AUTH_REQUIRED');
  if(!await checkRateLimit('week6:'+req.method+':'+req.route.path,req.ip||'unknown',req.method==='GET'?60:15))return error(res,429,'RATE_LIMITED');
  next();
 };
 const json=(req,res,next)=>req.is('application/json')?next():error(res,415,'JSON_REQUIRED');
 const wrap=fn=>async(req,res,next)=>{try{
  const result=await fn(req,profileSessionContext(req.headers.cookie));
  if(Buffer.isBuffer(result?.data)){res.set('Content-Disposition','attachment');return res.type(result.mime).send(result.data);}
  return res.json(result);
 }catch(e){if(codes[e?.code])return error(res,codes[e.code],e.code);next(e);}};
 app.get('/api/booking-requests',guard,wrap((r,c)=>list(c,'booking_requests',query(r))));
 app.get('/api/sessions',guard,wrap((r,c)=>list(c,'tutoring_sessions',query(r))));
 app.post('/api/booking-requests',guard,json,wrap((r,c)=>bookings.request(c,body(r))));
 app.post('/api/booking-requests/:id/withdraw',guard,json,wrap((r,c)=>bookings.withdraw(c,id(r.params.id))));
 app.post('/api/admin/sessions',guard,json,wrap((r,c)=>{const {booking_request_id,...input}=body(r);return scheduling.assign(c,id(String(booking_request_id)),input);}));
 app.post('/api/sessions/:id/change-requests',guard,json,wrap((r,c)=>scheduling.requestChange(c,id(r.params.id),body(r))));
 app.post('/api/admin/sessions/:id/changes/:changeId/resolve',guard,json,wrap((r,c)=>scheduling.reviewChange(c,id(r.params.id),id(r.params.changeId),body(r))));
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
 app.delete('/api/resources/:id',guard,json,wrap((r,c)=>resources.remove(c,id(r.params.id),body(r).version)));
 app.post('/api/resources/:id/upload-intents',guard,json,wrap((r,c)=>files.beginPdf(c,id(r.params.id),body(r).version,body(r))));
 app.post('/api/resources/:id/upload-intents/:intent/finalize',guard,json,wrap((r,c)=>files.finishPdf(c,id(r.params.id),body(r).version,r.params.intent)));
 app.post('/api/resources/:id/files',guard,express.raw({type:'multipart/form-data',limit:3*1024*1024+4096}),wrap((r,c)=>{const f=multipart(r);return files.upload(c,id(r.params.id),f.version,f.data,f.mime);}));
 app.get('/api/resources/:id/files/:fileId',guard,async(req,res,next)=>{try{
  const resourceId=id(req.params.id);if(id(req.params.fileId)!==resourceId)return error(res,404,'NOT_FOUND');
  const f=await files.download(profileSessionContext(req.headers.cookie),resourceId);
  if(Buffer.isBuffer(f.data)){res.set('Content-Disposition','attachment');return res.type(f.mime).send(f.data);}
  return res.redirect(303,f.url);
 }catch(e){if(codes[e?.code])return error(res,codes[e.code],e.code);next(e);}});
 app.get('/api/resources/:id/file',guard,wrap((r,c)=>files.download(c,id(r.params.id))));
}
