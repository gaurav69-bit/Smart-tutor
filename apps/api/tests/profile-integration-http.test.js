import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import knex from 'knex';
import sharp from 'sharp';
import {createApp} from '../src/app.js';
import {migrateMySQL} from '../src/mysql-migrations.js';
import {createDatabaseConnection} from '../src/database-connection.js';
import {createSessionToken,SESSION_COOKIE_NAME} from '../src/auth/session-token.js';

async function exercise(db){
  const origin='https://smarttutor.example.test';
  const add=async(name,role,status='approved')=>{
    const [id]=await db('users').insert({name,email:name+'@profile-http.example.test',role,approval_status:status,email_verified_at:new Date()});return id;
  };
  const tutor=await add('Profile Tutor','tutor'),student=await add('Profile Student','student'),pending=await add('Pending Tutor','tutor','pending');
  const [subject]=await db('subjects').insert({name:'Synthetic HTTP Subject'});
  const session=async id=>{
    const s=createSessionToken();
    await db('sessions').insert({id:s.tokenHash,user_id:id,expires_at:new Date(s.expiresAt)});
    return {...s,cookie:SESSION_COOKIE_NAME+'='+s.token};
  };
  const t=await session(tutor),s=await session(student);
  const server=createApp(db,{allowedOrigin:origin,checkRateLimit:async()=>true,profileIntegration:true}).listen(0,'127.0.0.1');
  try{
    await once(server,'listening');
    const base='http://127.0.0.1:'+server.address().port+'/api';
    const request=(path,{method='GET',cookie='',body,requestOrigin=origin}={})=>fetch(base+path,{method,headers:{cookie,origin:requestOrigin,...(body!==undefined&&!(body instanceof FormData)?{'content-type':'application/json'}:{})},...(body===undefined?{}:{body:body instanceof FormData?body:JSON.stringify(body)})});
    assert.equal((await request('/profile')).status,403);
    assert.equal((await request('/tutors/'+pending)).status,404);
    assert.ok((await (await request('/subjects')).json()).some(x=>x.id===subject));
    const edit={name:'Updated Tutor',bio:'Synthetic tutoring bio',timezone:'Australia/Sydney',subjects:[subject],qualifications:'Synthetic qualifications'};
    assert.equal((await request('/profile',{method:'PATCH',cookie:t.cookie,body:{...edit,role:'admin'}})).status,400);
    assert.equal((await request('/profile',{method:'PATCH',cookie:t.cookie,body:edit,requestOrigin:'https://evil.example.test'})).status,403);
    assert.equal((await request('/profile',{method:'PATCH',cookie:t.cookie,body:edit})).status,200);
    const own=await (await request('/profile',{cookie:t.cookie})).json();
    assert.equal(own.name,edit.name);assert.deepEqual(own.subjects,[subject]);
    const list=await (await request('/tutors?q=Updated&subject='+subject+'&page=1&limit=1')).json();
    assert.equal(list.length,1);assert.equal(list[0].id,tutor);assert.equal(Object.hasOwn(list[0],'email'),false);
    assert.equal((await request('/tutors?limit=0')).status,400);
    const png=await sharp({create:{width:20,height:20,channels:3,background:'red'}}).png().toBuffer();
    const upload=(cookie,bytes=png,mime='image/png',extra=false,requestOrigin=origin)=>{
      const f=new FormData();f.append('file',new Blob([bytes],{type:mime}),'synthetic.png');if(extra)f.append('extra','reject');
      return request('/profile/photo',{method:'POST',cookie,body:f,requestOrigin});
    };
    assert.equal((await upload('',png)).status,403);
    assert.equal((await upload(t.cookie,png,'image/jpeg')).status,400);
    assert.equal((await upload(t.cookie,png,'image/png',true)).status,400);
    assert.equal((await upload(t.cookie,png,'image/png',false,'https://evil.example.test')).status,403);
    assert.equal((await upload(t.cookie)).status,200);
    assert.equal((await upload(s.cookie)).status,200);
    const publicPhoto=await request('/users/'+tutor+'/photo');
    assert.equal(publicPhoto.status,200);assert.equal(publicPhoto.headers.get('content-type'),'image/webp');assert.equal(publicPhoto.headers.get('x-content-type-options'),'nosniff');assert.equal(publicPhoto.headers.get('cache-control'),'no-store');
    const meta=await sharp(Buffer.from(await publicPhoto.arrayBuffer())).metadata();assert.equal(meta.format,'webp');
    assert.equal((await request('/users/'+student+'/photo')).status,404);
    assert.equal((await request('/profile/photo',{cookie:s.cookie})).status,200);
    assert.equal((await request('/profile/photo')).status,403);
    assert.equal((await (await request('/tutors/'+tutor)).json()).photo,true);
    await db('users').where({id:tutor}).update({approval_status:'suspended'});
    assert.equal((await request('/users/'+tutor+'/photo')).status,404);
    assert.equal((await request('/profile',{cookie:t.cookie})).status,403);
    await db('users').where({id:tutor}).update({approval_status:'approved'});
    await db('sessions').where({id:t.tokenHash}).update({revoked_at:new Date()});
    assert.equal((await request('/profile/photo',{cookie:t.cookie})).status,403);
  }finally{await new Promise(resolve=>server.close(resolve));}
}
test('ST-110/111 combined profile and photo HTTP on SQLite',async()=>{
 const db=knex({client:'better-sqlite3',connection:{filename:':memory:'},useNullAsDefault:true});
 try{await migrateMySQL(db);await exercise(db);}finally{await db.destroy();}
});
test('ST-110/111 combined profile and photo HTTP on disposable MySQL',{skip:process.env.TEST_MYSQL!=='1'},async()=>{
 if(process.env.DB_CLIENT!=='mysql2'||process.env.DB_NAME!=='smarttutor_test'||process.env.DB_HOST!=='127.0.0.1')throw Error('Disposable MySQL only');
 const db=createDatabaseConnection();try{await migrateMySQL(db);await exercise(db);}finally{await db.destroy();}
});
