import {createAvailabilityService} from './tutor-availability-service.js';
import {profileSessionContext,authenticateProfileUser} from './profile-session-adapter.js';
const statuses={FORBIDDEN:403,NOT_FOUND:404,VALIDATION_ERROR:400,INTERVAL_CONFLICT:409,LIMIT_REACHED:409,SERVICE_UNAVAILABLE:503};
const messages={FORBIDDEN:'Access denied',NOT_FOUND:'Not found',VALIDATION_ERROR:'Invalid input',INTERVAL_CONFLICT:'Overlapping interval',LIMIT_REACHED:'Interval limit reached',SERVICE_UNAVAILABLE:'Service unavailable',INVALID_ORIGIN:'Request not allowed',JSON_REQUIRED:'JSON required',RATE_LIMITED:'Please try again later'};
const error=(res,status,code)=>res.status(status).json({error:{code,message:messages[code]}});
const fail=()=>Object.assign(new Error('Invalid input'),{code:'VALIDATION_ERROR'});
const id=v=>{if(typeof v!=='string'||!/^[1-9][0-9]*$/.test(v)||!Number.isSafeInteger(Number(v)))throw fail();return Number(v);};
export function mountAvailabilityRoutes(app,db,{allowedOrigin,checkRateLimit}){
  if(!allowedOrigin||typeof checkRateLimit!=='function')throw Error('Trusted availability configuration required');
  const service=createAvailabilityService(db,{authenticateUser:authenticateProfileUser});
  const guard=async(req,res,next)=>{
    res.set('Cache-Control','no-store');
    if(req.method!=='GET'&&req.headers.origin!==allowedOrigin)return error(res,403,'INVALID_ORIGIN');
    if(req.method==='POST'&&!req.is('application/json'))return error(res,415,'JSON_REQUIRED');
    if(!await checkRateLimit('availability:'+req.method+':'+req.route.path,req.ip||'unknown',60))return error(res,429,'RATE_LIMITED');
    next();
  };
  const wrap=(fn,status=200)=>async(req,res,next)=>{
    try{return res.status(status).json(await fn(req,profileSessionContext(req.headers.cookie)));}
    catch(e){if(statuses[e.code])return error(res,statuses[e.code],e.code);next(e);}
  };
  app.get('/api/tutors/:id/availability',guard,wrap(req=>service.listPublic(id(req.params.id),req.query)));
  app.get('/api/profile/availability',guard,wrap((req,ctx)=>service.listOwn(ctx,req.query)));
  app.post('/api/profile/availability/:kind',guard,wrap((req,ctx)=>service.add(ctx,req.params.kind,req.body),201));
  app.delete('/api/profile/availability/:kind/:id',guard,wrap((req,ctx)=>service.remove(ctx,req.params.kind,id(req.params.id))));
}
