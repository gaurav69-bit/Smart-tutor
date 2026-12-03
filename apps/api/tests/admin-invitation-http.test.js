import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import knex from 'knex';
import { createApp } from '../src/app.js';
import { createAdminAuthAdapter } from '../src/admin-auth-adapter.js';
import { createAdminInvitationService } from '../src/admin-invitation-service.js';
import { createSessionToken, SESSION_COOKIE_NAME } from '../src/auth/session-token.js';
import { createAuthPersistenceAdapters } from '../src/auth-persistence-adapters.js';
import { verifyPassword } from '../src/auth/password.js';
import { migrateMySQL } from '../src/mysql-migrations.js';
import { createDatabaseConnection } from '../src/database-connection.js';

async function exercise(t, db) {
  t.after(() => db.destroy());
  await migrateMySQL(db);
  const email = 'bootstrap@example.test';
  const password = 'SyntheticAdminPassword';
  const origin = 'https://smarttutor.example.test';
  let now = Math.floor(Date.now() / 1000) * 1000;
  const auth = createAdminAuthAdapter(db, { clock: () => now });
  const persistence = createAuthPersistenceAdapters(db, { verifyPassword });
  const service = createAdminInvitationService(db, {
    authenticateAdmin: auth.authenticateAdmin, appOrigin: origin, bootstrapEmail: email, clock: () => now
  });
  const server = createApp(db, { ...auth, ...service, ...persistence, allowedOrigin: origin, checkRateLimit: () => true })
    .listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const post = (path, body, cookie = '', requestOrigin = origin) => fetch(base + path, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie, origin: requestOrigin },
    body: JSON.stringify(body)
  });
  const invitation = async address => {
    const msg = await db('email_outbox').where({ recipient: address, subject: 'Smart Tutor administrator invitation' })
      .orderBy('id', 'desc').first();
    return msg.body.match(/invite=([a-f0-9]{64})/)[1];
  };
  const register = (address, invite, username = 'first_admin') => post('/auth/register', {
    name: 'Synthetic Administrator', email: address, username, role: 'admin', password, invite, terms: true
  });

  assert.equal((await register(email, '0'.repeat(64))).status, 400);
  assert.equal((await post('/admin/invites', { email })).status, 403);
  const bootstrapAttempts = await Promise.all([service.bootstrapFirstAdmin(), service.bootstrapFirstAdmin()]);
  assert.deepEqual(bootstrapAttempts.sort(), [false, true]);
  const token = await invitation(email);
  assert.equal((await register('wrong@example.test', token)).status, 400);
  const attempts = await Promise.all([register(email, token), register(email, token)]);
  assert.deepEqual(attempts.map(response => response.status).sort(), [201, 400]);
  const accepted = attempts.find(response => response.status === 201);
  assert.equal(accepted.headers.get('set-cookie'), null);
  const { account } = await accepted.json();
  assert.equal(account.verified, false);
  assert.equal(account.role, 'admin');
  assert.equal(await service.bootstrapFirstAdmin(), false);

  const verification = await db('email_outbox').where({ recipient: email }).orderBy('id', 'desc').first();
  assert.equal((await post('/auth/verify-email', { token: verification.body.match(/token=([a-f0-9]{64})/)[1] })).status, 200);
  // Supply a persisted session fixture. Admin OTP integration is tested separately.
  const session = createSessionToken({ now });
  await db('sessions').insert({ id: session.tokenHash, user_id: account.id, expires_at: new Date(session.expiresAt) });
  const cookie = SESSION_COOKIE_NAME + '=' + session.token;
  const second = 'invitee@example.test';
  assert.equal((await post('/admin/invites', { email: second }, cookie)).status, 428);
  assert.equal((await post('/auth/reauth', { password }, cookie)).status, 200);
  assert.equal((await post('/admin/invites', { email: second }, cookie, 'https://other.example.test')).status, 403);
  const issues = await Promise.all([
    post('/admin/invites', { email: second }, cookie),
    post('/admin/invites', { email: second }, cookie)
  ]);
  assert.deepEqual(issues.map(response => response.status).sort(), [201, 409]);
  now += 300_000;
  assert.equal((await post('/admin/invites', { email: second }, cookie)).status, 428);
  const expired = await invitation(second);
  now += (24 * 60 * 60 + 1) * 1000;
  assert.equal((await register(second, expired, 'second_admin')).status, 400);
  assert.equal(await db('users').where({ email: second }).first(), undefined);
  assert.equal((await post('/admin/invites', { email: second }, cookie)).status, 403);

  const fresh = createSessionToken({ now });
  await db('sessions').insert({ id: fresh.tokenHash, user_id: account.id, expires_at: new Date(fresh.expiresAt) });
  const freshCookie = SESSION_COOKIE_NAME + '=' + fresh.token;
  assert.equal((await post('/auth/reauth', { password }, freshCookie)).status, 200);
  const reissues = await Promise.all([
    post('/admin/invites', { email: second }, freshCookie),
    post('/admin/invites', { email: second }, freshCookie)
  ]);
  assert.deepEqual(reissues.map(response => response.status).sort(), [201, 409]);
  const current = await invitation(second);
  assert.equal((await register(second, expired, 'second_admin')).status, 400);
  assert.equal((await register(second, current)).status, 400);
  assert.equal(await db('users').where({ email: second }).first(), undefined);
  assert.equal((await register(second, current, 'second_admin')).status, 201);
}

test('admin invitations require a bound token, recent admin auth or controlled bootstrap on SQLite', async t => {
  await exercise(t, knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true }));
});

test('admin invitations on disposable MySQL', { skip: process.env.TEST_MYSQL !== '1' }, async t => {
  if (process.env.DB_CLIENT !== 'mysql2' || process.env.DB_NAME !== 'smarttutor_test' ||
      process.env.DB_HOST !== '127.0.0.1') throw new Error('Disposable local MySQL database required');
  await exercise(t, createDatabaseConnection());
});
