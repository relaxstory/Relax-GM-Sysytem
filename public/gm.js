import { connect, el, stem } from './connection.js';
import { createControls, createRoster } from './controls.js';
import { Viewer } from './viewer.js';

const $ = (id) => document.getElementById(id);
let chapters = null;
function showChapters(headings, active) {
  if (headings !== chapters) { // 捲動時只更新目前章節，不重建選單
    chapters = headings;
    $('chapter').hidden = !headings.length;
    $('chapter').replaceChildren(el('option', { value: -1, textContent: '章節', disabled: true }),
      ...headings.map((h, i) => el('option', { value: i, textContent: `${'　'.repeat(h.level - 1)}${h.title}` })));
  }
  $('chapter').value = active;
}
const viewer = new Viewer($('viewer'), (text) => { $('page').textContent = text; }, showChapters);
$('chapter').onchange = () => viewer.goToChapter(chapters[$('chapter').value]);
let listed = '';
let state = {};

const connection = connect('gm', {
  onStatus({ online, latency }) {
    $('status').textContent = online ? `已連線${latency == null ? '' : `　${latency} ms`}` : '連線中斷，請到筆電操作';
    $('status').classList.toggle('warn', !online);
    document.querySelector('aside').classList.toggle('offline', !online);
  },
  onMessage(m) {
    if (m.t !== 'state') return;
    renderControls(m);
    renderRoster(m);
    const key = JSON.stringify([m.script, m.revision, m.library.manual, m.library.images]);
    if (key === listed) return;
    const reload = m.script !== state.script || m.revision !== state.revision;
    listed = key;
    state = m;
    $('script').textContent = m.script;
    const wanted = localStorage.getItem(`manual:${m.script}`);
    $('manual').replaceChildren(...m.library.manual.map((f) => el('option', { value: f, textContent: stem(f) })));
    if (m.library.manual.includes(wanted)) $('manual').value = wanted;
    openManual(reload);
  },
});

function report(result, success) {
  $('notice').textContent = result.ok ? success : `失敗：${result.error}`;
  $('notice').classList.toggle('warn', !result.ok);
}
async function run(action, extra) {
  const result = await connection.request('cmd', { action, ...extra });
  report(result, `筆電已執行，來回 ${result.ms} ms`);
}
const saveNote = async (file, text) => report(await connection.request('note', { file, text }), '註記已儲存');
const renderControls = createControls($('controls'), run, saveNote);
const renderRoster = createRoster($('roster'), (m) => connection.send(m));

function openManual(force) {
  const file = $('manual').value;
  if (file) localStorage.setItem(`manual:${state.script}`, file);
  viewer.open(file, { key: `${state.script}/${file}`, revision: state.revision, force, images: state.library.images });
}
$('manual').onchange = () => openManual(false);
$('zoom-in').onclick = () => viewer.zoomBy(1.2);
$('zoom-out').onclick = () => viewer.zoomBy(1 / 1.2);
const setDark = (on) => {
  document.body.classList.toggle('dark-page', on);
  localStorage.setItem('dark', on ? '1' : '');
};
$('dark').onclick = () => setDark(!document.body.classList.contains('dark-page'));
setDark(!!localStorage.getItem('dark'));
