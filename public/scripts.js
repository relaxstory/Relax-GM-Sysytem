// 筆電主機畫面的劇本清單：合併顯示筆電上的劇本與劇本庫裡的劇本
import { ask, el } from './connection.js';

const LABEL = { none: '未下載', update: '有更新', latest: '已是最新', local: '筆電與劇本庫各有一份', empty: '沒有可用的檔案' };
const size = (bytes) => (bytes < 1048576 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1048576).toFixed(bytes < 10485760 ? 1 : 0)} MB`);

export function createLibrary($, send) {
  let state = { scripts: [], script: null };
  let cloud = { entries: [], suggestions: [], locals: {} };
  let shown = '';

  async function use(name) {
    if (await ask(`切換到「${name}」？會停止音樂，並重置玩家的讀完狀態。`, { ok: '切換' }) !== null) send({ t: 'useScript', name });
  }
  async function get(entry) {
    if (entry.status === 'local' && await ask(`把劇本庫的「${entry.name}」合併到筆電？內容不同的同名檔案，筆電原本的會改名保留。`, { ok: '合併' }) === null) return;
    send({ t: 'download', name: entry.name });
  }

  async function discard(name) {
    const entry = cloud.entries.find((e) => e.name === name);
    const info = cloud.locals[name];
    const warning = !entry || entry.status === 'empty' ? '劇本庫裡沒有這個劇本，刪除後無法復原。'
      : info?.unsaved !== 0 ? '筆電上有自己加入或修改過的檔案或註記，這些內容刪除後無法復原。'
        : '之後可以從劇本庫重新下載。';
    const next = state.scripts.find((s) => s !== name);
    const current = name !== state.script ? '' : `這是使用中的劇本：會停止音樂、重置玩家的讀完狀態，${next ? `並切換到「${next}」` : '並換成空白的劇本'}。`;
    if (await ask(`從這台筆電刪除「${name}」？${current}${warning}劇本庫裡的檔案不受影響。`, { ok: '刪除' }) !== null) send({ t: 'deleteScript', name });
  }

  function row(name) {
    const entry = cloud.entries.find((e) => e.name === name);
    const local = state.scripts.includes(name);
    const job = cloud.job?.name === name && !cloud.job.moving ? cloud.job : null;
    const details = [];
    if (job) details.push(`下載中 ${size(job.done)} / ${size(job.total)}`);
    else if (entry) details.push(LABEL[entry.status], ...(entry.status === 'none' ? [size(entry.size)] : []));
    else details.push('只在筆電');
    if (local && cloud.locals[name]) details.push(`佔用 ${size(cloud.locals[name].size)}`);
    if (entry?.skipped.length) details.push(`略過 ${entry.skipped.length} 個不支援的檔案：${entry.skipped.slice(0, 2).join('、')}${entry.skipped.length > 2 ? '…' : ''}`);
    const actions = [];
    if (job) actions.push(el('button', { textContent: '取消', onclick: () => send({ t: 'cancelDownload' }) }));
    else if (entry && ['none', 'update', 'local'].includes(entry.status)) {
      actions.push(el('button', { textContent: { none: '下載', update: '更新', local: '合併' }[entry.status], disabled: !!cloud.job, onclick: () => get(entry) }));
    }
    if (local) {
      const current = name === state.script;
      actions.push(el('button', { textContent: current ? '使用中' : '使用', className: current ? 'active' : '', disabled: current || !!cloud.job?.moving, onclick: () => use(name) }));
      actions.push(el('button', { textContent: '刪除', className: 'remove', disabled: !!cloud.job, onclick: () => discard(name) }));
    }
    const text = el('span', {}, name, el('small', { textContent: details.join('　') }));
    if (job) text.append(el('progress', { max: job.total || 1, value: job.done }));
    return el('div', { className: 'script' }, text, ...actions);
  }

  function render() {
    const key = JSON.stringify([state, cloud]);
    if (key === shown) return;
    shown = key;
    const names = [...new Set([...state.scripts, ...cloud.entries.map((e) => e.name)])]
      .sort((a, b) => a.localeCompare(b, 'zh-Hant', { numeric: true }));
    $('scripts').replaceChildren(...names.map(row));
    $('cloud-error').hidden = !cloud.error;
    $('cloud-error').textContent = cloud.error ?? '';
    $('cloud-path').textContent = cloud.path ? `${cloud.path}${cloud.loading ? '　讀取中…' : ''}` : cloud.loading ? '正在尋找 Google 雲端硬碟…' : '尚未設定。請選擇建議的位置，或貼上劇本庫資料夾的路徑。';
    const used = Object.values(cloud.locals).reduce((sum, info) => sum + (info?.size ?? 0), 0);
    const updates = cloud.entries.filter((e) => e.status === 'update').length;
    const checked = cloud.checkedAt && `上次檢查 ${new Date(cloud.checkedAt).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false })}，${updates ? `有 ${updates} 個劇本可以更新` : '沒有需要更新的劇本'}`;
    $('usage').textContent = [`筆電上 ${state.scripts.length} 個劇本，共佔用 ${size(used)}`, checked].filter(Boolean).join('　｜　');
    $('scripts-dir').textContent = cloud.job?.moving
      ? `正在搬移劇本 ${cloud.job.done} / ${cloud.job.total}，請勿關閉程式或拔除磁碟…`
      : `存放位置：${cloud.scriptsDir ?? ''}`;
    $('move-scripts').disabled = $('new-script').disabled = !!cloud.job;
    $('cloud-setup').replaceChildren(
      ...(cloud.path ? [] : cloud.suggestions.map((path) => el('button', { textContent: `使用 ${path}`, className: 'active', onclick: () => send({ t: 'setLibraryPath', path }) }))),
      el('button', { textContent: cloud.path ? '更換位置' : '輸入路徑', onclick: choosePath }),
      el('button', { textContent: cloud.loading ? '檢查中…' : cloud.path ? '檢查更新' : '重新尋找', disabled: !!cloud.loading, onclick: () => send({ t: 'refreshCloud' }) }),
    );
  }

  async function choosePath() {
    const path = await ask('貼上劇本庫資料夾的路徑（留空可取消設定）', { value: cloud.path ?? '', maxLength: 400, ok: '儲存' });
    if (path !== null) send({ t: 'setLibraryPath', path });
  }

  $('move-scripts').onclick = async () => {
    const path = await ask('要把劇本存在哪裡？例如 D:\\ 。系統會在裡面建立「RelaxGM劇本」資料夾，並把現有劇本搬過去。留空則改回預設位置。', { value: '', maxLength: 400, ok: '搬移' });
    if (path !== null) send({ t: 'setScriptsDir', path });
  };
  $('new-script').onclick = async () => {
    const name = await ask('新劇本的名稱', { value: '', maxLength: 60, ok: '建立' });
    if (name !== null) send({ t: 'createScript', name });
  };
  $('open-folder').onclick = () => send({ t: 'openFolder' });

  return {
    setState({ scripts, script }) { state = { scripts, script }; render(); },
    setCloud(m) { cloud = m; render(); },
  };
}
