import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import knex from 'knex';
import { createApp } from '../src/app.js';
import { adminSessionContext, createAdminAuthAdapter } from '../src/admin-auth-adapter.js';
import { createSessionToken, SESSION_COOKIE_NAME } from '../src/auth/session-token.js';
import { hashPassword } from '../src/auth/password.js';
import { migrateMySQL } from '../src/mysql-migrations.js';

test('recent admin authentication is session-bound, expiring and revocable', async t => {
  const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
  t.after(() => db.destroy());
  await migrateMySQL(db);
  let now = Math.floor(Date.now() / 1000) * 1000;
  const password = 'SyntheticAdminPassword';
  const passwordHash = await hashPassword(password);
  const [admin] = await db('users').insert({
    name: 'Test Admin', email: 'reauth-admin@example.test', role: 'admin',
    approval_status: 'approved', email_verified_at: new Date(now)
  });
  const [student] = await db('users').insert({
    name: 'Test Student', email: 'reauth-student@example.test', role: 'student',
    approval_status: 'approved', email_verified_at: new Date(now)
  });
  for (const user_id of [admin, student]) await db('account_secrets').insert({ user_id, password_hash: passwordHash });
  async function session(user_id) {
    const session = createSessionToken({ now });
    await db('sessions').insert({ id: session.tokenHash, user_id, expires_at: new Date(session.expiresAt) });
    return { cookie: SESSION_COOKIE_NAME + '=' + session.token, hash: session.tokenHash };
  }
  const first = await session(admin);
  const second = await session(admin);
  const otherRole = await session(student);
  const adapter = createAdminAuthAdapter(db, { clock: () => now });
  const server = createApp(db, adapter).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const post = (cookie, value) => fetch(`http://127.0.0.1:${server.address().port}/api/auth/reauth`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ password: value, id: admin, recent: true })
  });
  const actor = (cookie, recent = true) => db.transaction(trx =>
    adapter.authenticateAdmin(trx, adminSessionContext(cookie), { recent }));

  assert.equal((await post('', password)).status, 401);
  assert.equal((await post(otherRole.cookie, password)).status, 401);
  assert.equal((await post(first.cookie, 'wrong password')).status, 401);
  assert.deepEqual(await actor(first.cookie, false), { id: admin, recent: false });
  assert.deepEqual(await actor(first.cookie), { id: admin, recent: false });
  assert.equal((await post(first.cookie, password)).status, 200);
  assert.deepEqual(await actor(first.cookie), { id: admin, recent: true });
  assert.deepEqual(await actor(second.cookie), { id: admin, recent: false });
  now += 300_000;
  assert.deepEqual(await actor(first.cookie), { id: admin, recent: false });
  assert.equal((await post(first.cookie, password)).status, 200);
  assert.deepEqual(await actor(first.cookie), { id: admin, recent: true });
  await db('sessions').where({ id: first.hash }).update({ revoked_at: new Date(now) });
  assert.equal(await actor(first.cookie), null);
  assert.equal((await post(first.cookie, password)).status, 401);
});
