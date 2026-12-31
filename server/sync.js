// 把劇本庫（雲端硬碟、NAS、隨身碟等任何資料夾）裡的單一劇本複製到筆電。只讀取劇本庫，不會寫入。
import { createReadStream, createWriteStream, existsSync, mkdirSync, statSync, utimesSync } from 'node:fs';
import { readdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { move, readJson, remove, writeJson } from './files.js';
import { fingerprint, KINDS } from './library.js';
import { mergeNotes, readNotes } from './notes.js';

const SOURCE = '.source.json'; // 上次下載時的雲端檔案資訊與註記
const NOTES = 'notes.json';

const readSource = (dir) => {
  const saved = readJson(path.join(dir, SOURCE));
  return { linked: !!saved, files: saved?.files ?? {}, notes: saved?.notes ?? {} };
};
const same = (a, b) => !!a && !!b && a.size === b.size && Math.abs(a.mtime - b.mtime) <= 2000;
const localInfo = (file) => {
  const info = statSync(file, { throwIfNoEntry: false });
  return info && { size: info.size, mtime: info.mtimeMs };
};

/** 資料夾本身就是一個劇本時（例如只分享到單一劇本），也當成劇本庫使用。 */
export async function scriptDirs(libraryPath) {
  const entries = (await readdir(libraryPath, { withFileTypes: true })).filter((e) => e.isDirectory() && !e.name.startsWith('.'));
  if (entries.some((e) => KINDS.includes(e.name.toLowerCase()))) return [{ name: path.basename(libraryPath), dir: libraryPath }];
  return entries.map((e) => ({ name: e.name, dir: path.join(libraryPath, e.name) }));
}

export async function listCloud(libraryPath, scriptsDir) {
  const dirs = await scriptDirs(libraryPath);
  const entries = [];
  for (const { name, dir } of dirs) {
    const { files, skipped } = await fingerprint(dir);
    const names = Object.keys(files);
    const localDir = path.join(scriptsDir, name);
    const source = readSource(localDir);
    let status = 'none';
    if (!names.some((n) => n !== NOTES)) status = 'empty';
    else if (existsSync(localDir)) {
      const changed = names.length !== Object.keys(source.files).length ||
        names.some((n) => !same(files[n], source.files[n]) || (n !== NOTES && !existsSync(path.join(localDir, n))));
      status = !source.linked ? 'local' : changed ? 'update' : 'latest';
    }
    entries.push({ name, status, size: names.reduce((sum, n) => sum + files[n].size, 0), skipped });
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant', { numeric: true }));
}

async function copy(from, to, info, signal, onBytes) {
  const input = createReadStream(from);
  input.on('data', (chunk) => onBytes(chunk.length));
  await pipeline(input, createWriteStream(to), { signal });
  if (statSync(to).size !== info.size) throw new Error(`檔案下載不完整：${path.basename(from)}`);
  utimesSync(to, new Date(), new Date(info.mtime));
}

function keepLocalCopy(file) {
  const { dir, name, ext } = path.parse(file);
  let target;
  for (let i = 1; !target || existsSync(target); i++) target = path.join(dir, `${name}（本機${i > 1 ? i : ''}）${ext}`);
  move(file, target);
}

/** 先把需要的檔案全部下載到暫存區，成功後才放進劇本；中途失敗或取消時，原本的劇本不變。 */
export async function download({ libraryPath, scriptsDir, name, signal, onProgress = () => {} }) {
  const found = (await scriptDirs(libraryPath)).find((s) => s.name === name);
  if (!found) throw new Error('劇本庫裡找不到這個劇本');
  const { files } = await fingerprint(found.dir);
  const names = Object.keys(files).filter((n) => n !== NOTES);
  if (!names.length) throw new Error('這個劇本沒有可下載的檔案');

  const localDir = path.join(scriptsDir, name);
  const temp = path.join(scriptsDir, '.downloading');
  const source = readSource(localDir);
  const needed = names.filter((n) => {
    const local = localInfo(path.join(localDir, n));
    return !local || !(same(local, files[n]) || same(files[n], source.files[n]));
  });
  const total = needed.reduce((sum, n) => sum + files[n].size, 0);
  let done = 0;
  remove(temp);
  try {
    for (const kind of KINDS) mkdirSync(path.join(temp, kind), { recursive: true });
    onProgress(0, total);
    for (const n of needed) await copy(path.join(found.dir, n), path.join(temp, n), files[n], signal, (bytes) => onProgress(done += bytes, total));
    if (files[NOTES]) await copy(path.join(found.dir, NOTES), path.join(temp, NOTES), files[NOTES], signal, () => {});
    signal?.throwIfAborted();

    // 以下全為同步操作，不會與其他要求交錯
    const cloudNotes = readNotes(temp);
    const record = { files, notes: cloudNotes };
    if (!existsSync(localDir)) {
      writeJson(path.join(temp, SOURCE), record);
      move(temp, localDir);
      return;
    }
    const modified = (n) => {
      const local = localInfo(path.join(localDir, n));
      return !!local && !same(local, source.files[n]);
    };
    for (const kind of KINDS) mkdirSync(path.join(localDir, kind), { recursive: true });
    for (const n of needed) {
      const target = path.join(localDir, n);
      if (modified(n)) keepLocalCopy(target);
      move(path.join(temp, n), target);
    }
    for (const n of Object.keys(source.files)) {
      if (n !== NOTES && !files[n] && !modified(n)) remove(path.join(localDir, n));
    }
    writeJson(path.join(localDir, NOTES), mergeNotes(source.notes, readNotes(localDir), cloudNotes));
    writeJson(path.join(localDir, SOURCE), record);
  } finally {
    try { remove(temp); } catch { /* 下次下載前會再清 */ }
  }
}

/** 筆電上劇本的佔用空間，以及刪除後無法從劇本庫取回的項目數（自己加的、改過的檔案或註記）。 */
export async function inspectLocal(dir) {
  const source = readSource(dir);
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  let size = 0;
  let unsaved = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    const info = localInfo(file);
    if (!info) continue;
    size += info.size;
    const name = path.relative(dir, file).split(path.sep).join('/');
    if (name !== SOURCE && name !== NOTES && !same(info, source.files[name])) unsaved += 1;
  }
  const notes = readNotes(dir);
  if (Object.keys({ ...notes, ...source.notes }).some((track) => notes[track] !== source.notes[track])) unsaved += 1;
  return { size, unsaved };
}

/** 先改名再刪除，中途失敗也不會留下看似可用的殘缺劇本。 */
export async function deleteLocal(scriptsDir, name) {
  const trash = path.join(scriptsDir, '.deleting');
  remove(trash);
  move(path.join(scriptsDir, name), trash);
  await rm(trash, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

/** 尋找 Google 雲端硬碟電腦版裡名為「劇本庫」的資料夾。 */
export async function findLibraries({ platform = process.platform, home = os.homedir(), drives } = {}) {
  if (platform !== 'win32' && !drives) return [];
  drives ??= [...'DEFGHIJKLMNOPQRSTUVWXYZ'].map((letter) => `${letter}:\\`);
  const candidates = [];
  await Promise.all(drives.map(async (drive) => {
    const targets = path.join(drive, '.shortcut-targets-by-id'); // 別人分享、加到「我的雲端硬碟」捷徑的資料夾
    const shared = await readdir(targets).catch(() => []);
    candidates.push(...shared.map((id) => path.join(targets, id, '劇本庫')));
  }));
  for (const base of [...drives, home]) {
    for (const name of ['我的雲端硬碟', '我的云端硬盘', 'My Drive']) candidates.push(path.join(base, name, '劇本庫'));
  }
  const found = await Promise.all(candidates.map(async (dir) => ((await stat(dir).catch(() => null))?.isDirectory() ? dir : null)));
  return found.filter(Boolean);
}
