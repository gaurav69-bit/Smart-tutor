import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import knex from 'knex';
import { createApp } from '../src/app.js';
import { createAccount, setAccountApproval } from '../src/account-store.js';
import { createAuthPersistenceAdapters } from '../src/auth-persistence-adapters.js';
import { hashPassword, verifyPassword } from '../src/auth/password.js';
import { createLoginOtpAdapter } from '../src/login-otp-adapter.js';
import { migrateMySQL } from '../src/mysql-migrations.js';
import { processPendingOutbox } from '../src/outbox-dispatcher.js';

test('email OTP gates the account session through Express and disposable SQLite', async t => {
  const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
  t.after(() => db.destroy());
  await migrateMySQL(db);
  const password = 'SyntheticLoginPassword';
  const passwordHash = await hashPassword(password);
  let now = Date.now();
  const sessions = createAuthPersistenceAdapters(db, { verifyPassword });
  const otp = createLoginOtpAdapter(db, { hashSecret: 'synthetic-test-secret-never-used-live', clock: () => now });
  const server = createApp(db, { ...sessions, ...otp }).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/auth`;
  const post = (route, body, cookie = '') => fetch(base + route, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body)
  });
  const me = cookie => fetch(base + '/me', { headers: { cookie } });
  const messages = [];
  const dispatch = async () => processPendingOutbox(db, { send: async message => {
    messages.push(message);
    return { messageId: 'synthetic-receipt' };
  } });
  const getCode = () => messages.at(-1).textContent.match(/\d{6}$/)[0];

  for (const role of ['student', 'tutor', 'admin']) {
    const email = role + '@example.test';
    const user = await createAccount(db, { name: 'Synthetic Account', email, role: 'student', passwordHash });
    await db('users').where({ id: user.id }).update({ role, email_verified_at: new Date() });
    await setAccountApproval(db, user.id, 'approved');
    const login = await post('/login', { email, password });
    assert.equal(login.status, 200);
    assert.deepEqual(await login.json(), { otpRequired: true, expiresIn: 300 });
    const pending = login.headers.get('set-cookie').split(';')[0];
    assert.match(pending, /^st_pending_otp=/);
    assert.equal((await me(pending)).status, 401);

    await dispatch();
    const count = messages.length;
    assert.equal((await post('/resend-otp', { email }, pending)).status, 200);
    await dispatch();
    assert.equal(messages.length, count);
    now += 61_000;
    assert.equal((await post('/resend-otp', { email }, pending)).status, 200);
    await dispatch();
    assert.equal(messages.length, count + 1);
    const code = getCode();
    assert.equal((await post('/otp', { email, code })).status, 400);
    const verified = await post('/otp', { email, code }, pending);
    assert.equal(verified.status, 200);
    assert.equal((await verified.json()).account.role, role);
    const cookie = verified.headers.getSetCookie().find(item => item.startsWith('st_session=')).split(';')[0];
    assert.equal((await me(cookie)).status, 200);
    assert.equal((await post('/otp', { email, code }, pending)).status, 400);

    now += 61_000;
    const retry = await post('/login', { email, password });
    assert.equal(retry.status, 200);
    const retryCookie = retry.headers.get('set-cookie').split(';')[0];
    await dispatch();
    const good = getCode();
    const bad = good === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) assert.equal((await post('/otp', { email, code: bad }, retryCookie)).status, 400);
    assert.equal((await post('/otp', { email, code: good }, retryCookie)).status, 400);

    now += 61_000;
    const expiry = await post('/login', { email, password });
    assert.equal(expiry.status, 200);
    const expiringCookie = expiry.headers.get('set-cookie').split(';')[0];
    await dispatch();
    now += 300_001;
    assert.equal((await post('/otp', { email, code: getCode() }, expiringCookie)).status, 400);
  }
});
