'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createService, HttpError, fail, send } = require('../shared/http');
const { createClient } = require('../shared/client');
const { internalKey } = require('../shared/internal');
const crypto = require('node:crypto');
const { createRateLimiter } = require('./rate-limit');
const { acceptUpgrade } = require('./ws');
const { createRooms } = require('./rooms');
const pkg = require('../package.json');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

function serveStatic(staticDir, pathname, res) {
  const root = path.resolve(staticDir);
  let file = path.join(root, decodeURIComponent(pathname));
  if (!file.startsWith(root)) return false;
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html');
  if (!fs.existsSync(file)) return false;
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': CSP,
  });
  fs.createReadStream(file).pipe(res);
  return true;
}

const clientIp = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

/**
 * API-шлюз — единственная точка входа для фронтенда.
 *  - /api/auth/register, /api/auth/login: оркестрация auth-service + core-service;
 *  - остальные /api/*: токен проверяется в auth-service, запрос уходит в core-service
 *    с заголовками x-user-id / x-user-role (входящие значения этих заголовков отбрасываются);
 *  - необязательная раздача собранного фронтенда (staticDir).
 *
 * @param {{ authUrl?: string, coreUrl?: string, staticDir?: string, authLimit?: number, apiLimit?: number }} options
 */
function createServer(options = {}) {
  const key = internalKey();
  const auth = createClient(options.authUrl || process.env.AUTH_URL || 'http://localhost:4001', { internalKey: key });
  const core = createClient(options.coreUrl || process.env.CORE_URL || 'http://localhost:4002', { internalKey: key });
  const limiter = createRateLimiter({ limit: options.authLimit ?? 30, windowMs: 60 * 1000 });
  const apiLimiter = createRateLimiter({ limit: options.apiLimit ?? 600, windowMs: 60 * 1000 });
  const wsLimiter = createRateLimiter({ limit: 60, windowMs: 60 * 1000 });
  const rooms = createRooms();
  const rtcSecret = process.env.TURN_SECRET || '';

  const svc = createService({
    name: 'gateway',
    version: pkg.version,
    async health() {
      const probe = async (client) => {
        try {
          const r = await client.get('/health');
          return r.status === 200 ? 'ok' : 'down';
        } catch {
          return 'down';
        }
      };
      const services = { auth: await probe(auth), core: await probe(core) };
      return { services };
    },
  });

  const limit = (req) => {
    if (!limiter(clientIp(req))) fail(429, 'Слишком много попыток, попробуйте позже');
  };

  /** Профиль пользователя от core-сервиса (то, что видит фронтенд как «user»). */
  async function loadUser(id, role) {
    const r = await core.get('/api/me', { headers: { 'x-user-id': id, 'x-user-role': role } });
    if (r.status !== 200) fail(502, 'Профиль недоступен');
    return r.data;
  }

  svc.route('POST', '/api/auth/register', async ({ req, body }) => {
    limit(req);
    const credentials = { name: body.name, email: body.email, password: body.password };
    // Шаг 1 формы: проверяем имя, e-mail и пароль без создания записи
    const dry = await auth.post('/auth/register', { ...credentials, dryRun: true });
    if (body.step === 1) return { status: dry.status, payload: dry.data };
    // Профиль (предметы, слоты) проверяем заранее, чтобы не плодить учётные записи без профиля
    const check = await core.post('/internal/profiles/validate', body);
    if (check.status !== 200) fail(502, 'Сервис профилей недоступен');
    if (dry.status === 400 || !check.data.valid) {
      const own = dry.status === 400 ? dry.data.error.split('; ') : [];
      fail(400, [...new Set([...own, ...(check.data.errors || [])])].join('; '));
    }
    if (dry.status !== 200) return { status: dry.status, payload: dry.data };
    const created = await auth.post('/auth/register', credentials);
    if (created.status !== 201) return { status: created.status, payload: created.data };
    const { account, token, refreshToken } = created.data;
    let profile;
    try {
      profile = await core.post('/internal/profiles', { ...body, id: account.id, name: account.name, email: account.email });
    } catch (err) {
      await auth.delete(`/internal/accounts/${account.id}`).catch(() => {});
      throw err;
    }
    if (profile.status !== 201) {
      await auth.delete(`/internal/accounts/${account.id}`).catch(() => {});
      return { status: profile.status >= 500 ? 502 : profile.status, payload: profile.data };
    }
    return { status: 201, payload: { token, refreshToken, user: profile.data } };
  });

  svc.route('POST', '/api/auth/login', async ({ req, body }) => {
    limit(req);
    const r = await auth.post('/auth/login', { email: body.email, password: body.password });
    if (r.status !== 200) return { status: r.status, payload: r.data };
    const user = await loadUser(r.data.account.id, r.data.account.role);
    return { payload: { token: r.data.token, refreshToken: r.data.refreshToken, user } };
  });

  // Обновление сессии по refresh-токену (токен одноразовый, при обмене выдаётся новый)
  svc.route('POST', '/api/auth/refresh', async ({ req, body }) => {
    limit(req);
    const r = await auth.post('/auth/refresh', { refreshToken: body.refreshToken });
    if (r.status !== 200) return { status: r.status, payload: r.data };
    const user = await loadUser(r.data.account.id, r.data.account.role);
    return { payload: { token: r.data.token, refreshToken: r.data.refreshToken, user } };
  });

  svc.route('POST', '/api/auth/logout', async ({ body }) => {
    await auth.post('/auth/logout', { refreshToken: body.refreshToken });
    return { payload: { ok: true } };
  });

  // Форма регистрации проверяет профиль без входа
  svc.route('POST', '/api/profiles/validate', async ({ body }) => {
    const r = await core.post('/api/profiles/validate', body);
    return { status: r.status, payload: r.data };
  });

  /** Всё остальное в /api — только для вошедших; проксируем в core-сервис. */
  const proxy = async (req, res, pathname) => {
    if (!pathname.startsWith('/api/')) return false;
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    const claims = token ? await auth.post('/internal/introspect', { token }) : null;
    if (!claims || claims.status !== 200 || !claims.data.active) {
      send(res, 401, { error: 'Требуется вход' });
      return true;
    }
    if (!apiLimiter(claims.data.sub)) {
      send(res, 429, { error: 'Слишком много запросов' });
      return true;
    }
    if (pathname === '/api/rtc/config' && req.method === 'GET') {
      send(res, 200, rtcConfig(claims.data.sub));
      return true;
    }
    if (pathname === '/api/auth/password' && req.method === 'POST') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      let data = {};
      try {
        data = JSON.parse(raw || '{}');
      } catch {
        send(res, 400, { error: 'Некорректный JSON' });
        return true;
      }
      const r = await auth.post(`/internal/accounts/${claims.data.sub}/password`, { current: data.current, next: data.next });
      send(res, r.status, r.data);
      return true;
    }
    let raw = '';
    if (req.method !== 'GET' && req.method !== 'DELETE') {
      for await (const chunk of req) raw += chunk;
      if (raw.length > 1024 * 1024) throw new HttpError(413, 'Слишком большой запрос');
    }
    const url = new URL(req.url, 'http://localhost');
    let body;
    if (raw) {
      try {
        body = JSON.parse(raw);
      } catch {
        send(res, 400, { error: 'Некорректный JSON' });
        return true;
      }
    }
    const r = await core.request(req.method, url.pathname + url.search, {
      body,
      headers: { 'x-user-id': claims.data.sub, 'x-user-role': claims.data.role },
    });
    send(res, r.status, r.data);
    return true;
  };

  /** Настройки ICE для WebRTC: STUN и (если задан TURN_URL) TURN с временными учётными данными (схема coturn use-auth-secret). */
  function rtcConfig(userId) {
    const iceServers = [{ urls: (process.env.STUN_URLS || 'stun:stun.l.google.com:19302').split(',').map((u) => u.trim()).filter(Boolean) }];
    if (process.env.TURN_URL && rtcSecret) {
      const username = `${Math.floor(Date.now() / 1000) + 3600}:${userId}`;
      const credential = crypto.createHmac('sha1', rtcSecret).update(username).digest('base64');
      iceServers.push({ urls: process.env.TURN_URL.split(',').map((u) => u.trim()), username, credential });
    }
    return { iceServers };
  }

  /**
   * WebSocket /ws — сигнальный канал видеозвонка. Первое сообщение {type:'join', meetingId, token}:
   * токен проверяется в auth-service, участие в занятии — в core-service. Токен не передаётся в URL.
   */
  svc.server.on('upgrade', (req, socket) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (pathname !== '/ws' || !wsLimiter(clientIp(req))) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      return;
    }
    const conn = acceptUpgrade(req, socket);
    if (!conn) return;
    const timer = setTimeout(() => conn.close(4001), 5000);
    conn.once('message', async (text) => {
      clearTimeout(timer);
      try {
        const msg = JSON.parse(text);
        if (msg.type !== 'join' || typeof msg.token !== 'string' || typeof msg.meetingId !== 'string') return conn.close(4002);
        const claims = await auth.post('/internal/introspect', { token: msg.token });
        if (claims.status !== 200 || !claims.data.active) return conn.close(4003);
        const meeting = await core.get(`/api/meetings/${encodeURIComponent(msg.meetingId)}`, { headers: { 'x-user-id': claims.data.sub, 'x-user-role': claims.data.role } });
        if (meeting.status !== 200 || meeting.data.status === 'cancelled') return conn.close(4004);
        rooms.join(msg.meetingId, claims.data.sub, conn);
      } catch {
        conn.close(1011);
      }
      return undefined;
    });
    // ping раз в 25 с: соединения без ответа закрываем
    const beat = setInterval(() => {
      if (conn.closed) return clearInterval(beat);
      if (!conn.alive) return conn.close(1001);
      conn.alive = false;
      return conn.ping();
    }, 25000);
    conn.on('close', () => {
      clearTimeout(timer);
      clearInterval(beat);
    });
  });

  svc.setFallback(async (req, res, pathname) => {
    if (await proxy(req, res, pathname)) return true;
    if (req.method === 'GET' && options.staticDir) return serveStatic(options.staticDir, pathname, res);
    return false;
  });

  return svc.server;
}

module.exports = { createServer };
