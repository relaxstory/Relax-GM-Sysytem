import { spawn } from 'node:child_process';
import { createApp } from './app.js';
import { listAddresses } from './network.js';

const port = Number(process.env.PORT) || 3000;
const hostUrl = `http://localhost:${port}/host`;

function openBrowser() {
  if (process.platform !== 'win32' || process.env.NO_OPEN) return;
  spawn('cmd', ['/c', 'start', '', hostUrl], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

try {
  await createApp().listen(port);
  console.log('劇本殺 GM 帶場系統已啟動，帶場期間請不要關閉這個視窗。\n');
  console.log(`  筆電主機畫面：${hostUrl}`);
  for (const { name, address } of listAddresses()) console.log(`  玩家網址（${name}）：http://${address}:${port}/`);
  console.log('\n要結束時按 Ctrl+C，或直接關閉視窗。');
  openBrowser();
} catch (error) {
  if (error.code === 'EADDRINUSE') {
    console.error(`連接埠 ${port} 已被使用，系統可能已經啟動。請直接開啟 ${hostUrl}`);
  } else {
    console.error('啟動失敗：', error);
  }
  process.exit(1);
}
