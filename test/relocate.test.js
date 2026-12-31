import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { dedicated, overlaps, relocate } from '../server/relocate.js';

let dir, from;
const cleanup = [];
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'gm-move-'));
  cleanup.push(dir);
  from = path.join(dir, 'scripts');
  for (const name of ['A', 'B']) {
    mkdirSync(path.join(from, name, 'bgm'), { recursive: true });
    writeFileSync(path.join(from, name, 'bgm/1.mp3'), name);
    utimesSync(path.join(from, name, 'bgm/1.mp3'), 1e9, 1e9);
  }
});
afterEach(() => { for (const d of cleanup.splice(0)) rmSync(d, { recursive: true, force: true }); });

async function moves(to) {
  let committed = 0;
  assert.deepEqual(await relocate({ from, to, scripts: ['A', 'B'], commit: () => { committed += 1; } }), []);
  assert.equal(committed, 1);
  assert.deepEqual(readdirSync(from), []);
  assert.deepEqual(readdirSync(to).sort(), ['A', 'B']);
  assert.equal(readFileSync(path.join(to, 'B/bgm/1.mp3'), 'utf8'), 'B');
  assert.equal(statSync(path.join(to, 'A/bgm/1.mp3')).mtimeMs, 1e12);
}
test('同一個磁碟：直接搬移', () => moves(path.join(dir, 'new')));

const otherDisk = '/dev/shm';
const available = existsSync(otherDisk) && statSync(otherDisk).dev !== statSync(os.tmpdir()).dev;
test('不同磁碟：複製後刪除原檔，並保留檔案時間', { skip: !available }, async () => {
  const disk = mkdtempSync(path.join(otherDisk, 'gm-move-'));
  cleanup.push(disk);
  await moves(path.join(disk, 'new'));
});

test('失敗時全部還原', async () => {
  const to = path.join(dir, 'new');
  const fail = () => { throw new Error('存檔失敗'); };
  await assert.rejects(relocate({ from, to, scripts: ['A', 'B'], commit: fail }), /存檔失敗/);
  assert.deepEqual([readdirSync(from).sort(), readdirSync(to)], [['A', 'B'], []]);
  mkdirSync(path.join(to, 'B'));
  await assert.rejects(relocate({ from, to, scripts: ['A', 'B'], commit: fail }), /同名劇本：B/);
  assert.deepEqual(readdirSync(from).sort(), ['A', 'B']);
  await assert.rejects(relocate({ from, to: path.join(dir, '沒有/new'), scripts: ['A'], commit: fail }), /找不到資料夾/);
});

test('一律使用專屬資料夾，並能判斷位置重疊', () => {
  assert.equal(dedicated('/mnt/d'), path.join('/mnt/d', 'RelaxGM劇本'));
  assert.equal(dedicated('/mnt/d/RelaxGM劇本'), path.normalize('/mnt/d/RelaxGM劇本'));
  assert.deepEqual([overlaps('/a/b', '/a/b/c'), overlaps('/a/b/c', '/a/b'), overlaps('/a/b', '/a/bc'), overlaps('/a/b', '/a/..b')], [true, true, false, false]);
});
