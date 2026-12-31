// 音樂註記，存在劇本資料夾的 notes.json，複製劇本時會一起帶走。
import { copyFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from './files.js';

const MAX_LENGTH = 60;

export function readNotes(dir) {
  const file = path.join(dir, 'notes.json');
  const saved = readJson(file);
  if (saved && typeof saved === 'object') return Object.fromEntries(Object.entries(saved).filter(([, text]) => typeof text === 'string'));
  if (existsSync(file)) console.error(`無法讀取註記：${file}`);
  return {};
}

export function openNotes(dir) {
  const file = path.join(dir, 'notes.json');
  let notes = readNotes(dir);
  if (existsSync(file) && !readJson(file)) copyFileSync(file, `${file}.bak`); // 檔案損壞時保留原檔
  return {
    all: () => notes,
    set(track, text) {
      const updated = { ...notes, [track]: String(text ?? '').trim().slice(0, MAX_LENGTH) };
      if (!updated[track]) delete updated[track];
      writeJson(file, updated);
      notes = updated;
    },
  };
}

/** 使用者改過的註記保留，其餘採用雲端版本。base 是上次下載時的雲端註記。 */
export function mergeNotes(base, local, cloud) {
  const merged = {};
  for (const track of new Set([...Object.keys(local), ...Object.keys(cloud)])) {
    const text = local[track] === base[track] ? cloud[track] : local[track];
    if (text) merged[track] = text;
  }
  return merged;
}
