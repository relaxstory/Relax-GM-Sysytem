import { connect, el, stem } from './connection.js';
import { createControls, createRoster } from './controls.js';
import { Viewer } from './viewer.js';

const $ = (id) => document.getElementById(id);
const viewer = new Viewer($('viewer'), (text) => { $('page').textContent = text; });
let listed = '';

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
    const key = JSON.stringify(m.library.manual);
    if (key === listed) return;
    listed = key;
    const wanted = $('manual').value || localStorage.getItem('manual');
    $('manual').replaceChildren(...m.library.manual.map((f) => el('option', { value: f, textContent: stem(f) })));
    if (m.library.manual.includes(wanted)) $('manual').value = wanted;
    openManual();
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

function openManual() {
  const file = $('manual').value;
  if (file) localStorage.setItem('manual', file);
  viewer.open(file);
}
$('manual').onchange = openManual;
$('zoom-in').onclick = () => viewer.zoomBy(1.2);
$('zoom-out').onclick = () => viewer.zoomBy(1 / 1.2);
const setDark = (on) => {
  document.body.classList.toggle('dark-page', on);
  localStorage.setItem('dark', on ? '1' : '');
};
$('dark').onclick = () => setDark(!document.body.classList.contains('dark-page'));
setDark(!!localStorage.getItem('dark'));
