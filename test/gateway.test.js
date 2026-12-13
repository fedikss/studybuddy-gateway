'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createServer } = require('../src/server');
const { createRateLimiter } = require('../src/rate-limit');

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));

/** Заглушка сервиса: запоминает запросы и отвечает по сценарию. */
function stub(handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body: data });
      const { status = 200, body = {} } = handler(req, data) || {};
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    });
  });
  return { server, seen };
}

async function setup(t, { authHandler, coreHandler, options = {} }) {
  const auth = stub(authHandler);
  const core = stub(coreHandler);
  const authUrl = await listen(auth.server);
  const coreUrl = await listen(core.server);
  const gw = createServer({ authUrl, coreUrl, ...options });
  const base = await listen(gw);
  t.after(() => [gw, auth.server, core.server].forEach((s) => s.close()));
  const call = async (method, path, { body, headers } = {}) => {
    const res = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  return { call, auth, core };
}

const okAuth = (req, data) => {
  if (req.url === '/internal/introspect') return JSON.parse(data).token === 'good' ? { body: { active: true, sub: 'u1', role: 'user' } } : { body: { active: false } };
  return {};
};

test('запрос без токена или с плохим токеном — 401, core не вызывается', async (t) => {
  const { call, core } = await setup(t, { authHandler: okAuth, coreHandler: () => ({ body: { ok: true } }) });
  assert.equal((await call('GET', '/api/search')).status, 401);
  assert.equal((await call('GET', '/api/search', { headers: { Authorization: 'Bearer bad' } })).status, 401);
  assert.equal(core.seen.length, 0);
});

test('шлюз подставляет личность и внутренний ключ, подделку заголовков отбрасывает', async (t) => {
  const { call, core } = await setup(t, { authHandler: okAuth, coreHandler: () => ({ body: { ok: true } }) });
  const r = await call('GET', '/api/search?subject=Python', { headers: { Authorization: 'Bearer good', 'x-user-id': 'admin', 'x-user-role': 'admin' } });
  assert.equal(r.status, 200);
  const seen = core.seen[0];
  assert.equal(seen.url, '/api/search?subject=Python');
  assert.equal(seen.headers['x-user-id'], 'u1');
  assert.equal(seen.headers['x-user-role'], 'user');
  assert.equal(seen.headers['x-internal-key'], 'dev-internal-key');
});

test('тело и статус ответа core проходят через шлюз', async (t) => {
  const { call, core } = await setup(t, { authHandler: okAuth, coreHandler: (req, data) => ({ status: 201, body: { echo: JSON.parse(data) } }) });
  const r = await call('POST', '/api/reports', { body: { reason: 'x' }, headers: { Authorization: 'Bearer good' } });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body, { echo: { reason: 'x' } });
  assert.equal(core.seen.length, 1);
});

test('core недоступен — 502', async (t) => {
  const { call } = await setup(t, { authHandler: okAuth, coreHandler: () => ({}), options: { coreUrl: 'http://127.0.0.1:1' } });
  const r = await call('GET', '/api/me', { headers: { Authorization: 'Bearer good' } });
  assert.equal(r.status, 502);
});

test('регистрация откатывается, если профиль не создался', async (t) => {
  const deleted = [];
  const { call } = await setup(t, {
    authHandler: (req, data) => {
      if (req.url === '/auth/register') return JSON.parse(data).dryRun ? { body: { ok: true } } : { status: 201, body: { token: 't', account: { id: 'u9', name: 'Н', email: 'n@n.ru', role: 'user' } } };
      if (req.method === 'DELETE') {
        deleted.push(req.url);
        return {};
      }
      return {};
    },
    coreHandler: (req) => (req.url === '/internal/profiles/validate' ? { body: { valid: true, errors: [] } } : { status: 500, body: { error: 'boom' } }),
  });
  const r = await call('POST', '/api/auth/register', { body: { name: 'Н', email: 'n@n.ru', password: 'password1', teach: [], learn: [] } });
  assert.equal(r.status, 502);
  assert.deepEqual(deleted, ['/internal/accounts/u9']);
});

test('вход: токен от auth, профиль от core', async (t) => {
  const { call } = await setup(t, {
    authHandler: (req) => (req.url === '/auth/login' ? { body: { token: 'tok', account: { id: 'u1', role: 'user' } } } : {}),
    coreHandler: () => ({ body: { id: 'u1', name: 'Алина' } }),
  });
  const r = await call('POST', '/api/auth/login', { body: { email: 'a@a.ru', password: 'x' } });
  assert.deepEqual(r.body, { token: 'tok', user: { id: 'u1', name: 'Алина' } });
});

test('частые попытки входа блокируются — 429', async (t) => {
  const { call } = await setup(t, { authHandler: () => ({ status: 401, body: { error: 'Неверный e-mail или пароль' } }), coreHandler: () => ({}), options: { authLimit: 3 } });
  const codes = [];
  for (let i = 0; i < 5; i += 1) codes.push((await call('POST', '/api/auth/login', { body: { email: 'a@a.ru', password: 'x' } })).status);
  assert.deepEqual(codes, [401, 401, 401, 429, 429]);
});

test('health шлюза показывает состояние сервисов', async (t) => {
  const { call } = await setup(t, { authHandler: () => ({}), coreHandler: () => ({}) });
  const h = await call('GET', '/health');
  assert.deepEqual(h.body.services, { auth: 'ok', core: 'ok' });
});

test('ограничитель частоты: окно сдвигается', () => {
  let t = 0;
  const allow = createRateLimiter({ limit: 2, windowMs: 1000, now: () => t });
  assert.ok(allow('ip'));
  assert.ok(allow('ip'));
  assert.ok(!allow('ip'));
  t = 1500;
  assert.ok(allow('ip'));
  assert.ok(allow('other'));
});
