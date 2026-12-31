import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { prepareStorage } from '../server/paths.js';
import { swap, update } from '../server/update.js';

let dir;
beforeEach(() => { dir = mkdtempSync(path.join(os.tmpdir(), 'gm-update-')); });
afterEach(() => rmSync(dir, { recursive: true }));

const write = (file, text) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
};
const read = (file) => readFileSync(path.join(dir, file), 'utf8');

function release({ lock }) {
  write('repo-x/server/index.js', 'new');
  write('repo-x/package-lock.json', lock);
  write('repo-x/media/bgm/a.mp3', '不應覆蓋');
  execFileSync('tar', ['-czf', 'release.tgz', 'repo-x'], { cwd: dir });
  const archive = readFileSync(path.join(dir, 'release.tgz'));
  const sha = 'a'.repeat(40);
  return async (url) => (url.includes('api.github.com') ? Response.json({ sha, commit: { message: '新版' } }) : new Response(archive));
}
function installed() {
  write('app/server/index.js', 'old');
  write('app/server/removed.js', 'old');
  write('app/package-lock.json', 'v1');
  write('app/node_modules/.package-lock.json', 'v1');
  write('app/media/bgm/a.mp3', '我的音樂');
  return path.join(dir, 'app');
}
const log = () => {};

test('更新會替換程式、保留素材，第二次執行則略過', async () => {
  const root = installed();
  const fetch = release({ lock: 'v1' });
  const installPackages = () => assert.fail('套件沒變，不應重新安裝');
  assert.equal(await update({ root, fetch, log, installPackages }), true);
  assert.equal(read('app/server/index.js'), 'new');
  assert.equal(existsSync(path.join(root, 'server/removed.js')), false);
  assert.equal(read('app/media/bgm/a.mp3'), '我的音樂');
  assert.equal(existsSync(path.join(root, '.update')), false);
  assert.equal(await update({ root, fetch, log, installPackages }), false);
});

test('套件安裝失敗或連不上網時，保留原本的版本', async () => {
  const root = installed();
  const fetch = release({ lock: 'v2' });
  await assert.rejects(update({ root, fetch, log, installPackages: () => { throw new Error('npm'); } }), /npm/);
  await assert.rejects(update({ root, log, fetch: async () => { throw new TypeError('offline'); } }), /連不上 GitHub/);
  assert.equal(read('app/server/index.js'), 'old');
  assert.equal(read('app/package-lock.json'), 'v1');
  assert.equal(existsSync(path.join(root, 'version.json')), false);
});

test('替換到一半失敗會全部還原', () => {
  write('root/a', 'old');
  write('root/b', 'old');
  write('source/a', 'new');
  mkdirSync(path.join(dir, 'backup'));
  const at = (name) => path.join(dir, name);
  assert.throws(() => swap(at('source'), at('root'), at('backup'), ['a', 'b']));
  assert.deepEqual([read('root/a'), read('root/b')], ['old', 'old']);
});

test('不會更新 Git 開發資料夾', async () => {
  mkdirSync(path.join(dir, '.git'));
  await assert.rejects(update({ root: dir, log }), /git pull/);
});

test('舊版素材只在第一次轉成劇本，之後不再覆蓋', () => {
  write('app/media/bgm/a.mp3', '音樂');
  write('app/media/notes.json', '{}');
  const options = { root: path.join(dir, 'app'), homeDir: path.join(dir, 'home') };
  assert.equal(prepareStorage(options).migrated, true);
  assert.equal(read('home/scripts/我的劇本/bgm/a.mp3'), '音樂');
  assert.equal(existsSync(path.join(dir, 'home/scripts/我的劇本/manual')), true);
  rmSync(path.join(dir, 'home/scripts/我的劇本/bgm/a.mp3'));
  assert.equal(prepareStorage(options).migrated, false);
  assert.equal(existsSync(path.join(dir, 'home/scripts/我的劇本/bgm/a.mp3')), false);
});
