import test from 'node:test';
import assert from 'node:assert/strict';
import knex from 'knex';
import {createDatabaseConnection} from '../src/database-connection.js';
import {createHash} from 'node:crypto';
import {migrateMySQL} from '../src/mysql-migrations.js';
import {createResourceService} from '../src/resource-service.js';
import {createResourceFileService,verifyResourceFileReady} from '../src/resource-file-service.js';

async function exercise(db){
 const ids={},suffix=Date.now().toString(36)+Math.random().toString(36).slice(2,8);let subject;
 try{
  await migrateMySQL(db);
  let now=Date.now();
  for(const name of ['owner','other','student']){
   [ids[name]]=await db('users').insert({name,email:name+'-'+suffix+'@intent.example.invalid',role:name==='student'?'student':'tutor',approval_status:'approved',email_verified_at:new Date(now)});
  }
  [subject]=await db('subjects').insert({name:'Synthetic signed uploads '+suffix});
  await db('profile_subjects').insert({user_id:ids.owner,subject_id:subject});
  const objects=new Map(),puts=[],signed=[],downloads=[];
  const storage={
   signPut:async args=>{signed.push(args);return {url:'https://example.invalid/upload',headers:{'Content-Type':args.mime}};},
   readBounded:async({key,maxBytes})=>{const bytes=objects.get(key);if(!bytes||bytes.length>maxBytes)throw Error('Invalid simulated object');return Buffer.from(bytes);},
   putPrivate:async({key,data})=>{puts.push(key);objects.set(key,Buffer.from(data));},
   signGet:async args=>{downloads.push(args);return 'https://example.invalid/download';},
   remove:async({key})=>objects.delete(key)
  };
  const options={clock:()=>now,authenticateUser:async(_t,c)=>ids[c]?{id:ids[c]}:null,authenticateAdmin:async()=>null};
  const r=createResourceService(db,{...options,verifyFileReady:verifyResourceFileReady});
  // Synthetic inspector isolates upload lifecycle; actual PDF structure has separate tests.
  const files=createResourceFileService(db,{...options,storage,inspectPdf:async()=>true});
  const bytes=Buffer.concat([Buffer.from('%PDF-1.4\n'),Buffer.alloc(4*1024*1024,32),Buffer.from('\n%%EOF\n')]);
  const digest=b=>createHash('sha256').update(b).digest('hex');
  const input={byte_length:bytes.length,sha256:digest(bytes)};
  const draft=()=>r.createDraft('owner',{title:'Synthetic PDF',description:'Upload lifecycle test',subject_id:subject,difficulty:'beginner',type:'pdf'});
  const a=await draft();
  await assert.rejects(files.beginPdf('other',a.id,1,input),{code:'NOT_FOUND'});
  const expired=await files.beginPdf('owner',a.id,1,input);
  assert.equal(signed.at(-1).expiresIn,300);
  now+=1000;
  const replayed=await files.beginPdf('owner',a.id,1,input);
  assert.equal(replayed.intent_id,expired.intent_id);assert.equal(replayed.expires_at,expired.expires_at);
  assert.equal(signed.at(-1).expiresIn,299);
  await assert.rejects(files.beginPdf('owner',a.id,1,{...input,sha256:'a'.repeat(64)}),{code:'CONFLICT'});
  now+=300001;
  await assert.rejects(files.finishPdf('owner',a.id,1,expired.intent_id),{code:'CONFLICT'});
  const bad=await files.beginPdf('owner',a.id,1,input);
  objects.set(signed.at(-1).key,Buffer.alloc(bytes.length,65));
  await assert.rejects(files.finishPdf('owner',a.id,1,bad.intent_id),{code:'INVALID_FILE'});
  assert.equal(puts.length,0);
  const good=await files.beginPdf('owner',a.id,1,input);
  const staging=signed.at(-1).key;objects.set(staging,bytes);
  await assert.rejects(files.finishPdf('other',a.id,1,good.intent_id),{code:'NOT_FOUND'});
  await assert.rejects(files.finishPdf('owner',a.id,2,good.intent_id),{code:'CONFLICT'});
  const attached=await files.finishPdf('owner',a.id,1,good.intent_id);
  assert.equal(attached.version,2);assert.equal(puts.length,1);assert.ok(puts[0].startsWith('private/'));
  assert.equal(objects.has(staging),false);
  assert.equal(digest(objects.get(puts[0])),input.sha256);
  assert.deepEqual(await files.finishPdf('owner',a.id,1,good.intent_id),attached);
  assert.equal(puts.length,1);
  await assert.rejects(files.finishPdf('other',a.id,1,good.intent_id),{code:'NOT_FOUND'});
  await assert.rejects(files.download('student',a.id),{code:'NOT_FOUND'});
  await r.publish('owner',a.id,2);
  now+=300001;
  assert.deepEqual(await files.finishPdf('owner',a.id,1,good.intent_id),attached);
  const offline=createResourceFileService(db,options);
  assert.deepEqual(await offline.finishPdf('owner',a.id,1,good.intent_id),attached);
  assert.equal(puts.length,1);
  await assert.rejects(files.download('student',a.id),{code:'NOT_FOUND'});
  const [request]=await db('booking_requests').insert({student_id:ids.student,preferred_tutor_id:ids.owner,subject_id:subject,starts_ms:now,ends_ms:now+60000,goals:'Assigned subject fixture',status:'assigned',created_ms:now});
  await db('tutoring_sessions').insert({request_id:request,student_id:ids.student,tutor_id:ids.owner,subject_id:subject,starts_ms:now,ends_ms:now+60000,status:'completed'});
  assert.equal((await files.download('student',a.id)).expires_in,60);
  assert.equal(downloads[0].key,puts[0]);
  assert.equal(downloads[0].expiresIn,60);
  assert.equal((await db('resource_upload_intents').where({id:good.intent_id}).first()).status,'completed');
  const small=await draft(),smallBytes=Buffer.from('%PDF-1.4\nSynthetic\n%%EOF\n');
  const results=await Promise.all([files.upload('owner',small.id,1,smallBytes,'application/pdf'),files.upload('owner',small.id,1,smallBytes,'application/pdf')]);
  assert.deepEqual(results[0],results[1]);
  assert.equal((await db('resource_files').where({resource_id:small.id})).length,1);
  assert.equal((await db('resource_upload_intents').where({resource_id:small.id,status:'small_completed'})).length,1);
  await assert.rejects(files.upload('owner',small.id,1,Buffer.from('%PDF-1.4\nDifferent\n%%EOF\n'),'application/pdf'),{code:'CONFLICT'});
  await assert.rejects(files.upload('other',small.id,1,smallBytes,'application/pdf'),{code:'NOT_FOUND'});
  await r.publish('owner',small.id,2);
  assert.deepEqual(await offline.upload('owner',small.id,1,smallBytes,'application/pdf'),results[0]);
 }finally{
  try{
   if(subject)await db.transaction(async t=>{
    const resources=(await t('learning_resources').where({subject_id:subject}).select('id')).map(x=>x.id);
    for(const table of ['resource_upload_intents','resource_files','resource_views','resource_events'])await t(table).whereIn('resource_id',resources).del();
    await t('learning_resources').whereIn('id',resources).del();
    await t('profile_subjects').where({subject_id:subject}).del();
    await t('tutoring_sessions').where({subject_id:subject}).del();
    await t('booking_requests').where({subject_id:subject}).del();
    await t('subjects').where({id:subject}).del();
   });
   if(Object.keys(ids).length)await db('users').whereIn('id',Object.values(ids)).del();
  }finally{await db.destroy();}
 }
}
test('ST-118 signed upload intent ownership, expiry, checksum and one-time promotion (simulated storage)',async()=>exercise(knex({client:'better-sqlite3',connection:{filename:':memory:'},useNullAsDefault:true})));
test('ST-118 upload receipt replay on disposable MySQL (simulated storage)',{skip:process.env.TEST_MYSQL!=='1'},async()=>{
 if(process.env.DB_CLIENT!=='mysql2'||process.env.DB_NAME!=='smarttutor_test'||process.env.DB_HOST!=='127.0.0.1')throw Error('Disposable loopback MySQL required');
 await exercise(createDatabaseConnection());
});
