// 從 PDF 找出章節：優先使用內建書籤，沒有的話依編號與字級辨識標題。

// 有些 PDF 會把常用字存成外觀相同的「部首」字元，換回一般文字才能正常顯示與比對
const RADICALS = { '⻆': '角', '⻓': '长', '⻛': '风', '⻔': '门', '⻅': '见', '⻢': '马', '⻋': '车', '⻚': '页', '⻝': '食', '⻩': '黄', '⻘': '青', '⻜': '飞', '⻥': '鱼', '⻦': '鸟', '⻬': '齐', '⻰': '龙', '⻄': '西', '⺠': '民', '⻙': '韦', '⻉': '贝', '⻤': '鬼', '⻣': '骨' };
export const normalize = (text) => text
  .replace(/[\u2F00-\u2FDF]/g, (c) => c.normalize('NFKC')).replace(/[\u2E80-\u2EFF]/g, (c) => RADICALS[c] ?? c)
  .replace(/\s+/g, ' ').trim();

const NUMBERED = /^[1-9]\d?(\.\d{1,2}){1,2}[\s　]+[^\d\s.,，、]/; // 2.4 第三案、2.4.1 案情概述
const SECTION = /^([一二三四五六七八九十]+、|第\s*[0-9一二三四五六七八九十百]+\s*[章幕回案輪轮節节部]|序章|序幕|尾聲|尾声|終章|终章)/;
const SENTENCE_END = /[，。；、？！…,;?!]$/;
const CLAUSE_END = /[，。；、,;]$/; // 有編號的標題可以用問號、驚嘆號或刪節號結尾
const MAX_LENGTH = 48;

/** lines: [{ page, top, height, text }]，top 為在該頁的高度比例。 */
export function detectHeadings(lines) {
  const weight = new Map();
  const pagesWith = new Map();
  for (const { height, text, page } of lines) {
    weight.set(height, (weight.get(height) ?? 0) + text.length);
    pagesWith.set(text, (pagesWith.get(text) ?? new Set()).add(page));
  }
  const body = [...weight].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0; // 字數最多的字級就是內文
  const found = [];
  for (const { page, top, height, text } of lines) {
    if (text.length < 2 || text.length > MAX_LENGTH) continue;
    if ((NUMBERED.test(text) ? CLAUSE_END : SENTENCE_END).test(text)) continue;
    if (pagesWith.get(text).size > 3) continue; // 頁首、頁尾、浮水印
    if (!/\p{L}/u.test(text)) continue;
    const ratio = height / body;
    let level = 0;
    if (NUMBERED.test(text) && ratio > 0.95) level = text.split(/[\s　]/)[0].split('.').length;
    else if (SECTION.test(text) && ratio > 1.08) level = /^[一二三四五六七八九十]+、/.test(text) ? 2 : 1;
    else if (ratio >= 1.3 && ratio < 4 && text.length <= 30) level = 1;
    if (level) found.push({ page, top, level, title: text });
  }
  return found;
}

export async function linesOf(page, number) {
  const viewport = page.getViewport({ scale: 1 });
  const { items } = await page.getTextContent();
  const lines = [];
  let last = null;
  for (const item of items) {
    if (!item.str) continue;
    const [, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
    if (last && Math.abs(last.y - y) < 3) last.text += item.str;
    else if (item.str.trim()) lines.push(last = { y, height: Math.round(item.height * 10) / 10, text: item.str });
  }
  return lines.map(({ y, height, text }) => ({
    page: number, height, text: normalize(text), top: Math.max(0, (y - height * 1.4) / viewport.height),
  })).filter((line) => line.text);
}

async function fromOutline(pdf) {
  const found = [];
  const walk = async (items, level) => {
    for (const item of items) {
      try {
        const dest = typeof item.dest === 'string' ? await pdf.getDestination(item.dest) : item.dest;
        const page = typeof dest?.[0] === 'object' ? await pdf.getPageIndex(dest[0]) : dest?.[0];
        if (Number.isInteger(page)) found.push({ page: page + 1, top: 0, level, title: normalize(item.title) });
      } catch { /* 略過失效的書籤 */ }
      if (level < 3) await walk(item.items ?? [], level + 1);
    }
  };
  await walk(await pdf.getOutline() ?? [], 1);
  return found;
}

/** 逐頁讀取文字，結果存在瀏覽器，下次開啟同一份 PDF 不用重算。active() 為 false 時中止。 */
export async function findChapters(pdf, active) {
  const key = `chapters2:${pdf.fingerprints[0]}`;
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(saved)) return saved;
  } catch { /* 重新計算 */ }
  let chapters = await fromOutline(pdf);
  if (chapters.length < 2) {
    const lines = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      if (!active()) return [];
      lines.push(...await linesOf(await pdf.getPage(i), i));
    }
    chapters = detectHeadings(lines);
  }
  if (!active()) return [];
  try { localStorage.setItem(key, JSON.stringify(chapters)); } catch { /* 空間不足就不快取 */ }
  return chapters;
}
