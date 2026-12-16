'use strict';

const http = require('node:http');

const MAX_BODY = 1024 * 1024;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const fail = (status, message) => {
  throw new HttpError(status, message);
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > MAX_BODY) {
        reject(new HttpError(413, 'Слишком большой запрос'));
        req.destroy();
      }
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function send(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' });
  res.end(JSON.stringify(payload));
}

/**
 * Минимальный HTTP-каркас сервиса: таблица маршрутов, JSON-тело, единый формат ошибок.
 * Обработчик получает { req, params, query, body, headers } и возвращает { status?, payload }.
 *
 * @param {{ name: string, version: string, health?: () => Promise<object>|object }} options
 */
function createService({ name, version, health }) {
  const routes = [];
  /** Необязательный перехватчик: вызывается до маршрутов, может вернуть готовый ответ. */
  let fallback = null;

  const route = (method, pattern, handler) => routes.push({ method, re: new RegExp(`^${pattern}$`), handler });

  route('GET', '/health', async () => ({ payload: { status: 'ok', service: name, version, ...(health ? await health() : {}) } }));

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const { pathname } = url;
      const query = Object.fromEntries(url.searchParams);
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(pathname);
        if (!m) continue;
        let body = {};
        if (req.method !== 'GET' && req.method !== 'DELETE') {
          const raw = await readBody(req);
          try {
            body = raw ? JSON.parse(raw) : {};
          } catch {
            throw new HttpError(400, 'Некорректный JSON');
          }
        }
        const out = await r.handler({ req, params: m.groups || {}, query, body: body && typeof body === 'object' ? body : {}, headers: req.headers });
        return send(res, out.status || 200, out.payload);
      }
      if (fallback && (await fallback(req, res, pathname))) return undefined;
      return send(res, 404, { error: 'Не найдено' });
    } catch (err) {
      if (err instanceof HttpError) return send(res, err.status, { error: err.message });
      process.stderr.write(`[${name}] ${err && err.stack ? err.stack : err}\n`);
      return send(res, 500, { error: 'Внутренняя ошибка' });
    }
  });

  return {
    server,
    route,
    setFallback(fn) {
      fallback = fn;
    },
  };
}

module.exports = { HttpError, fail, createService, send, readBody };
