import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createTurnstileVerifier } from '../src/auth/turnstile.js';

test('Turnstile checks hostname and action, and retries temporary failures once', async () => {
  assert.throws(() => createTurnstileVerifier({ secret: 'synthetic' }), /required/);
  let shape = { success: true, hostname: 'app.example.test', action: 'login' };
  let temporary = true;
  const keys = [];
  const verify = createTurnstileVerifier({
    secret: 'synthetic', hostname: 'app.example.test',
    fetchImpl: async (url, request) => {
      assert.equal(url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
      keys.push(request.body.get('idempotency_key'));
      if (temporary) {
        temporary = false;
        return new Response('', { status: 503 });
      }
      return Response.json(shape);
    }
  });
  assert.equal(await verify({ token: 'challenge', action: 'login' }), 'valid');
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
  assert.equal(await verify({ token: 'challenge', action: 'register' }), 'invalid');
  shape.hostname = 'other.example.test';
  assert.equal(await verify({ token: 'challenge', action: 'login' }), 'invalid');
  shape = { success: false, 'error-codes': ['timeout-or-duplicate'] };
  assert.equal(await verify({ token: 'challenge', action: 'login' }), 'invalid');
  shape = { success: false, 'error-codes': ['internal-error'] };
  const count = keys.length;
  assert.equal(await verify({ token: 'challenge', action: 'login' }), 'unavailable');
  assert.equal(keys.length, count + 2);
  assert.equal(await verify({ token: '', action: 'login' }), 'invalid');
  assert.equal(keys.length, count + 2);
});

test('account rate limit and verified challenge run before the login handler', async t => {
  const origin = 'https://app.example.test';
  const limits = [];
  const challenges = [];
  let allowed = true;
  let status = 'valid';
  let passwordChecks = 0;
  const server = createApp({}, {
    allowedOrigin: origin,
    checkRateLimit: async (...args) => { limits.push(args); return allowed; },
    verifyCaptcha: async args => { challenges.push(args); return status; },
    authenticatePassword: async () => { passwordChecks++; return null; },
    persistSession: async () => true
  }).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const post = (path, requestOrigin = origin) => fetch(`http://127.0.0.1:${server.address().port}/api/auth/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: requestOrigin },
    body: JSON.stringify({ email: 'student@example.test', password: 'SyntheticPassword', captcha: 'synthetic' })
  });
  assert.equal((await post('login', 'https://other.example.test')).status, 403);
  assert.equal(limits.length, 0);
  allowed = false;
  const throttled = await post('login');
  assert.equal(throttled.status, 429);
  assert.equal(throttled.headers.get('retry-after'), '900');
  assert.equal(challenges.length, 0);
  allowed = true;
  status = 'invalid';
  assert.equal((await post('LOGIN/')).status, 400);
  assert.equal(challenges.at(-1).action, 'login');
  assert.equal(limits.at(-1)[0], '/login');
  status = 'unavailable';
  assert.equal((await post('login')).status, 503);
  assert.equal(passwordChecks, 0);
  status = 'valid';
  assert.equal((await post('login')).status, 401);
  assert.equal(passwordChecks, 1);
});
