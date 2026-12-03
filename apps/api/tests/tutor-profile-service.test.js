import test from 'node:test';
import assert from 'node:assert/strict';
import knex from 'knex';
import { migrateMySQL } from '../src/mysql-migrations.js';
import { createTutorProfileService, validateSubjectIds } from '../src/tutor-profile-service.js';

export async function exerciseTutorProfiles(db) {
  const add = async (name, role, approval_status, verified = true) => {
    const [id] = await db('users').insert({ name, email: name.toLowerCase().replaceAll(' ', '-') + '@st110.example.test', role, approval_status, email_verified_at: verified ? new Date() : null });
    return id;
  };
  const [math] = await db('subjects').insert({ name: 'ST110 Mathematics' });
  const [science] = await db('subjects').insert({ name: 'ST110 Science' });
  const tutor = await add('ST110 Alice', 'tutor', 'approved');
  const other = await add('ST110 Bob', 'tutor', 'approved');
  const pending = await add('ST110 Pending', 'tutor', 'pending');
  const suspended = await add('ST110 Suspended', 'tutor', 'suspended');
  const rejected = await add('ST110 Rejected', 'tutor', 'rejected');
  const unverified = await add('ST110 Unverified', 'tutor', 'approved', false);
  const student = await add('ST110 Student', 'student', 'approved');
  const service = createTutorProfileService(db, { authenticateUser: async (_trx, context) => ({ id: context }) });
  await db('profile_subjects').insert([{ user_id: tutor, subject_id: math }, { user_id: other, subject_id: science }]);
  const query = { q: 'ST110' };
  assert.deepEqual((await service.listTutors(query)).map(x => x.id), [tutor, other]);
  assert.deepEqual((await service.listTutors({ ...query, subject: math })).map(x => x.id), [tutor]);
  assert.deepEqual((await service.listTutors({ ...query, page: 2, limit: 1 })).map(x => x.id), [other]);
  assert.deepEqual(await service.listTutors({ q: 'ST110%' }), []);
  assert.deepEqual((await service.listTutors({ q: 'ST110 Mathematics' })).map(x => x.id), [tutor]);
  assert.equal(await validateSubjectIds(db, [math, science]), true);
  assert.equal(await validateSubjectIds(db, [math, math]), false);
  assert.equal(await validateSubjectIds(db, [999999]), false);
  for (const id of [pending, suspended, rejected, unverified, student]) await assert.rejects(service.getTutor(id), { code: 'NOT_FOUND' });
  for (const input of [{ limit: 101 }, { page: 0 }, { subject: '1' }, { q: 'a'.repeat(101) }]) await assert.rejects(service.listTutors(input), { code: 'VALIDATION_ERROR' });
  const edit = { name: 'ST110 Alice Updated', bio: 'Teaching algebra', timezone: 'Australia/Sydney', qualifications: 'Degree', subjects: [math, science] };
  await assert.rejects(service.updateProfile(pending, edit), { code: 'FORBIDDEN' });
  await assert.rejects(service.updateProfile(tutor, { ...edit, role: 'admin' }), { code: 'VALIDATION_ERROR' });
  await assert.rejects(service.updateProfile(tutor, { ...edit, address: 'private' }), { code: 'VALIDATION_ERROR' });
  await assert.rejects(service.updateProfile(tutor, { ...edit, timezone: 'Invalid/Timezone' }), { code: 'VALIDATION_ERROR' });
  await assert.rejects(service.updateProfile(tutor, { ...edit, subjects: [999999] }), { code: 'VALIDATION_ERROR' });
  await service.updateProfile(tutor, edit);
  await service.updateProfile(tutor, { ...edit, bio: 'Updated algebra' });
  const profile = await service.getProfile(tutor);
  assert.equal(profile.bio, 'Updated algebra');
  assert.deepEqual(profile.subjects, [math, science]);
  assert.equal(profile.timezone, 'Australia/Sydney');
  const publicRow = await service.getTutor(tutor);
  assert.equal(publicRow.qualifications, 'Degree');
  for (const key of ['email','address','timezone','password_hash','role']) assert.equal(Object.hasOwn(publicRow, key), false);
  assert.deepEqual(publicRow.reviews, []);
  assert.equal(publicRow.rating, null);
  await service.updateProfile(student, { name: 'ST110 Student', bio: '', timezone: 'Australia/Sydney', subjects: [math], address: 'Private address' });
  assert.equal((await service.getProfile(student)).address, 'Private address');
  await assert.rejects(service.updateProfile(student, edit), { code: 'VALIDATION_ERROR' });
  assert.deepEqual(await migrateMySQL(db), []);
}
test('ST-110 tutor discovery and owner profile persistence on SQLite', async () => {
  const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
  try { await migrateMySQL(db); await exerciseTutorProfiles(db); } finally { await db.destroy(); }
});
