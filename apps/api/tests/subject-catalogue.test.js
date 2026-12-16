import test from 'node:test';
import assert from 'node:assert/strict';
import knex from 'knex';
import { migrateMySQL } from '../src/mysql-migrations.js';
import { createDatabaseConnection } from '../src/database-connection.js';
import { validateRegistrationProfile } from '../src/auth/registration-profile.js';
import { saveRegistrationDetails } from '../src/registration-details.js';
import { canonicalSubjectName, reconcileSubjectCatalogue } from '../src/subject-catalogue.js';
import { createTutorProfileService, validateSubjectIds } from '../src/tutor-profile-service.js';

test('ST-110 signup rejects placeholder variants and normalizes math aliases', () => {
  const profile = { role:'tutor', username:'catalogue_tutor', qualifications:'Synthetic', bio:'Synthetic', terms:true };
  for (const subject of ['all',' All ','ALL SUBJECTS','any']) {
    assert.equal(validateRegistrationProfile({...profile, subject}).valid,false);
    assert.equal(canonicalSubjectName(subject),null);
  }
  for (const subject of ['math','MATHS',' Mathematics ']) {
    assert.equal(validateRegistrationProfile({...profile, subject}).valid,true);
    assert.equal(canonicalSubjectName(subject),'Mathematics');
  }
  assert.equal(canonicalSubjectName('Computer science'),canonicalSubjectName('COMPUTER SCIENCE'));
});
async function exercise(db) {
  await migrateMySQL(db);
  const add = async (suffix,role='tutor') => {
    const [id] = await db('users').insert({name:'Catalogue Regression '+suffix,email:'catalogue-'+suffix+'@example.test',role,approval_status:'approved',email_verified_at:new Date()});
    return id;
  };
  const [math] = await db('subjects').insert({name:'Mathematics'});
  const [alias] = await db('subjects').insert({name:'Math'});
  const [placeholder] = await db('subjects').insert({name:'All'});
  const [science] = await db('subjects').insert({name:'Catalogue Science'});
  const first = await add('first'), second = await add('second'), third = await add('third');
  await db('profile_subjects').insert([{user_id:first,subject_id:math},{user_id:first,subject_id:alias},{user_id:second,subject_id:alias},{user_id:third,subject_id:placeholder}]);
  const svc = createTutorProfileService(db,{authenticateUser:async(_trx,id)=>({id})});
  assert.equal(await validateSubjectIds(db,[placeholder]),false);
  assert.ok(!(await svc.listSubjects()).some(r=>r.id===placeholder));
  const refused = await reconcileSubjectCatalogue(db);
  assert.equal(refused.applied,false);
  assert.deepEqual(refused.unresolvedProfileLinks,[{user_id:third,subject_id:placeholder}]);
  assert.ok(await db('subjects').where({id:alias}).first());
  assert.ok(await db('profile_subjects').where({user_id:third,subject_id:placeholder}).first());
  // Fixture owner explicitly selects a legitimate subject, never inferred.
  await svc.updateProfile(third,{name:'Catalogue Regression third',bio:'',timezone:'Australia/Sydney',qualifications:'Synthetic',subjects:[science]});
  const result = await reconcileSubjectCatalogue(db);
  assert.equal(result.applied,true);
  assert.equal(result.canonicalMathematicsId,math);
  assert.equal(await db('subjects').where({id:alias}).first(),undefined);
  assert.equal(await db('subjects').where({id:placeholder}).first(),undefined);
  assert.deepEqual((await svc.getProfile(first)).subjects,[math]);
  assert.deepEqual((await svc.getProfile(second)).subjects,[math]);
  assert.deepEqual((await svc.getProfile(third)).subjects,[science]);
  assert.deepEqual((await svc.listTutors({q:'Catalogue Regression',subject:math})).map(r=>r.id),[first,second]);
  assert.equal((await svc.getTutor(first)).rating,null);
  assert.deepEqual((await svc.getTutor(first)).reviews,[]);
  const fourth=await add('fourth'), fifth=await add('fifth'), sixth=await add('sixth');
  const profile={username:'catalogue_fourth',subject:'mAtH',terms:true,qualifications:'Synthetic'};
  await db.transaction(trx=>saveRegistrationDetails(trx,fourth,'tutor',profile));
  assert.equal((await db('profile_subjects').where({user_id:fourth}).first()).subject_id,math);
  await db.transaction(trx=>saveRegistrationDetails(trx,fifth,'tutor',{...profile,username:'catalogue_fifth',subject:'catalogue science'}));
  assert.equal((await db('profile_subjects').where({user_id:fifth}).first()).subject_id,science);
  await assert.rejects(db.transaction(trx=>saveRegistrationDetails(trx,sixth,'tutor',{...profile,username:'catalogue_sixth',subject:'ALL'})),{code:'INVALID_SUBJECT'});
  assert.equal(await db('account_registration_details').where({user_id:sixth}).first(),undefined);
  assert.deepEqual((await reconcileSubjectCatalogue(db)).removedIds,[]);
}
test('ST-110 catalogue reconciliation preserves links on SQLite',async()=>{
  const db=knex({client:'better-sqlite3',connection:{filename:':memory:'},useNullAsDefault:true});
  try{await exercise(db);}finally{await db.destroy();}
});
test('ST-110 catalogue reconciliation on disposable MySQL',{skip:process.env.TEST_MYSQL!=='1'},async()=>{
  if(process.env.DB_CLIENT!=='mysql2'||process.env.DB_NAME!=='smarttutor_test'||process.env.DB_HOST!=='127.0.0.1')throw Error('Disposable MySQL only');
  const db=createDatabaseConnection();
  try{await exercise(db);}finally{await db.destroy();}
});
