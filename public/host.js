import { connect, el } from './connection.js';
import { createControls, createRoster } from './controls.js';
import { Player } from './audio.js';
import { createLibrary } from './scripts.js';

const $ = (id) => document.getElementById(id);
const player = new Player(() => {
  $('opening').hidden = player.state.started;
  connection?.send({ t: 'playback', state: player.state });
});
let connection = null;
const library = createLibrary($, (m) => connection.send(m));
let info = { addresses: [] };
let showGmQr = true;
let gmCount = 0;
let noticeTimer;

function notify(text, sticky = false) {
  clearTimeout(noticeTimer);
  $('notice').textContent = text;
  $('notice').hidden = false;
  if (!sticky) noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 4000);
}

// 筆電自己的操作直接播放，不經過網路
const run = (action, extra) => player.run({ action, ...extra }).catch((e) => notify(e.message));
const saveNote = async (file, text) => {
  const result = await connection.request('note', { file, text });
  if (!result.ok) notify(result.error);
};
const renderControls = createControls($('controls'), run, saveNote);
const renderRoster = createRoster($('roster'), (m) => connection.send(m));

connection = connect('host', {
  onStatus: ({ online }) => {
    $('status').textContent = online ? '' : '伺服器離線，請確認黑色視窗仍在執行';
  },
  async onMessage(m) {
    if (m.t === 'hello') connection.send({ t: 'playback', state: player.state });
    else if (m.t === 'state') {
      player.setScript(m);
      library.setState(m);
      renderControls(m);
      renderRoster(m);
      $('devices').textContent = `已連線：GM 裝置 ${m.devices.gm}，玩家 ${m.devices.player}`;
      if (m.devices.gm > gmCount) showGmQr = false; // 有 GM 裝置配對後自動隱藏，避免玩家掃到
      gmCount = m.devices.gm;
      renderQr();
    } else if (m.t === 'cloud') {
      library.setCloud(m);
    } else if (m.t === 'cmd') {
      try {
        await player.run(m);
        connection.send({ t: 'ack', id: m.id, ok: true });
      } catch (error) {
        connection.send({ t: 'ack', id: m.id, ok: false, error: error.message });
      }
    } else if (m.t === 'replaced') {
      if (player.ctx) { player.stopAll(); setTimeout(() => player.ctx.suspend(), 200); }
      notify('主機畫面已在另一個分頁開啟，這個分頁已停用。重新整理可切換回來。', true);
      document.querySelector('main').inert = true;
    }
  },
});

function renderQr() {
  const selected = info.addresses.find((a) => a.address === $('address').value);
  $('toggle-gm').textContent = showGmQr ? '隱藏' : '顯示';
  const gm = showGmQr ? selected?.gmQr ?? '' : '';
  if ($('gm-qr').dataset.svg !== gm) { $('gm-qr').dataset.svg = gm; $('gm-qr').innerHTML = gm; }
  const qr = selected?.playerQr ?? '';
  if ($('player-qr').dataset.svg !== qr) { $('player-qr').dataset.svg = qr; $('player-qr').innerHTML = qr; }
  $('player-url').textContent = selected?.playerUrl ?? '找不到區網，請先連上 Wi-Fi';
}

async function refresh() {
  try {
    const next = await (await fetch('/api/host-info')).json();
    if (JSON.stringify(next) !== JSON.stringify(info)) {
      info = next;
      const chosen = $('address').value;
      $('address').replaceChildren(...info.addresses.map((a) => el('option', { value: a.address, textContent: `${a.address}（${a.name}）` })));
      if (info.addresses.some((a) => a.address === chosen)) $('address').value = chosen;
      $('version').textContent = info.version ?? '尚未記錄，執行一次 update.bat 後會顯示';
      renderQr();
    }
  } catch { /* 伺服器離線時由連線狀態提示 */ }
}

$('start').onclick = () => player.start();
$('address').onchange = renderQr;
$('toggle-gm').onclick = () => { showGmQr = !showGmQr; renderQr(); };
refresh();
setInterval(refresh, 5000);
