import express from '../apps/api/node_modules/express/index.js';
import { parse as parseUrl } from 'node:url';
import { normalizeVercelRequest } from '../api/request-routing.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import handler from '../api/index.js';

test('Vercel adapter supports direct and rewritten shared API routes', async (t) => {
  const server = createServer(handler).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  for (const route of ['/api/health', '/api/index?__route=health']) {
    const result = await fetch(base + route);
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { status: 'ok', database: 'connected' });
  }
  const result = await fetch(base + '/api/index?__route=sample/register-validation', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Demo', email: 'demo@example.test', password: 'demo-only-password', role: 'student' })
  });
  assert.equal(result.status, 200);
  assert.equal((await result.json()).valid, true);
  const invalid = await fetch(base + '/api/index?__route=sample/login-validation', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}'
  });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error.code, 'VALIDATION_ERROR');
});

// Isolated imports prevent a warm process from reusing another environment's pool.
import { spawnSync } from 'node:child_process';

test('hosted adapter rejects missing secrets and SQLite or disabled TLS in production', () => {
  const cases = [
    [{ DB_CLIENT: 'sqlite3' }, 'Production requires MySQL with verified TLS'],
    [{ DB_CLIENT: 'mysql2', DB_SSL: 'false' }, 'Production requires MySQL with verified TLS'],
    [{ DB_CLIENT: 'mysql2', DB_SSL: 'true', DB_PASSWORD: '' }, 'Missing database configuration: DB_PASSWORD']
  ];
  for (const [config, message] of cases) {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./api/index.js')"], {
      cwd: new URL('..', import.meta.url),
      env: { ...process.env, VERCEL_ENV: 'production', DB_HOST: 'db.example.test',
        DB_PORT: '4000', DB_USER: 'synthetic', DB_PASSWORD: 'synthetic-only',
        DB_NAME: 'synthetic', ...config }, encoding: 'utf8'
    });
    assert.notEqual(result.status, 0);
    assert.ok(result.stderr.includes(message));
    assert.ok(!result.stderr.includes('synthetic-only'));
  }
});

test('Vercel rewrite query never shadows the Express directory query', async t => {
  const app = express();
  app.get('/api/tutors', (req, res) => {
    const query = req.query;
    if (Object.keys(query).some(k => !['q','subject'].includes(k)) || Array.isArray(query.subject)) return res.status(400).json({ error: 'Invalid query' });
    return res.json(query);
  });
  const server = createServer((req, res) => {
    // Reproduce the helpers attached to a Vercel Node request before Express.
    req.query = { __route: 'tutors', internalHelper: 'must-not-reach-application' };
    req._parsedUrl = parseUrl(req.url);
    req._parsedUrl._raw = req.url;
    req._parsedUrl.query = '__route=tutors';
    normalizeVercelRequest(req);
    app(req, res);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  for (const path of ['/api/tutors','/api/index?__route=tutors']) {
    const result = await fetch(base + path);
    assert.equal(result.status, 200); assert.deepEqual(await result.json(), {});
  }
  for (const path of ['/api/tutors?_vercel_share=synthetic-share', '/api/index?__route=tutors&_vercel_share=synthetic-share']) {
    const shared = await fetch(base + path);
    assert.equal(shared.status, 200); assert.deepEqual(await shared.json(), {});
  }
  for (const path of ['/api/tutors?path=tutors', '/api/index?__route=tutors&path=tutors', '/api/tutors?path=api%2Ftutors']) {
    const captured = await fetch(base + path);
    assert.equal(captured.status, 200); assert.deepEqual(await captured.json(), {});
  }
  assert.equal((await fetch(base + '/api/tutors?path=unrelated')).status, 400);
  const filtered = await fetch(base + '/api/index?__route=tutors&q=math%20help&subject=1');
  assert.equal(filtered.status, 200); assert.deepEqual(await filtered.json(), { q: 'math help', subject: '1' });
  assert.equal((await fetch(base + '/api/index?__route=tutors&subject=1&subject=2')).status, 400);
  assert.equal((await fetch(base + '/api/index?__route=tutors&unrecognised=true')).status, 400);
});
