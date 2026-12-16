'use strict';

const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD = 60 * 1024;

/**
 * Минимальный WebSocket-сервер по RFC 6455 без внешних библиотек:
 * рукопожатие, текстовые кадры, фрагментация, ping/pong, close, маскирование клиентских кадров.
 */
class WsConnection extends EventEmitter {
  constructor(socket) {
    super();
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.closed = false;
    this.alive = true;
    socket.on('data', (chunk) => this.onData(chunk));
    socket.on('close', () => this.finish(1006));
    socket.on('error', () => this.finish(1006));
  }

  onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    // разбираем все полные кадры в буфере
    for (;;) {
      if (this.buffer.length < 2) return;
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = Boolean(b0 & 0x80);
      const opcode = b0 & 0x0f;
      const masked = Boolean(b1 & 0x80);
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (this.buffer.length < 4) return;
        len = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (this.buffer.length < 10) return;
        const big = this.buffer.readBigUInt64BE(2);
        if (big > BigInt(MAX_PAYLOAD)) return this.close(1009);
        len = Number(big);
        offset = 10;
      }
      if (!masked) return this.close(1002); // клиент обязан маскировать кадры
      if (len > MAX_PAYLOAD) return this.close(1009);
      if (this.buffer.length < offset + 4 + len) return;
      const mask = this.buffer.subarray(offset, offset + 4);
      const payload = Buffer.from(this.buffer.subarray(offset + 4, offset + 4 + len));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      this.buffer = this.buffer.subarray(offset + 4 + len);
      this.onFrame(fin, opcode, payload);
      if (this.closed) return;
    }
  }

  onFrame(fin, opcode, payload) {
    if (opcode === 0x8) return this.close(1000);
    if (opcode === 0x9) return this.write(0xa, payload); // ping → pong
    if (opcode === 0xa) {
      this.alive = true;
      return undefined;
    }
    if (opcode === 0x1 || opcode === 0x0) {
      this.fragments.push(payload);
      if (this.fragments.reduce((n, f) => n + f.length, 0) > MAX_PAYLOAD) return this.close(1009);
      if (fin) {
        const text = Buffer.concat(this.fragments).toString('utf8');
        this.fragments = [];
        this.emit('message', text);
      }
      return undefined;
    }
    return this.close(1003); // бинарные кадры не поддерживаются
  }

  write(opcode, payload = Buffer.alloc(0)) {
    if (this.closed && opcode !== 0x8) return;
    const head = payload.length < 126 ? Buffer.from([0x80 | opcode, payload.length]) : Buffer.from([0x80 | opcode, 126, payload.length >> 8, payload.length & 0xff]);
    this.socket.write(Buffer.concat([head, payload]));
  }

  send(data) {
    const payload = Buffer.from(typeof data === 'string' ? data : JSON.stringify(data));
    if (payload.length > MAX_PAYLOAD) return;
    this.write(0x1, payload);
  }

  ping() {
    this.write(0x9);
  }

  close(code = 1000) {
    if (this.closed) return undefined;
    const body = Buffer.alloc(2);
    body.writeUInt16BE(code);
    this.write(0x8, body);
    this.socket.end();
    return this.finish(code);
  }

  finish(code) {
    if (this.closed) return;
    this.closed = true;
    this.emit('close', code);
  }
}

/** Выполняет рукопожатие HTTP Upgrade и возвращает соединение (или null, если запрос некорректен). */
function acceptUpgrade(req, socket) {
  const key = req.headers['sec-websocket-key'];
  if (String(req.headers.upgrade || '').toLowerCase() !== 'websocket' || !key || req.headers['sec-websocket-version'] !== '13') {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    return null;
  }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  return new WsConnection(socket);
}

module.exports = { acceptUpgrade, WsConnection };
