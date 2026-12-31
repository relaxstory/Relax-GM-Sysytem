import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import QRCode from 'qrcode';
import { WebSocketServer } from 'ws';
import { readJson, writeJson } from './files.js';
import { KINDS, scanLibrary } from './library.js';
import { openNotes } from './notes.js';
import { listAddresses } from './network.js';
import { DEFAULT_SCRIPT, ROOT } from './paths.js';
import { dedicated, overlaps, relocate } from './relocate.js';
import { deleteLocal, download, findLibraries, inspectLocal, listCloud } from './sync.js';

const PUBLIC_DIR = path.join(ROOT, 'public');
const PDFJS_DIR = path.join(ROOT, 'node_modules', 'pdfjs-dist');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav',
  '.ogg': 'audio/ogg', '.flac': 'audio/flac',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif',
};

const COMMAND_MAX_AGE_MS = 3000; // 超過就丟棄，避免斷線重連後音樂突然播放
const HEARTBEAT_MS = 5000;
const MAX_PLAYERS = 30;

const send = (ws, message) => { if (ws?.readyState === 1) ws.send(JSON.stringify(message)); };

function readVersion() {
  try {
    const { sha, date } = JSON.parse(readFileSync(path.join(ROOT, 'version.json'), 'utf8'));
    return `${date?.slice(0, 10) ?? ''} ${sha.slice(0, 7)}`.trim();
  } catch { return null; }
}

function openFolder(dir) {
  const command = { win32: 'explorer.exe', darwin: 'open' }[process.platform];
  if (command) spawn(command, [dir], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

function loadToken(dataDir) {
  const file = path.join(dataDir, 'gm-token.txt');
  try {
    const saved = readFileSync(file, 'utf8').trim();
    if (/^[0-9a-f]{32}$/.test(saved)) return saved;
  } catch { /* 第一次啟動 */ }
  const token = randomBytes(16).toString('hex');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(file, token);
  return token;
}

export function createApp({ scriptsDir: defaultScriptsDir, dataDir }) {
  const gmToken = loadToken(dataDir);
  const version = readVersion();
  const settingsFile = path.join(dataDir, 'settings.json');
  const settings = { libraryPath: null, scriptsDir: null, current: null, ...readJson(settingsFile) };
  // 外接硬碟沒接上時先用預設位置，但保留設定，下次接上後啟動即可恢復
  const missing = settings.scriptsDir && !existsSync(settings.scriptsDir);
  let scriptsDir = missing ? defaultScriptsDir : settings.scriptsDir ?? defaultScriptsDir;
  const clients = new Set(); // { ws, role, player? }
  const players = new Map(); // 玩家裝置的私密 id → { publicId, name, done }
  const pending = new Map(); // 轉送中的指令 id → { ws, clientId }
  let scripts = [];
  let library = { bgm: [], sfx: [], manual: [], images: [] };
  let notes = null;
  let revision = 0; // 切換或更新劇本時增加，讓各畫面重新載入檔案
  let cloud = { path: settings.libraryPath, loading: false, entries: [], error: missing ? `找不到劇本存放位置 ${settings.scriptsDir}，這次先使用預設位置。接上磁碟後請重新啟動。` : null, suggestions: [], locals: {}, checkedAt: null };
  let job = null; // 下載中的劇本 { name, done, total, abort }
  let playback = null;
  let host = null; // 唯一負責發出聲音的播放頁面
  let round = 1;
  let nextId = 1;

  // ---------- 權限 ----------
  // 本機頁面同時檢查來源位址與 Host，避免惡意網站以 DNS rebinding 冒充本機。
  const isLocal = (req) =>
    /^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(req.socket.remoteAddress ?? '') &&
    /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host ?? '');

  const isToken = (value) =>
    typeof value === 'string' && value.length === gmToken.length &&
    timingSafeEqual(Buffer.from(value.padEnd(32).slice(0, 32), 'latin1'), Buffer.from(gmToken));

  const isGm = (req) => isLocal(req) || isToken(/(?:^|;\s*)gm=([0-9a-f]{32})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1]);

  // ---------- 狀態廣播 ----------
  const connected = (publicId) => [...clients].some((c) => c.role === 'player' && c.player?.publicId === publicId);

  function gmState() {
    const list = [...players.values()].map((p) => ({ id: p.publicId, name: p.name, done: p.done, online: connected(p.publicId) }));
    return {
      t: 'state', round, players: list, scripts, script: settings.current, revision, library, notes: notes.all(), playback, hostOnline: !!host,
      devices: {
        gm: [...clients].filter((c) => c.role === 'gm').length,
        player: [...clients].filter((c) => c.role === 'player').length,
      },
    };
  }

  function broadcast() {
    const full = gmState();
    const done = full.players.filter((p) => p.done).length;
    for (const c of clients) {
      if (c.role !== 'player') send(c.ws, full);
      // 玩家只會收到人數，不會收到名單或任何手冊、音樂資訊
      else send(c.ws, { t: 'player', joined: !!c.player, name: c.player?.name, done: !!c.player?.done, count: done, total: players.size, round });
    }
  }

  // ---------- 劇本 ----------
  const scriptDir = () => path.join(scriptsDir, settings.current);
  const saveSettings = () => writeJson(settingsFile, settings);

  function loadScript(name) {
    if (settings.current !== name) {
      settings.current = name;
      saveSettings();
    }
    for (const kind of KINDS) mkdirSync(path.join(scriptDir(), kind), { recursive: true });
    notes = openNotes(scriptDir());
    revision += 1;
  }

  let scanning = Promise.resolve();
  /** 依序執行，避免兩次掃描交錯時以舊結果蓋掉新結果。 */
  function rescan() {
    scanning = scanning.catch(() => {}).then(async () => {
      const before = JSON.stringify([scripts, settings.current, revision, library]);
      const entries = await readdir(scriptsDir, { withFileTypes: true }).catch(() => null);
      if (!entries) return; // 磁碟暫時讀不到時維持現狀，不要誤換成其他劇本
      scripts = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name)
        .sort((a, b) => a.localeCompare(b, 'zh-Hant', { numeric: true }));
      if (!scripts.length) scripts = [DEFAULT_SCRIPT];
      if (!notes || !scripts.includes(settings.current)) loadScript(scripts.includes(settings.current) ? settings.current : scripts[0]);
      const script = settings.current;
      const latest = await scanLibrary(scriptDir());
      if (script !== settings.current) return; // 掃描期間切換了劇本，由切換時排入的掃描處理
      library = latest;
      if (JSON.stringify([scripts, settings.current, revision, library]) !== before) broadcast();
    });
    return scanning;
  }

  async function useScript(name) {
    loadScript(name);
    library = { bgm: [], sfx: [], manual: [], images: [] };
    round = 1;
    for (const p of players.values()) p.done = false;
    await rescan();
    broadcast();
  }

  // ---------- 劇本庫（只有筆電主機畫面能操作） ----------
  const sendCloud = () => send(host?.ws, {
    t: 'cloud', ...cloud, scriptsDir, job: job && { name: job.name, moving: !!job.moving, done: job.done, total: job.total },
  });

  async function refreshCloud(keepError = false) {
    const target = settings.libraryPath;
    cloud = { ...cloud, path: target, loading: true, error: keepError ? cloud.error : null };
    sendCloud();
    let { error } = cloud;
    let entries = [];
    let suggestions = [];
    let { checkedAt } = cloud;
    const locals = {};
    for (const name of scripts) locals[name] = await inspectLocal(path.join(scriptsDir, name)).catch(() => null);
    try {
      if (target) {
        entries = await listCloud(target, scriptsDir);
        checkedAt = Date.now();
      } else suggestions = await findLibraries();
    } catch (cause) {
      error = cause.code === 'ENOENT' || cause.code === 'ENOTDIR'
        ? '找不到劇本庫資料夾，請確認 Google 雲端硬碟已啟動並登入' : `無法讀取劇本庫：${cause.message}`;
    }
    if (target !== settings.libraryPath) return; // 期間改了路徑，以新的為準
    cloud = { path: target, loading: false, entries, error, suggestions, locals, checkedAt };
    sendCloud();
  }

  function setLibraryPath(value) {
    const target = String(value ?? '').trim().replace(/^"(.*)"$/, '$1');
    const relative = path.relative(scriptsDir, target);
    if (target && !path.isAbsolute(target)) cloud.error = '請貼上完整路徑，例如 G:\\我的雲端硬碟\\劇本庫';
    else if (target && !relative.startsWith('..') && !path.isAbsolute(relative)) cloud.error = '劇本庫不能放在筆電的劇本資料夾裡';
    else {
      settings.libraryPath = target || null;
      saveSettings();
      cloud = { ...cloud, entries: [], checkedAt: null };
      return refreshCloud();
    }
    sendCloud();
  }

  async function downloadScript(name) {
    if (job || !settings.libraryPath) return;
    if (name === settings.current && playing()) {
      cloud.error = '這個劇本正在播放，請先按「全部停止」再更新';
      return sendCloud();
    }
    const abort = new AbortController();
    const current = job = { name, done: 0, total: 0, abort };
    cloud.error = null;
    sendCloud();
    let lastSent = 0;
    try {
      await download({
        libraryPath: settings.libraryPath, scriptsDir, name, signal: abort.signal,
        onProgress(done, total) {
          Object.assign(current, { done, total });
          if (Date.now() - lastSent < 250) return;
          lastSent = Date.now();
          sendCloud();
        },
      });
      if (name === settings.current) loadScript(name);
    } catch (error) {
      if (!abort.signal.aborted) {
        console.error(error);
        cloud.error = `「${name}」下載失敗：${error.code === 'ENOSPC' ? '筆電空間不足' : error.message}`;
      }
    } finally {
      job = null;
    }
    await rescan();
    broadcast(); // 檔名沒變、只有內容更新時，也要通知各畫面重新載入
    await refreshCloud(true);
  }

  const playing = () => !!(playback?.file || playback?.effects?.length);

  async function setScriptsDir(value) {
    const typed = String(value ?? '').trim().replace(/^"(.*)"$/, '$1');
    const target = typed ? dedicated(typed) : defaultScriptsDir;
    const problem = job ? '請等下載完成後再更換位置'
      : playing() ? '請先按「全部停止」再更換位置'
        : typed && !path.isAbsolute(typed) ? '請貼上完整路徑，例如 D:\\'
          : path.relative(scriptsDir, target) === '' ? '劇本已經存放在這個位置'
            : overlaps(scriptsDir, target) ? '新位置不能在目前的劇本資料夾裡面，也不能包含它'
              : settings.libraryPath && overlaps(settings.libraryPath, target) ? '不能和劇本庫使用同一個資料夾'
                : null;
    cloud.error = problem;
    if (problem) return sendCloud();

    const current = job = { name: null, moving: true, done: 0, total: 0 };
    sendCloud();
    try {
      await rescan();
      const names = scripts.filter((name) => existsSync(path.join(scriptsDir, name)));
      current.total = names.length;
      const leftover = await relocate({
        from: scriptsDir, to: target, scripts: names,
        onScript(name) {
          current.done = names.indexOf(name) + 1;
          current.name = name;
          sendCloud();
        },
        commit() {
          const before = settings.scriptsDir;
          settings.scriptsDir = target === defaultScriptsDir ? null : target;
          try { saveSettings(); } catch (error) { settings.scriptsDir = before; throw error; }
          scriptsDir = target;
        },
      });
      if (leftover.length) cloud.error = `已搬到新位置，但原本的檔案無法刪除，請手動刪除：${leftover.join('、')}`;
      notes = null; // 讓 rescan 從新位置重新載入
    } catch (error) {
      console.error(error);
      cloud.error = `更換位置失敗，劇本仍在原處：${error.code === 'ENOSPC' ? '新位置空間不足' : error.message}`;
    } finally {
      job = null;
    }
    await rescan();
    await refreshCloud(true);
  }

  async function createScript(value) {
    const name = String(value ?? '').trim().slice(0, 60);
    const invalid = !name || /[\\/:*?"<>|\x00-\x1f]|^\.|[. ]$/.test(name) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name);
    if (invalid) cloud.error = '劇本名稱不能空白，也不能包含 \\ / : * ? " < > |';
    else if (existsSync(path.join(scriptsDir, name))) cloud.error = `已經有「${name}」這個劇本`;
    else {
      mkdirSync(path.join(scriptsDir, name));
      cloud.error = null;
      await useScript(name);
      return refreshCloud(true);
    }
    sendCloud();
  }

  async function deleteScript(name) {
    if (!scripts.includes(name)) return;
    if (name === settings.current) cloud.error = '使用中的劇本不能刪除，請先切換到其他劇本';
    else if (job) cloud.error = '下載完成後才能刪除劇本';
    else {
      cloud.error = null;
      try {
        await deleteLocal(scriptsDir, name);
      } catch (error) {
        console.error(error);
        cloud.error = `「${name}」無法完全刪除，請關閉正在使用這些檔案的程式後再試`;
      }
      await rescan();
      return refreshCloud(true);
    }
    sendCloud();
  }

  function onHostRequest(m) {
    const run = {
      openFolder: () => openFolder(scriptDir()),
      useScript: () => scripts.includes(m.name) && m.name !== settings.current && useScript(m.name),
      createScript: () => createScript(m.name),
      deleteScript: () => deleteScript(m.name),
      refreshCloud: async () => { await rescan(); await refreshCloud(); },
      setLibraryPath: () => setLibraryPath(m.path),
      setScriptsDir: () => setScriptsDir(m.path),
      download: () => downloadScript(m.name),
      cancelDownload: () => job?.abort?.abort(),
    }[m.t];
    if (!run) return false;
    if (job?.moving) return true; // 搬移期間不接受其他劇本操作
    Promise.resolve().then(run).catch((error) => {
      console.error(error);
      cloud.error = `操作失敗：${error.message}`;
      sendCloud();
    });
    return true;
  }

  // ---------- HTTP ----------
  async function sendFile(req, res, file, headers = {}) {
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) return sendText(res, 404, '找不到檔案');
    const base = {
      'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', ...headers,
    };
    let start = 0;
    let end = info.size - 1;
    let status = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    if (range && (range[1] || range[2])) {
      if (range[1]) {
        start = Number(range[1]);
        if (range[2]) end = Math.min(end, Number(range[2]));
      } else {
        start = Math.max(0, info.size - Number(range[2]));
      }
      if (start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${info.size}` });
        return res.end();
      }
      status = 206;
      base['Content-Range'] = `bytes ${start}-${end}/${info.size}`;
    }
    res.writeHead(status, { ...base, 'Content-Length': info.size ? end - start + 1 : 0 });
    if (req.method === 'HEAD' || !info.size) return res.end();
    const stream = createReadStream(file, { start, end });
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }

  function sendText(res, status, text) {
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
    res.end(text);
  }

  function sendWithin(req, res, baseDir, relative) {
    const file = path.resolve(baseDir, relative);
    if (!file.startsWith(baseDir + path.sep)) return sendText(res, 404, '找不到檔案');
    return sendFile(req, res, file);
  }

  async function hostInfo() {
    const port = server.address().port;
    const addresses = await Promise.all(listAddresses().map(async ({ name, address }) => {
      const base = `http://${address}:${port}`;
      const svg = (text) => QRCode.toString(text, { type: 'svg', margin: 2 });
      return { name, address, playerUrl: `${base}/`, playerQr: await svg(`${base}/`), gmQr: await svg(`${base}/gm?k=${gmToken}`) };
    }));
    return { addresses, scriptDir: scriptDir(), version };
  }

  async function handle(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 405, '不支援的操作');
    const url = new URL(req.url, 'http://x');
    const pathname = decodeURIComponent(url.pathname);

    if (pathname === '/') return sendFile(req, res, path.join(PUBLIC_DIR, 'player.html'));
    if (pathname === '/host') {
      if (!isLocal(req)) return sendText(res, 403, '主機畫面只能在筆電上以 http://localhost 開啟');
      return sendFile(req, res, path.join(PUBLIC_DIR, 'host.html'));
    }
    if (pathname === '/api/host-info') {
      if (!isLocal(req)) return sendText(res, 403, '沒有權限');
      await rescan();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(await hostInfo()));
    }
    if (pathname === '/gm') {
      const key = url.searchParams.get('k');
      if (isToken(key)) {
        // 換成 cookie 後立即轉址，網址列不會留下配對碼
        res.writeHead(302, { Location: '/gm', 'Cache-Control': 'no-store', 'Set-Cookie': `gm=${gmToken}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000` });
        return res.end();
      }
      if (!isGm(req)) return sendText(res, 403, '尚未配對，請重新掃描筆電上的「GM 遙控」QR Code');
      return sendFile(req, res, path.join(PUBLIC_DIR, 'gm.html'));
    }
    const media = /^\/media\/(bgm|sfx|manual|images)\/([^/\\]+)$/.exec(pathname);
    if (media) {
      if (!isGm(req)) return sendText(res, 403, '沒有權限');
      const [, kind, name] = media;
      if (!library[kind].includes(name)) return sendText(res, 404, '找不到檔案');
      return sendFile(req, res, path.join(scriptDir(), kind, name), { 'Cache-Control': 'private, no-cache' });
    }
    if (pathname.startsWith('/static/')) return sendWithin(req, res, PUBLIC_DIR, pathname.slice('/static/'.length));
    if (pathname.startsWith('/pdfjs/')) return sendWithin(req, res, PDFJS_DIR, pathname.slice('/pdfjs/'.length));
    return sendText(res, 404, '找不到頁面');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (error instanceof URIError) return sendText(res, 400, '網址格式錯誤');
      console.error(error);
      if (res.headersSent) res.destroy(); else sendText(res, 500, '伺服器發生錯誤');
    });
  });

  // ---------- WebSocket ----------
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });

  server.on('upgrade', (req, socket, head) => {
    const reject = () => socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    let url, originHost;
    try {
      url = new URL(req.url, 'http://x');
      originHost = new URL(req.headers.origin).host;
    } catch { return reject(); }
    const role = url.searchParams.get('role');
    const allowed = url.pathname === '/ws' && originHost === req.headers.host &&
      (role === 'player' || (role === 'gm' && isGm(req)) || (role === 'host' && isLocal(req)));
    if (!allowed) return reject();
    wss.handleUpgrade(req, socket, head, (ws) => onConnect(ws, role));
  });

  function onConnect(ws, role) {
    const client = { ws, role };
    clients.add(client);
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('error', () => {});
    if (role === 'host') {
      if (host) {
        send(host.ws, { t: 'replaced' });
        host.ws.close();
      }
      host = client;
      playback = null;
    }
    send(ws, { t: 'hello', now: Date.now() });
    broadcast();
    if (role === 'host') refreshCloud();

    ws.on('message', (raw) => {
      let message;
      try { message = JSON.parse(raw); } catch { return; }
      if (message && typeof message === 'object') onMessage(client, message);
    });
    ws.on('close', () => {
      clients.delete(client);
      if (host === client) {
        host = null;
        playback = null;
      }
      broadcast();
    });
  }

  function onMessage(client, m) {
    if (m.t === 'ping') return send(client.ws, { t: 'pong', at: m.at, now: Date.now() });
    if (client.role === 'player') return onPlayerMessage(client, m);

    if (client.role === 'host') {
      if (client !== host) return;
      if (m.t === 'playback') {
        playback = m.state;
        return broadcast();
      }
      if (onHostRequest(m)) return;
      if (m.t === 'ack') {
        const origin = pending.get(m.id);
        pending.delete(m.id);
        if (origin) send(origin.ws, { t: 'ack', id: origin.clientId, ok: !!m.ok, error: m.error });
        return;
      }
    }

    if (m.t === 'cmd') {
      const fail = (error) => send(client.ws, { t: 'ack', id: m.id, ok: false, error });
      if (!(Math.abs(Date.now() - m.sentAt) <= COMMAND_MAX_AGE_MS)) return fail('指令逾時，已略過');
      if (!host) return fail('筆電播放頁面未開啟');
      const id = nextId++;
      pending.set(id, { ws: client.ws, clientId: m.id });
      setTimeout(() => pending.delete(id), 10000).unref();
      return send(host.ws, { t: 'cmd', id, action: m.action, file: m.file, bus: m.bus, value: m.value });
    }
    if (m.t === 'note') {
      const reply = (ok, error) => send(client.ws, { t: 'ack', id: m.id, ok, error });
      if (job?.moving) return reply(false, '劇本搬移中，請稍後再改註記');
      if (!library.bgm.includes(m.file)) return reply(false, '找不到這首音樂');
      try {
        notes.set(m.file, m.text);
      } catch (error) {
        console.error(error);
        return reply(false, '註記無法寫入檔案');
      }
      reply(true);
      return broadcast();
    }
    if (m.t === 'nextRound') {
      round += 1;
      for (const p of players.values()) p.done = false;
      return broadcast();
    }
    const entry = [...players].find(([, p]) => p.publicId === m.player);
    if (!entry) return;
    if (m.t === 'toggleDone') entry[1].done = !entry[1].done;
    else if (m.t === 'removePlayer') {
      players.delete(entry[0]);
      for (const c of clients) if (c.player === entry[1]) c.player = undefined;
    } else return;
    broadcast();
  }

  function onPlayerMessage(client, m) {
    if (m.t === 'join') {
      const name = typeof m.name === 'string' ? m.name.trim().slice(0, 12) : '';
      if (!name || typeof m.key !== 'string' || !/^[0-9a-f]{32}$/.test(m.key)) return;
      let player = players.get(m.key);
      if (!player) {
        if (players.size >= MAX_PLAYERS) return;
        player = { publicId: nextId++, name, done: false };
        players.set(m.key, player);
      }
      player.name = name;
      client.player = player;
    } else if (m.t === 'done' && client.player) {
      client.player.done = !!m.value;
    } else return;
    broadcast();
  }

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
  }, HEARTBEAT_MS);

  return {
    server,
    gmToken,
    async listen(port) {
      await rescan();
      await new Promise((resolve, reject) => server.once('error', reject).listen(port, resolve));
      return server.address().port;
    },
    async close() {
      job?.abort?.abort();
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.terminate();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
