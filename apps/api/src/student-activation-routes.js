import {adminSessionContext} from './admin-auth-adapter.js';
const statuses={FORBIDDEN:403,REAUTH_REQUIRED:428,NOT_FOUND:404,VALIDATION_ERROR:400,RATE_LIMITED:429};
export function mountStudentActivationRoutes(app,{service,allowedOrigin,checkRateLimit}){
 if(!service||!allowedOrigin||typeof checkRateLimit!=='function')throw Error('Trusted activation configuration required');
 const error=(res,status,code)=>res.status(status).json({error:{code,message:'Activation request not accepted'}});
 const guard=async(req,res,next)=>{
  res.set('Cache-Control','no-store');
  if(req.headers.origin!==allowedOrigin)return error(res,403,'INVALID_ORIGIN');
  if(!req.is('application/json'))return error(res,415,'JSON_REQUIRED');
  if(!await checkRateLimit('activation:'+req.route.path,req.ip||'unknown',10))return error(res,429,'RATE_LIMITED');
  next();
 };
 const wrap=fn=>async(req,res,next)=>{try{return res.json(await fn(req));}catch(e){if(statuses[e.code])return error(res,statuses[e.code],e.code);next(e);}};
 const manage=action=>wrap(req=>{
  const id=Number(req.params.id);
  if(!/^[1-9][0-9]*$/.test(req.params.id)||!Number.isSafeInteger(id))throw Object.assign(Error(),{code:'VALIDATION_ERROR'});
  return service[action](adminSessionContext(req.headers.cookie),id);
 });
 app.post('/api/admin/students/:id/activation',guard,manage('issue'));
 app.post('/api/admin/students/:id/activation/cancel',guard,manage('cancel'));
 app.post('/api/auth/activate-student',guard,wrap(req=>service.accept(req.body)));
}
