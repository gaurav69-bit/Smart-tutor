// Explicit release-owner opt-in; no automatic migration, bootstrap or deployment.
import {createAccountRuntime} from './account-runtime.js';
import {createAdminAuthAdapter} from './admin-auth-adapter.js';
import {createAdminAccountService} from './admin-account-service.js';
import {createAdminInvitationService} from './admin-invitation-service.js';
import {createStudentActivationService} from './student-activation-service.js';
import {createLoginOtpAdapter} from './login-otp-adapter.js';
import {createPasswordResetAdapter} from './password-reset-adapter.js';
import {validateSubjectIds} from './tutor-profile-service.js';
export function createWeek5Runtime(db,env=process.env,{send,clock=Date.now}={}){
 const base=createAccountRuntime(db,env,{send});
 const admin=createAdminAuthAdapter(db,{clock});
 const otp=createLoginOtpAdapter(db,{clock,hashSecret:env.OTP_HASH_SECRET});
 const reset=createPasswordResetAdapter(db,base.allowedOrigin,{clock});
 const invites=createAdminInvitationService(db,{...admin,appOrigin:base.allowedOrigin,bootstrapEmail:env.BOOTSTRAP_ADMIN_EMAIL,clock});
 // OTP/reset/invitation adapters queue mail. An approved durable dispatcher
 // must process the outbox; fixture tests can explicitly drain captured mail.
 return {...base,...admin,...otp,...reset,...invites,
  adminIntegration:{service:createAdminAccountService(db,{authenticateAdmin:admin.authenticateAdmin,validateSubjects:validateSubjectIds}),confirmAdminPassword:admin.confirmAdminPassword},
  studentActivationIntegration:createStudentActivationService(db,{authenticateAdmin:admin.authenticateAdmin,appOrigin:base.allowedOrigin,clock}),
  profileIntegration:true,availabilityIntegration:true};
}
