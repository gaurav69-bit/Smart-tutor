// Explicit release-owner opt-in; no automatic migration, bootstrap or deployment.
import {createBrevoMailTransport} from './auth/account-mail.js';
import {processPendingOutbox} from './outbox-dispatcher.js';
import {createAccountRuntime} from './account-runtime.js';
import {createAdminAuthAdapter} from './admin-auth-adapter.js';
import {createAdminAccountService} from './admin-account-service.js';
import {createAdminInvitationService} from './admin-invitation-service.js';
import {createStudentActivationService} from './student-activation-service.js';
import {createLoginOtpAdapter} from './login-otp-adapter.js';
import {createPasswordResetAdapter} from './password-reset-adapter.js';
import {validateSubjectIds} from './tutor-profile-service.js';
import {inspectStaticPdf} from './pdf-inspector.js';
export function createWeek5Runtime(db,env=process.env,{send,clock=Date.now,fixtureMail=false,captchaFetch}={}){
 const production=env.NODE_ENV==='production'||env.VERCEL_ENV==='production';
 if(production&&(!env.TURNSTILE_SECRET_KEY?.trim()||!env.TURNSTILE_HOSTNAME?.trim()))throw new Error('Production Week 5 requires Turnstile secret and hostname');
 if(production&&new URL(env.APP_URL).protocol!=='https:')throw new Error('Production Week 5 requires HTTPS');
 if(production&&fixtureMail)throw new Error('Fixture mail is forbidden in production');
 const transport=send||createBrevoMailTransport({apiKey:env.BREVO_API_KEY,senderEmail:env.MAIL_FROM});
 const base=createAccountRuntime(db,env,{send:transport,captchaFetch});
 // Bounded delivery after committed transactions; failures remain durable.
 // Never expose addresses, tokens or provider exceptions in logs.
 async function dispatchPendingMail(options={}){
  const result=await processPendingOutbox(db,{send:transport,limit:1,...options});
  if(result.failed)console.error('Week 5 outbox delivery failed; pending retry');
  return result;
 }
 const admin=createAdminAuthAdapter(db,{clock});
 const otp=createLoginOtpAdapter(db,{clock,hashSecret:env.OTP_HASH_SECRET});
 const reset=createPasswordResetAdapter(db,base.allowedOrigin,{clock});
 const invites=createAdminInvitationService(db,{...admin,appOrigin:base.allowedOrigin,bootstrapEmail:env.BOOTSTRAP_ADMIN_EMAIL,clock});
 const activation=createStudentActivationService(db,{authenticateAdmin:admin.authenticateAdmin,appOrigin:base.allowedOrigin,clock});
 const issueForStudent=async(context,id)=>{
  const result=await activation.issue(context,id);
  if(!fixtureMail){
   try{
    const user=await db('users').where({id}).first('email');
    if(user)await dispatchPendingMail({recipient:user.email});
   }catch{console.error('Week 5 outbox dispatch unavailable');}
  }
  return result;
 };
 const deliverForRecipient=(fn,getRecipient)=>async(...args)=>{
  const result=await fn(...args);
  if(!fixtureMail){
   try{const recipient=getRecipient(...args);if(typeof recipient==='string'&&recipient.trim())await dispatchPendingMail({recipient});}
   catch{console.error('Week 5 outbox dispatch unavailable');}
  }
  return result;
 };
 return {...base,...admin,...otp,...reset,...invites,dispatchPendingMail,
  startLoginOtp:deliverForRecipient(otp.startLoginOtp,email=>email),
  resendLoginOtp:deliverForRecipient(otp.resendLoginOtp,email=>email),
  queuePasswordReset:deliverForRecipient(reset.queuePasswordReset,email=>email),
  inviteAdmin:deliverForRecipient(invites.inviteAdmin,(_context,email)=>email),
  bootstrapFirstAdmin:deliverForRecipient(invites.bootstrapFirstAdmin,()=>env.BOOTSTRAP_ADMIN_EMAIL),
  acceptAdminInvitation:deliverForRecipient(invites.acceptAdminInvitation,input=>input.email),
  adminIntegration:{service:createAdminAccountService(db,{authenticateAdmin:admin.authenticateAdmin,validateSubjects:validateSubjectIds}),confirmAdminPassword:admin.confirmAdminPassword},
  studentActivationIntegration:{...activation,issue:issueForStudent},
  profileIntegration:true,availabilityIntegration:true,
  ...(env.WEEK6_ENABLED === 'true' ? {week6Integration:{
    authenticateAdmin:admin.authenticateAdmin,inspectPdf:inspectStaticPdf,clock
  }} : {})};
}
