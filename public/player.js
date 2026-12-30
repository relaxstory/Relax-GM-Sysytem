import { connect } from './connection.js';

const $ = (id) => document.getElementById(id);
// 區網為 HTTP，不能用 crypto.randomUUID，改用 getRandomValues
const newKey = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
let key = localStorage.getItem('key');
if (!key) localStorage.setItem('key', key = newKey());
$('name').value = localStorage.getItem('name') ?? '';
let joining = false;

const join = () => connection.send({ t: 'join', key, name: $('name').value });

const connection = connect('player', {
  onStatus({ online }) {
    $('offline').hidden = online;
    $('done').disabled = !online || $('done').classList.contains('active');
    $('undo').disabled = !online;
  },
  onMessage(m) {
    if (m.t === 'hello') {
      joining = !!localStorage.getItem('name');
      if (joining) join();
      return;
    }
    if (m.t !== 'player') return;
    if (m.joined) joining = false;
    else if (joining) return; // 正在自動加入，避免畫面閃一下
    else localStorage.removeItem('name');
    $('join').hidden = m.joined;
    $('game').hidden = !m.joined;
    $('me').textContent = m.name ?? '';
    $('round').textContent = m.round;
    $('done').textContent = m.done ? '✓ 已回報' : '我讀完了';
    $('done').classList.toggle('active', m.done);
    $('done').disabled = m.done;
    $('undo').style.visibility = m.done ? 'visible' : 'hidden';
    $('count').textContent = `${m.count}/${m.total} 已讀完`;
  },
});

$('join').onsubmit = (event) => {
  event.preventDefault();
  if (!$('name').value.trim()) return;
  localStorage.setItem('name', $('name').value.trim());
  join();
};
$('done').onclick = () => connection.send({ t: 'done', value: true });
$('undo').onclick = () => connection.send({ t: 'done', value: false });
