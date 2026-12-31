import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { decodeText, findTrack, parseInline, parseText } from '../public/text.js';

test('標記與自動辨識的章節', () => {
  const lines = ['# 序', '##搜證', '第二幕 對質', '第 3 輪', '第二幕的時候玩家會發現一封信，請提醒他們', '- 書房', '> 台詞', '---', '', '  縮排', '#'];
  assert.deepEqual(parseText(lines.join('\r\n')).map((b) => [b.type, b.text]), [
    ['heading', '序'], ['heading', '搜證'], ['heading', '第二幕 對質'], ['heading', '第 3 輪'],
    ['line', '第二幕的時候玩家會發現一封信，請提醒他們'], ['item', '書房'], ['quote', '台詞'], ['rule', ''], ['blank', ''], ['line', '  縮排'], ['line', '#'],
  ]);
  assert.deepEqual(parseInline('播放 **01** 後 ==保密== 1 == 2'), [{ text: '播放 ' }, { tag: 'strong', text: '01' }, { text: ' 後 ' }, { tag: 'mark', text: '保密' }, { text: ' 1 == 2' }]);
});

test('附圖兩種寫法都能用，只取檔名', () => {
  const lines = ['[圖：平面圖.jpg]', '[图:a b.png]', '![說明](images/%E5%9C%96.jpg)', '![](..\\x.png)', '請看 [圖：a.jpg] 的位置'];
  assert.deepEqual(parseText(lines.join('\n')).map((b) => [b.type, b.text]), [
    ['image', '平面圖.jpg'], ['image', 'a b.png'], ['image', '圖.jpg'], ['image', 'x.png'], ['line', '請看 [圖：a.jpg] 的位置'],
  ]);
});

test('記事本常見編碼都能讀', () => {
  assert.equal(decodeText(new TextEncoder().encode('\uFEFF手冊')), '手冊');
  assert.equal(decodeText(new Uint8Array([0xff, 0xfe, 0x4b, 0x62])), '手');
  assert.equal(decodeText(new Uint8Array([0xa4, 0xe2, 0xa5, 0x55])), '手冊'); // Big5
});

test('模組標籤：內容延續到空行或下一個標籤', () => {
  const short = (b) => [b.type, b.kind ?? b.text, ...(b.lines ?? []).map((l) => l.text)];
  assert.deepEqual(parseText('【台詞】第一句\n第二句\n\n內文\n[流程]\n- 發本\n【提醒】：小心\n# 下一幕\n【第三案】密室\n【圖】images/a.jpg').map(short), [
    ['module', 'say', '第一句', '第二句'], ['blank', ''], ['line', '內文'], ['module', 'do', '發本'],
    ['module', 'warn', '小心'], ['heading', '下一幕'], ['line', '【第三案】密室'], ['image', 'a.jpg'],
  ]);
  assert.deepEqual(parseText('【BGM】01 開場｜循環\n這行是內文\n【bgm：雨夜】').map((b) => [b.type, b.text, b.note]), [
    ['module', '01 開場', '循環'], ['line', '這行是內文', undefined], ['module', '雨夜', ''],
  ]);
});

test('用曲名找音檔，有歧義時不猜', () => {
  const files = ['01 開場.mp3', '02 雨夜.mp3', '03 雨夜 追逐.mp3', '1.wav', '11.wav'];
  for (const [name, file] of [['01 開場', 0], ['開場', 0], ['開場.mp3', 0], ['雨夜', 1], ['追逐', 2], ['1', 3]]) assert.equal(findTrack(name, files), files[file], name);
  for (const name of ['雨', '不存在', '', '05 沒有']) assert.equal(findTrack(name, files), undefined, name);
});

test('手冊範本裡的標籤都有效', () => {
  const blocks = parseText(decodeText(readFileSync(new URL('../docs/manual-template.txt', import.meta.url))));
  assert.equal(blocks.filter((b) => b.type === 'heading').length, 3);
  assert.equal(blocks.some((b) => b.type === 'line' && b.text.startsWith('【')), false);
  assert.equal(new Set(blocks.filter((b) => b.type === 'module').map((b) => b.kind)).size, 10);
});
