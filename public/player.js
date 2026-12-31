import { connect } from './connection.js';

const $ = (id) => document.getElementById(id);
const HINT = '曾經加入過，請輸入和之前相同的名字';
const RETRY_MS = 2000;
const RETRY_LIMIT = 8; // 舊視窗剛關閉時，伺服器最多約 10 秒後才會發現

// 有些 App 的內建瀏覽器不允許儲存資料，此時仍要能加入
const storage = {
  get(name) { try { return localStorage.getItem(name); } catch { return null; } },
  set(name, value) { try { localStorage.setItem(name, value); } catch { /* 只保留在網址 */ } },
  remove(name) { try { localStorage.removeItem(name); } catch { /* 沒有存過 */ } },
};
// 區網為 HTTP，不能用 crypto.randomUUID，改用 getRandomValues
const newKey = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
// 識別碼也放在網址，從 QR Code 掃描器改用 Safari 開啟時才認得是同一人
const fromUrl = /^#([0-9a-f]{32})$/.exec(location.hash)?.[1];
const key = fromUrl ?? storage.get('key') ?? newKey();
storage.set('key', key);
history.replaceState(null, '', `#${key}`);

let name = storage.get('name') ?? '';
$('name').value = name;
$('join-hint').textContent = HINT;
let joining = false;
let retries = 0;
let timer;

function join() {
  clearTimeout(timer);
  joining = true;
  connection.send({ t: 'join', key, name });
}
function showForm(message, resume) {
  $('resume').hidden = !resume;
  if (resume) {
    $('resume').textContent = `我是「${resume}」，繼續`;
    $('resume').onclick = () => submit(resume);
  }
  joining = false;
  $('join').hidden = false;
  $('game').hidden = true;
  $('join-hint').textContent = message;
}

const connection = connect('player', {
  onStatus({ online }) {
    $('offline').hidden = online;
    $('done').disabled = !online || $('done').classList.contains('active');
    $('undo').disabled = !online;
  },
  onMessage(m) {
    if (m.t === 'hello') return join();
    if (m.t === 'refused') {
      if (m.reason === 'used' && retries < RETRY_LIMIT) {
        retries += 1;
        showForm('這個名字正在使用中，正在嘗試接續…');
        timer = setTimeout(join, RETRY_MS);
        return;
      }
      if (m.resume) return showForm('不是你嗎？請在上方輸入自己的名字', m.resume);
      return showForm({ used: '這個名字已經有人使用，請換一個名字', full: '人數已滿，請告訴主持人' }[m.reason] ?? HINT);
    }
    if (m.t !== 'player') return;
    if (m.joined) {
      joining = false;
      retries = 0;
      name = m.name;
      storage.set('name', name);
    } else if (joining || !$('join').hidden) return; // 等待加入結果，或正在輸入名字
    else { // 被主持人移除
      name = '';
      storage.remove('name');
      return showForm(HINT);
    }
    $('join').hidden = true;
    $('game').hidden = false;
    $('me').textContent = m.name;
    $('round').textContent = m.round;
    $('done').textContent = m.done ? '✓ 已回報' : '我讀完了';
    $('done').classList.toggle('active', m.done);
    $('done').disabled = m.done;
    $('undo').style.visibility = m.done ? 'visible' : 'hidden';
    $('count').textContent = `${m.count}/${m.total} 已讀完`;
  },
});

$('reload').onclick = () => location.reload();
$('name').oninput = () => clearTimeout(timer);
function submit(value) {
  name = value.trim();
  if (!name) return;
  $('name').value = name;
  retries = 0;
  $('join-hint').textContent = '加入中…';
  join();
}
$('join').onsubmit = (event) => { event.preventDefault(); submit($('name').value); };
$('done').onclick = () => connection.send({ t: 'done', value: true });
$('undo').onclick = () => connection.send({ t: 'done', value: false });
