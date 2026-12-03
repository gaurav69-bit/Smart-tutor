import test from 'node:test';
import assert from 'node:assert/strict';
import knex from 'knex';
import {migrateMySQL} from '../src/mysql-migrations.js';
import {createDatabaseConnection} from '../src/database-connection.js';
import {createAvailabilityService,normalizeInterval} from '../src/tutor-availability-service.js';
const interval=(starts_at,ends_at)=>({starts_at,ends_at});
async function exercise(db){
  const [tutor]=await db('users').insert({name:'Availability Tutor',email:'availability-tutor@example.test',role:'tutor',approval_status:'approved',email_verified_at:new Date()});
  const [other]=await db('users').insert({name:'Other Tutor',email:'availability-other@example.test',role:'tutor',approval_status:'approved',email_verified_at:new Date()});
  const [student]=await db('users').insert({name:'Availability Student',email:'availability-student@example.test',role:'student',approval_status:'approved',email_verified_at:new Date()});
  const service=createAvailabilityService(db,{authenticateUser:async(_trx,ctx)=>({id:ctx})});
  const slot=interval('2026-12-10T10:00:00+11:00','2026-12-10T12:00:00+11:00');
  const range=interval('2026-12-09T22:00:00Z','2026-12-10T03:00:00Z');
  for(const bad of [interval('2026-12-10T10:00:00','2026-12-10T12:00:00Z'),interval('2026-02-30T00:00:00Z','2026-03-02T00:00:00Z'),interval('2026-12-10T12:00:00Z','2026-12-10T12:00:00Z'),interval('2026-12-10T10:00:00+15:00','2026-12-10T12:00:00Z')])assert.throws(()=>normalizeInterval(bad),{code:'VALIDATION_ERROR'});
  await assert.rejects(service.add(student,'availability',slot),{code:'FORBIDDEN'});
  const a=await service.add(tutor,'availability',slot);
  assert.equal(a.starts_at,'2026-12-09T23:00:00.000Z');
  await assert.rejects(service.add(tutor,'availability',slot),{code:'INTERVAL_CONFLICT'});
  const adjacent=await service.add(tutor,'availability',interval('2026-12-10T01:00:00Z','2026-12-10T02:00:00Z'));
  const e=await service.add(tutor,'exception',interval('2026-12-10T00:00:00Z','2026-12-10T00:30:00Z'));
  assert.deepEqual((await service.listPublic(tutor,range)).map(x=>[x.starts_at,x.ends_at]),[
    ['2026-12-09T23:00:00.000Z','2026-12-10T00:00:00.000Z'],
    ['2026-12-10T00:30:00.000Z','2026-12-10T01:00:00.000Z'],
    ['2026-12-10T01:00:00.000Z','2026-12-10T02:00:00.000Z']]);
  assert.equal((await service.listOwn(tutor,range)).exceptions.length,1);
  await assert.rejects(service.remove(other,'availability',a.id),{code:'NOT_FOUND'});
  await service.remove(tutor,'exception',e.id);
  assert.equal((await service.listPublic(tutor,range)).length,2);
  await service.remove(tutor,'availability',adjacent.id);
  if(db.client.config.client==='mysql2'){
    const race=interval('2026-12-11T01:00:00Z','2026-12-11T02:00:00Z');
    const results=await Promise.allSettled([service.add(tutor,'availability',race),service.add(tutor,'availability',race)]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(results.filter(r=>r.status==='rejected'&&r.reason.code==='INTERVAL_CONFLICT').length,1);
  }
  await db('users').where({id:tutor}).update({approval_status:'suspended'});
  await assert.rejects(service.listPublic(tutor,range),{code:'NOT_FOUND'});
  await assert.rejects(service.listOwn(tutor,range),{code:'FORBIDDEN'});
}
test('ST-112 availability offsets, boundaries, exceptions and permissions on SQLite',async()=>{
 const db=knex({client:'better-sqlite3',connection:{filename:':memory:'},useNullAsDefault:true});
 try{await migrateMySQL(db);await exercise(db);}finally{await db.destroy();}
});
test('ST-112 availability on disposable MySQL',{skip:process.env.TEST_MYSQL!=='1'},async()=>{
 if(process.env.DB_CLIENT!=='mysql2'||process.env.DB_NAME!=='smarttutor_test'||process.env.DB_HOST!=='127.0.0.1')throw Error('Disposable MySQL only');
 const db=createDatabaseConnection();try{await migrateMySQL(db);await exercise(db);}finally{await db.destroy();}
});
