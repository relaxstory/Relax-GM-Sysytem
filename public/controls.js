// 筆電與遙控端共用的播放控制與玩家名單
import { el, stem } from './connection.js';

export function createControls(root, run) {
  const now = el('div', { className: 'now' });
  const toggle = el('button', { onclick: () => run(toggle.dataset.action) });
  const stop = el('button', { textContent: '淡出停止', onclick: () => run('stop') });
  const stopAll = el('button', { textContent: '全部停止', className: 'danger', onclick: () => run('stopAll') });
  const sliders = {};
  const slider = (bus, label) => {
    let timer = null;
    const input = el('input', { type: 'range', min: 0, max: 1, step: 0.01 });
    const push = () => { timer = null; run('volume', { bus, value: Number(input.value) }); };
    input.oninput = () => { input.dataset.busy = '1'; timer ??= setTimeout(push, 80); };
    input.onchange = () => { clearTimeout(timer); push(); setTimeout(() => delete input.dataset.busy, 400); };
    sliders[bus] = input;
    return el('label', { className: 'volume' }, label, input);
  };
  const bgm = el('div', { className: 'tracks' });
  const sfx = el('div', { className: 'pads' });
  root.append(
    el('div', { className: 'transport' }, now, toggle, stop, stopAll),
    el('div', { className: 'volumes' }, slider('bgm', 'BGM'), slider('sfx', '音效')),
    el('h2', { textContent: 'BGM' }), bgm, el('h2', { textContent: '音效' }), sfx,
  );
  let listed = '';

  return function render({ library, playback, hostOnline }) {
    const files = JSON.stringify([library.bgm, library.sfx]);
    if (files !== listed) { // 清單沒變就不重建，避免按到一半按鈕被換掉
      listed = files;
      const fill = (box, kind, action) => box.replaceChildren(...(library[kind].length
        ? library[kind].map((file) => {
          const button = el('button', { textContent: stem(file), title: file, onclick: () => run(action, { file }) });
          button.dataset.file = file;
          return button;
        })
        : [el('p', { className: 'hint', textContent: `請把檔案放進筆電的 media/${kind} 資料夾` })]));
      fill(bgm, 'bgm', 'play');
      fill(sfx, 'sfx', 'sfx');
    }
    for (const b of bgm.querySelectorAll('button')) b.classList.toggle('active', b.dataset.file === playback?.file);
    const paused = !!playback?.paused;
    toggle.dataset.action = paused ? 'resume' : 'pause';
    toggle.textContent = paused ? '▶ 繼續' : '⏸ 暫停';
    toggle.disabled = stop.disabled = !playback?.file;
    now.classList.toggle('warn', !playback?.started);
    now.textContent = !hostOnline ? '筆電播放頁面未開啟'
      : !playback?.started ? '請先在筆電上按「開場」'
        : playback.file ? `${paused ? '已暫停' : '播放中'}：${stem(playback.file)}` : '目前沒有播放 BGM';
    for (const [bus, input] of Object.entries(sliders)) {
      if (!input.dataset.busy && playback) input.value = playback.volume[bus];
    }
  };
}

export function createRoster(root, send) {
  const count = el('strong');
  const list = el('ul', { className: 'roster' });
  root.append(
    el('div', { className: 'row' }, count,
      el('button', { textContent: '下一輪', onclick: () => confirm('進入下一輪，並重置所有人的讀完狀態？') && send({ t: 'nextRound' }) })),
    list,
  );
  let previous = '';
  return function render({ players, round }) {
    const key = JSON.stringify([players, round]);
    if (key === previous) return;
    previous = key;
    const done = players.filter((p) => p.done).length;
    count.textContent = `第 ${round} 輪　${done}/${players.length} 已讀完`;
    root.classList.toggle('all-done', players.length > 0 && done === players.length);
    list.replaceChildren(...players.map((p) => el('li', {},
      el('button', { className: p.done ? 'mark active' : 'mark', textContent: p.done ? '✓ 已讀完' : '未讀完', onclick: () => send({ t: 'toggleDone', player: p.id }) }),
      el('span', { textContent: p.name + (p.online ? '' : '（離線）') }),
      el('button', { className: 'remove', textContent: '移除', onclick: () => confirm(`移除「${p.name}」？`) && send({ t: 'removePlayer', player: p.id }) }),
    )));
    if (!players.length) list.append(el('li', { className: 'hint', textContent: '還沒有玩家加入' }));
  };
}
