// Proposed activation contract: administrator may issue/reissue or cancel a
// pending student invitation; only the recipient sets password and consents.
// Existing auth_tokens table is used; no new migration or raw token column.
import {createVerificationToken,hashVerificationToken} from './auth/verification-token.js';
import {hashPassword} from './auth/password.js';
import {enqueueEmail} from './account-store.js';
import {validateSubjectIds} from './tutor-profile-service.js';
const purpose='student_activation';
const fail=code=>Object.assign(new Error(code),{code});
export function createStudentActivationService(db,{authenticateAdmin,appOrigin,clock=Date.now}){
 const origin=new URL(appOrigin);
 if(origin.username||origin.password||(origin.protocol!=='https:'&&!(origin.protocol==='http:'&&['localhost','127.0.0.1'].includes(origin.hostname))))throw Error('Invalid activation origin');
 async function pending(trx,id){
  const user=await trx('users').where({id}).forUpdate().first();
  if(!user||user.role!=='student'||user.approval_status!=='pending'||user.email_verified_at)return null;
  if(await trx('account_secrets').where({user_id:id}).forUpdate().first())return null;
  const enrolment=await trx('student_enrolments').where({user_id:id}).forUpdate().first();
  return enrolment?{user,enrolment}:null;
 }
 async function manage(context,id,issue){
  return db.transaction(async trx=>{
   const actor=await authenticateAdmin(trx,context,{recent:true});
   if(!actor)throw fail('FORBIDDEN');if(!actor.recent)throw fail('REAUTH_REQUIRED');
   const record=await pending(trx,id);if(!record)throw fail('NOT_FOUND');
   const now=Math.floor(clock()/1000)*1000;
   // PR #46 (Jahid Hasan): locked current read after user lock avoids stale MySQL snapshots.
   if(issue){
    const latest=await trx('auth_tokens').where({user_id:id,purpose}).orderBy('id','desc').forUpdate().first();
    if(latest&&new Date(latest.created_at).getTime()>now-60000)throw fail('RATE_LIMITED');
   }
   await trx('auth_tokens').where({user_id:id,purpose,used_at:null}).update({used_at:new Date(now)});
   if(issue){
    const t=createVerificationToken({now,ttlMs:24*3600000});
    await trx('auth_tokens').insert({user_id:id,purpose,token_hash:t.tokenHash,expires_at:new Date(t.expiresAt),created_at:new Date(now)});
    await enqueueEmail(trx,{userId:id,recipient:record.user.email,subject:'Activate your Smart Tutor student account',body:'Accept your student enrolment using this link:\n'+new URL('/#/activate-student?token='+t.token,origin).href});
   }
   return {message:issue?'Activation invitation queued.':'Activation invitation cancelled.'};
  });
 }
 return {
  issue:(context,id)=>manage(context,id,true),
  cancel:(context,id)=>manage(context,id,false),
  async accept(input){
   if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['token','password','terms'].includes(k))||input.terms!==true||typeof input.password!=='string'||input.password.length<10||input.password.length>128||typeof input.token!=='string'||!/^[a-f0-9]{64}$/.test(input.token))throw fail('VALIDATION_ERROR');
   const tokenHash=hashVerificationToken(input.token);
   const candidate=await db('auth_tokens').where({token_hash:tokenHash,purpose}).first('user_id');
   if(!candidate)throw fail('VALIDATION_ERROR');
   const passwordHash=await hashPassword(input.password);
   return db.transaction(async trx=>{
    const record=await pending(trx,candidate.user_id);if(!record)throw fail('VALIDATION_ERROR');
    const {user,enrolment}=record,now=new Date(clock());
    const token=await trx('auth_tokens').where({user_id:user.id,purpose,token_hash:tokenHash,used_at:null}).forUpdate().first();
    if(!token||!(new Date(token.expires_at)>now))throw fail('VALIDATION_ERROR');
    const subjects=JSON.parse(enrolment.subject_ids);
    if(!await validateSubjectIds(trx,subjects))throw fail('VALIDATION_ERROR');
    const subject=await trx('subjects').where({id:subjects[0]}).first('name');
    await trx('account_secrets').insert({user_id:user.id,password_hash:passwordHash});
    await trx('account_profiles').insert({user_id:user.id});
    await trx('account_registration_details').insert({user_id:user.id,username:enrolment.username,subject:subject.name,date_of_birth:enrolment.date_of_birth,address:enrolment.address,terms_version:'smarttutor-terms-v1',terms_accepted_at:now});
    await trx('profile_subjects').insert(subjects.map(subject_id=>({user_id:user.id,subject_id})));
    await trx('auth_tokens').where({id:token.id,used_at:null}).update({used_at:now});
    // Possession of the email-bound invitation demonstrates mailbox access.
    await trx('users').where({id:user.id}).update({email_verified_at:now,approval_status:'approved'});
    await trx('account_status_events').insert({user_id:user.id,actor_id:enrolment.actor_id,previous_status:'pending',new_status:'approved',reason:'Student accepted email-bound enrolment and terms'});
    return {message:'Student account activated. Sign in to continue.'};
   });
  }
 };
}
