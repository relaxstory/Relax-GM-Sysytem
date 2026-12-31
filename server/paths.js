// 素材與程式分開存放，更新或重裝程式都不會動到素材。
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { move, remove } from './files.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const HOME_DIR = process.env.RELAX_GM_HOME || path.join(os.homedir(), 'RelaxGM');
export const DEFAULT_SCRIPT = '我的劇本';

function copyDir(from, to) {
  // 先複製到暫存名稱再改名，中途中斷時下次會重來，不會留下不完整的資料夾
  const temp = `${to}.copying`;
  remove(temp);
  cpSync(from, temp, { recursive: true });
  move(temp, to);
}

/** 建立資料夾；舊版只有一組素材，第一次使用時轉成第一個劇本。 */
export function prepareStorage({ root = ROOT, homeDir = HOME_DIR } = {}) {
  const scriptsDir = path.join(homeDir, 'scripts');
  const dataDir = path.join(homeDir, 'data');
  mkdirSync(homeDir, { recursive: true });
  let migrated = false;

  if (!existsSync(dataDir) && existsSync(path.join(root, 'data'))) copyDir(path.join(root, 'data'), dataDir);
  mkdirSync(dataDir, { recursive: true });

  if (!existsSync(scriptsDir)) {
    const temp = `${scriptsDir}.new`;
    const first = path.join(temp, DEFAULT_SCRIPT);
    remove(temp);
    mkdirSync(temp);
    const old = [path.join(homeDir, 'media'), path.join(root, 'media')].find((dir) => existsSync(dir));
    if (old) {
      cpSync(old, first, { recursive: true });
      migrated = true;
    }
    for (const kind of ['bgm', 'sfx', 'manual']) mkdirSync(path.join(first, kind), { recursive: true });
    move(temp, scriptsDir);
  }
  return { scriptsDir, dataDir, migrated };
}
