import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import express from '../apps/api/node_modules/express/index.js';
import { normalizeVercelRequest } from '../api/request-routing.js';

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
  const filtered = await fetch(base + '/api/index?__route=tutors&q=math%20help&subject=1');
  assert.equal(filtered.status, 200); assert.deepEqual(await filtered.json(), { q: 'math help', subject: '1' });
  assert.equal((await fetch(base + '/api/index?__route=tutors&subject=1&subject=2')).status, 400);
  assert.equal((await fetch(base + '/api/index?__route=tutors&unrecognised=true')).status, 400);
});
