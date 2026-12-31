import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeText, parseInline, parseText } from '../public/text.js';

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
