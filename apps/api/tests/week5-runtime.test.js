import test from 'node:test';
import assert from 'node:assert/strict';
import knex from 'knex';
import {migrateMySQL} from '../src/mysql-migrations.js';
import {createWeek5Runtime} from '../src/week5-runtime.js';
import {hashPassword} from '../src/auth/password.js';
import {hashVerificationToken} from '../src/auth/verification-token.js';
import {createSessionToken} from '../src/auth/session-token.js';
const env={NODE_ENV:'production',APP_URL:'https://smarttutor.example.test',OTP_HASH_SECRET:'synthetic-runtime-test-key-not-for-production',TURNSTILE_SECRET_KEY:'synthetic-test',TURNSTILE_HOSTNAME:'smarttutor.example.test',BOOTSTRAP_ADMIN_EMAIL:'bootstrap@example.test'};
const send=async()=>({messageId:'synthetic'});
test('Week 5 production CAPTCHA configuration fails closed',async()=>{
 for(const missing of [{TURNSTILE_SECRET_KEY:undefined,TURNSTILE_HOSTNAME:undefined},{TURNSTILE_SECRET_KEY:undefined},{TURNSTILE_HOSTNAME:undefined}]){
  assert.throws(()=>createWeek5Runtime(null,{...env,...missing},{send}),/Turnstile/);
 }
 assert.throws(()=>createWeek5Runtime(null,env,{send,fixtureMail:true}),/Fixture mail/);
 const db=knex({client:'better-sqlite3',connection:{filename:':memory:'},useNullAsDefault:true});
 try{
 const runtime=createWeek5Runtime(db,env,{send,captchaFetch:async()=>({ok:true,status:200,json:async()=>({success:true,hostname:'wrong.example.test',action:'login'})})});
 assert.equal(await runtime.verifyCaptcha({token:'synthetic',action:'login'}),'invalid');
 const good=createWeek5Runtime(db,env,{send,captchaFetch:async()=>({ok:true,status:200,json:async()=>({success:true,hostname:env.TURNSTILE_HOSTNAME,action:'login'})})});
 assert.equal(await good.verifyCaptcha({token:'synthetic',action:'register'}),'invalid');
 assert.equal(await good.verifyCaptcha({token:'synthetic',action:'login'}),'valid');
 }finally{await db.destroy();}
});
test('Week 5 runtime dispatches committed mail and retries failures without fixture drain',async()=>{
 const db=knex({client:'better-sqlite3',connection:{filename:':memory:'},useNullAsDefault:true});
 try{
  await migrateMySQL(db);
  let now=Date.now(),fail=false;
  const messages=[];
  const runtime=createWeek5Runtime(db,env,{clock:()=>now,send:async message=>{
   if(fail)throw Error('synthetic transport failure');
   messages.push(message);return {messageId:'synthetic-'+messages.length};
  }});
  const password='SyntheticPassword123!';
  const email='runtime-student@example.test';
  const [id]=await db('users').insert({name:'Runtime student',email,role:'student',approval_status:'approved',email_verified_at:new Date(now)});
  await db('account_secrets').insert({user_id:id,password_hash:await hashPassword(password)});
  const login=await runtime.startLoginOtp(email,password);
  assert.ok(login.handle);
  assert.match(messages.at(-1).subject,/sign-in code/);
  now+=61000;
  await runtime.resendLoginOtp(email,login.handle);
  assert.equal(messages.length,2);
  fail=true;
  await runtime.queuePasswordReset(email);
  const pending=await db('email_outbox').where({recipient:email,status:'pending'}).first();
  assert.ok(pending);assert.equal(Number(pending.attempts),1);
  assert.equal(await db('email_delivery_attempts').where({email_outbox_id:pending.id,outcome:'failed'}).count({n:'*'}).first().then(r=>Number(r.n)),1);
  fail=false;
  assert.equal((await runtime.dispatchPendingMail()).sent,1);
  assert.match(messages.at(-1).subject,/Reset/);
  assert.equal((await db('email_outbox').where({id:pending.id}).first()).status,'sent');
  assert.equal(await runtime.bootstrapFirstAdmin(),true);
  assert.match(messages.at(-1).subject,/administrator invitation/);
  const token=messages.at(-1).textContent.match(/invite=([a-f0-9]{64})/)[1];
  const admin=await runtime.acceptAdminInvitation({name:'Runtime Admin',email:env.BOOTSTRAP_ADMIN_EMAIL,username:'runtime_admin',password,token});
  assert.ok(admin.id);
  assert.match(messages.at(-1).subject,/Verify/);
  const verify=messages.at(-1).textContent.match(/token=([a-f0-9]{64})/)[1];
  assert.ok(await runtime.consumeVerificationToken(hashVerificationToken(verify)));
  assert.match(messages.at(-1).subject,/Welcome/);
  const session=createSessionToken({now});
  await db('sessions').insert({id:session.tokenHash,user_id:admin.id,expires_at:new Date(session.expiresAt)});
  const context={sessionHash:session.tokenHash};
  assert.equal(await runtime.confirmAdminPassword(context,password),true);

  const invitedAdminEmail='invited-admin@example.test';
  await runtime.inviteAdmin(context,invitedAdminEmail);
  assert.equal(messages.at(-1).to,invitedAdminEmail);
  assert.match(messages.at(-1).subject,/administrator invitation/);
  assert.equal((await db('email_outbox').where({recipient:invitedAdminEmail}).first()).status,'sent');

  const enrolledStudentEmail='enrolled-student@example.test';
  const [subjectId]=await db('subjects').insert({name:'Synthetic mathematics'});
  await runtime.adminIntegration.service.enrolStudent(context,{
   name:'Enrolled student',email:enrolledStudentEmail,username:'enrolled_student',
   dob:'2000-01-01',address:'Synthetic address',subjects:[subjectId]
  });
  const student=await db('users').where({email:enrolledStudentEmail}).first('id');
  await runtime.studentActivationIntegration.issue(context,student.id);
  assert.equal(messages.at(-1).to,enrolledStudentEmail);
  assert.match(messages.at(-1).subject,/Activate your Smart Tutor student account/);
  assert.equal((await db('email_outbox').where({recipient:enrolledStudentEmail}).first()).status,'sent');
  assert.equal(await db('email_outbox').where({status:'pending'}).count({n:'*'}).first().then(r=>Number(r.n)),0);
 }finally{await db.destroy();}
});
