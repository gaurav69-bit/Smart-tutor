import test from 'node:test';
import assert from 'node:assert/strict';
import knex from 'knex';
import { migrateUsernameReservations } from '../src/username-reservation.js';
import { createAdminAccountService } from '../src/admin-account-service.js';
import { createDatabaseConnection } from '../src/database-connection.js';
import { migrateMySQL } from '../src/mysql-migrations.js';
import { registerWithVerificationOutbox } from '../src/registration-outbox.js';
import { createVerificationToken } from '../src/auth/verification-token.js';

async function exercise(t, db) {
  t.after(() => db.destroy());
  await migrateMySQL(db);
  const [admin] = await db('users').insert({
    name: 'Synthetic Username Admin', email: 'username-reservation-admin@example.test',
    role: 'admin', approval_status: 'approved', email_verified_at: new Date()
  });
  const service = createAdminAccountService(db, {
    authenticateAdmin: async () => ({ id: admin, recent: true }),
    validateSubjects: async () => true
  });
  const enrol = (email, username) => service.enrolStudent({}, {
    name: 'Synthetic Pending Student', email, username, dob: '2000-01-01',
    address: 'Synthetic address', subjects: [1]
  });
  const register = (email, username) => {
    const { token, expiresAt } = createVerificationToken();
    return registerWithVerificationOutbox(db, {
      account: { name: 'Synthetic Public Student', email, role: 'student', passwordHash: 'synthetic-test-hash' },
      validatedProfile: { username, subject: 'Synthetic subject', terms: true },
      token, expiresAt, message: { subject: 'Synthetic verification', body: 'Local test only' }
    });
  };

  await enrol('username-enrolled@example.test', 'Reserved_Student');
  await assert.rejects(register('username-blocked@example.test', 'reserved_student'), { code: 'DUPLICATE_USERNAME' });
  assert.equal(await db('users').where({ email: 'username-blocked@example.test' }).first(), undefined);
  await register('username-public@example.test', 'Reserved_Public');
  await assert.rejects(enrol('username-admin-blocked@example.test', 'reserved_public'), { code: 'DUPLICATE_USERNAME' });
  assert.equal(await db('users').where({ email: 'username-admin-blocked@example.test' }).first(), undefined);

  const raceEmails = ['username-race-admin@example.test', 'username-race-public@example.test'];
  const outcomes = await Promise.allSettled([
    enrol(raceEmails[0], 'Race_Name'),
    register(raceEmails[1], 'race_name')
  ]);
  assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(outcomes.find(result => result.status === 'rejected').reason.code, 'DUPLICATE_USERNAME');
  const survivors = await db('users').whereIn('email', raceEmails);
  assert.equal(survivors.length, 1);
  const owner = await db('username_reservations').where({ username: 'race_name' }).first();
  assert.equal(owner.user_id, survivors[0].id);
}

test('enrolment and public registration share normalized username reservations on SQLite', async t => {
  await exercise(t, knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true }));
});

test('concurrent username reservation on disposable MySQL', { skip: process.env.TEST_MYSQL !== '1' }, async t => {
  if (process.env.DB_CLIENT !== 'mysql2' || process.env.DB_NAME !== 'smarttutor_test' ||
      process.env.DB_HOST !== '127.0.0.1') throw new Error('Disposable local MySQL database required');
  await exercise(t, createDatabaseConnection());
});

test('username migration detects existing conflicts before creating a table and backfills normalized names', async t => {
  const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
  t.after(() => db.destroy());
  await db.schema.createTable('users', table => table.increments('id').primary());
  await db('users').insert([{ id: 1 }, { id: 2 }]);
  for (const name of ['account_registration_details', 'student_enrolments']) {
    await db.schema.createTable(name, table => {
      table.integer('user_id').notNullable();
      table.string('username', 40).notNullable();
    });
  }
  await db('account_registration_details').insert({ user_id: 1, username: 'Existing_Name' });
  await db('student_enrolments').insert({ user_id: 2, username: 'existing_name' });
  await assert.rejects(migrateUsernameReservations(db), /Resolve conflicting usernames/);
  assert.equal(await db.schema.hasTable('username_reservations'), false);
  await db('student_enrolments').where({ user_id: 2 }).update({ username: 'Enrolled_Name' });
  await migrateUsernameReservations(db);
  assert.deepEqual(await db('username_reservations').select().orderBy('user_id'), [
    { user_id: 1, username: 'existing_name' }, { user_id: 2, username: 'enrolled_name' }
  ]);
});
