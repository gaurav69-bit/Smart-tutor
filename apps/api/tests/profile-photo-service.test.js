import test from 'node:test';
import assert from 'node:assert/strict';
import knex from 'knex';
import sharp from 'sharp';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrateMySQL } from '../src/mysql-migrations.js';
import { createProfilePhotoService, sanitizeProfilePhoto } from '../src/profile-photo-service.js';
import { createTutorProfileService } from '../src/tutor-profile-service.js';

const fixture = () => sharp({create:{width:32,height:24,channels:3,background:'#4488cc'}});
test('ST-111 decodes and rewrites only supported still images without metadata', async () => {
  for (const format of ['jpeg','png','webp']) {
    const input = await fixture().withMetadata({orientation:6}).toFormat(format).toBuffer();
    const output = await sanitizeProfilePhoto(input, 'image/'+format);
    const meta = await sharp(output.data).metadata();
    assert.equal(output.mime, 'image/webp');
    assert.equal(meta.format, 'webp');
    assert.equal(meta.exif, undefined);
    assert.equal(meta.icc, undefined);
    assert.equal(meta.xmp, undefined);
    assert.equal(meta.orientation, undefined);
  }
  const png = await fixture().png().toBuffer();
  const fakeApng = Buffer.concat([png.subarray(0,33), Buffer.from('000000086163544c000000020000000000000000','hex'),png.subarray(33)]);
  const webp = await fixture().webp().toBuffer();
  const animChunk = Buffer.from('414e494d06000000000000000000','hex');
  const fakeAnimatedWebp = Buffer.concat([webp,animChunk]);
  fakeAnimatedWebp.writeUInt32LE(fakeAnimatedWebp.length-8,4);
  const invalid = [
    [png,'image/jpeg'],[Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),'image/svg+xml'],
    [Buffer.alloc(3*1024*1024+1),'image/png'],[Buffer.alloc(0),'image/png'],
    [png.subarray(0,40),'image/png'],[fakeApng,'image/png'],
    [fakeAnimatedWebp,'image/webp'],[Buffer.concat([png,Buffer.from('trailing')]),'image/png'],
    [await sharp({create:{width:4100,height:4100,channels:3,background:'white'}}).png().toBuffer(),'image/png']
  ];
  for (const [bytes,mime] of invalid) await assert.rejects(sanitizeProfilePhoto(bytes,mime),{code:'INVALID_IMAGE'});
  const resized = await sanitizeProfilePhoto(await sharp({create:{width:1500,height:1200,channels:3,background:'white'}}).jpeg().toBuffer(),'image/jpeg');
  const size = await sharp(resized.data).metadata();
  assert.equal(size.width,1024);
  assert.ok(size.height<=1024);
});
export async function exercisePhotos(db) {
  const add = async (name,role,approval_status,verified=true) => {
    const [id] = await db('users').insert({name,email:name+'@st111.example.test',role,approval_status,email_verified_at:verified?new Date():null});
    return id;
  };
  const tutor=await add('photo-tutor','tutor','approved'), student=await add('photo-student','student','approved');
  const pending=await add('photo-pending','tutor','pending'), unverified=await add('photo-unverified','tutor','approved',false);
  const auth = async (_trx,context) => Number.isSafeInteger(context)?{id:context}:null;
  const service=createProfilePhotoService(db,{authenticateUser:auth});
  const profiles=createTutorProfileService(db,{authenticateUser:auth});
  const jpeg=await fixture().jpeg().toBuffer();
  const png=await fixture().png().toBuffer();
  await assert.rejects(service.upload(null,jpeg,'image/jpeg'),{code:'FORBIDDEN'});
  await assert.rejects(service.upload(pending,jpeg,'image/jpeg'),{code:'FORBIDDEN'});
  await assert.rejects(service.upload(unverified,jpeg,'image/jpeg'),{code:'FORBIDDEN'});
  await assert.rejects(service.getOwn(student),{code:'NOT_FOUND'});
  await service.upload(tutor,jpeg,'image/jpeg');
  await service.upload(student,png,'image/png');
  assert.equal((await service.getOwn(student)).mime,'image/webp');
  await assert.rejects(service.getPublic(student),{code:'NOT_FOUND'});
  await assert.rejects(service.getPublic(pending),{code:'NOT_FOUND'});
  await assert.rejects(service.getPublic(unverified),{code:'NOT_FOUND'});
  assert.equal((await profiles.getTutor(tutor)).photo,true);
  assert.equal((await profiles.getProfile(student)).photo,true);
  const before=(await service.getPublic(tutor)).data;
  await assert.rejects(service.upload(tutor,Buffer.from('bad'),'image/jpeg'),{code:'INVALID_IMAGE'});
  assert.deepEqual((await service.getPublic(tutor)).data,before);
  await service.upload(tutor,png,'image/png');
  assert.equal(Number((await db('profile_photos').where({user_id:tutor}).count({n:'*'}).first()).n),1);
  const persisted=(await service.getPublic(tutor)).data;
  assert.equal((await sharp(persisted).metadata()).format,'webp');
  await db('users').where({id:tutor}).update({approval_status:'suspended'});
  await assert.rejects(service.getPublic(tutor),{code:'NOT_FOUND'});
  await assert.rejects(service.getOwn(tutor),{code:'FORBIDDEN'});
  await db('users').where({id:tutor}).update({approval_status:'approved'});
  assert.deepEqual((await service.getPublic(tutor)).data,persisted);
  return {tutor,student,persisted};
}
test('ST-111 ownership, status restrictions and durable SQLite photo storage',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'st111-'));
  const open=()=>knex({client:'better-sqlite3',connection:{filename:join(dir,'photos.sqlite')},useNullAsDefault:true});
  let db=open();
  try {
    await migrateMySQL(db);
    const {tutor,student,persisted}=await exercisePhotos(db);
    await db.destroy(); db=open();
    assert.deepEqual(await migrateMySQL(db),[]);
    const service=createProfilePhotoService(db);
    assert.deepEqual((await service.getPublic(tutor)).data,persisted);
    await assert.rejects(service.getPublic(student),{code:'NOT_FOUND'});
    await assert.rejects(service.getOwn(tutor),{code:'SERVICE_UNAVAILABLE'});
  } finally {await db.destroy(); await rm(dir,{recursive:true,force:true});}
});
