// 編輯器的文字處理：插入模組與檢查。不碰畫面，方便測試。
import { findImage, findTrack, isStop, MODULE_NAMES, parseText } from './text.js';

const TAG = /^\s*(?:【\s*([^】：:]+?)\s*】|\[\s*([^\]：:]+?)\s*\])\s*[：:]?\s*/;
const STARTS_BLOCK = /^\s*(【|\[|#|$)/;
const isTag = (name) => MODULE_NAMES.some((n) => n.toLowerCase() === name?.toLowerCase());

/** 去掉行首原有的標籤或 #，換成新的。 */
function strip(line) {
  const tag = TAG.exec(line);
  if (tag && isTag(tag[1] ?? tag[2])) return line.slice(tag[0].length);
  return line.replace(/^\s*(#{1,6}|>)\s*/, '');
}

/**
 * 插入 prefix（例如【台詞】或「# 」）。有選取文字時，把選取的每一段改成該模組；
 * 沒有選取時，在目前這一行下方新增。回傳要取代的範圍、文字與游標位置。
 */
export function insertBlock(text, from, to, prefix, content = '') {
  if (from !== to && !content) {
    const start = text.lastIndexOf('\n', from - 1) + 1;
    let last = to; // 選取範圍尾端的空行不算
    while (last > start && /\s/.test(text[last - 1])) last -= 1;
    const next = text.indexOf('\n', last);
    const end = next < 0 ? text.length : next;
    const heading = prefix.startsWith('#');
    const pieces = text.slice(start, end).split(heading ? '\n' : /\n[ \t]*(?:\n[ \t]*)+/).map((piece) => {
      if (!piece.trim()) return piece;
      const [first, ...rest] = piece.split('\n');
      const body = strip(first);
      if (!body.trim() && rest.length) return [prefix, ...rest].join('\n');
      // 清單要從標籤的下一行開始
      return [/^\s*[-*•]\s/.test(body) ? `${prefix}\n${body}` : prefix + body, ...rest].join('\n');
    });
    let value = pieces.join(heading ? '\n' : '\n\n');
    // 避免後面原本的內文被併入這個模組
    const following = text.slice(end + 1).split('\n')[0];
    if (!heading && end < text.length && !STARTS_BLOCK.test(following)) value += '\n';
    return { start, end, value, caret: start + value.trimEnd().length };
  }
  const lineStart = text.lastIndexOf('\n', to - 1) + 1;
  const next = text.indexOf('\n', to);
  const lineEnd = next < 0 ? text.length : next;
  const empty = !text.slice(lineStart, lineEnd).trim();
  const before = empty ? (lineStart > 0 && text.slice(0, lineStart - 1).split('\n').pop().trim() ? '\n' : '') : '\n\n';
  const following = next < 0 ? '' : text.slice(next + 1).split('\n')[0];
  const value = before + prefix + content;
  const start = empty ? lineStart : lineEnd;
  return { start, end: lineEnd, value: value + (STARTS_BLOCK.test(following) ? '' : '\n'), caret: start + value.length };
}

const similar = (name) => MODULE_NAMES.find((n) => n.length > 1 && n.length === name.length && [...n].filter((c, i) => c !== name[i]).length === 1);

/** 列出上架前該處理的問題：{ line, message }，line 從 0 開始。 */
export function findIssues(text, library, blocks = parseText(text)) {
  const issues = [];
  for (const block of blocks) {
    const add = (message) => issues.push({ line: block.line, message });
    if (block.type === 'image' && !findImage(block.text, library.images)) add(block.text ? `找不到圖片「${block.text}」` : '沒有填寫圖片檔名');
    if (block.type === 'line') {
      const name = /^\s*【\s*([^】：:]+?)\s*】/.exec(block.text)?.[1];
      if (name && similar(name)) add(`沒有【${name}】這個標籤，是不是【${similar(name)}】？`);
    }
    if (block.type !== 'module') continue;
    const { kind, label } = block;
    if (kind === 'bgm' || kind === 'sfx') {
      if (!block.text) add(`【${label}】沒有填寫曲名`);
      else if (!isStop(block.text) && !findTrack(block.text, library[kind])) add(`找不到${kind === 'bgm' ? ' BGM' : '音效'}「${block.text}」，或有多個相似檔名`);
    } else if (!block.text && !block.lines.length) add(`【${label}】沒有內容`);
  }
  return issues;
}
