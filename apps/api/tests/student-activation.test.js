import test from 'node:test';
import assert from 'node:assert/strict';
import knex from 'knex';
import { createAdminAccountService } from '../src/admin-account-service.js';
import { createDatabaseConnection } from '../src/database-connection.js';
import { hashVerificationToken } from '../src/auth/verification-token.js';
import { verifyPassword } from '../src/auth/password.js';
import { migrateMySQL } from '../src/mysql-migrations.js';
import { createStudentActivationService, STUDENT_ACTIVATION_PURPOSE } from '../src/student-activation-service.js';
import { validateSubjectIds } from '../src/tutor-profile-service.js';

async function exercise(t, db) {
  t.after(() => db.destroy());
  await migrateMySQL(db);
  const now = Math.floor(Date.now() / 1000) * 1000;
  const [actor] = await db('users').insert({
    name: 'Synthetic Activation Admin', role: 'admin', email: 'activation-admin@example.test',
    approval_status: 'approved', email_verified_at: new Date(now)
  });
  const [subject] = await db('subjects').insert({ name: 'Synthetic Activation Subject' });
  const service = createAdminAccountService(db, {
    authenticateAdmin: async () => ({ id: actor, recent: true }), validateSubjects: validateSubjectIds
  });
  const email = 'activation-student@example.test';
  await service.enrolStudent({}, {
    name: 'Synthetic Enrolled Student', email, username: 'activation_student',
    dob: '2000-01-01', address: 'Synthetic address', subjects: [subject]
  });
  const { id } = await db('users').where({ email }).first();
  const activate = createStudentActivationService(db, { clock: () => now });
  const password = 'SyntheticActivationPassword123!';
  const token = 'b'.repeat(64);
  const input = { email, password, token, terms: true };
  const challenge = value => ({
    user_id: id, purpose: STUDENT_ACTIVATION_PURPOSE, token_hash: hashVerificationToken(value),
    expires_at: new Date(now + 60_000)
  });
  const expired = 'c'.repeat(64);
  await db('auth_tokens').insert([
    challenge(token),
    { ...challenge(expired), expires_at: new Date(now) }
  ]);
  assert.equal(await activate({ ...input, token: expired }), null);
  assert.equal(await activate({ ...input, email: 'other@example.test' }), null);
  assert.equal(await activate({ ...input, terms: false }), null);
  assert.equal(await db('account_secrets').where({ user_id: id }).first(), undefined);
  assert.equal(await db('account_registration_details').where({ user_id: id }).first(), undefined);

  const attempts = await Promise.all([activate(input), activate(input)]);
  assert.equal(attempts.filter(Boolean).length, 1);
  assert.deepEqual(attempts.find(Boolean), { id, role: 'student', verified: true, approvalStatus: 'pending' });
  const account = await db('users').where({ id }).first();
  assert.ok(account.email_verified_at);
  assert.equal(account.approval_status, 'pending');
  const details = await db('account_registration_details').where({ user_id: id }).first();
  assert.equal(details.username, 'activation_student');
  assert.equal(details.terms_version, 'smarttutor-terms-v1');
  assert.ok(details.terms_accepted_at);
  assert.equal((await db('username_reservations').where({ username: details.username }).first()).user_id, id);
  assert.equal((await db('profile_subjects').where({ user_id: id }).first()).subject_id, subject);
  const secret = await db('account_secrets').where({ user_id: id }).first();
  assert.equal(await verifyPassword(password, secret.password_hash), true);
  assert.equal((await db('sessions').where({ user_id: id })).length, 0);
}

test('enrolled student activation preserves ownership, requires consent and does not grant approval on SQLite', async t => {
  await exercise(t, knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true }));
});

test('concurrent enrolled student activation on disposable MySQL', { skip: process.env.TEST_MYSQL !== '1' }, async t => {
  if (process.env.DB_CLIENT !== 'mysql2' || process.env.DB_NAME !== 'smarttutor_test' ||
      process.env.DB_HOST !== '127.0.0.1') throw new Error('Disposable local MySQL database required');
  await exercise(t, createDatabaseConnection());
});
