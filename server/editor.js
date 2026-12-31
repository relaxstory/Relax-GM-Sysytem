// 手冊編輯器：獨立於帶場系統執行，只接受這台電腦的連線。
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { decodeText } from '../public/text.js';
import { readJson, remove, writeJson } from './files.js';
import { isLocal, openFolder, sendFile, sendText, sendWithin } from './http.js';
import { KINDS, scanLibrary, validName } from './library.js';
import { prepareStorage, ROOT } from './paths.js';
import { findLibraries, scriptDirs } from './sync.js';

const PUBLIC_DIR = path.join(ROOT, 'public');
const MAX_BODY = 20 * 1024 * 1024;
const KEEP_BACKUPS = 30;
const EDITABLE = /\.(txt|md)$/i;

/** 可以直接顯示給使用者的錯誤。 */
class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const versionOf = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function createEditor({ scriptsDir: defaultScriptsDir, dataDir }) {
  const settingsFile = path.join(dataDir, 'editor.json');
  const backupsDir = path.join(dataDir, 'manual-backups');

  // 每次重讀，帶場系統改了位置也能跟上；自己的設定另外存，不寫入帶場系統的設定檔
  function locations() {
    const main = readJson(path.join(dataDir, 'settings.json')) ?? {};
    const own = readJson(settingsFile) ?? {};
    return { cloud: own.libraryPath || main.libraryPath || null, local: main.scriptsDir && existsSync(main.scriptsDir) ? main.scriptsDir : defaultScriptsDir };
  }

  async function scriptsIn(source) {
    const dir = locations()[source];
    if (!dir) return [];
    return (await scriptDirs(dir))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant', { numeric: true }));
  }

  async function scriptDir({ source, script }) {
    const found = ['cloud', 'local'].includes(source) && (await scriptsIn(source)).find((s) => s.name === script);
    if (!found) throw new UserError('找不到這個劇本，可能已被移動或改名', 404);
    return found.dir;
  }

  async function state() {
    const where = locations();
    const sources = await Promise.all([['cloud', '劇本庫'], ['local', '這台電腦']].map(async ([id, label]) => {
      const source = { id, label, path: where[id], scripts: [], error: null };
      try {
        source.scripts = await Promise.all((await scriptsIn(id)).map(async ({ name, dir }) => ({ name, ...await scanLibrary(dir) })));
      } catch (error) {
        source.error = error.code === 'ENOENT' ? '找不到資料夾，請確認 Google 雲端硬碟已啟動並登入' : `無法讀取：${error.message}`;
      }
      return source;
    }));
    return { sources, suggestions: where.cloud ? [] : await findLibraries() };
  }

  async function manualFile(m) {
    if (typeof m.file !== 'string' || !validName(m.file) || !EDITABLE.test(m.file)) throw new UserError('手冊名稱不正確，只能編輯 txt 或 md');
    return path.join(await scriptDir(m), 'manual', m.file);
  }

  const backupDir = (m) => path.join(backupsDir, m.source, m.script, m.file);
  const backupsOf = (m) => {
    try { return readdirSync(backupDir(m)).filter((n) => n.endsWith('.txt')).sort().reverse(); } catch { return []; }
  };

  function backUp(file, m) {
    const dir = backupDir(m);
    mkdirSync(dir, { recursive: true });
    const now = new Date();
    const stamp = new Date(now - now.getTimezoneOffset() * 60000).toISOString().replace('T', ' ').replace(/[:.]/g, '-').slice(0, 23);
    copyFileSync(file, path.join(dir, `${stamp}.txt`));
    for (const old of backupsOf(m).slice(KEEP_BACKUPS)) remove(path.join(dir, old));
  }

  const api = {
    state,

    async open(m) {
      const file = await manualFile(m);
      if (!existsSync(file)) throw new UserError('找不到這份手冊，可能已被移動或改名', 404);
      const bytes = readFileSync(file);
      return { text: decodeText(bytes).replace(/\r\n?/g, '\n'), version: versionOf(bytes), backups: backupsOf(m) };
    },

    async save(m) {
      if (typeof m.text !== 'string') throw new UserError('沒有收到內容');
      const file = await manualFile(m);
      const current = existsSync(file) ? readFileSync(file) : null;
      const version = current && versionOf(current);
      if (!m.force && version !== (m.version ?? null)) {
        throw new UserError(m.version ? (current ? '這份手冊在你開啟之後被改過' : '這份手冊已被移動、改名或刪除') : '已經有同名的手冊', 409);
      }
      // BOM 與 CRLF 讓舊版記事本也能正確顯示
      const bytes = Buffer.from(`\uFEFF${m.text.replace(/\r\n?/g, '\n').replace(/\n/g, '\r\n')}`);
      if (current && version !== versionOf(bytes)) backUp(file, m);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, bytes); // 直接寫入原檔，保留雲端硬碟的版本紀錄與共用設定
      return { version: versionOf(bytes), backups: backupsOf(m) };
    },

    async backup(m) {
      await manualFile(m);
      if (!backupsOf(m).includes(m.name)) throw new UserError('找不到這個舊版本', 404);
      return { text: decodeText(readFileSync(path.join(backupDir(m), m.name))).replace(/\r\n?/g, '\n') };
    },

    async createScript({ source, name }) {
      const dir = ['cloud', 'local'].includes(source) && locations()[source];
      if (!dir || !existsSync(dir)) throw new UserError('找不到劇本庫資料夾，請確認位置與 Google 雲端硬碟');
      const script = String(name ?? '').trim().slice(0, 60);
      if (!validName(script)) throw new UserError('劇本名稱不能空白，也不能包含 \\ / : * ? " < > |');
      const target = path.join(dir, script);
      if (existsSync(target)) throw new UserError(`已經有「${script}」這個劇本`, 409);
      for (const kind of KINDS) mkdirSync(path.join(target, kind), { recursive: true });
      return { name: script };
    },

    async setLibrary({ path: value }) {
      const target = String(value ?? '').trim().replace(/^"(.*)"$/, '$1');
      if (!path.isAbsolute(target)) throw new UserError('請貼上完整路徑，例如 G:\\我的雲端硬碟\\劇本庫');
      if (!existsSync(target)) throw new UserError('找不到這個資料夾');
      writeJson(settingsFile, { libraryPath: target });
      return {};
    },

    async openFolder(m) {
      openFolder(await scriptDir(m));
      return {};
    },
  };

  async function body(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) throw new UserError('內容太大', 413);
      chunks.push(chunk);
    }
    try {
      const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (value && typeof value === 'object') return value;
    } catch { /* 回覆格式錯誤 */ }
    throw new UserError('資料格式錯誤');
  }

  function sendJson(res, status, value) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(value));
  }

  async function handle(req, res) {
    if (!isLocal(req)) return sendText(res, 403, '手冊編輯器只能在這台電腦上以 http://localhost 開啟');
    const parts = new URL(req.url, 'http://x').pathname.split('/').slice(1).map(decodeURIComponent);

    if (req.method === 'POST') {
      // 其他網站不能藉由瀏覽器寫入檔案
      if (req.headers.origin !== `http://${req.headers.host}` || !/^application\/json/.test(req.headers['content-type'] ?? '')) return sendText(res, 403, '沒有權限');
      const action = parts[0] === 'api' && parts.length === 2 && Object.hasOwn(api, parts[1]) && api[parts[1]];
      if (!action) return sendText(res, 404, '找不到功能');
      try {
        return sendJson(res, 200, await action(await body(req)));
      } catch (error) {
        if (error instanceof UserError) return sendJson(res, error.status, { error: error.message });
        console.error(error);
        const denied = ['EPERM', 'EACCES', 'EROFS'].includes(error.code);
        return sendJson(res, 500, { error: denied ? '沒有寫入權限。如果劇本庫是別人分享的，請對方把權限改成「編輯者」' : error.message });
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 405, '不支援的操作');
    if (parts.length === 1 && !parts[0]) return sendFile(req, res, path.join(PUBLIC_DIR, 'editor.html'));
    if (parts[0] === 'static') return sendWithin(req, res, PUBLIC_DIR, parts.slice(1).join('/'));
    if (parts[0] === 'media' && parts.length === 5) {
      const [, source, script, kind, name] = parts;
      const dir = await scriptDir({ source, script }).catch(() => null);
      if (dir && ['bgm', 'sfx', 'images'].includes(kind) && (await scanLibrary(dir))[kind].includes(name)) return sendFile(req, res, path.join(dir, kind, name));
    }
    return sendText(res, 404, '找不到頁面');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (error instanceof URIError) return sendText(res, 400, '網址格式錯誤');
      console.error(error);
      if (res.headersSent) res.destroy(); else sendText(res, 500, '編輯器發生錯誤');
    });
  });
  return {
    server,
    listen: (port) => new Promise((resolve, reject) => { server.once('error', reject).listen(port, '127.0.0.1', resolve); }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.EDITOR_PORT) || 3100;
  const url = `http://localhost:${port}/`;
  const openBrowser = () => {
    if (process.platform !== 'win32' || process.env.NO_OPEN) return;
    spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  };
  try {
    await createEditor(prepareStorage()).listen(port);
    console.log(`手冊編輯器已啟動，編輯期間請不要關閉這個視窗。\n\n  ${url}\n\n要結束時先存檔，再關閉視窗。`);
    openBrowser();
  } catch (error) {
    if (error.code === 'EADDRINUSE') {
      console.log(`編輯器可能已經開啟，請使用 ${url}`);
      openBrowser();
    } else {
      console.error('啟動失敗：', error);
      process.exitCode = 1;
    }
  }
}
