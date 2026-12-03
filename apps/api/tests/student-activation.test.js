import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import knex from 'knex';
import {createApp} from '../src/app.js';
import {migrateMySQL} from '../src/mysql-migrations.js';
import {createDatabaseConnection} from '../src/database-connection.js';
import {createAdminAuthAdapter} from '../src/admin-auth-adapter.js';
import {createAdminAccountService} from '../src/admin-account-service.js';
import {createStudentActivationService} from '../src/student-activation-service.js';
import {validateSubjectIds} from '../src/tutor-profile-service.js';
import {createSessionToken,SESSION_COOKIE_NAME} from '../src/auth/session-token.js';
import {hashPassword,verifyPassword} from '../src/auth/password.js';
import {registerWithVerificationOutbox} from '../src/registration-outbox.js';
import {randomBytes} from 'node:crypto';
async function exercise(db){
 const origin='https://smarttutor.example.test';let now=Date.now();const clock=()=>now;
 const password='SyntheticActivationPassword!';
 async function createAdminCookie(name, email) {
  const [id]=await db('users').insert({name,email,role:'admin',approval_status:'approved',email_verified_at:new Date(now)});
  await db('account_secrets').insert({user_id:id,password_hash:await hashPassword(password)});
  const session=createSessionToken({now});
  await db('sessions').insert({id:session.tokenHash,user_id:id,expires_at:new Date(session.expiresAt)});
  return SESSION_COOKIE_NAME+'='+session.token;
 }
 const cookie=await createAdminCookie('Activation Admin','activation-admin@example.test');
 const otherCookie=await createAdminCookie('Second Activation Admin','second-activation-admin@example.test');
 const [subject]=await db('subjects').insert({name:'Activation synthetic subject'});
 const auth=createAdminAuthAdapter(db,{clock}),service=createAdminAccountService(db,{authenticateAdmin:auth.authenticateAdmin,validateSubjects:validateSubjectIds});
 const activation=createStudentActivationService(db,{authenticateAdmin:auth.authenticateAdmin,appOrigin:origin,clock});
 const server=createApp(db,{allowedOrigin:origin,checkRateLimit:async()=>true,adminIntegration:{service,confirmAdminPassword:auth.confirmAdminPassword},studentActivationIntegration:activation}).listen(0,'127.0.0.1');
 try{
 await once(server,'listening');const base='http://127.0.0.1:'+server.address().port+'/api';
 const post=(path,body,c='',o=origin)=>fetch(base+path,{method:'POST',headers:{cookie:c,origin:o,'content-type':'application/json'},body:JSON.stringify(body)});
 assert.equal((await post('/auth/reauth',{password},cookie)).status,200);
 assert.equal((await post('/auth/reauth',{password},otherCookie)).status,200);
 const input={name:'Activation Student',email:'activation-student@example.test',username:'activation_student',dob:'2000-01-01',address:'Synthetic address',subjects:[subject]};
 assert.equal((await post('/admin/students',input,cookie)).status,201);
 const user=await db('users').where({email:input.email}).first();
 const register=()=>registerWithVerificationOutbox(db,{account:{name:'Conflicting registration',email:'activation-conflict@example.test',role:'student',passwordHash:'synthetic'},validatedProfile:{username:input.username,subject:'Activation synthetic subject',dob:input.dob,address:input.address,terms:true},token:randomBytes(32).toString('hex'),expiresAt:Date.now()+60000,message:{subject:'Synthetic',body:'Do not send'}});
 await assert.rejects(register(),{code:'DUPLICATE_USERNAME'});
 assert.equal(await db('users').where({email:'activation-conflict@example.test'}).first(),undefined);
 const path='/admin/students/'+user.id+'/activation';
 const token=async()=> (await db('email_outbox').where({recipient:input.email}).orderBy('id','desc').first()).body.match(/token=([a-f0-9]{64})/)[1];
 assert.equal((await post(path,{})).status,403);
 assert.equal((await post(path,{},cookie,'https://evil.example.test')).status,403);
 // Separate admin sessions exercise the shared student lock across transactions.
 const issueResults=await Promise.all([post(path,{},cookie),post(path,{},otherCookie)]);
 assert.deepEqual(issueResults.map(response=>response.status).sort(),[200,429]);
 assert.equal((await db('email_outbox').where({recipient:input.email})).length,1);
 const first=await token();
 assert.equal((await post(path,{},cookie)).status,429);
 assert.equal((await post(path+'/cancel',{},cookie)).status,200);
 const accept=(t,terms=true)=>post('/auth/activate-student',{token:t,password,terms});
 assert.equal((await accept(first)).status,400);
 now+=61000;
 assert.equal((await post(path,{},cookie)).status,200);const expired=await token();
 // Expire only this synthetic token, keeping the administrator session current.
 await db('auth_tokens').where({user_id:user.id,purpose:'student_activation',used_at:null}).update({expires_at:new Date(now-1000)});
 assert.equal((await accept(expired)).status,400);
 now+=61000;
 assert.equal((await post(path,{},cookie)).status,200);
 const replaced=await token();
 now+=61000;
 assert.ok(new Date((await db('auth_tokens').where({user_id:user.id,purpose:'student_activation',used_at:null}).first()).expires_at).getTime()>now);
 assert.equal((await post(path,{},cookie)).status,200);
 const good=await token();
 assert.notEqual(good,replaced);
 assert.equal((await accept(replaced)).status,400);
 assert.equal((await accept(good,false)).status,400);
 assert.equal(await db('account_secrets').where({user_id:user.id}).first(),undefined);
 assert.equal((await db('users').where({id:user.id}).first()).approval_status,'pending');
 const results=await Promise.all([accept(good),accept(good)]);
 assert.deepEqual(results.map(r=>r.status).sort(),[200,400]);
 const active=await db('users').where({id:user.id}).first();assert.equal(active.approval_status,'approved');assert.ok(active.email_verified_at);
 assert.equal((await db('account_status_events').where({user_id:user.id,new_status:'approved'})).length,1);
 const details=await db('account_registration_details').where({user_id:user.id}).first();assert.ok(details.terms_accepted_at);
 assert.ok(await verifyPassword(password,(await db('account_secrets').where({user_id:user.id}).first()).password_hash));
 assert.equal((await db('profile_subjects').where({user_id:user.id}).first()).subject_id,subject);
 assert.equal((await db('sessions').where({user_id:user.id})).length,0);
 assert.equal((await accept(good)).status,400);
 }finally{await new Promise(resolve=>server.close(resolve));}
}
test('ST-109 student activation consent expiry cancellation and shared usernames on SQLite',async()=>{const db=knex({client:'better-sqlite3',connection:{filename:':memory:'},useNullAsDefault:true});try{await migrateMySQL(db);await exercise(db);}finally{await db.destroy();}});
test('ST-109 student activation on disposable MySQL',{skip:process.env.TEST_MYSQL!=='1'},async()=>{if(process.env.DB_CLIENT!=='mysql2'||process.env.DB_NAME!=='smarttutor_test'||process.env.DB_HOST!=='127.0.0.1')throw Error('Disposable MySQL only');const db=createDatabaseConnection();try{await migrateMySQL(db);await exercise(db);}finally{await db.destroy();}});
