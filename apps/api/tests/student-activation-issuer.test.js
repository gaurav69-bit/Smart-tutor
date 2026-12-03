import test from 'node:test';
import assert from 'node:assert/strict';
import knex from 'knex';
import { createAdminAccountService } from '../src/admin-account-service.js';
import { createAdminAuthAdapter } from '../src/admin-auth-adapter.js';
import { createDatabaseConnection } from '../src/database-connection.js';
import { hashPassword } from '../src/auth/password.js';
import { createSessionToken } from '../src/auth/session-token.js';
import { migrateMySQL } from '../src/mysql-migrations.js';
import { createStudentActivationIssuer } from '../src/student-activation-issuer.js';
import { createStudentActivationService } from '../src/student-activation-service.js';
import { validateSubjectIds } from '../src/tutor-profile-service.js';

async function exercise(t, db) {
  t.after(() => db.destroy());
  await migrateMySQL(db);
  let now = Math.floor(Date.now() / 1000) * 1000;
  const clock = () => now;
  const password = 'SyntheticActivationIssuerPassword!';
  const [admin] = await db('users').insert({
    name: 'Synthetic Activation Issuer', role: 'admin', email: 'activation-issuer@example.test',
    approval_status: 'approved', email_verified_at: new Date(now)
  });
  await db('account_secrets').insert({ user_id: admin, password_hash: await hashPassword(password) });
  const session = createSessionToken({ now });
  await db('sessions').insert({ id: session.tokenHash, user_id: admin, expires_at: new Date(session.expiresAt) });
  const actor = { sessionHash: session.tokenHash };
  const [subject] = await db('subjects').insert({ name: 'Synthetic Issuance Subject' });
  const auth = createAdminAuthAdapter(db, { clock });
  const adminService = createAdminAccountService(db, { ...auth, validateSubjects: validateSubjectIds });
  const issuer = createStudentActivationIssuer(db, {
    ...auth, appOrigin: 'https://smarttutor.example.test', clock
  });
  assert.equal(await issuer.issue(null, admin), 'forbidden');
  assert.equal(await issuer.issue(actor, admin), 'reauth');
  assert.equal(await auth.confirmAdminPassword(actor, password), true);
  assert.equal(await issuer.issue(actor, admin), 'unavailable');
  const email = 'activation-issue-target@example.test';
  await adminService.enrolStudent(actor, {
    name: 'Synthetic Pending Student', email, username: 'activation_issue_target',
    dob: '2000-01-01', address: 'Synthetic address', subjects: [subject]
  });
  const student = await db('users').where({ email }).first();
  const messages = () => db('email_outbox').where({ recipient: email }).orderBy('id');
  const readToken = async () => (await messages()).at(-1).body.match(/token=([a-f0-9]{64})/)[1];
  const activate = createStudentActivationService(db, { clock });
  const use = token => activate({ email, token, terms: true, password: 'SyntheticStudentPassword123!' });

  const issuance = await Promise.all([issuer.issue(actor, student.id), issuer.issue(actor, student.id)]);
  assert.deepEqual(issuance.sort(), ['queued', 'throttled']);
  assert.equal((await messages()).length, 1);
  const first = await readToken();
  now += 61_000;
  assert.equal(await issuer.issue(actor, student.id), 'queued');
  assert.equal(await use(first), null);
  const cancelled = await readToken();
  assert.equal(await issuer.cancel(actor, student.id), 'cancelled');
  assert.equal(await use(cancelled), null);
  now += 61_000;
  assert.equal(await issuer.issue(actor, student.id), 'queued');
  const current = await readToken();
  assert.equal((await use(current)).approvalStatus, 'pending');
  assert.equal(await issuer.issue(actor, student.id), 'unavailable');
  assert.equal((await db('sessions').where({ user_id: student.id })).length, 0);
}

test('recent administrator queues, replaces and cancels student activation links on SQLite', async t => {
  await exercise(t, knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true }));
});

test('concurrent student activation issuance on disposable MySQL', { skip: process.env.TEST_MYSQL !== '1' }, async t => {
  if (process.env.DB_CLIENT !== 'mysql2' || process.env.DB_NAME !== 'smarttutor_test' ||
      process.env.DB_HOST !== '127.0.0.1') throw new Error('Disposable local MySQL database required');
  await exercise(t, createDatabaseConnection());
});
