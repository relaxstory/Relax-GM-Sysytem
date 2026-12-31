import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectHeadings, normalize } from '../public/pdf-chapters.js';

test('辨識編號標題與大字標題，排除內文、頁首和量測數字', () => {
  const lines = [];
  const add = (page, height, text) => lines.push({ page, height, text, top: 0.1 });
  for (let page = 1; page <= 5; page++) {
    add(page, 16, '某某工作室出品');
    for (let i = 0; i < 10; i++) add(page, 10.5, '這是一段很長的內文，用來代表大多數的文字內容，字級最常見。');
  }
  add(1, 15, '劇本介紹');
  add(2, 12, '三、角色分配');
  add(2, 10.5, '三、以他的名義寫信邀請');
  add(3, 12, '2.4 第三案 密室【BGM：Synchronicity】');
  add(3, 10.5, '2.4.1 案情概述');
  add(3, 10.5, '0.9m 高的洗手台');
  add(3, 10.5, '2005 年 1 月 2 日凌晨');
  add(3, 10.5, '1 號玩家：偵探');
  add(4, 8, '1.2 圖中小字');
  assert.deepEqual(detectHeadings(lines).map((h) => [h.page, h.level, h.title]), [
    [1, 1, '劇本介紹'], [2, 2, '三、角色分配'], [3, 2, '2.4 第三案 密室【BGM：Synchronicity】'], [3, 3, '2.4.1 案情概述'],
  ]);
});

test('把 PDF 的部首字元換回一般文字', () => {
  assert.equal(normalize('⻆⾊　⼈物'), '角色 人物');
});
