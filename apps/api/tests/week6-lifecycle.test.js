import test from 'node:test';
import assert from 'node:assert/strict';
import knex from 'knex';
import {createDatabaseConnection} from '../src/database-connection.js';
import sharp from 'sharp';
import {createAvailabilityService} from '../src/tutor-availability-service.js';
import {migrateMySQL} from '../src/mysql-migrations.js';
import {createSchedulingService} from '../src/scheduling-service.js';
import {createResourceService} from '../src/resource-service.js';
import {createResourceFileService,verifyResourceFileReady} from '../src/resource-file-service.js';
const now=Date.UTC(2027,0,1),start=now+86400000,end=start+3600000;
async function fixture(existing){
 const db=existing||knex({client:'better-sqlite3',connection:{filename:':memory:'},useNullAsDefault:true});
 await migrateMySQL(db);
 const ids={};
 const suffix=Date.now().toString(36)+Math.random().toString(36).slice(2,8);
 for(const [name,role] of [['admin','admin'],['tutor','tutor'],['otherTutor','tutor'],['student','student'],['otherStudent','student']]){
  [ids[name]]=await db('users').insert({name,email:name+'-'+suffix+'@example.invalid',role,approval_status:'approved',email_verified_at:new Date(now)});
 }
 const [subject]=await db('subjects').insert({name:'Synthetic Week 6 '+suffix});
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
  await assert.rejects(files.download('student',draft.id),{code:'NOT_FOUND'});
  const [request]=await db('booking_requests').insert({student_id:ids.student,preferred_tutor_id:ids.tutor,subject_id:subject,starts_ms:start,ends_ms:end,goals:'Synthetic assigned subject',status:'pending',created_ms:now});
  const assigned=await createSchedulingService(db,options).assign('admin',request,{tutor_id:ids.tutor});
  assert.equal((await files.download('student',draft.id)).mime,'image/webp');
  await assert.rejects(files.download('otherStudent',draft.id),{code:'NOT_FOUND'});
  await assert.rejects(files.download('otherTutor',draft.id),{code:'NOT_FOUND'});
  await db('tutoring_sessions').where({id:assigned.id}).update({status:'cancelled'});
  await assert.rejects(files.download('student',draft.id),{code:'NOT_FOUND'});
  await db('tutoring_sessions').where({id:assigned.id}).update({status:'completed'});
  assert.equal((await files.download('student',draft.id)).mime,'image/webp');
  await r.get('student',draft.id,{recordView:true});
  assert.equal((await db('resource_views').where({resource_id:draft.id}).first()).viewer_id,ids.student);
  await assert.rejects(r.remove('tutor',draft.id,published.version),{code:'FORBIDDEN'});
  await r.remove('admin',draft.id,published.version);
  await assert.rejects(files.download('student',draft.id),{code:'NOT_FOUND'});
  assert.equal((await r.list('student')).total,0);
 }finally{await db.destroy();}
});

test('ST-118 real MySQL: simultaneous assignments for same tutor and same student', {skip:process.env.TEST_MYSQL!=='1'},async()=>{
 if(process.env.DB_CLIENT!=='mysql2'||process.env.DB_NAME!=='smarttutor_test'||process.env.DB_HOST!=='127.0.0.1')throw Error('Disposable loopback MySQL required');
 const {db,ids,subject,options}=await fixture(createDatabaseConnection());
 try{
  await db('tutor_availability').insert({user_id:ids.otherTutor,starts_ms:start,ends_ms:end+7200000});
  const service=createSchedulingService(db,options);
  const make=async(student,tutor)=>{const [id]=await db('booking_requests').insert({student_id:student,preferred_tutor_id:tutor,subject_id:subject,starts_ms:start,ends_ms:end,goals:'Synthetic',status:'pending',created_ms:now});return id;};
  const a=await make(ids.student,ids.tutor),b=await make(ids.otherStudent,ids.tutor);
  const first=await Promise.allSettled([service.assign('admin',a,{tutor_id:ids.tutor}),service.assign('admin',b,{tutor_id:ids.tutor})]);
  assert.equal(first.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(first.filter(x=>x.status==='rejected'&&x.reason.code==='CONFLICT').length,1);
  const winner=first.find(x=>x.status==='fulfilled').value;
  const next=await make(winner.student_id,ids.otherTutor);
  await assert.rejects(service.assign('admin',next,{tutor_id:ids.otherTutor}),{code:'CONFLICT'});
  assert.equal(Number((await db('tutoring_sessions').where({tutor_id:ids.tutor,status:'scheduled'}).count({n:'*'}).first()).n),1);
  // Competing assignment and approved reschedule target the same tutor/time.
  const laterStart=end+3600000,laterEnd=end+7200000;
  const participant=Number(winner.student_id)===Number(ids.student)?'student':'otherStudent';
  const loserStudent=Number(winner.student_id)===Number(ids.student)?ids.otherStudent:ids.student;
  const change=await service.requestChange(participant,winner.id,{kind:'reschedule',reason:'Synthetic race',starts_at:new Date(laterStart).toISOString(),ends_at:new Date(laterEnd).toISOString()});
  const [competing]=await db('booking_requests').insert({student_id:loserStudent,preferred_tutor_id:ids.tutor,subject_id:subject,starts_ms:laterStart,ends_ms:laterEnd,goals:'Synthetic race',status:'pending',created_ms:now});
  const mixed=await Promise.allSettled([service.reviewChange('admin',winner.id,change.id,{decision:'approve',reason:'Synthetic race'}),service.assign('admin',competing,{tutor_id:ids.tutor})]);
  assert.equal(mixed.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(mixed.filter(x=>x.status==='rejected'&&x.reason.code==='CONFLICT').length,1);
  const current=await db('tutoring_sessions').where({id:winner.id}).first();
  const changeRow=await db('session_change_requests').where({id:change.id}).first();
  const target=await db('tutoring_sessions').where({tutor_id:ids.tutor,status:'scheduled'}).where('starts_ms','<',laterEnd).where('ends_ms','>',laterStart);
  assert.equal(target.length,1);
  assert.equal(changeRow.status,mixed[0].status==='fulfilled'?'approved':'pending');
  assert.equal(Number(current.version),mixed[0].status==='fulfilled'?2:1);
  assert.equal((await db('session_reminder_intents').where({session_id:winner.id,status:'pending'})).length,1);
  // Two different tutors competing for the same student in a free time range.
  const [x]=await db('booking_requests').insert({student_id:loserStudent,preferred_tutor_id:ids.tutor,subject_id:subject,starts_ms:end,ends_ms:laterStart,goals:'Synthetic student race',status:'pending',created_ms:now});
  const [y]=await db('booking_requests').insert({student_id:loserStudent,preferred_tutor_id:ids.otherTutor,subject_id:subject,starts_ms:end,ends_ms:laterStart,goals:'Synthetic student race',status:'pending',created_ms:now});
  const race=await Promise.allSettled([service.assign('admin',x,{tutor_id:ids.tutor}),service.assign('admin',y,{tutor_id:ids.otherTutor})]);
  assert.equal(race.filter(v=>v.status==='fulfilled').length,1);
  assert.equal(race.filter(v=>v.status==='rejected'&&v.reason.code==='CONFLICT').length,1);
  assert.deepEqual(await migrateMySQL(db),[]);
 }finally{
  await db.transaction(async t=>{
   const sessions=(await t('tutoring_sessions').whereIn('student_id',[ids.student,ids.otherStudent]).select('id')).map(x=>x.id);
   for(const table of ['session_reminder_intents','session_change_requests','session_events'])await t(table).whereIn('session_id',sessions).del();
   await t('tutoring_sessions').whereIn('id',sessions).del();
   await t('booking_requests').whereIn('student_id',[ids.student,ids.otherStudent]).del();
   for(const table of ['tutor_availability','profile_subjects'])await t(table).whereIn('user_id',Object.values(ids)).del();
   await t('subjects').where({id:subject}).del();
   await t('users').whereIn('id',Object.values(ids)).del();
  });await db.destroy();
 }
});

test('ST-115 reschedule conflict rollback, rejection, successful change and attendance completion',async()=>{
 const {db,ids,subject,options}=await fixture();let time=now;
 try{
  const service=createSchedulingService(db,{...options,clock:()=>time});
  const make=async(student,from,to)=>{const [id]=await db('booking_requests').insert({student_id:student,preferred_tutor_id:ids.tutor,subject_id:subject,starts_ms:from,ends_ms:to,goals:'Synthetic',status:'pending',created_ms:now});return service.assign('admin',id,{tutor_id:ids.tutor});};
  const s=await make(ids.student,start,end);
  await make(ids.otherStudent,end,end+3600000);
  const request=async(from,to)=>service.requestChange('student',s.id,{kind:'reschedule',reason:'Synthetic',starts_at:new Date(from).toISOString(),ends_at:new Date(to).toISOString()});
  const bad=await request(end,end+3600000);
  await assert.rejects(service.reviewChange('admin',s.id,bad.id,{decision:'approve',reason:'Conflict'}),{code:'CONFLICT'});
  assert.equal((await db('session_change_requests').where({id:bad.id}).first()).status,'pending');
  assert.equal((await db('tutoring_sessions').where({id:s.id}).first()).version,1);
  await service.reviewChange('admin',s.id,bad.id,{decision:'reject',reason:'Conflict'});
  const good=await request(end+3600000,end+7200000);
  const moved=await service.reviewChange('admin',s.id,good.id,{decision:'approve',reason:'Available'});
  assert.equal(moved.starts_at,new Date(end+3600000).toISOString());
  assert.equal(moved.version,2);
  const reminders=await db('session_reminder_intents').where({session_id:s.id}).orderBy('version');
  assert.deepEqual(reminders.map(x=>x.status),['cancelled','pending']);
  await assert.rejects(service.complete('admin',s.id,{attendance:'attended',reason:'Too early'}),{code:'CONFLICT'});
  time=end+7200000;
  const complete=await service.complete('admin',s.id,{attendance:'attended',reason:'Completed'});
  assert.equal(complete.status,'completed');assert.equal(complete.attendance,'attended');
  assert.equal((await db('session_reminder_intents').where({session_id:s.id,status:'pending'})).length,0);
 }finally{await db.destroy();}
});

test('ST-114 availability changes cannot invalidate an existing scheduled session',async()=>{
 const {db,ids,subject,options}=await fixture();
 try{
  const availability=createAvailabilityService(db,options),scheduling=createSchedulingService(db,options);
  const [request]=await db('booking_requests').insert({student_id:ids.student,preferred_tutor_id:ids.tutor,subject_id:subject,starts_ms:start,ends_ms:end,goals:'Synthetic',status:'pending',created_ms:now});
  const session=await scheduling.assign('admin',request,{tutor_id:ids.tutor});
  const slot=await db('tutor_availability').where({user_id:ids.tutor}).first();
  const interval={starts_at:new Date(start).toISOString(),ends_at:new Date(end).toISOString()};
  await assert.rejects(availability.add('tutor','exception',interval),{code:'INTERVAL_CONFLICT'});
  await assert.rejects(availability.remove('tutor','availability',slot.id),{code:'INTERVAL_CONFLICT'});
  assert.equal((await db('tutor_availability').where({id:slot.id})).length,1);
  const change=await scheduling.requestChange('student',session.id,{kind:'cancel',reason:'Synthetic'});
  await scheduling.reviewChange('admin',session.id,change.id,{decision:'approve',reason:'Synthetic'});
  await availability.add('tutor','exception',interval);
  await availability.remove('tutor','availability',slot.id);
 }finally{await db.destroy();}
});
