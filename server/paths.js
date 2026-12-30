// 素材與程式分開存放，更新或重裝程式都不會動到素材。
import { cpSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const HOME_DIR = process.env.RELAX_GM_HOME || path.join(os.homedir(), 'RelaxGM');

/** 建立素材資料夾；第一次使用時，從舊版放在程式內的位置複製過來。 */
export function prepareStorage({ root = ROOT, homeDir = HOME_DIR } = {}) {
  mkdirSync(homeDir, { recursive: true });
  let migrated = false;
  for (const name of ['media', 'data']) {
    const from = path.join(root, name);
    const to = path.join(homeDir, name);
    if (existsSync(to) || !existsSync(from)) continue;
    // 先複製到暫存名稱再改名，中途中斷時下次會重來，不會留下不完整的資料夾
    const temp = `${to}.copying`;
    rmSync(temp, { recursive: true, force: true });
    cpSync(from, temp, { recursive: true });
    renameSync(temp, to);
    migrated = true;
  }
  const mediaDir = path.join(homeDir, 'media');
  const dataDir = path.join(homeDir, 'data');
  for (const dir of [dataDir, ...['bgm', 'sfx', 'manual'].map((kind) => path.join(mediaDir, kind))]) mkdirSync(dir, { recursive: true });
  return { mediaDir, dataDir, migrated };
}
