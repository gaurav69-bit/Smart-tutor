import test from 'node:test';
import assert from 'node:assert/strict';
import { createMailRetryHandler } from '../src/mail-retry-handler.js';

test('scheduled dispatch is unavailable without configuration and rejects public requests', async () => {
  let calls = 0;
  const env = { ACCOUNTS_ENABLED: 'true', WEEK5_ENABLED: 'true', CRON_SECRET: 'synthetic-cron-secret-with-32-characters' };
  const response = () => ({ setHeader() {}, status(n) { this.code = n; return this; }, json(body) { this.body = body; return this; } });
  const dispatch = async () => { calls++; return { sent: 1, failed: 0, sending: 0 }; };
  for (const req of [{ method: 'POST', headers: {} }, { method: 'GET', headers: {} }, { method: 'GET', headers: { authorization: 'Bearer wrong' } }]) {
    const res = response(); await createMailRetryHandler({ env, dispatch })(req, res);
    assert.ok([401, 405].includes(res.code));
  }
  const missing = response(); await createMailRetryHandler({ env: {}, dispatch })({ method: 'GET', headers: {} }, missing);
  assert.equal(missing.code, 503); assert.equal(calls, 0);
  const authorized = { method: 'GET', headers: { authorization: 'Bearer ' + env.CRON_SECRET } };
  const good = response(); await createMailRetryHandler({ env, dispatch })(authorized, good);
  assert.equal(good.code, 200); assert.equal(calls, 1);
  const failed = response(); await createMailRetryHandler({ env, dispatch: async () => ({ failed: 1 }) })(authorized, failed);
  assert.equal(failed.code, 503);
  const stranded = response(); await createMailRetryHandler({ env, dispatch: async () => ({ sending: 1 }) })(authorized, stranded);
  assert.equal(stranded.code, 503);
});
