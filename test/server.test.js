import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rename, writeFile, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { WebSocket } from 'ws';
import { createApp } from '../server/app.js';
import { openNotes } from '../server/notes.js';
import { listAddresses } from '../server/network.js';

let dir, app, port;
const sockets = [];
// 以非 localhost 的 Host 模擬區網裝置
const LAN = 'laptop.lan';

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'gm-'));
  for (const kind of ['bgm', 'sfx', 'manual']) await mkdir(path.join(dir, 'scripts/甲', kind), { recursive: true });
  await writeFile(path.join(dir, 'scripts/甲/bgm/01 開場 100%.mp3'), '0123456789');
  await writeFile(path.join(dir, 'scripts/甲/manual/手冊.pdf'), 'secret');
  app = createApp({ scriptsDir: path.join(dir, 'scripts'), dataDir: path.join(dir, 'data') });
  port = await app.listen(0);
});
after(async () => {
  for (const s of sockets) s.terminate();
  await app.close();
  await rm(dir, { recursive: true });
});

const get = (url, headers = {}) => new Promise((resolve, reject) => {
  http.get({ port, host: '127.0.0.1', path: url, headers }, (res) => {
    let body = '';
    res.on('data', (d) => { body += d; }).on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
  }).on('error', reject);
});

function open(role, { host = LAN, cookie, origin } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=${role}`, { headers: { Host: host, Origin: origin ?? `http://${host}`, ...(cookie && { Cookie: cookie }) } });
  sockets.push(ws);
  const messages = [];
  const waiters = new Set();
  ws.on('message', (raw) => { messages.push(JSON.parse(raw)); for (const w of waiters) w(); });
  return {
    ws, messages,
    send: (m) => ws.send(JSON.stringify(m)),
    until: (match) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('等不到訊息')), 2000);
      const check = () => {
        const i = messages.findIndex(match);
        if (i < 0) return;
        clearTimeout(timer);
        waiters.delete(check);
        resolve(messages.splice(0, i + 1).at(-1));
      };
      waiters.add(check);
      check();
    }),
    ready: new Promise((resolve, reject) => ws.on('open', resolve).on('error', reject)),
  };
}
const gmCookie = () => ({ cookie: `gm=${app.gmToken}` });
const localHost = () => ({ host: `localhost:${port}` });

test('區網裝置未配對時，不能讀取主機、手冊或音樂', async () => {
  const headers = { Host: LAN };
  for (const url of ['/host', '/api/host-info', '/gm', `/media/manual/${encodeURIComponent('手冊.pdf')}`]) {
    assert.equal((await get(url, headers)).status, 403, url);
  }
  assert.equal((await get('/', headers)).status, 200);
  await assert.rejects(open('gm').ready);
  await assert.rejects(open('host', gmCookie()).ready);
});

test('其他網站不能連進本機的播放控制', async () => {
  await assert.rejects(open('host', { ...localHost(), origin: 'http://evil.example' }).ready);
});

test('GM 配對後可讀手冊，且支援分段讀取', async () => {
  const pair = await get(`/gm?k=${app.gmToken}`, { Host: LAN });
  assert.equal(pair.status, 302);
  assert.equal(pair.headers.location, '/gm');
  const Cookie = pair.headers['set-cookie'][0].split(';')[0];
  assert.equal((await get(`/media/manual/${encodeURIComponent('手冊.pdf')}`, { Host: LAN, Cookie })).body, 'secret');
  const music = `/media/bgm/${encodeURIComponent('01 開場 100%.mp3')}`;
  const part = await get(music, { Host: LAN, Cookie, Range: 'bytes=2-4' });
  assert.deepEqual([part.status, part.body, part.headers['content-range']], [206, '234', 'bytes 2-4/10']);
  assert.equal((await get(music, { Host: LAN, Cookie, Range: 'bytes=-3' })).body, '789');
  assert.equal((await get(music, { Host: LAN, Cookie, Range: 'bytes=99-' })).status, 416);
});

test('無法讀取資料夾以外的檔案', async () => {
  for (const url of ['/static/..%2fpackage.json', '/static/..%5cpackage.json', '/pdfjs/..%2fws%2fpackage.json', '/media/bgm/..%2f..%2fdata%2fgm-token.txt']) {
    assert.equal((await get(url, { Host: `localhost:${port}` })).status, 404, url);
  }
  assert.equal((await get('/%E0%A4%A')).status, 400);
});

test('遙控指令送到筆電並回報結果；逾時或主機離線則失敗', async () => {
  const gm = open('gm', gmCookie());
  await gm.ready;
  gm.send({ t: 'cmd', id: 1, action: 'stopAll', sentAt: Date.now() });
  assert.equal((await gm.until((m) => m.t === 'ack')).ok, false);

  const host = open('host', localHost());
  await host.ready;
  gm.send({ t: 'cmd', id: 2, action: 'play', file: 'a.mp3', sentAt: Date.now() });
  const cmd = await host.until((m) => m.t === 'cmd');
  assert.deepEqual([cmd.action, cmd.file], ['play', 'a.mp3']);
  host.send({ t: 'ack', id: cmd.id, ok: true });
  const ack = await gm.until((m) => m.t === 'ack');
  assert.deepEqual([ack.id, ack.ok], [2, true]);

  gm.send({ t: 'cmd', id: 3, action: 'play', file: 'late.mp3', sentAt: Date.now() - 10000 });
  assert.match((await gm.until((m) => m.t === 'ack')).error, /逾時/);
  assert.equal(host.messages.some((m) => m.file === 'late.mp3'), false);

  const second = open('host', localHost());
  await second.ready;
  await host.until((m) => m.t === 'replaced');
  second.ws.close();
  gm.ws.close();
});

test('音樂註記：GM 可編輯並存檔，玩家不能改也看不到', async () => {
  const file = '01 開場 100%.mp3';
  const gm = open('gm', gmCookie());
  const player = open('player');
  await Promise.all([gm.ready, player.ready]);
  player.send({ t: 'note', id: 1, file, text: '玩家亂改' });
  gm.send({ t: 'note', id: 2, file: '不存在.mp3', text: 'x' });
  assert.equal((await gm.until((m) => m.t === 'ack')).ok, false);
  gm.send({ t: 'note', id: 3, file, text: '  第一幕  ' });
  assert.equal((await gm.until((m) => m.t === 'ack')).ok, true);
  assert.deepEqual((await gm.until((m) => m.t === 'state')).notes, { [file]: '第一幕' });
  assert.deepEqual(openNotes(path.join(dir, 'scripts/甲')).all(), { [file]: '第一幕' });
  assert.equal(JSON.stringify(player.messages).includes('第一幕'), false);
  gm.send({ t: 'note', id: 4, file, text: '' });
  assert.deepEqual((await gm.until((m) => m.t === 'state' && !m.notes[file])).notes, {});
  gm.ws.close();
  player.ws.close();
});

test('劇本庫：只有主機能操作；下載後切換劇本，手冊跟著換', async () => {
  const cloudDir = path.join(dir, 'cloud');
  await mkdir(path.join(cloudDir, '乙/manual'), { recursive: true });
  await writeFile(path.join(cloudDir, '乙/manual/手冊.pdf'), 'script-b');
  const gm = open('gm', gmCookie());
  const host = open('host', localHost());
  await Promise.all([gm.ready, host.ready]);
  gm.send({ t: 'createScript', name: '亂建' });
  gm.send({ t: 'setLibraryPath', path: '/' });
  host.send({ t: 'createScript', name: '../逃脫' });
  assert.match((await host.until((m) => m.t === 'cloud' && m.error)).error, /名稱/);
  host.send({ t: 'setLibraryPath', path: `"${cloudDir}"` });
  const listed = await host.until((m) => m.t === 'cloud' && m.entries.length);
  assert.deepEqual(listed.entries.map((e) => [e.name, e.status]), [['乙', 'none']]);
  host.send({ t: 'download', name: '乙' });
  await host.until((m) => m.t === 'cloud' && m.entries[0]?.status === 'latest');
  host.send({ t: 'useScript', name: '乙' });
  const state = await gm.until((m) => m.t === 'state' && m.script === '乙' && m.library.manual.length);
  assert.deepEqual(state.scripts, ['乙', '甲'].sort((a, b) => a.localeCompare(b, 'zh-Hant')));
  assert.equal(gm.messages.some((m) => m.t === 'cloud'), false);
  assert.equal((await get(`/media/manual/${encodeURIComponent('手冊.pdf')}`, { Host: LAN, Cookie: gmCookie().cookie })).body, 'script-b');
  await writeFile(path.join(cloudDir, '乙/manual/手冊.pdf'), 'script-b 第二版');
  host.send({ t: 'download', name: '乙' });
  await gm.until((m) => m.t === 'state' && m.script === '乙' && m.revision > state.revision);
  host.send({ t: 'deleteScript', name: '乙' });
  assert.match((await host.until((m) => m.t === 'cloud' && m.error)).error, /使用中/);
  host.send({ t: 'useScript', name: '甲' });
  await gm.until((m) => m.t === 'state' && m.script === '甲' && m.library.manual.length);
  gm.send({ t: 'deleteScript', name: '乙' });
  host.send({ t: 'deleteScript', name: '../cloud' });
  host.send({ t: 'deleteScript', name: '乙' });
  await host.until((m) => m.t === 'cloud' && !m.loading && m.entries[0]?.status === 'none');
  assert.deepEqual((await gm.until((m) => m.t === 'state' && m.scripts.length === 1)).scripts, ['甲']);
  gm.ws.close();
  host.ws.close();
});

test('更換存放位置：劇本一起搬過去，玩家與 GM 照常使用', async () => {
  const gm = open('gm', gmCookie());
  const host = open('host', localHost());
  await Promise.all([gm.ready, host.ready]);
  const start = await gm.until((m) => m.t === 'state' && m.library.manual.length);
  host.send({ t: 'setScriptsDir', path: 'D槽' });
  assert.match((await host.until((m) => m.t === 'cloud' && m.error)).error, /完整路徑/);
  host.send({ t: 'setScriptsDir', path: path.join(dir, 'scripts/甲') });
  assert.match((await host.until((m) => m.t === 'cloud' && m.error)).error, /裡面/);
  await mkdir(path.join(dir, 'disk'));
  host.send({ t: 'setScriptsDir', path: path.join(dir, 'disk') });
  const target = path.join(dir, 'disk', 'RelaxGM劇本');
  await host.until((m) => m.t === 'cloud' && m.scriptsDir === target && !m.job && !m.loading);
  await gm.until((m) => m.t === 'state' && m.revision > start.revision && m.library.manual.length);
  assert.equal((await get(`/media/manual/${encodeURIComponent('手冊.pdf')}`, { Host: LAN, Cookie: gmCookie().cookie })).body, 'secret');

  // 重新啟動後沿用新位置；磁碟不見時退回預設位置並提示
  const reopen = async () => {
    const other = createApp({ scriptsDir: path.join(dir, 'scripts'), dataDir: path.join(dir, 'data') });
    const otherPort = await other.listen(0);
    const body = await (await fetch(`http://localhost:${otherPort}/api/host-info`)).json();
    await other.close();
    return body.scriptDir;
  };
  assert.equal(await reopen(), path.join(target, '甲'));
  await rename(target, `${target}-拔除`);
  assert.equal(path.dirname(await reopen()), path.join(dir, 'scripts'));
  await rename(`${target}-拔除`, target);
  gm.ws.close();
  host.ws.close();
});

test('玩家回報、重連保留狀態、重置，且只收到人數', async () => {
  const gm = open('gm', gmCookie());
  const player = open('player');
  await Promise.all([gm.ready, player.ready]);
  const key = 'a'.repeat(32);
  player.send({ t: 'nextRound' }); // 玩家不能操作 GM 功能
  player.send({ t: 'cmd', id: 1, action: 'stopAll', sentAt: Date.now() });
  player.send({ t: 'join', key, name: '小明' });
  player.send({ t: 'done', value: true });
  const mine = await player.until((m) => m.t === 'player' && m.done);
  assert.deepEqual(mine, { t: 'player', joined: true, name: '小明', done: true, count: 1, total: 1, round: 1 });

  player.ws.close();
  await gm.until((m) => m.t === 'state' && m.players[0]?.done && !m.players[0].online);
  const again = open('player');
  await again.ready;
  again.send({ t: 'join', key, name: '小明' });
  assert.equal((await again.until((m) => m.joined)).done, true);

  gm.send({ t: 'nextRound' });
  assert.equal((await again.until((m) => m.round === 2)).done, false);
  const state = await gm.until((m) => m.t === 'state' && m.round === 2);
  gm.send({ t: 'removePlayer', player: state.players[0].id });
  await again.until((m) => m.t === 'player' && !m.joined);
});

test('區網位址優先選 Wi-Fi，虛擬網卡排最後', () => {
  const ip = (address, internal = false) => [{ family: 'IPv4', address, internal }];
  assert.deepEqual(listAddresses({
    'vEthernet (WSL)': ip('172.20.0.1'), 乙太網路: ip('10.0.0.2'), 'Wi-Fi': ip('192.168.1.5'), lo: ip('127.0.0.1', true), x: ip('169.254.1.1'),
  }).map((a) => a.address), ['192.168.1.5', '10.0.0.2', '172.20.0.1']);
});

test('掃描器視窗關閉後遺失識別碼，用相同名字可以接續', async () => {
  const gm = open('gm', gmCookie());
  const first = open('player');
  const second = open('player');
  await Promise.all([gm.ready, first.ready, second.ready]);
  const [a, b, c] = ['a', 'b', 'c'].map((x) => x.repeat(32));
  first.send({ t: 'join', key: a, name: '小明' });
  first.send({ t: 'done', value: true });
  await first.until((m) => m.t === 'player' && m.done);
  second.send({ t: 'join', key: b, name: '小明' }); // 還在線上時不能搶用
  assert.equal((await second.until((m) => m.t === 'refused')).reason, 'used');
  second.send({ t: 'join', key: c, name: '' });
  await second.until((m) => m.reason === 'unknown');

  first.ws.close();
  await gm.until((m) => m.t === 'state' && m.players[0]?.done && !m.players[0].online);
  second.send({ t: 'join', key: b, name: '小明' });
  const back = await second.until((m) => m.t === 'player' && m.joined);
  assert.deepEqual([back.done, back.total], [true, 1]);

  second.ws.close();
  const safari = open('player'); // 用 Safari 開啟同一個網址：只有識別碼，沒有名字
  await safari.ready;
  safari.send({ t: 'join', key: b, name: '' });
  assert.equal((await safari.until((m) => m.joined)).name, '小明');
});

test('WebSocket 連不上時的備用連線：權限相同，關閉後會離線', async () => {
  const post = async (body, headers = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}/poll`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: response.status, ...await response.json() };
  };
  assert.equal((await post({ role: 'host' })).status, 403);
  assert.equal((await post({ role: 'player' }, { 'Content-Type': 'text/plain' })).status, 403);
  assert.equal((await post({ session: 'x' })).status, 410);

  const gm = open('gm', gmCookie());
  await gm.ready;
  const { session } = await post({ role: 'player' });
  assert.deepEqual((await post({ session })).messages.map((m) => m.t), ['hello', 'player']);
  const waiting = post({ session });
  await post({ session, message: { t: 'join', key: 'd'.repeat(32), name: '備用' } });
  assert.equal((await waiting).messages.at(-1).name, '備用');
  await post({ session, message: { t: 'nextRound' } }); // 玩家不能操作 GM 功能
  const aborter = new AbortController();
  const left = fetch(`http://127.0.0.1:${port}/poll`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session }), signal: aborter.signal }).catch(() => {});
  await new Promise((resolve) => { setTimeout(resolve, 50); });
  aborter.abort();
  await left;
  await new Promise((resolve) => { setTimeout(resolve, 4200); });
  assert.equal((await post({ session })).status, 410);
  await gm.until((m) => m.t === 'state' && m.players.some((p) => p.name === '備用' && !p.online));
});

test('同一個網路位址只有一位玩家時，提供一鍵接續', async () => {
  const gm = open('gm', gmCookie());
  await gm.ready;
  const state = await gm.until((m) => m.t === 'state');
  for (const p of state.players) gm.send({ t: 'removePlayer', player: p.id });
  const [one, two, again] = [open('player'), open('player'), open('player')];
  await Promise.all([one.ready, two.ready, again.ready]);
  const ask = async (k) => {
    again.send({ t: 'join', key: k.repeat(32), name: '' });
    return (await again.until((m) => m.t === 'refused')).resume;
  };
  assert.equal(await ask('1'), undefined);
  one.send({ t: 'join', key: '2'.repeat(32), name: '甲' });
  await one.until((m) => m.joined);
  assert.equal(await ask('3'), '甲');
  two.send({ t: 'join', key: '4'.repeat(32), name: '乙' });
  await two.until((m) => m.joined);
  assert.equal(await ask('5'), undefined); // 分不出是誰就不猜
});
