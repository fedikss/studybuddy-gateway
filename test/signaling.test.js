'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { createServer } = require('../src/server');

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

/** Заглушка сервиса с маршрутом-функцией. */
function stub(handler) {
  return http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      const { status = 200, body = {} } = handler(req, data) || {};
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    });
  });
}

const TOKENS = { 'tok-u1': 'u1', 'tok-u2': 'u2', 'tok-u3': 'u3' };
const authHandler = (req, data) => {
  if (req.url !== '/internal/introspect') return {};
  const sub = TOKENS[JSON.parse(data).token];
  return { body: sub ? { active: true, sub, role: 'user' } : { active: false } };
};
// занятие m1 доступно только u1 и u2
const coreHandler = (req) => {
  const m = /^\/api\/meetings\/(\w+)$/.exec(req.url);
  const user = req.headers['x-user-id'];
  if (m && m[1] === 'm1' && (user === 'u1' || user === 'u2')) return { body: { id: 'm1', status: 'planned' } };
  return { status: 404, body: { error: 'Занятие не найдено' } };
};

/** Минимальный WebSocket-клиент (работает и в Node 20, где нет глобального WebSocket). */
function connect(port) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const req = http.request({ host: '127.0.0.1', port, path: '/ws', headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13' } });
    req.on('upgrade', (res, socket) => {
      const expected = crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
      assert.equal(res.headers['sec-websocket-accept'], expected, 'рукопожатие по RFC 6455');
      const queue = [];
      const waiters = [];
      let closeCode = null;
      let buf = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length >= 2) {
          let len = buf[1] & 0x7f;
          let off = 2;
          if (len === 126) {
            len = buf.readUInt16BE(2);
            off = 4;
          }
          if (buf.length < off + len) break;
          const op = buf[0] & 0x0f;
          const payload = buf.subarray(off, off + len);
          buf = buf.subarray(off + len);
          if (op === 0x1) {
            const msg = JSON.parse(payload.toString());
            const w = waiters.shift();
            if (w) w(msg);
            else queue.push(msg);
          } else if (op === 0x8) closeCode = payload.readUInt16BE(0);
        }
      });
      const frame = (opcode, payload) => {
        const mask = crypto.randomBytes(4);
        const body = Buffer.from(payload);
        const head = body.length < 126 ? Buffer.from([0x80 | opcode, 0x80 | body.length]) : Buffer.from([0x80 | opcode, 0x80 | 126, body.length >> 8, body.length & 255]);
        const masked = Buffer.from(body.map((b, i) => b ^ mask[i % 4]));
        return Buffer.concat([head, mask, masked]);
      };
      resolve({
        send: (obj) => socket.write(frame(0x1, JSON.stringify(obj))),
        next: (ms = 1500) => new Promise((res2, rej2) => {
          if (queue.length) return res2(queue.shift());
          const timer = setTimeout(() => rej2(new Error('нет сообщения')), ms);
          return waiters.push((m) => {
            clearTimeout(timer);
            res2(m);
          });
        }),
        closed: () => new Promise((res2) => {
          const poll = setInterval(() => {
            if (closeCode !== null || socket.destroyed) {
              clearInterval(poll);
              res2(closeCode);
            }
          }, 20);
        }),
        close: () => {
          if (!socket.destroyed) socket.write(frame(0x8, Buffer.from([0x03, 0xe8])));
          socket.end();
        },
        drop: () => socket.destroy(),
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function setup(t) {
  const auth = stub(authHandler);
  const core = stub(coreHandler);
  const gw = createServer({ authUrl: `http://127.0.0.1:${await listen(auth)}`, coreUrl: `http://127.0.0.1:${await listen(core)}` });
  const port = await listen(gw);
  t.after(() => [gw, auth, core].forEach((s) => s.close()));
  return port;
}

test('сигналинг: двое участников обмениваются offer/answer/candidate', async (t) => {
  const port = await setup(t);
  const a = await connect(port);
  const b = await connect(port);
  t.after(() => [a, b].forEach((c) => c.close()));

  a.send({ type: 'join', meetingId: 'm1', token: 'tok-u1' });
  assert.deepEqual(await a.next(), { type: 'joined', you: 'u1', peers: [] });
  b.send({ type: 'join', meetingId: 'm1', token: 'tok-u2' });
  assert.deepEqual(await b.next(), { type: 'joined', you: 'u2', peers: ['u1'] });
  assert.deepEqual(await a.next(), { type: 'peer-joined', userId: 'u2' });

  a.send({ type: 'offer', payload: { sdp: 'v=0 ...', type: 'offer' } });
  assert.deepEqual(await b.next(), { type: 'offer', from: 'u1', payload: { sdp: 'v=0 ...', type: 'offer' } });
  b.send({ type: 'answer', payload: { sdp: 'v=0 answer', type: 'answer' } });
  assert.equal((await a.next()).type, 'answer');
  a.send({ type: 'candidate', payload: { candidate: 'candidate:1 1 UDP 1 1.2.3.4 5 typ host' } });
  assert.equal((await b.next()).payload.candidate.startsWith('candidate:1'), true);

  // неизвестные типы сообщений не пересылаются
  a.send({ type: 'evil', payload: 1 });
  a.send({ type: 'hangup' });
  assert.equal((await b.next()).type, 'hangup');
});

test('сигналинг: чужой пользователь, плохой токен и чужое занятие не допускаются', async (t) => {
  const port = await setup(t);
  const stranger = await connect(port);
  stranger.send({ type: 'join', meetingId: 'm1', token: 'tok-u3' });
  assert.equal(await stranger.closed(), 4004, 'u3 не участник занятия');

  const bad = await connect(port);
  bad.send({ type: 'join', meetingId: 'm1', token: 'подделка' });
  assert.equal(await bad.closed(), 4003);

  const wrong = await connect(port);
  wrong.send({ type: 'join', meetingId: 'm999', token: 'tok-u1' });
  assert.equal(await wrong.closed(), 4004);
});

test('сигналинг: выход участника сообщается второму, повторный вход заменяет старое соединение', async (t) => {
  const port = await setup(t);
  const a = await connect(port);
  const b = await connect(port);
  a.send({ type: 'join', meetingId: 'm1', token: 'tok-u1' });
  await a.next();
  b.send({ type: 'join', meetingId: 'm1', token: 'tok-u2' });
  await b.next();
  await a.next();
  b.close();
  assert.deepEqual(await a.next(), { type: 'peer-left', userId: 'u2' });

  const a2 = await connect(port);
  a2.send({ type: 'join', meetingId: 'm1', token: 'tok-u1' });
  assert.equal((await a2.next()).type, 'joined');
  assert.equal((await a.next()).type, 'replaced');
  a.close();
  a2.close();
});

test('/api/rtc/config отдаёт STUN и временные TURN-учётные данные', async (t) => {
  process.env.TURN_URL = 'turn:turn.example.com:3478';
  process.env.TURN_SECRET = 'turn-secret';
  t.after(() => {
    delete process.env.TURN_URL;
    delete process.env.TURN_SECRET;
  });
  const port = await setup(t);
  const res = await fetch(`http://127.0.0.1:${port}/api/rtc/config`, { headers: { Authorization: 'Bearer tok-u1' } });
  const cfg = await res.json();
  assert.equal(res.status, 200);
  assert.ok(cfg.iceServers[0].urls[0].startsWith('stun:'));
  const turn = cfg.iceServers[1];
  assert.match(turn.username, /^\d+:u1$/);
  const expected = crypto.createHmac('sha1', 'turn-secret').update(turn.username).digest('base64');
  assert.equal(turn.credential, expected);
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/rtc/config`)).status, 401);
});
