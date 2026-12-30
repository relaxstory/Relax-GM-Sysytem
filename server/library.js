// 掃描 media/ 內的檔案。只有掃描結果裡的檔名可以被讀取，因此不會有路徑穿越問題。
import { readdir } from 'node:fs/promises';
import path from 'node:path';

const EXTENSIONS = {
  bgm: ['.mp3', '.m4a', '.aac', '.wav', '.ogg', '.flac'],
  sfx: ['.mp3', '.m4a', '.aac', '.wav', '.ogg', '.flac'],
  manual: ['.pdf', '.txt', '.md'],
};

export async function scanLibrary(mediaDir) {
  const library = {};
  for (const [kind, extensions] of Object.entries(EXTENSIONS)) {
    const entries = await readdir(path.join(mediaDir, kind), { withFileTypes: true }).catch(() => []);
    library[kind] = entries
      .filter((e) => e.isFile() && !e.name.startsWith('.') && extensions.includes(path.extname(e.name).toLowerCase()))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b, 'zh-Hant', { numeric: true }));
  }
  return library;
}
