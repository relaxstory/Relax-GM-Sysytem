// 掃描劇本資料夾。只有掃描結果裡的檔名可以被讀取，因此不會有路徑穿越問題。
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

const AUDIO = ['.mp3', '.m4a', '.aac', '.wav', '.ogg', '.flac'];
const EXTENSIONS = { bgm: AUDIO, sfx: AUDIO, manual: ['.pdf', '.txt', '.md'], images: ['.jpg', '.jpeg', '.png', '.webp', '.gif'] };
export const KINDS = Object.keys(EXTENSIONS);
const SYSTEM_FILES = /^(\.|~\$|desktop\.ini$|thumbs\.db$)/i;

/** 可以當作資料夾或檔案名稱（以 Windows 的限制為準）。 */
export const validName = (name) => !!name && !/[\\/:*?"<>|\x00-\x1f]|^\.|[. ]$/.test(name) && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name);

async function scan(dir) {
  const library = {};
  const skipped = [];
  for (const kind of KINDS) {
    const entries = await readdir(path.join(dir, kind), { withFileTypes: true }).catch((error) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const files = entries.filter((e) => e.isFile() && !SYSTEM_FILES.test(e.name)).map((e) => e.name);
    const supported = (name) => EXTENSIONS[kind].includes(path.extname(name).toLowerCase());
    library[kind] = files.filter(supported).sort((a, b) => a.localeCompare(b, 'zh-Hant', { numeric: true }));
    skipped.push(...files.filter((name) => !supported(name)));
  }
  return { library, skipped };
}

export const scanLibrary = async (dir) => (await scan(dir)).library;

/** 只讀檔案資訊，不讀內容，因此不會讓雲端硬碟開始下載。 */
export async function fingerprint(dir) {
  const { library, skipped } = await scan(dir);
  const files = {};
  const names = KINDS.flatMap((kind) => library[kind].map((name) => `${kind}/${name}`));
  for (const name of [...names, 'notes.json']) {
    const info = await stat(path.join(dir, name)).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (info?.isFile()) files[name] = { size: info.size, mtime: Math.round(info.mtimeMs) };
  }
  return { files, skipped };
}
