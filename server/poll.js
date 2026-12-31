// 備用連線：有些內建瀏覽器（例如 iPhone 的 QR Code 掃描器）會連不上 WebSocket，改用一般網頁要求收發訊息。
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';

const HOLD_MS = 5000; // 沒有新訊息時，最久保留多久才回應
const GONE_MS = 4000; // 多久沒有再來收訊息就視為離線
const MAX_SESSIONS = 100;
const MAX_BODY = 16 * 1024;

/** 介面與 WebSocket 相同，其餘程式不必分辨使用哪一種連線。 */
class PollSocket extends EventEmitter {
  readyState = 1;
  queue = [];

  send(text) {
    if (this.readyState !== 1) return;
    this.queue.push(text);
    this.flush();
  }

  /** 由 res 取走訊息；同一時間只保留最新的一個。 */
  wait(res) {
    this.finish();
    clearTimeout(this.gone);
    this.res = res;
    this.hold = setTimeout(() => this.finish(), HOLD_MS);
    res.on('close', () => {
      if (this.res === res) this.res = null;
      if (this.res) return;
      clearTimeout(this.gone);
      if (this.readyState === 1) this.gone = setTimeout(() => this.close(), GONE_MS);
    });
    if (this.queue.length) this.flush();
  }

  flush() { if (this.res) queueMicrotask(() => this.finish()); }

  finish() {
    const { res } = this;
    if (!res) return;
    this.res = null;
    clearTimeout(this.hold);
    reply(res, 200, { messages: this.queue.splice(0).map((text) => JSON.parse(text)) });
  }

  close() {
    if (this.readyState !== 1) return;
    this.finish();
    this.readyState = 3;
    clearTimeout(this.gone);
    this.emit('close');
  }
}

function reply(res, status, value) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return value && typeof value === 'object' ? value : null;
  } catch { return null; }
}

/** allowed(req, role) 決定能否連線；onConnect(socket, role) 與 WebSocket 共用。 */
export function createPolling({ allowed, onConnect }) {
  const sessions = new Map(); // id → { socket, role }
  return {
    async handle(req, res) {
      // JSON 格式會讓瀏覽器先詢問伺服器，因此其他網站無法直接送出
      if (!/^application\/json/.test(req.headers['content-type'] ?? '')) return reply(res, 403, {});
      const body = await readBody(req);
      if (!body) return reply(res, 400, {});
      if (body.session === undefined) {
        if (!allowed(req, body.role)) return reply(res, 403, {});
        if (sessions.size >= MAX_SESSIONS) return reply(res, 503, {});
        const id = randomBytes(16).toString('hex');
        const socket = new PollSocket();
        sessions.set(id, { socket, role: body.role });
        socket.on('close', () => sessions.delete(id));
        socket.gone = setTimeout(() => socket.close(), GONE_MS);
        onConnect(socket, body.role, req.socket.remoteAddress);
        return reply(res, 200, { session: id });
      }
      const session = sessions.get(body.session);
      if (!session || !allowed(req, session.role)) return reply(res, 410, {});
      if (body.message === undefined) return session.socket.wait(res);
      session.socket.emit('message', JSON.stringify(body.message));
      return reply(res, 200, {});
    },
    close() { for (const { socket } of [...sessions.values()]) socket.close(); },
  };
}
