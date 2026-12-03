import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import knex from 'knex';
import {createApp} from '../src/app.js';
import {migrateMySQL} from '../src/mysql-migrations.js';
import {createDatabaseConnection} from '../src/database-connection.js';
import {createSessionToken,SESSION_COOKIE_NAME} from '../src/auth/session-token.js';
async function exercise(db){
 const origin='https://smarttutor.example.test';
 const add=async(role,n)=>{
 const [id]=await db('users').insert({name:n,email:n+'@availability-http.example.test',role,approval_status:'approved',email_verified_at:new Date()});
 const s=createSessionToken();await db('sessions').insert({id:s.tokenHash,user_id:id,expires_at:new Date(s.expiresAt)});return {id,tokenHash:s.tokenHash,cookie:SESSION_COOKIE_NAME+'='+s.token};
 };
 const tutor=await add('tutor','availability-http-tutor'),other=await add('tutor','availability-http-other'),student=await add('student','availability-http-student');
 const server=createApp(db,{allowedOrigin:origin,checkRateLimit:async()=>true,availabilityIntegration:true}).listen(0,'127.0.0.1');
 try{
 await once(server,'listening');const base='http://127.0.0.1:'+server.address().port+'/api';
 const request=(path,method='GET',cookie='',body,requestOrigin=origin)=>fetch(base+path,{method,headers:{cookie,origin:requestOrigin,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 const slot={starts_at:'2026-12-10T10:00:00+11:00',ends_at:'2026-12-10T12:00:00+11:00'};
 const range='?'+new URLSearchParams({starts_at:'2026-12-09T22:00:00Z',ends_at:'2026-12-10T03:00:00Z'});
 const path='/profile/availability/availability';
 assert.equal((await request(path,'POST','',slot)).status,403);
 assert.equal((await request(path,'POST',student.cookie,slot)).status,403);
 assert.equal((await request(path,'POST',tutor.cookie,slot,'https://evil.example.test')).status,403);
 assert.equal((await request(path,'POST',tutor.cookie,{...slot,ends_at:slot.starts_at})).status,400);
 const added=await request(path,'POST',tutor.cookie,slot);assert.equal(added.status,201);const row=await added.json();assert.equal(row.starts_at,'2026-12-09T23:00:00.000Z');
 assert.equal((await request(path,'POST',tutor.cookie,slot)).status,409);
 assert.equal((await request('/profile/availability/exception','POST',tutor.cookie,{starts_at:'2026-12-10T00:00:00Z',ends_at:'2026-12-10T00:30:00Z'})).status,201);
 const pub=await request('/tutors/'+tutor.id+'/availability'+range);assert.equal(pub.status,200);assert.equal((await pub.json()).length,2);
 assert.equal((await request('/profile/availability'+range,'GET',tutor.cookie)).status,200);
 assert.equal((await request(path+'/'+row.id,'DELETE',other.cookie)).status,404);
 assert.equal((await request(path+'/'+row.id,'DELETE',tutor.cookie)).status,200);
 await db('users').where({id:tutor.id}).update({approval_status:'suspended'});
 assert.equal((await request('/tutors/'+tutor.id+'/availability'+range)).status,404);
 assert.equal((await request('/profile/availability'+range,'GET',tutor.cookie)).status,403);
 await db('users').where({id:tutor.id}).update({approval_status:'approved'});
 await db('sessions').where({id:tutor.tokenHash}).update({revoked_at:new Date()});
 assert.equal((await request('/profile/availability'+range,'GET',tutor.cookie)).status,403);
 }finally{await new Promise(resolve=>server.close(resolve));}
}
test('ST-112 combined availability HTTP on SQLite',async()=>{const db=knex({client:'better-sqlite3',connection:{filename:':memory:'},useNullAsDefault:true});try{await migrateMySQL(db);await exercise(db);}finally{await db.destroy();}});
test('ST-112 combined availability HTTP on disposable MySQL',{skip:process.env.TEST_MYSQL!=='1'},async()=>{if(process.env.DB_CLIENT!=='mysql2'||process.env.DB_NAME!=='smarttutor_test'||process.env.DB_HOST!=='127.0.0.1')throw Error('Disposable MySQL only');const db=createDatabaseConnection();try{await migrateMySQL(db);await exercise(db);}finally{await db.destroy();}});
