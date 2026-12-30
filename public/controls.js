// 筆電與遙控端共用的播放控制與玩家名單
import { ask, el, stem } from './connection.js';

export function createControls(root, run, saveNote) {
  const now = el('div', { className: 'now' });
  const command = (textContent, action, props) => el('button', { textContent, onclick: () => run(action), ...props });
  const prev = command('⏮ 上一首', 'prev');
  const next = command('下一首 ⏭', 'next');
  const toggle = el('button', { onclick: () => run(toggle.dataset.action) });
  const stop = command('停止 BGM', 'stop');
  const stopSfx = command('停止音效', 'stopSfx');
  const stopAll = command('全部停止', 'stopAll', { className: 'danger' });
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
    el('div', { className: 'transport' }, now, prev, toggle, next, stop, stopSfx, stopAll),
    el('div', { className: 'volumes' }, slider('bgm', 'BGM'), slider('sfx', '音效')),
    el('h2', { textContent: 'BGM' }), bgm, el('h2', { textContent: '音效' }), sfx,
  );
  let listed = '';

  return function render({ library, notes, playback, hostOnline }) {
    const files = JSON.stringify([library.bgm, library.sfx, notes]);
    if (files !== listed) { // 清單沒變就不重建，避免按到一半按鈕被換掉
      listed = files;
      const play = (file, action, ...content) => {
        const button = el('button', { title: file, onclick: () => run(action, { file }) }, ...content);
        button.dataset.file = file;
        return button;
      };
      const editNote = async (file) => {
        const text = await ask(`「${stem(file)}」用在哪一幕？（留空可清除）`, { value: notes[file] ?? '', maxLength: 60, ok: '儲存' });
        if (text !== null) saveNote(file, text);
      };
      const fill = (box, kind, items) => box.replaceChildren(...(items.length
        ? items : [el('p', { className: 'hint', textContent: `請把檔案放進筆電的 media/${kind} 資料夾` })]));
      fill(bgm, 'bgm', library.bgm.map((file) => el('div', { className: 'track' },
        play(file, 'play', stem(file), ...(notes[file] ? [el('small', { textContent: notes[file] })] : [])),
        el('button', { className: 'edit', textContent: notes[file] ? '✎' : '＋註記', ariaLabel: `編輯註記：${stem(file)}`, onclick: () => editNote(file) }))));
      fill(sfx, 'sfx', library.sfx.map((file) => play(file, 'sfx', stem(file))));
    }
    for (const b of bgm.querySelectorAll('[data-file]')) b.classList.toggle('active', b.dataset.file === playback?.file);
    for (const b of sfx.querySelectorAll('[data-file]')) b.classList.toggle('active', !!playback?.effects?.includes(b.dataset.file));
    prev.disabled = next.disabled = !library.bgm.length;
    stopSfx.disabled = !playback?.effects?.length;
    const paused = !!playback?.paused;
    toggle.dataset.action = paused ? 'resume' : 'pause';
    toggle.textContent = paused ? '▶ 繼續' : '⏸ 暫停';
    toggle.disabled = stop.disabled = !playback?.file;
    now.classList.toggle('warn', !playback?.started);
    now.textContent = !hostOnline ? '筆電播放頁面未開啟'
      : !playback?.started ? '請先在筆電上按「開場」'
        : playback.file ? `${paused ? '已暫停' : '播放中'}：${stem(playback.file)}${notes[playback.file] ? `（${notes[playback.file]}）` : ''}` : '目前沒有播放 BGM';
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
      el('button', { textContent: '下一輪', onclick: async () => await ask('進入下一輪，並重置所有人的讀完狀態？') !== null && send({ t: 'nextRound' }) })),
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
      el('button', { className: 'remove', textContent: '移除', onclick: async () => await ask(`移除「${p.name}」？`, { ok: '移除' }) !== null && send({ t: 'removePlayer', player: p.id }) }),
    )));
    if (!players.length) list.append(el('li', { className: 'hint', textContent: '還沒有玩家加入' }));
  };
}
