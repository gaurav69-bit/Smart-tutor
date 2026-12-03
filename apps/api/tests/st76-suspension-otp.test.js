import test from 'node:test';
import assert from 'node:assert/strict';
import knex from 'knex';
import { createDatabaseConnection } from '../src/database-connection.js';
import { migrateMySQL } from '../src/mysql-migrations.js';
import { createAdminAuthAdapter } from '../src/admin-auth-adapter.js';
import { createAdminAccountService } from '../src/admin-account-service.js';
import { createLoginOtpAdapter } from '../src/login-otp-adapter.js';
import { hashPassword } from '../src/auth/password.js';
import { createSessionToken } from '../src/auth/session-token.js';

async function exercise(t, db) {
  t.after(() => db.destroy());
  await migrateMySQL(db);
  let now = Math.floor(Date.now() / 1000) * 1000;
  const clock = () => now;
  const password = 'SyntheticPassword123!';
  const passwordHash = await hashPassword(password);
  const makeUser = async role => {
    const email = 'st76-suspension-' + role + '@example.test';
    const [id] = await db('users').insert({ name: 'Synthetic ' + role, role, email,
      email_verified_at: new Date(now), approval_status: 'approved' });
    await db('account_secrets').insert({ user_id: id, password_hash: passwordHash });
    return { id, email };
  };
  const admin = await makeUser('admin');
  const tutor = await makeUser('tutor');
  const auth = createAdminAuthAdapter(db, { clock });
  const service = createAdminAccountService(db, { authenticateAdmin: auth.authenticateAdmin });
  const otp = createLoginOtpAdapter(db, { clock, hashSecret: 'synthetic-test-secret-never-used-live' });
  const session = createSessionToken({ now });
  await db('sessions').insert({ id: session.tokenHash, user_id: admin.id, expires_at: new Date(session.expiresAt) });
  const context = { sessionHash: session.tokenHash };
  const start = () => otp.startLoginOtp(tutor.email, password);
  const code = async () => (await db('email_outbox').where({ recipient: tutor.email })
    .orderBy('id', 'desc').first()).body.match(/\d{6}$/)[0];
  const stale = await start();
  const staleCode = await code();
  await assert.rejects(service.changeStatus(context, tutor.id, {
    status: 'suspended', reason: 'Synthetic regression check'
  }), { code: 'REAUTH_REQUIRED' });
  assert.equal(await auth.confirmAdminPassword(context, password), true);
  await service.changeStatus(context, tutor.id, { status: 'suspended', reason: 'Synthetic regression check' });
  assert.equal(await otp.verifyLoginOtp(tutor.email, stale.handle, staleCode), null);
  await service.changeStatus(context, tutor.id, { status: 'active' });
  assert.equal(await otp.verifyLoginOtp(tutor.email, stale.handle, staleCode), null);
  assert.equal((await db('sessions').where({ user_id: tutor.id })).length, 0);
  now += 61_000;
  const fresh = await start();
  assert.equal((await otp.verifyLoginOtp(tutor.email, fresh.handle, await code())).account.id, tutor.id);
}

test('suspension invalidates pending OTP and reactivation requires a fresh challenge on SQLite', async t => {
  await exercise(t, knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true }));
});

test('suspension invalidates pending OTP on disposable MySQL', { skip: process.env.TEST_MYSQL !== '1' }, async t => {
  if (process.env.DB_CLIENT !== 'mysql2' || process.env.DB_NAME !== 'smarttutor_test' ||
      process.env.DB_HOST !== '127.0.0.1') throw new Error('Disposable local MySQL database required');
  await exercise(t, createDatabaseConnection());
});
