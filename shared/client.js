'use strict';

const { HttpError } = require('./http');

/**
 * Клиент для обращений между сервисами. Возвращает { status, data }.
 * Недоступный сервис превращается в HttpError 502, чтобы шлюз ответил понятной ошибкой.
 */
function createClient(baseUrl, { internalKey = '', timeoutMs = 5000 } = {}) {
  async function request(method, path, { body, headers = {} } = {}) {
    let res;
    try {
      res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', 'x-internal-key': internalKey, ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new HttpError(502, 'Сервис временно недоступен');
    }
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  }
  return {
    get: (path, opts) => request('GET', path, opts),
    post: (path, body, opts) => request('POST', path, { ...opts, body }),
    patch: (path, body, opts) => request('PATCH', path, { ...opts, body }),
    delete: (path, opts) => request('DELETE', path, opts),
    request,
  };
}

module.exports = { createClient };
