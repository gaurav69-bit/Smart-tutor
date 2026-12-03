import { adminSessionContext } from './admin-auth-adapter.js';
import { adminReauthHandler } from './auth/admin-reauth-handler.js';

const errors = {
  FORBIDDEN:[403,'Request not allowed'], REAUTH_REQUIRED:[428,'Confirm identity first'],
  VALIDATION_ERROR:[400,'Invalid input'], NOT_FOUND:[404,'Account not found'],
  INVALID_TRANSITION:[409,'Account status transition not permitted'],
  DUPLICATE_EMAIL:[409,'Email already registered'], DUPLICATE_USERNAME:[409,'Username already registered'],
  SERVICE_UNAVAILABLE:[503,'Service unavailable']
};
const error=(res,status,code,message)=>res.status(status).json({error:{code,message}});
const wrap=(fn,status=200)=>async(req,res,next)=>{
  try {return res.status(status).json(await fn(req,adminSessionContext(req.headers.cookie)));}
  catch(e){const known=errors[e.code];if(known)return error(res,known[0],e.code,known[1]);return next(e);}
};
export function mountAdminRoutes(app,{service,confirmAdminPassword,allowedOrigin,checkRateLimit}){
  if(!service||typeof confirmAdminPassword!=='function'||typeof checkRateLimit!=='function'||!allowedOrigin)
    throw new Error('Complete trusted admin configuration required');
  const guard=async(req,res,next)=>{
    res.set('Cache-Control','no-store');
    if(req.method!=='GET'){
      if(req.headers.origin!==allowedOrigin)return error(res,403,'INVALID_ORIGIN','Request not allowed');
      if(!req.is('application/json'))return error(res,415,'JSON_REQUIRED','JSON required');
    }
    if(!await checkRateLimit('admin:'+req.method+':'+req.route.path,req.ip||'unknown',30))
      return error(res,429,'RATE_LIMITED','Please try again later');
    next();
  };
  app.get('/api/admin/users',guard,wrap((_req,ctx)=>service.listUsers(ctx)));
  app.patch('/api/admin/users/:id',guard,wrap((req,ctx)=>{
    if(!/^[1-9][0-9]*$/.test(req.params.id)||!req.body||typeof req.body!=='object'||Array.isArray(req.body)||
      Object.keys(req.body).some(k=>!['status','reason'].includes(k)))
      throw Object.assign(new Error(),{code:'VALIDATION_ERROR'});
    return service.changeStatus(ctx,Number(req.params.id),req.body);
  }));
  app.post('/api/admin/students',guard,wrap((req,ctx)=>service.enrolStudent(ctx,req.body),201));
  app.post('/api/auth/reauth',guard,adminReauthHandler(confirmAdminPassword));
}
