import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { findIssues, insertBlock } from '../public/editing.js';
import { createEditor } from '../server/editor.js';

let dir, app, base;
const at = (...parts) => path.join(dir, ...parts);
beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'gm-editor-'));
  for (const d of ['data', 'pc/本機劇本/manual', '劇本庫/屍體光臨/manual', '劇本庫/屍體光臨/bgm']) mkdirSync(at(d), { recursive: true });
  writeFileSync(at('劇本庫/屍體光臨/bgm/01 開場.mp3'), 'x');
  writeFileSync(at('data/settings.json'), JSON.stringify({ libraryPath: at('劇本庫') }));
  app = createEditor({ scriptsDir: at('pc'), dataDir: at('data') });
  await app.listen(0);
  base = `http://localhost:${app.server.address().port}`;
});
afterEach(() => { app.server.closeAllConnections(); app.server.close(); rmSync(dir, { recursive: true }); });

const post = async (action, data = {}, headers = {}) => {
  const response = await fetch(`${base}/api/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, ...headers }, body: JSON.stringify(data) });
  return { status: response.status, ...await response.json().catch(() => ({})) };
};
const doc = { source: 'cloud', script: '屍體光臨', file: '手冊.txt' };
const file = () => at('劇本庫/屍體光臨/manual/手冊.txt');

test('新增、開啟、儲存；舊版本會留下', async () => {
  const { sources } = await post('state');
  assert.deepEqual(sources.map((s) => s.scripts.map((x) => [x.name, x.bgm])), [[['屍體光臨', ['01 開場.mp3']]], [['本機劇本', []]]]);
  const { version } = await post('save', { ...doc, text: '第一版\n內容', version: null });
  assert.equal(readFileSync(file(), 'utf8'), '\uFEFF第一版\r\n內容');
  assert.deepEqual(await post('open', doc), { status: 200, text: '第一版\n內容', version, backups: [] });
  const saved = await post('save', { ...doc, text: '第二版', version });
  assert.equal(saved.backups.length, 1);
  assert.equal((await post('backup', { ...doc, name: saved.backups[0] })).text, '第一版\n內容');
  assert.deepEqual(readdirSync(at('劇本庫/屍體光臨/manual')), ['手冊.txt']); // 備份不放進劇本庫
});

test('別人改過時不會直接覆蓋，強制覆蓋時保留對方的版本', async () => {
  const { version } = await post('save', { ...doc, text: 'A', version: null });
  writeFileSync(file(), '別人的');
  assert.equal((await post('save', { ...doc, text: 'B', version })).status, 409);
  assert.equal((await post('save', { ...doc, text: 'B', version: null })).status, 409);
  assert.equal(readFileSync(file(), 'utf8'), '別人的');
  const { backups } = await post('save', { ...doc, text: 'B', version, force: true });
  assert.equal((await post('backup', { ...doc, name: backups[0] })).text, '別人的');
});

test('只能寫入劇本的文字手冊，且只接受編輯器自己的頁面', async () => {
  for (const bad of [{ file: '../a.txt' }, { file: 'a.pdf' }, { file: '..\\a.txt' }, { file: null }, { script: '../pc/本機劇本' }, { source: 'constructor' }]) {
    assert.ok([400, 404].includes((await post('save', { ...doc, text: 'x', version: null, ...bad })).status), JSON.stringify(bad));
  }
  assert.equal((await post('save', { ...doc, text: 'x', version: null }, { Origin: 'http://evil.example' })).status, 403);
  assert.equal((await post('save', { ...doc, text: 'x', version: null }, { 'Content-Type': 'text/plain' })).status, 403);
  assert.equal(existsSync(file()), false);
  assert.equal((await fetch(`${base}/media/cloud/${encodeURIComponent('屍體光臨')}/bgm/${encodeURIComponent('../../x')}`)).status, 404);
  assert.equal((await fetch(`${base}/media/cloud/${encodeURIComponent('屍體光臨')}/bgm/${encodeURIComponent('01 開場.mp3')}`)).status, 200);
});

test('新增劇本會建立所有資料夾', async () => {
  assert.equal((await post('createScript', { source: 'cloud', name: '新本' })).name, '新本');
  assert.deepEqual(readdirSync(at('劇本庫/新本')).sort(), ['bgm', 'images', 'manual', 'sfx']);
  assert.equal((await post('createScript', { source: 'cloud', name: '新本' })).status, 409);
  assert.equal((await post('createScript', { source: 'cloud', name: 'a/b' })).status, 400);
});

const apply = (text, from, to, ...rest) => {
  const { start, end, value, caret } = insertBlock(text, from, to, ...rest);
  const result = text.slice(0, start) + value + text.slice(end);
  return `${result.slice(0, caret)}|${result.slice(caret)}`;
};

test('插入模組：另起一段，不會把後面的內文併進來', () => {
  assert.equal(apply('', 0, 0, '【台詞】'), '【台詞】|');
  assert.equal(apply('# 一\n\n', 5, 5, '【台詞】'), '# 一\n\n【台詞】|');
  assert.equal(apply('甲\n乙', 1, 1, '【提醒】'), '甲\n\n【提醒】|\n\n乙');
  assert.equal(apply('甲\n\n乙', 1, 1, '【BGM】', '開場'), '甲\n\n【BGM】開場|\n\n乙');
  assert.equal(apply('甲\n\n\n乙', 2, 2, '【提醒】'), '甲\n\n【提醒】|\n\n乙');
});

test('選取文字後改成模組，每段各加標籤，並換掉原有標籤', () => {
  assert.equal(apply('甲\n乙\n\n丙\n\n丁', 0, 6, '【台詞】'), '【台詞】甲\n乙\n\n【台詞】丙|\n\n丁');
  assert.equal(apply('甲\n\n丙', 0, 3, '【台詞】'), '【台詞】甲|\n\n丙');
  assert.equal(apply('甲\n乙', 0, 1, '【台詞】'), '【台詞】甲|\n\n乙');
  assert.equal(apply('【提醒】小心', 2, 6, '【保密】'), '【保密】小心|');
  assert.equal(apply('- a\n- b', 0, 7, '【流程】'), '【流程】\n- a\n- b|');
  assert.equal(apply('【台詞】\n甲', 0, 6, '【提醒】'), '【提醒】\n甲|');
  assert.equal(apply('開場\n內文', 0, 2, '# '), '# 開場|\n內文');
  assert.equal(apply('【第三案】密室', 0, 8, '【提醒】'), '【提醒】【第三案】密室|');
});

test('檢查：缺少的音檔、圖片、打錯的標籤與空模組', () => {
  const library = { bgm: ['01 開場.mp3'], sfx: [], images: ['圖.jpg'] };
  const text = ['【BGM】開場', '【BGM】沒有', '【BGM】停止', '【圖】圖.jpg', '【圖】x.png', '【台祠】你好', '【第三案】密室', '', '【流程】', '', '【音效】'].join('\n');
  assert.deepEqual(findIssues(text, library).map((i) => i.line), [1, 4, 5, 8, 10]);
});
