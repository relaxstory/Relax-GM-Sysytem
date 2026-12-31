import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

/** Windows 上防毒或索引程式可能短暫鎖住檔案，稍等再試。 */
export function move(from, to) {
  for (let attempt = 1; ; attempt++) {
    try { return renameSync(from, to); } catch (error) {
      if (attempt >= 10 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

export const remove = (target) => rmSync(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

export function readJson(file) {
  if (!existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
}

export function writeJson(file, value) {
  writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2));
  move(`${file}.tmp`, file);
}
