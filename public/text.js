// 文字手冊：解析模組標籤（【台詞】等）與簡單的標記（標題、粗體、重點、清單…），其餘照原樣逐行顯示。

/** 記事本可能存成 UTF-8、UTF-16 或舊式的 Big5／GBK。 */
export function decodeText(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  for (const encoding of ['utf-8', 'big5', 'gb18030']) {
    try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); } catch { /* 試下一種 */ }
  }
  return new TextDecoder().decode(bytes);
}

// 沒有加 # 的檔案，也把「第二幕 搜證」「序章」這種獨立短行當成標題
const PLAIN_HEADING = /^(第\s*[0-9０-９一二三四五六七八九十百]+\s*[幕章回輪轮節节]|序幕|序章|尾聲|尾声|終章|终章)([\s：:、—-].{0,24})?$/;

// 行首的【標籤】。畫面顯示作者寫的名稱，樣式依種類決定；不在表上的【】照一般文字顯示。
const MODULES = {
  say: '台詞 台词 念稿 旁白', do: '流程 步驟 步骤 操作', ask: '提問 提问 引導 引导', warn: '提醒 注意',
  secret: '保密 機密 机密', answer: '答案 解答 真相', give: '發放 发放 線索 线索 道具', time: '時間 时间',
  bgm: 'BGM 音樂 音乐', sfx: '音效 SFX', image: '圖 图 圖片 图片',
};
export const isStop = (text) => /^(停|停止|stop)$/i.test(text);
export const MODULE_NAMES = Object.values(MODULES).flatMap((names) => names.split(' '));
const MODULE_KIND = new Map(Object.entries(MODULES).flatMap(([kind, names]) => names.split(' ').map((name) => [name.toLowerCase(), kind])));
const MODULE = /^\s*(?:【\s*([^】：:]+?)\s*(?:[：:]\s*([^】]*?)\s*)?】|\[\s*([^\]：:]+?)\s*\])\s*[：:]?\s*(.*)$/;
const SINGLE_LINE = ['bgm', 'sfx', 'time'];

function parseModule(line) {
  const match = MODULE.exec(line);
  const label = match?.[1] ?? match?.[3];
  const kind = MODULE_KIND.get(label?.toLowerCase());
  if (!kind) return null;
  const text = [match[2], match[4]].filter(Boolean).join(' ');
  if (kind === 'image') return { type: 'image', text: imageName(text) };
  if (kind !== 'bgm' && kind !== 'sfx') return { type: 'module', kind, label, text };
  const [name, ...note] = text.split(/\s*[｜|]\s*/);
  return { type: 'module', kind, label, text: name, note: note.join(' ') };
}

const simplify = (name) => name.normalize('NFKC').toLowerCase().replace(/\.(mp3|m4a|aac|wav|ogg|flac)$/, '').replace(/[\s_-]+/g, '');
const unnumbered = (name) => name.replace(/^\d+[.、]?/, '');

/** 用手冊寫的曲名找檔案：可省略副檔名和開頭編號；只有部分相符時，必須只有一個符合。 */
export function findTrack(name, files) {
  const wanted = simplify(name);
  if (!wanted) return undefined;
  const only = (test) => { const found = files.filter((f) => test(simplify(f))); return found.length === 1 ? found[0] : undefined; };
  return only((f) => f === wanted) ?? only((f) => unnumbered(f) === wanted || unnumbered(f) === unnumbered(wanted) && !/^\d/.test(f))
    ?? (wanted.length > 1 ? only((f) => f.includes(wanted)) : undefined);
}

// 圖片一律放在 images 資料夾，寫成 images/平面圖.jpg 也可以
function imageName(value) {
  const name = value.split(/[/\\]/).pop();
  try { return decodeURIComponent(name); } catch { return name; }
}

/** 模組的內容一直延續到空行，或下一個標籤、標題、附圖、分隔線為止。 */
export function parseText(text) {
  const blocks = [];
  let open = null;
  for (const [line, raw] of text.replace(/\r\n?/g, '\n').split('\n').entries()) {
    const module = parseModule(raw);
    const block = module ?? parseLine(raw);
    if (!module && open && ['line', 'item', 'quote'].includes(block.type)) {
      open.lines.push(block);
      continue;
    }
    open = null;
    if (module?.type === 'module') {
      module.lines = [];
      if (!SINGLE_LINE.includes(module.kind)) {
        if (module.text) module.lines.push({ type: 'line', text: module.text });
        delete module.text;
        open = module;
      }
    }
    blocks.push({ ...block, line }); // 原文的行號，編輯器用來對照
  }
  return blocks;
}

function parseLine(raw) {
  const line = raw.trimEnd();
  let match;
  if (!line.trim()) return { type: 'blank', text: '' };
  if ((match = /^\s*(?:\[[圖图][：:]\s*(.+?)\s*\]|!\[[^\]]*\]\(<?(.+?)>?\))\s*$/.exec(line))) return { type: 'image', text: imageName(match[1] ?? match[2]) };
  if ((match = /^(#{1,6})\s*([^#\s].*)$/.exec(line))) return { type: 'heading', level: Math.min(3, match[1].length), text: match[2].replace(/\s+#+$/, '') };
  if (PLAIN_HEADING.test(line.trim())) return { type: 'heading', level: 1, text: line.trim() };
  if (/^\s*([-*_=])\1{2,}$/.test(line)) return { type: 'rule', text: '' };
  if ((match = /^\s*[-*•]\s+(.+)$/.exec(line))) return { type: 'item', text: match[1] };
  if ((match = /^\s*>\s?(.*)$/.exec(line))) return { type: 'quote', text: match[1] };
  return { type: 'line', text: line };
}

/** 行內標記：**粗體**、==重點== */
export function parseInline(text) {
  return text.split(/(\*\*[^*]+\*\*|==[^=]+==)/).filter(Boolean).map((part) => {
    if (/^\*\*[^*]+\*\*$/.test(part)) return { tag: 'strong', text: part.slice(2, -2) };
    if (/^==[^=]+==$/.test(part)) return { tag: 'mark', text: part.slice(2, -2) };
    return { text: part };
  });
}

export const plain = (text) => parseInline(text).map((p) => p.text).join('');

function appendInline(node, text) {
  for (const part of parseInline(text)) {
    if (!part.tag) node.append(part.text);
    else node.append(Object.assign(document.createElement(part.tag), { textContent: part.text }));
  }
}

const make = (tag, className, textContent = '') => Object.assign(document.createElement(tag), { className, textContent });

function renderModule({ kind, label, text, note, lines }, tracks, run) {
  const node = make('section', `module ${kind}`);
  node.append(make('b', 'label', label));
  const body = make('div', 'body');
  node.append(body);
  if (kind === 'bgm' || kind === 'sfx') {
    const stop = isStop(text);
    const file = stop ? null : findTrack(text, tracks[kind]);
    if (stop || file) {
      const button = make('button', '', stop ? `■ 停止${kind === 'bgm' ? ' BGM' : '音效'}` : `▶ ${text}`);
      if (stop) button.onclick = () => run?.(kind === 'bgm' ? 'stop' : 'stopSfx');
      else { button.title = file; button.onclick = () => run?.(kind === 'bgm' ? 'play' : 'sfx', { file }); }
      body.append(button);
    } else body.append(make('span', 'missing', text ? `${text}（找不到音檔，或有多個相似檔名）` : '（沒有填寫曲名）'));
    if (note) body.append(make('small', '', note));
  } else if (kind === 'time') appendInline(body, text);
  for (const line of lines) {
    const row = make('div', line.type);
    appendInline(row, line.text);
    body.append(row);
  }
  return node;
}

/** 一律以 textContent 建立內容，手冊裡的 HTML 只會當成文字顯示。 */
export function renderBlock(block, { imageUrl = () => null, tracks = { bgm: [], sfx: [] }, run } = {}) {
  if (block.type === 'module') return renderModule(block, tracks, run);
  const node = document.createElement(block.type === 'heading' ? `h${block.level + 1}` : block.type === 'rule' ? 'hr' : 'div');
  if (!['heading', 'rule'].includes(block.type)) node.className = block.type;
  if (block.type === 'image') {
    const url = imageUrl(block.text);
    if (url) node.append(Object.assign(document.createElement('img'), { decoding: 'async', alt: block.text, src: url }));
    else node.textContent = `（找不到附圖：${block.text}）`;
  } else appendInline(node, block.text);
  return node;
}

export function renderText(text, options) {
  const root = document.createElement('article');
  root.className = 'text';
  const blocks = parseText(text);
  root.append(...blocks.map((block) => renderBlock(block, options)));
  const headings = blocks.flatMap((b, index) => (b.type === 'heading' ? [{ level: b.level, title: plain(b.text), index }] : []));
  return { root, headings };
}

/** 附圖檔名比對，不分大小寫。 */
export const findImage = (name, images) => images.find((i) => i.normalize().toLowerCase() === name.normalize().toLowerCase());
