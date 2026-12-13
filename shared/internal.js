'use strict';

const crypto = require('node:crypto');
const { fail } = require('./http');

/** Общий ключ «сервис — сервис»: внутренние маршруты недоступны без него. */
const internalKey = () => process.env.INTERNAL_KEY || 'dev-internal-key';

function requireInternal(headers) {
  const given = Buffer.from(String(headers['x-internal-key'] || ''));
  const expected = Buffer.from(internalKey());
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) fail(403, 'Только для внутренних вызовов');
}

module.exports = { internalKey, requireInternal };
