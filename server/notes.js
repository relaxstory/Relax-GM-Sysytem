// 音樂註記，存在 media/notes.json，搬移 media 資料夾時會一起帶走。
import { copyFileSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const MAX_LENGTH = 60;

export function openNotes(mediaDir) {
  const file = path.join(mediaDir, 'notes.json');
  let notes = {};
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    notes = Object.fromEntries(Object.entries(saved).filter(([, text]) => typeof text === 'string'));
  } catch (error) {
    if (error.code !== 'ENOENT') {
      copyFileSync(file, `${file}.bak`); // 檔案損壞時保留原檔，不直接覆蓋
      console.error('notes.json 無法讀取，已另存為 notes.json.bak');
    }
  }
  return {
    all: () => notes,
    set(track, text) {
      const updated = { ...notes, [track]: String(text ?? '').trim().slice(0, MAX_LENGTH) };
      if (!updated[track]) delete updated[track];
      writeFileSync(`${file}.tmp`, JSON.stringify(updated, null, 2));
      renameSync(`${file}.tmp`, file);
      notes = updated;
    },
  };
}
