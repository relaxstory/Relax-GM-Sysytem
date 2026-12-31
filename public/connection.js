// 三種畫面共用的連線：自動重連、偵測斷線、估算伺服器時間。
const PING_MS = 2000;
const STALE_MS = 6000;
const HELLO_MS = 2500; // 超過就換另一種連線方式

/** 備用連線，介面與 WebSocket 相同。用於 WebSocket 連不上的內建瀏覽器。 */
class PollSocket {
  readyState = WebSocket.CONNECTING;
  sending = Promise.resolve();
  aborter = new AbortController();

  constructor(role) { this.run(role).catch(() => this.end()); }

  async post(body) {
    const response = await fetch('/poll', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store', signal: this.aborter.signal,
    });
    if (!response.ok) throw new Error(response.status);
    return response.json();
  }

  async run(role) {
    this.session = (await this.post({ role })).session;
    this.readyState = WebSocket.OPEN;
    while (this.readyState === WebSocket.OPEN) {
      const { messages } = await this.post({ session: this.session });
      for (const m of messages) this.onmessage?.({ data: JSON.stringify(m) });
    }
  }

  send(text) {
    this.sending = this.sending.then(() => this.post({ session: this.session, message: JSON.parse(text) })).catch(() => this.end());
  }

  end() {
    if (this.readyState === WebSocket.CLOSED) return;
    this.readyState = WebSocket.CLOSED;
    this.aborter.abort();
    this.onclose?.();
  }

  close() { this.end(); }
}

export function connect(role, { onMessage, onStatus }) {
  let greeted = false, usePolling = false, helloTimer;
  let ws, lastSeen, offset = 0, latency = null, stopped = false, retry, nextCommand = 1;
  const waiting = new Map();

  function open() {
    clearTimeout(retry);
    if (stopped) return;
    const socket = usePolling ? new PollSocket(role) : new WebSocket(`ws://${location.host}/ws?role=${role}`);
    ws = socket;
    greeted = false;
    clearTimeout(helloTimer);
    helloTimer = setTimeout(() => { if (socket === ws && !greeted) lost(); }, HELLO_MS);
    lastSeen = Date.now();
    socket.onmessage = (event) => {
      if (socket !== ws) return;
      lastSeen = Date.now();
      const m = JSON.parse(event.data);
      if (m.t === 'hello') {
        greeted = true;
        offset = m.now - Date.now();
        onStatus?.({ online: true, latency });
      } else if (m.t === 'pong') {
        latency = Date.now() - m.at;
        offset = m.now - (m.at + latency / 2);
        onStatus?.({ online: true, latency });
        return;
      } else if (m.t === 'ack') {
        waiting.get(m.id)?.(m);
        waiting.delete(m.id);
        return;
      } else if (m.t === 'replaced') {
        stopped = true;
      }
      onMessage(m);
    };
    socket.onclose = () => { if (socket === ws) lost(); };
  }

  function lost() {
    const old = ws;
    ws = null;
    if (role !== 'host' && old && !greeted) usePolling = !usePolling;
    old?.close();
    onStatus?.({ online: false });
    clearTimeout(retry);
    if (!stopped) retry = setTimeout(open, 1000);
  }

  const ready = () => ws?.readyState === WebSocket.OPEN;
  const send = (m) => { if (ready()) ws.send(JSON.stringify(m)); return ready(); };

  setInterval(() => {
    if (!ws) return;
    if (Date.now() - lastSeen > STALE_MS) lost();
    else send({ t: 'ping', at: Date.now() });
  }, PING_MS);
  // 手機解鎖後立刻確認連線，不等計時器
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || stopped) return;
    if (!ready() || Date.now() - lastSeen > STALE_MS) { if (ws) lost(); open(); }
  });
  // 從瀏覽器快取還原的頁面，原本的連線已失效
  addEventListener('pageshow', (event) => { if (event.persisted) location.reload(); });
  open();

  return {
    send,
    /** 送出要求並等待結果 { ok, error, ms }。斷線時直接失敗，不排隊補送。 */
    request(type, extra = {}) {
      const id = nextCommand++;
      const started = performance.now();
      return new Promise((resolve) => {
        const timer = setTimeout(() => { waiting.delete(id); resolve({ ok: false, error: '筆電沒有回應' }); }, 3000);
        waiting.set(id, (m) => { clearTimeout(timer); resolve({ ...m, ms: Math.round(performance.now() - started) }); });
        if (!send({ t: type, id, ...extra, sentAt: Date.now() + offset })) {
          clearTimeout(timer);
          waiting.delete(id);
          resolve({ ok: false, error: '尚未連線' });
        }
      });
    },
  };
}

/** 建立元素；文字一律走 textContent，檔名或暱稱不會被當成 HTML。 */
export function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

/**
 * 頁內對話框。不用 confirm/prompt，因為它們會凍結頁面，
 * 筆電上開著時會卡住遙控指令。取消時回傳 null。
 */
export function ask(title, { value, maxLength, ok = '確定' } = {}) {
  return new Promise((resolve) => {
    const input = value === undefined ? null : el('input', { value, ...(maxLength && { maxLength }), autocomplete: 'off', enterKeyHint: 'done' });
    const dialog = el('dialog', {}, el('form', { method: 'dialog' },
      el('p', { textContent: title }), ...(input ? [input] : []),
      el('div', { className: 'row' },
        el('button', { type: 'button', textContent: '取消', onclick: () => dialog.close() }),
        el('button', { className: 'active', value: 'ok', textContent: ok }))));
    dialog.onclose = () => {
      dialog.remove();
      resolve(dialog.returnValue === 'ok' ? input?.value ?? '' : null);
    };
    document.body.append(dialog);
    dialog.showModal();
  });
}

export const stem = (file) => file.replace(/\.[^.]+$/, '');
