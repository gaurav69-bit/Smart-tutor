import test from 'node:test';
import assert from 'node:assert/strict';
import knex from 'knex';
import sharp from 'sharp';
import {migrateMySQL} from '../src/mysql-migrations.js';
import {createSchedulingService} from '../src/scheduling-service.js';
import {createResourceService} from '../src/resource-service.js';
import {createResourceFileService,verifyResourceFileReady} from '../src/resource-file-service.js';
const now=Date.UTC(2027,0,1),start=now+86400000,end=start+3600000;
async function fixture(){
 const db=knex({client:'better-sqlite3',connection:{filename:':memory:'},useNullAsDefault:true});
 await migrateMySQL(db);
 const ids={};
 for(const [name,role] of [['admin','admin'],['tutor','tutor'],['otherTutor','tutor'],['student','student'],['otherStudent','student']]){
  [ids[name]]=await db('users').insert({name,email:name+'@example.invalid',role,approval_status:'approved',email_verified_at:new Date(now)});
 }
 const [subject]=await db('subjects').insert({name:'Synthetic Week 6'});
 for(const u of [ids.tutor,ids.otherTutor])await db('profile_subjects').insert({user_id:u,subject_id:subject});
 await db('tutor_availability').insert({user_id:ids.tutor,starts_ms:start,ends_ms:end+7200000});
 const options={clock:()=>now,authenticateUser:async(_t,c)=>Object.hasOwn(ids,c)&&c!=='admin'?{id:ids[c]}:null,authenticateAdmin:async(_t,c)=>c==='admin'?{id:ids.admin,recent:true}:null};
 return {db,ids,subject,options};
}
test('ST-114/115 overlapping assignments, cancellation and reminder history on SQLite',async()=>{
 const {db,ids,subject,options}=await fixture();
 try{
  const service=createSchedulingService(db,options);
  const requests=[];
  for(const student_id of [ids.student,ids.otherStudent]){const [id]=await db('booking_requests').insert({student_id,preferred_tutor_id:ids.tutor,subject_id:subject,starts_ms:start,ends_ms:end,goals:'Synthetic',status:'pending',created_ms:now});requests.push(id);}
  const results=await Promise.allSettled(requests.map(id=>service.assign('admin',id,{tutor_id:ids.tutor})));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.filter(r=>r.status==='rejected'&&r.reason.code==='CONFLICT').length,1);
  const s=results.find(r=>r.status==='fulfilled').value;
  const participant=s.student_id===ids.student?'student':'otherStudent';
  await assert.rejects(service.requestChange('otherTutor',s.id,{kind:'cancel',reason:'Synthetic'}),{code:'NOT_FOUND'});
  const change=await service.requestChange(participant,s.id,{kind:'cancel',reason:'Synthetic'});
  await assert.rejects(service.reviewChange(participant,s.id,change.id,{decision:'approve',reason:'Synthetic'}),{code:'FORBIDDEN'});
  const cancelled=await service.reviewChange('admin',s.id,change.id,{decision:'approve',reason:'Synthetic'});
  assert.equal(cancelled.status,'cancelled');
  assert.equal((await db('session_reminder_intents').where({session_id:s.id}).first()).status,'cancelled');
  assert.equal((await db('session_events').where({session_id:s.id})).length,3);
  assert.deepEqual(await migrateMySQL(db),[]);
 }finally{await db.destroy();}
});
test('ST-116/117 draft privacy, real image sanitisation, publish, views and admin deletion',async()=>{
 const {db,ids,subject,options}=await fixture();
 try{
  const r=createResourceService(db,{...options,verifyFileReady:verifyResourceFileReady});
  const files=createResourceFileService(db,options);
  const draft=await r.createDraft('tutor',{title:'Algebra',description:'Synthetic lesson',subject_id:subject,difficulty:'beginner',type:'image'});
  await assert.rejects(r.get('student',draft.id),{code:'NOT_FOUND'});
  await assert.rejects(r.publish('tutor',draft.id,1),{code:'CONFLICT'});
  const png=await sharp({create:{width:16,height:16,channels:3,background:'white'}}).png().toBuffer();
  await assert.rejects(files.upload('otherTutor',draft.id,1,png,'image/png'),{code:'NOT_FOUND'});
  const attached=await files.upload('tutor',draft.id,1,png,'image/png');
  await assert.rejects(files.download('student',draft.id),{code:'NOT_FOUND'});
  const published=await r.publish('tutor',draft.id,attached.version);
  assert.equal(published.status,'published');
  assert.equal((await r.list('student',{keyword:'Algebra',subject_id:subject,limit:1})).total,1);
  assert.equal((await files.download('student',draft.id)).mime,'image/webp');
  await r.get('student',draft.id,{recordView:true});
  assert.equal((await db('resource_views').where({resource_id:draft.id}).first()).viewer_id,ids.student);
  await assert.rejects(r.remove('tutor',draft.id,published.version),{code:'FORBIDDEN'});
  await r.remove('admin',draft.id,published.version);
  await assert.rejects(files.download('student',draft.id),{code:'NOT_FOUND'});
  assert.equal((await r.list('student')).total,0);
 }finally{await db.destroy();}
});
