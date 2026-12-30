// 從 GitHub 下載預設分支的最新版並替換程式檔。不需要安裝 Git，也不會動到素材。
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './paths.js';

const REPO = 'relaxstory/Relax-GM-Sysytem';
const PROTECTED = new Set(['media', 'data', 'node_modules', '.git', '.update', 'version.json']);

const read = (file) => { try { return readFileSync(file, 'utf8'); } catch { return null; } };
const remove = (target) => rmSync(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });

/** Windows 上防毒或索引程式可能短暫鎖住檔案，稍等再試。 */
function move(from, to) {
  for (let attempt = 1; ; attempt++) {
    try { return renameSync(from, to); } catch (error) {
      if (attempt >= 10 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    }
  }
}

function extract(archive, cwd) {
  // 指定 Windows 內建的 tar，避免用到其他軟體附帶、不認得磁碟機代號的版本
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  const result = spawnSync(tar, ['-xzf', archive], { cwd, stdio: ['ignore', 'inherit', 'inherit'] });
  if (result.status !== 0) throw new Error('解壓縮失敗');
}

function install(cwd) {
  const result = spawnSync('npm ci --omit=optional --no-audit --no-fund', { cwd, shell: true, stdio: 'inherit' });
  if (result.status !== 0) throw new Error('套件安裝失敗');
}

/** 逐項替換；任何一步失敗就全部還原。 */
export function swap(source, root, backup, names) {
  const done = [];
  try {
    for (const name of names) {
      const target = path.join(root, name);
      const step = { name, hadOld: existsSync(target), placed: false };
      if (step.hadOld) move(target, path.join(backup, name));
      done.push(step);
      move(path.join(source, name), target);
      step.placed = true;
    }
  } catch (error) {
    for (const { name, hadOld, placed } of done.reverse()) {
      if (placed) remove(path.join(root, name));
      if (hadOld) move(path.join(backup, name), path.join(root, name));
    }
    throw error;
  }
}

export async function update({ root = ROOT, fetch = globalThis.fetch, log = console.log, installPackages = install } = {}) {
  if (existsSync(path.join(root, '.git'))) throw new Error('這是用 Git 取得的開發資料夾，請改用 git pull 更新');

  const get = async (url) => {
    const response = await fetch(url, { headers: { 'User-Agent': 'relax-gm-updater' } })
      .catch((cause) => { throw new Error('連不上 GitHub，請確認筆電可以上網', { cause }); });
    if (!response.ok) throw new Error(`GitHub 回應 ${response.status}，請稍後再試`);
    return response;
  };

  log('檢查更新…');
  const latest = await (await get(`https://api.github.com/repos/${REPO}/commits/HEAD`)).json();
  if (!/^[0-9a-f]{40}$/.test(latest.sha ?? '')) throw new Error('GitHub 回應的內容不正確');
  const versionFile = path.join(root, 'version.json');
  let installed = null;
  try { installed = JSON.parse(read(versionFile)); } catch { /* 重新更新即可 */ }
  if (installed?.sha === latest.sha) {
    log('已經是最新版。');
    return false;
  }

  const work = path.join(root, '.update');
  const backup = path.join(work, 'old');
  remove(work);
  mkdirSync(backup, { recursive: true });
  try {
    log('下載新版…');
    const archive = await get(`https://codeload.github.com/${REPO}/tar.gz/${latest.sha}`);
    writeFileSync(path.join(work, 'new.tar.gz'), Buffer.from(await archive.arrayBuffer()));
    extract('new.tar.gz', work);
    const folder = readdirSync(work, { withFileTypes: true }).find((e) => e.isDirectory() && e.name !== 'old');
    const source = folder && path.join(work, folder.name);
    if (!source || !existsSync(path.join(source, 'server', 'index.js'))) throw new Error('下載的內容不完整');

    const names = readdirSync(source).filter((name) => !PROTECTED.has(name));
    const lock = 'package-lock.json';
    if (read(path.join(source, lock)) !== read(path.join(root, lock)) || !existsSync(path.join(root, 'node_modules', '.package-lock.json'))) {
      log('安裝套件…');
      installPackages(source); // 先在暫存區裝好，失敗時不影響現有版本
      if (existsSync(path.join(source, 'node_modules'))) names.push('node_modules');
    }
    swap(source, root, backup, names);
    writeFileSync(versionFile, JSON.stringify({ sha: latest.sha, date: latest.commit?.committer?.date ?? null }, null, 2));
    log(`更新完成：${String(latest.commit?.message ?? latest.sha).split('\n')[0]}`);
    return true;
  } finally {
    try { remove(work); } catch { /* 清不掉暫存檔不影響使用，下次更新會再清 */ }
  }
}

async function isRunning() {
  const port = Number(process.env.PORT) || 3000;
  const page = await fetch(`http://localhost:${port}/host`, { signal: AbortSignal.timeout(2000) }).then((r) => r.text()).catch(() => '');
  return page.includes('GM 帶場系統');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (await isRunning()) throw new Error('系統正在執行，請先關閉帶場用的黑色視窗再更新');
    await update();
  } catch (error) {
    console.error(`\n更新失敗：${error.message}`);
    console.error('素材不受影響，仍可使用目前的版本。');
    process.exitCode = 1;
  }
}
