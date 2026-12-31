// 更換劇本存放位置，並把現有劇本搬過去
import { existsSync, mkdirSync } from 'node:fs';
import { cp, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { move, remove } from './files.js';

export const FOLDER = 'RelaxGM劇本';

const inside = (parent, child) => {
  const relative = path.relative(parent, child);
  return relative === '' || (relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative));
};
export const overlaps = (a, b) => inside(a, b) || inside(b, a);

/** 一律使用專屬資料夾，避免把磁碟或文件夾裡的其他資料當成劇本，進而被誤刪。 */
export const dedicated = (dir) => (path.basename(dir) === FOLDER ? path.normalize(dir) : path.join(dir, FOLDER));

/** 全部就位後才呼叫 commit，並在那之後才刪除原檔；中途失敗會還原。 */
export async function relocate({ from, to, scripts, commit, onScript = () => {} }) {
  if (!existsSync(path.dirname(to))) throw new Error(`找不到資料夾：${path.dirname(to)}`);
  mkdirSync(to, { recursive: true });
  const conflict = scripts.filter((name) => existsSync(path.join(to, name)));
  if (conflict.length) throw new Error(`新位置已經有同名劇本：${conflict.join('、')}`);

  const temp = path.join(to, '.moving');
  const placed = [];
  remove(temp);
  try {
    for (const name of scripts) {
      onScript(name);
      const source = path.join(from, name);
      const target = path.join(to, name);
      const copied = await rename(source, target).then(() => false, async (error) => {
        if (error.code !== 'EXDEV') throw error;
        // 不同磁碟只能複製；保留時間戳記，之後檢查更新才不會誤判
        await cp(source, temp, { recursive: true, preserveTimestamps: true });
        move(temp, target);
        return true;
      });
      placed.push({ source, target, copied });
    }
    commit();
  } catch (error) {
    for (const { source, target, copied } of placed.reverse()) {
      if (copied) remove(target); else move(target, source);
    }
    try { remove(temp); } catch { /* 可能是磁碟已被拔除 */ }
    throw error;
  }
  const leftover = [];
  for (const { source, copied } of placed) {
    if (copied) await rm(source, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => leftover.push(source));
  }
  return leftover;
}
