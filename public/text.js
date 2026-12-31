// 文字手冊：解析簡單的標記（標題、粗體、重點、清單、引言、分隔線），其餘照原樣逐行顯示。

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

// 圖片一律放在 images 資料夾，寫成 images/平面圖.jpg 也可以
function imageName(value) {
  const name = value.split(/[/\\]/).pop();
  try { return decodeURIComponent(name); } catch { return name; }
}

export function parseText(text) {
  return text.replace(/\r\n?/g, '\n').split('\n').map((raw) => {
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
  });
}

/** 行內標記：**粗體**、==重點== */
export function parseInline(text) {
  return text.split(/(\*\*[^*]+\*\*|==[^=]+==)/).filter(Boolean).map((part) => {
    if (/^\*\*[^*]+\*\*$/.test(part)) return { tag: 'strong', text: part.slice(2, -2) };
    if (/^==[^=]+==$/.test(part)) return { tag: 'mark', text: part.slice(2, -2) };
    return { text: part };
  });
}

const plain = (text) => parseInline(text).map((p) => p.text).join('');

/** 一律以 textContent 建立內容，手冊裡的 HTML 只會當成文字顯示。 */
export function renderText(text, imageUrl = () => null) {
  const root = document.createElement('article');
  root.className = 'text';
  const headings = [];
  for (const block of parseText(text)) {
    const node = document.createElement(block.type === 'heading' ? `h${block.level + 1}` : block.type === 'rule' ? 'hr' : 'div');
    if (!['heading', 'rule'].includes(block.type)) node.className = block.type;
    if (block.type === 'image') {
      const url = imageUrl(block.text);
      if (url) node.append(Object.assign(document.createElement('img'), { decoding: 'async', alt: block.text, src: url }));
      else node.textContent = `（找不到附圖：${block.text}）`;
      root.append(node);
      continue;
    }
    for (const part of parseInline(block.text)) {
      if (!part.tag) node.append(part.text);
      else node.append(Object.assign(document.createElement(part.tag), { textContent: part.text }));
    }
    if (block.type === 'heading') headings.push({ level: block.level, title: plain(block.text), index: root.children.length });
    root.append(node);
  }
  return { root, headings };
}
