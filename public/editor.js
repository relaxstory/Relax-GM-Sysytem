import { ask, el, stem } from './connection.js';
import { findIssues, insertBlock } from './editing.js';
import { findImage, parseText, renderBlock } from './text.js';

const $ = (id) => document.getElementById(id);
const area = $('text');
const EMPTY = { bgm: [], sfx: [], images: [], manual: [] };
let sources = [];
let current = null; // { source, script, file, version, saved }；file 為 null 表示沒有開啟手冊
let library = EMPTY;

async function call(action, data = {}) {
  let response;
  try {
    response = await fetch(`/api/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  } catch { throw new Error('編輯器已關閉，請重新執行 editor.bat。未儲存的內容會保留在這個瀏覽器'); }
  const result = await response.json().catch(() => ({ error: '編輯器發生錯誤' }));
  if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status });
  return result;
}

function status(text, warn = false) {
  $('status').textContent = text;
  $('status').classList.toggle('warn', warn);
}
/** 按鈕的錯誤一律顯示在狀態列。 */
const guard = (action) => async (...args) => {
  try { await action(...args); } catch (error) { console.error(error); status(error.message, true); }
};

// ---------- 草稿：還沒儲存就關閉或當機時，下次可以接著編輯 ----------
const draftKey = () => `draft:${current.source}/${current.script}/${current.file}`;
const dirty = () => !!current?.file && area.value !== current.saved;
let draftTimer;
function keepDraft() {
  clearTimeout(draftTimer);
  if (!current?.file) return;
  try {
    if (dirty()) localStorage.setItem(draftKey(), JSON.stringify({ text: area.value, version: current.version }));
    else localStorage.removeItem(draftKey());
  } catch { status('內容太長，無法自動保留草稿，請記得儲存', true); }
}
addEventListener('beforeunload', (event) => { keepDraft(); if (dirty()) event.preventDefault(); });

// ---------- 預覽 ----------
let shown = []; // [{ key, node, line }]
let player = null;
const mediaUrl = (kind, name) => `/media/${[current.source, current.script, kind, name].map(encodeURIComponent).join('/')}`;
const options = () => ({
  tracks: library,
  imageUrl: (name) => { const found = findImage(name, library.images); return found && mediaUrl('images', found); },
  run(action, { file } = {}) { // 只在這台電腦試聽
    player?.pause();
    player = null;
    if (!file) return;
    player = new Audio(mediaUrl(action === 'play' ? 'bgm' : 'sfx', file));
    player.play().catch(() => status(`無法播放「${file}」`, true));
  },
});

const article = el('article', { className: 'text' });
$('viewer').append(article);

/** 只替換有變動的段落，長手冊打字才不會卡，圖片也不會閃爍。 */
function preview() {
  const blocks = current?.file ? parseText(area.value) : [];
  const next = blocks.map(({ line, ...block }) => ({ key: JSON.stringify(block), block, line }));
  let head = 0;
  while (head < shown.length && head < next.length && shown[head].key === next[head].key) head += 1;
  let tail = 0;
  while (tail < Math.min(shown.length, next.length) - head && shown.at(-1 - tail).key === next.at(-1 - tail).key) tail += 1;
  const settings = options();
  const added = next.slice(head, next.length - tail).map((item) => ({ ...item, node: renderBlock(item.block, settings) }));
  const anchor = tail ? shown[shown.length - tail].node : null;
  for (const item of shown.slice(head, shown.length - tail)) item.node.remove();
  const fragment = document.createDocumentFragment();
  fragment.append(...added.map((item) => item.node));
  article.insertBefore(fragment, anchor);
  shown = [...shown.slice(0, head), ...added, ...shown.slice(shown.length - tail)];
  next.forEach((item, i) => { shown[i].line = item.line; });
  article.hidden = !current?.file;

  const issues = current?.file ? findIssues(area.value, library, blocks) : [];
  $('issues').replaceChildren(
    el('strong', { textContent: !current?.file ? '選擇或新增一份手冊開始編輯' : issues.length ? `${issues.length} 處需要檢查` : '✓ 沒有發現問題' }),
    ...issues.slice(0, 100).map(({ line, message }) => el('button', { textContent: `第 ${line + 1} 行：${message}`, onclick: () => goToLine(line) })));
}
function redraw() {
  shown = [];
  article.replaceChildren();
  preview();
}

const lineAt = (position) => area.value.slice(0, position).split('\n').length - 1;
function goToLine(line) {
  const lines = area.value.split('\n');
  const start = lines.slice(0, line).reduce((sum, l) => sum + l.length + 1, 0);
  area.focus();
  area.setSelectionRange(start, start);
  // 瀏覽器不會自動捲到游標：以相同樣式的隱藏元素量出位置
  const mirror = el('div', { textContent: area.value.slice(0, start) || ' ' });
  const style = getComputedStyle(area);
  Object.assign(mirror.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', boxSizing: 'border-box', width: `${area.clientWidth}px`, font: style.font, lineHeight: style.lineHeight, padding: style.padding });
  document.body.append(mirror);
  area.scrollTop = Math.max(0, mirror.offsetHeight - area.clientHeight / 3);
  mirror.remove();
  area.setSelectionRange(start, start + lines[line].length);
  follow();
}
function follow() {
  if (!shown.length) return;
  const line = lineAt(area.selectionStart);
  const item = shown.findLast((s) => s.line <= line) ?? shown[0];
  const root = $('viewer');
  article.querySelector('.current')?.classList.remove('current');
  item.node.classList.add('current');
  const top = item.node.offsetTop - root.offsetTop;
  if (top < root.scrollTop + 40 || top + Math.min(item.node.offsetHeight, 200) > root.scrollTop + root.clientHeight) root.scrollTop = top - root.clientHeight / 3;
}
article.onclick = (event) => {
  if (event.target.closest('button')) return;
  const item = shown.find((s) => s.node.contains(event.target));
  if (item) goToLine(item.line);
};

let timer;
function changed() {
  showDirty();
  clearTimeout(timer);
  timer = setTimeout(() => { preview(); follow(); }, 150);
  clearTimeout(draftTimer);
  draftTimer = setTimeout(keepDraft, 1000);
}
function showDirty() {
  const unsaved = dirty();
  $('save').disabled = !current?.file || !unsaved;
  document.title = `${unsaved ? '● ' : ''}${current?.file ? `${stem(current.file)}－` : ''}手冊編輯器`;
  if (unsaved) status('尚未儲存');
}
area.addEventListener('input', changed);
area.addEventListener('click', follow);
area.addEventListener('keyup', (event) => { if (/^(Arrow|Page|Home|End)/.test(event.key)) follow(); });

// ---------- 插入 ----------
function replace(start, end, value, from, to = from) {
  area.focus();
  area.setSelectionRange(start, end);
  // execCommand 會保留 Ctrl+Z；不支援時直接改內容
  if (!document.execCommand('insertText', false, value)) {
    area.setRangeText(value, start, end);
    changed();
  }
  area.setSelectionRange(from, to);
}
function insert(prefix, content) {
  if (!current?.file) return status('請先選擇或新增一份手冊', true);
  const { start, end, value, caret } = insertBlock(area.value, area.selectionStart, area.selectionEnd, prefix, content);
  replace(start, end, value, caret);
}
function wrap(mark) {
  if (!current?.file) return;
  const { selectionStart: start, selectionEnd: end } = area;
  const text = area.value.slice(start, end);
  if (text.includes('\n')) return status('粗體和重點一次只能選同一行的文字', true);
  replace(start, end, mark + text + mark, start + mark.length, start + mark.length + text.length);
}
const TOOLS = [
  ['章節', '# '], ['小節', '## '],
  ...['台詞', '流程', '提問', '提醒', '保密', '答案', '發放', '線索', '時間'].map((name) => [name, `【${name}】`]),
];
const pickers = {};
function picker(kind, label, prefix, stop) {
  const select = pickers[kind] = el('select', { ariaLabel: `插入${label}` });
  select.fill = () => select.replaceChildren(
    el('option', { value: '', textContent: `＋${label}…` }),
    ...(stop ? [el('option', { value: '停止', textContent: `■ 停止${label}` })] : []),
    ...library[kind].map((file) => el('option', { value: kind === 'images' ? file : stem(file), textContent: kind === 'images' ? file : stem(file) })),
    ...(library[kind].length ? [] : [el('option', { disabled: true, textContent: `資料夾 ${kind} 裡沒有檔案` })]));
  select.onchange = () => { const { value } = select; select.value = ''; if (value) insert(prefix, value); };
  return select;
}
$('tools').append(
  ...TOOLS.map(([name, prefix]) => el('button', { textContent: `＋${name}`, onclick: () => insert(prefix) })),
  picker('bgm', 'BGM', '【BGM】', true), picker('sfx', '音效', '【音效】', true), picker('images', '圖片', '【圖】'),
  el('button', { textContent: '粗體', onclick: () => wrap('**') }), el('button', { textContent: '重點', onclick: () => wrap('==') }),
  el('span', { className: 'hint', textContent: '先選取文字再按，可把那幾段改成該模組' }),
);

// ---------- 劇本與檔案 ----------
const scriptOf = (source, name) => sources.find((s) => s.id === source)?.scripts.find((s) => s.name === name);
const editable = (file) => /\.(txt|md)$/i.test(file);

function fillLists() {
  library = (current && scriptOf(current.source, current.script)) || EMPTY;
  $('script').replaceChildren(el('option', { value: '', textContent: '選擇劇本', disabled: true }), ...sources.map((s) => el('optgroup', { label: s.error ? `${s.label}（${s.error}）` : s.label },
    ...s.scripts.map((script) => el('option', { value: JSON.stringify([s.id, script.name]), textContent: script.name })))));
  $('script').value = current ? JSON.stringify([current.source, current.script]) : '';
  const files = library.manual.filter(editable);
  if (current?.file && !files.includes(current.file)) files.push(current.file);
  $('manual').replaceChildren(el('option', { value: '', textContent: files.length ? '選擇手冊' : '還沒有文字手冊', disabled: true }),
    ...files.map((f) => el('option', { value: f, textContent: f })));
  $('manual').value = current?.file ?? '';
  for (const select of Object.values(pickers)) select.fill();
  for (const id of ['new-manual', 'folder']) $(id).disabled = !current;
  $('save-as').disabled = !current?.file;
  area.disabled = !current?.file;
}

function fillBackups(names = []) {
  $('backups').hidden = !names.length;
  $('backups').replaceChildren(el('option', { value: '', textContent: '舊版本…' }), ...names.map((n) => el('option', { value: n, textContent: n.replace(/(\d+)-(\d+)-(\d+)-\d+\.txt$/, '$1:$2:$3') })));
}

async function refresh() {
  const result = await call('state');
  sources = result.sources;
  fillLists();
  redraw();
  const cloud = sources.find((s) => s.id === 'cloud');
  $('library').title = cloud.path ?? '尚未設定';
  if (!cloud.path && result.suggestions.length === 1) {
    await call('setLibrary', { path: result.suggestions[0] });
    return refresh();
  }
  if (cloud.error) status(`劇本庫：${cloud.error}`, true);
  else if (!cloud.path) status('尚未設定劇本庫，請按「劇本庫位置」', true);
}

/** 離開目前的手冊前確認；取消時回傳 false。 */
async function leave() {
  if (!dirty()) return true;
  keepDraft();
  return await ask(`「${current.file}」還沒儲存。要離開嗎？內容會保留成草稿，下次開啟時可以接著編輯。`, { ok: '離開' }) !== null;
}

function show(text, saved) {
  current.saved = saved;
  area.value = text;
  area.setSelectionRange(0, 0);
  area.scrollTop = $('viewer').scrollTop = 0;
  fillLists();
  redraw();
  showDirty();
}

async function openManual(source, script, file) {
  const target = { source, script, file, version: null, saved: '' };
  const result = file ? await call('open', target) : { text: '', version: null };
  current = { ...target, version: result.version };
  localStorage.setItem('last', JSON.stringify([source, script, file]));
  status('');
  fillBackups(result.backups);
  show(result.text, result.text);
  if (!file) return;
  let draft = null;
  try { draft = JSON.parse(localStorage.getItem(draftKey())); } catch { /* 沒有草稿 */ }
  if (typeof draft?.text !== 'string' || draft.text === result.text) return;
  const key = draftKey();
  const note = draft.version === result.version ? '' : '注意：檔案在那之後被改過，儲存前會再提醒你。';
  const opened = current;
  if (await ask(`這份手冊有上次沒儲存的草稿，要接著編輯嗎？${note}`, { ok: '使用草稿' }) === null) {
    if (await ask('要刪除這份草稿嗎？', { ok: '刪除草稿' }) !== null) localStorage.removeItem(key);
    return;
  }
  if (current !== opened) return;
  current.version = draft.version;
  show(draft.text, result.text);
}

let saving = false;
async function save() {
  if (saving || !current?.file || !dirty()) return;
  saving = true;
  const target = current;
  const text = area.value;
  const data = { source: target.source, script: target.script, file: target.file, text, version: target.version };
  try {
    status('儲存中…');
    let result;
    try { result = await call('save', data); } catch (error) {
      if (error.status !== 409) throw error;
      status(error.message, true);
      const answer = await ask(`${error.message}，可能是其他人或其他視窗改的。要用你的內容覆蓋嗎？對方的版本會留在「舊版本」。想兩份都留，請取消後按「另存新檔」。`, { ok: '覆蓋' });
      if (answer === null) return;
      result = await call('save', { ...data, force: true });
    }
    target.version = result.version;
    target.saved = text;
    if (current !== target) return;
    fillBackups(result.backups);
    keepDraft();
    status(`已儲存 ${new Date().toLocaleTimeString('zh-TW', { hour12: false })}`);
    showDirty();
  } finally { saving = false; }
}

async function createManual(text) {
  const answer = await ask('手冊名稱', { value: text === undefined ? '手冊' : `${stem(current.file)} 2`, maxLength: 60, ok: '建立' });
  if (answer === null) return;
  const name = answer.trim();
  const file = editable(name) ? name : `${name}.txt`;
  const { source, script } = current;
  if (text === undefined) text = '# 第一幕\n\n';
  await call('save', { source, script, file, text, version: null });
  await refresh();
  await openManual(source, script, file);
  area.focus();
  area.setSelectionRange(area.value.length, area.value.length);
}

const firstManual = (source, name) => scriptOf(source, name)?.manual.find(editable) ?? null;
$('script').onchange = guard(async () => {
  const [source, script] = JSON.parse($('script').value);
  if (await leave()) await openManual(source, script, firstManual(source, script));
  else fillLists();
});
$('manual').onchange = guard(async () => {
  const file = $('manual').value;
  if (await leave()) await openManual(current.source, current.script, file); else fillLists();
});
$('save').onclick = guard(save);
$('new-manual').onclick = guard(async () => { if (await leave()) await createManual(); });
$('save-as').onclick = guard(async () => {
  const original = draftKey();
  const text = area.value;
  await createManual(text);
  if (current.file && draftKey() !== original) localStorage.removeItem(original);
});
$('backups').onchange = guard(async () => {
  const name = $('backups').value;
  $('backups').value = '';
  if (!name) return;
  const { source, script, file } = current;
  const { text } = await call('backup', { source, script, file, name });
  if (await ask('要把內容換成這個舊版本嗎？按「儲存」後才會寫入檔案，也可以按 Ctrl+Z 復原。', { ok: '換成舊版本' }) === null) return;
  replace(0, area.value.length, text, 0);
});
$('new-script').onclick = guard(async () => {
  const source = sources.find((s) => s.id === 'cloud')?.path ? 'cloud' : 'local';
  const name = await ask(`新劇本的名稱（建立在${source === 'cloud' ? '劇本庫' : '這台電腦'}）`, { value: '', maxLength: 60, ok: '建立' });
  if (name === null || !await leave()) return;
  const created = await call('createScript', { source, name });
  await refresh();
  await openManual(source, created.name, null);
  await createManual();
});
$('folder').onclick = guard(() => call('openFolder', current));
$('refresh').onclick = guard(async () => { await refresh(); if (!$('status').classList.contains('warn')) status(dirty() ? '清單已更新，手冊尚未儲存' : '清單已更新'); });
$('library').onclick = guard(async () => {
  const value = await ask('劇本庫的完整路徑，例如 G:\\我的雲端硬碟\\劇本庫', { value: sources.find((s) => s.id === 'cloud')?.path ?? '', ok: '使用' });
  if (value === null || !await leave()) return;
  await call('setLibrary', { path: value });
  current = null;
  area.value = '';
  fillBackups();
  status('');
  await refresh();
});
addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return;
  event.preventDefault();
  if (!document.querySelector('dialog[open]')) $('save').onclick();
});

guard(async () => {
  fillBackups();
  await refresh();
  let last = null;
  try { last = JSON.parse(localStorage.getItem('last')); } catch { /* 第一次使用 */ }
  if (last && scriptOf(last[0], last[1])) await openManual(last[0], last[1], scriptOf(last[0], last[1]).manual.includes(last[2]) ? last[2] : firstManual(last[0], last[1]));
  showDirty();
})();
