import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import knex from 'knex';
import { createDatabaseConnection } from '../src/database-connection.js';
import { createApp } from '../src/app.js';
import { createAccount, createSession, setAccountApproval } from '../src/account-store.js';
import { createAuthPersistenceAdapters } from '../src/auth-persistence-adapters.js';
import { hashPassword, verifyPassword } from '../src/auth/password.js';
import { migrateMySQL } from '../src/mysql-migrations.js';
import { processPendingOutbox } from '../src/outbox-dispatcher.js';
import { createPasswordResetAdapter } from '../src/password-reset-adapter.js';

async function exercise(t, db) {
  t.after(() => db.destroy());
  await migrateMySQL(db);
  const email = 'recovery@example.test';
  const oldPassword = 'SyntheticOldPassword';
  const password = 'SyntheticNewPassword';
  const user = await createAccount(db, { name: 'Synthetic Student', role: 'student',
    email, passwordHash: await hashPassword(oldPassword) });
  await db('users').where({ id: user.id }).update({ email_verified_at: new Date() });
  await setAccountApproval(db, user.id, 'approved');
  await createSession(db, { id: 'a'.repeat(64), userId: user.id, expiresAt: new Date(Date.now() + 60_000) });

  let now = Date.now();
  const origin = 'https://smarttutor.example.test';
  const sessions = createAuthPersistenceAdapters(db, { verifyPassword });
  const server = createApp(db, { ...sessions, ...createPasswordResetAdapter(db, origin, { clock: () => now }) })
    .listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const post = (route, body) => fetch(`http://127.0.0.1:${server.address().port}/api/auth/${route}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
  });

  const unknown = await post('forgot', { email: 'unknown@example.test' });
  const issued = await post('forgot', { email: ' RECOVERY@example.test ' });
  assert.equal(unknown.status, 200);
  assert.equal(issued.status, 200);
  assert.deepEqual(await unknown.json(), await issued.json());
  assert.equal((await post('forgot', { email })).status, 200);
  const messages = [];
  const dispatch = () => processPendingOutbox(db, { recipient: email, send: async message => {
    messages.push(message);
    return { messageId: 'synthetic-receipt' };
  } });
  await dispatch();
  assert.equal(messages.length, 1);
  const readToken = () => messages.at(-1).textContent.match(/token=([a-f0-9]{64})/)[1];
  const expired = readToken();
  now += 31 * 60_000;
  assert.equal((await post('reset', { token: expired, password })).status, 400);
  assert.equal((await post('forgot', { email })).status, 200);
  await dispatch();
  assert.equal(messages.length, 2);
  const token = readToken();
  const invalid = await post('reset', { token, password: 'short' });
  assert.equal(invalid.status, 400);
  assert.ok((await invalid.json()).error.details.password);
  const attempts = await Promise.all([
    post('reset', { token, password }),
    post('reset', { token, password })
  ]);
  assert.deepEqual(attempts.map(response => response.status).sort(), [200, 400]);
  assert.equal((await post('reset', { token, password })).status, 400);
  assert.equal(await sessions.authenticatePassword(email, oldPassword), null);
  assert.ok(await sessions.authenticatePassword(email, password));
  assert.ok((await sessions.lookupSession('a'.repeat(64))).revokedAt);
}

test('password recovery works through Express and disposable SQLite', async t => {
  await exercise(t, knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true }));
});

test('password recovery with concurrent requests on disposable MySQL', { skip: process.env.TEST_MYSQL !== '1' }, async t => {
  if (process.env.DB_CLIENT !== 'mysql2' || process.env.DB_NAME !== 'smarttutor_test' ||
      process.env.DB_HOST !== '127.0.0.1') throw new Error('Disposable local MySQL database required');
  await exercise(t, createDatabaseConnection());
});
