import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import knex from 'knex';
import {createApp} from '../src/app.js';
import {migrateMySQL} from '../src/mysql-migrations.js';
import {createAdminAccountService} from '../src/admin-account-service.js';
import {createAdminAuthAdapter} from '../src/admin-auth-adapter.js';
import {createSessionToken,SESSION_COOKIE_NAME} from '../src/auth/session-token.js';
import {hashPassword} from '../src/auth/password.js';
import {createDatabaseConnection} from '../src/database-connection.js';

export async function exerciseAdminHttp(db) {
  const origin='https://smarttutor.example.test';
  let now=Math.floor(Date.now()/1000)*1000;
  const password='Synthetic-Admin-Password';
  const add=async(name,role,status='approved')=>{
    const [id]=await db('users').insert({name,email:name+'@admin-http.example.test',role,approval_status:status,email_verified_at:new Date(now)});
    return id;
  };
  const admin=await add('admin-http','admin'), student=await add('student-http','student'), tutor=await add('tutor-http','tutor','pending');
  await db('account_secrets').insert({user_id:admin,password_hash:await hashPassword(password)});
  const session=async id=>{
    const s=createSessionToken({now});
    await db('sessions').insert({id:s.tokenHash,user_id:id,expires_at:new Date(s.expiresAt)});
    return {...s,cookie:SESSION_COOKIE_NAME+'='+s.token};
  };
  const a=await session(admin), s=await session(student);
  const auth=createAdminAuthAdapter(db,{clock:()=>now});
  const service=createAdminAccountService(db,{authenticateAdmin:auth.authenticateAdmin,validateSubjects:async(_trx,ids)=>ids.every(id=>id===1)});
  const app=createApp(db,{allowedOrigin:origin,checkRateLimit:async()=>true,adminIntegration:{service,confirmAdminPassword:auth.confirmAdminPassword}});
  const server=app.listen(0,'127.0.0.1');
  try {
    await once(server,'listening');
    const base='http://127.0.0.1:'+server.address().port+'/api';
    const request=(path,method='GET',body, cookie='',requestOrigin=origin)=>fetch(base+path,{method,headers:{cookie,origin:requestOrigin,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const change=(id,status,cookie=a.cookie,reason='Synthetic reason',requestOrigin=origin)=>request('/admin/users/'+id,'PATCH',{status,reason},cookie,requestOrigin);
    assert.equal((await request('/admin/users')).status,403);
    assert.equal((await request('/admin/users','GET',undefined,s.cookie)).status,403);
    assert.equal((await request('/admin/users','GET',undefined,a.cookie)).status,200);
    const stale=await change(tutor,'active');
    assert.equal(stale.status,428);
    assert.equal((await stale.json()).error.code,'REAUTH_REQUIRED');
    assert.equal((await request('/auth/reauth','POST',{password:'wrong'},a.cookie)).status,401);
    assert.equal((await request('/auth/reauth','POST',{password},a.cookie)).status,200);
    assert.equal((await change(tutor,'active',a.cookie,'','https://evil.example.test')).status,403);
    assert.equal((await change(tutor,'active')).status,200);
    const applicant=await add('registered-student-http','student','pending');
    await db('account_registration_details').insert({user_id:applicant,username:'registered_student_http',subject:'Mathematics',terms_version:'smarttutor-terms-v1',terms_accepted_at:new Date(now)});
    await db('account_secrets').insert({user_id:applicant,password_hash:await hashPassword('Synthetic-Student-Password')});
    assert.equal((await change(applicant,'active',s.cookie)).status,403);
    await db('users').where({id:applicant}).update({email_verified_at:null});
    assert.equal((await change(applicant,'active')).status,409);
    await db('users').where({id:applicant}).update({email_verified_at:new Date(now)});
    assert.equal((await change(applicant,'active')).status,200);
    assert.equal((await db('users').where({id:applicant}).first()).approval_status,'approved');
    const approval=await db('account_status_events').where({user_id:applicant}).first();
    assert.equal(approval.actor_id,admin);
    assert.equal(approval.previous_status,'pending');
    assert.equal(approval.new_status,'approved');
    assert.equal((await change(applicant,'active')).status,409);
    await db('otp_challenges').insert({user_id:student,purpose:'login:admin-http',challenge_hash:'9'.repeat(64),expires_at:new Date(now+60000)});
    assert.equal((await change(student,'suspended')).status,200);
    assert.ok((await db('sessions').where({id:s.tokenHash}).first()).revoked_at);
    assert.ok((await db('otp_challenges').where({user_id:student}).first()).consumed_at);
    assert.equal((await change(student,'active')).status,200);
    assert.ok((await db('sessions').where({id:s.tokenHash}).first()).revoked_at);
    const input={name:'Pending Student',email:'pending-admin-http@example.test',username:'pending_admin_http',dob:'2000-02-29',address:'Synthetic address',subjects:[1]};
    assert.equal((await request('/admin/students','POST',input,a.cookie)).status,201);
    const pending=await db('users').where({email:input.email}).first();
    assert.equal(pending.approval_status,'pending');
    assert.equal(await db('account_secrets').where({user_id:pending.id}).first(),undefined);
    assert.equal((await change(pending.id,'active')).status,409);
    assert.equal((await request('/admin/students','POST',input,a.cookie)).status,409);
    now+=300000;
    assert.equal((await change(student,'suspended')).status,428);
    await db('sessions').where({id:a.tokenHash}).update({revoked_at:new Date(now)});
    assert.equal((await change(student,'suspended')).status,403);
    assert.equal((await request('/admin/users','GET',undefined,a.cookie)).status,403);
  } finally {await new Promise(resolve=>server.close(resolve));}
}
test('ST-109 combined administrator HTTP and real session proof on SQLite',async()=>{
  const db=knex({client:'better-sqlite3',connection:{filename:':memory:'},useNullAsDefault:true});
  try{await migrateMySQL(db);await exerciseAdminHttp(db);}finally{await db.destroy();}
});
test('ST-109 combined administrator HTTP on disposable MySQL',{skip:process.env.TEST_MYSQL!=='1'},async()=>{
  if(process.env.DB_CLIENT!=='mysql2'||process.env.DB_NAME!=='smarttutor_test'||process.env.DB_HOST!=='127.0.0.1')throw Error('Disposable MySQL only');
  const db=createDatabaseConnection();
  try{await migrateMySQL(db);await exerciseAdminHttp(db);}finally{await db.destroy();}
});
