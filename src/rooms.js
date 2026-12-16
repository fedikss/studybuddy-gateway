'use strict';

/** Типы сообщений, которые комната пересылает второму участнику (сервер их не интерпретирует). */
const RELAY = new Set(['offer', 'answer', 'candidate', 'hangup', 'media', 'draw', 'clear']);
const MAX_PER_WINDOW = 400; // сообщений за окно (ICE-кандидаты и штрихи доски идут пачками)
const WINDOW_MS = 10 * 1000;

/**
 * Сигнальная комната WebRTC: в комнате занятия не больше двух участников.
 * Сервер только пересылает SDP/ICE между ними; сами аудио и видео идут напрямую (P2P) или через TURN.
 */
function createRooms() {
  const rooms = new Map(); // meetingId → Map(userId → conn)

  function join(meetingId, userId, conn) {
    let room = rooms.get(meetingId);
    if (!room) rooms.set(meetingId, (room = new Map()));
    // повторное подключение того же пользователя (обновил вкладку) заменяет старое
    const old = room.get(userId);
    if (old && old !== conn) {
      old.send({ type: 'replaced' });
      old.close(4000);
    }
    room.set(userId, conn);
    const peers = [...room.keys()].filter((id) => id !== userId);
    conn.send({ type: 'joined', you: userId, peers });
    for (const id of peers) room.get(id).send({ type: 'peer-joined', userId });

    let hits = [];
    conn.on('message', (text) => {
      const now = Date.now();
      hits = hits.filter((t) => now - t < WINDOW_MS);
      if (hits.length >= MAX_PER_WINDOW) return conn.close(1008);
      hits.push(now);
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        return undefined;
      }
      if (!msg || !RELAY.has(msg.type)) return undefined;
      for (const [id, other] of room) if (id !== userId) other.send({ type: msg.type, from: userId, payload: msg.payload });
      return undefined;
    });
    conn.on('close', () => {
      if (room.get(userId) !== conn) return;
      room.delete(userId);
      for (const other of room.values()) other.send({ type: 'peer-left', userId });
      if (room.size === 0) rooms.delete(meetingId);
    });
  }

  return { join, size: (meetingId) => (rooms.get(meetingId) ? rooms.get(meetingId).size : 0), count: () => rooms.size };
}

module.exports = { createRooms };
