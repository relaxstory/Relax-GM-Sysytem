import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { deleteLocal, download, findLibraries, inspectLocal, listCloud } from '../server/sync.js';

let dir;
beforeEach(() => { dir = mkdtempSync(path.join(os.tmpdir(), 'gm-sync-')); mkdirSync(path.join(dir, 'pc')); });
afterEach(() => rmSync(dir, { recursive: true }));

const write = (file, text) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), typeof text === 'string' ? text : JSON.stringify(text));
};
const read = (file) => readFileSync(path.join(dir, file), 'utf8');
const has = (file) => existsSync(path.join(dir, file));
const list = () => listCloud(path.join(dir, 'cloud'), path.join(dir, 'pc'));
const status = async (name) => (await list()).find((e) => e.name === name).status;
const get = (name, extra) => download({ libraryPath: path.join(dir, 'cloud'), scriptsDir: path.join(dir, 'pc'), name, ...extra });

function cloud() {
  write('cloud/A/manual/手冊.pdf', 'pdf');
  write('cloud/A/manual/設定.gdoc', '{}');
  write('cloud/A/bgm/1.mp3', 'one');
  write('cloud/A/bgm/2.mp3', 'two');
  write('cloud/A/notes.json', { '1.mp3': '第一幕', '2.mp3': '第二幕' });
  write('cloud/B/bgm/b.mp3', 'bbb');
  mkdirSync(path.join(dir, 'cloud/C'));
}

test('只下載選定的劇本，並列出狀態與不支援的檔案', async () => {
  cloud();
  assert.deepEqual((await list()).map((e) => [e.name, e.status, e.skipped]), [['A', 'none', ['設定.gdoc']], ['B', 'none', []], ['C', 'empty', []]]);
  const progress = [];
  await get('A', { onProgress: (done, total) => progress.push([done, total]) });
  assert.deepEqual(progress.at(-1), [9, 9]);
  assert.deepEqual(readdirSync(path.join(dir, 'pc')), ['A']);
  assert.equal(read('pc/A/bgm/1.mp3'), 'one');
  assert.equal(JSON.parse(read('pc/A/notes.json'))['1.mp3'], '第一幕');
  assert.equal(await status('A'), 'latest');
});

test('更新：換掉變動的檔案、移除雲端已刪的，保留自己加的檔案和改過的註記', async () => {
  cloud();
  await get('A');
  write('pc/A/sfx/我的.mp3', 'mine');
  write('pc/A/notes.json', { '1.mp3': '我改的', '2.mp3': '第二幕' });
  write('cloud/A/bgm/1.mp3', 'one-new');
  rmSync(path.join(dir, 'cloud/A/bgm/2.mp3'));
  write('cloud/A/bgm/3.mp3', 'three');
  write('cloud/A/notes.json', { '1.mp3': '雲端新註記', '3.mp3': '第三幕' });
  assert.equal(await status('A'), 'update');
  await get('A');
  assert.equal(read('pc/A/bgm/1.mp3'), 'one-new');
  assert.deepEqual([has('pc/A/bgm/2.mp3'), has('pc/A/bgm/3.mp3'), has('pc/A/sfx/我的.mp3')], [false, true, true]);
  assert.deepEqual(JSON.parse(read('pc/A/notes.json')), { '1.mp3': '我改的', '3.mp3': '第三幕' });
  assert.equal(await status('A'), 'latest');
});

test('筆電已有同名劇本時，內容不同的檔案改名保留', async () => {
  cloud();
  write('pc/A/bgm/1.mp3', '筆電自己的版本');
  assert.equal(await status('A'), 'local');
  await get('A');
  assert.equal(read('pc/A/bgm/1.mp3'), 'one');
  assert.equal(read('pc/A/bgm/1（本機）.mp3'), '筆電自己的版本');
  assert.equal(await status('A'), 'latest');
});

test('取消下載不會留下不完整的劇本，也不影響原本的檔案', async () => {
  cloud();
  const cancel = () => {
    const abort = new AbortController();
    return { signal: abort.signal, onProgress: (done) => { if (done) abort.abort(); } };
  };
  await assert.rejects(get('A', cancel()));
  assert.deepEqual(readdirSync(path.join(dir, 'pc')), []);
  await get('A');
  write('cloud/A/bgm/1.mp3', 'changed');
  await assert.rejects(get('A', cancel()));
  assert.equal(read('pc/A/bgm/1.mp3'), 'one');
  assert.equal(await status('A'), 'update');
});

test('刪除筆電上的劇本：能分辨有沒有無法取回的內容，且不影響劇本庫', async () => {
  cloud();
  await get('A');
  const local = path.join(dir, 'pc/A');
  assert.equal((await inspectLocal(local)).unsaved, 0);
  write('pc/A/sfx/我的.mp3', 'mine');
  write('pc/A/notes.json', { '1.mp3': '我改的', '2.mp3': '第二幕' });
  const info = await inspectLocal(local);
  assert.equal(info.unsaved, 2);
  assert.ok(info.size > 13);
  await deleteLocal(path.join(dir, 'pc'), 'A');
  assert.deepEqual(readdirSync(path.join(dir, 'pc')), []);
  assert.equal(read('cloud/A/bgm/1.mp3'), 'one');
  assert.equal(await status('A'), 'none');
});

test('路徑直接指向單一劇本時也能使用；劇本庫不存在時回報錯誤', async () => {
  cloud();
  const one = await listCloud(path.join(dir, 'cloud/A'), path.join(dir, 'pc'));
  assert.deepEqual(one.map((e) => e.name), ['A']);
  await assert.rejects(listCloud(path.join(dir, '沒有'), path.join(dir, 'pc')), { code: 'ENOENT' });
});

test('自動尋找 Google 雲端硬碟裡自己的或別人分享的劇本庫', async () => {
  mkdirSync(path.join(dir, 'G/我的雲端硬碟/劇本庫'), { recursive: true });
  mkdirSync(path.join(dir, 'G/.shortcut-targets-by-id/abc/劇本庫'), { recursive: true });
  const found = await findLibraries({ drives: [path.join(dir, 'G'), path.join(dir, 'H')], home: dir });
  assert.deepEqual(found.map((f) => path.relative(dir, f)).sort(), ['G/.shortcut-targets-by-id/abc/劇本庫', 'G/我的雲端硬碟/劇本庫']);
});
