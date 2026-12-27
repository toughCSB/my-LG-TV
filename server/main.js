import { start } from './app.js';
import { createWeather } from './weather.js';
import path from 'node:path';
import fs from 'node:fs';
import { parentDns } from './parent-dns.js';
const demo = process.argv.includes('--demo');
const dir = path.resolve('.local', demo ? 'demo' : 'home');
const originFile = path.join(dir, 'parent-origin.txt');
const homeOrigin = !demo && process.env.PARENT_BIND && fs.existsSync(originFile)
  ? fs.readFileSync(originFile,'utf8').trim() : undefined;
const app = await start({
  demo,
  weather: createWeather(),
  dir,
  port: Number(process.env.PORT || (demo ? 4380 : 4381)),
  origin: demo ? null : process.env.PUBLIC_ORIGIN || homeOrigin,
  phoneBind: demo ? null : process.env.PARENT_BIND,
  root: demo ? null : process.env.MEDIA_ROOT,
  mounts: demo || process.env.MEDIA_FOLDERS === undefined ? undefined : JSON.parse(process.env.MEDIA_FOLDERS),
  contact: demo ? null : process.env.PUSH_CONTACT,
  host: demo ? null : process.env.TV_HOST,
  legacy: process.env.TV_LEGACY === '1',
  arm: process.env.TV_CONTROL === 'C2_TEST' ? 'C2_TEST' : process.env.TV_CONTROL === 'SJ8570',
  wakeLauncher: !demo && process.env.TV_WAKE_LAUNCHER === '1',
  youtubeId: process.env.YOUTUBE_ID,
  installDevice: process.env.INSTALL_DEVICE,
  tvBind: demo ? null : process.env.TV_BIND,
});
let localDns;
if (homeOrigin && !process.env.PUBLIC_ORIGIN) {
  // A port conflict must not stop the viewing timer or the original LAN UI.
  try { localDns = await parentDns(new URL(homeOrigin).hostname, process.env.PARENT_BIND); }
  catch { console.error('부모폰 설치 주소 응답기를 시작하지 못했습니다.'); }
}
console.log(
  'MyTV 매니저 · ' + (demo ? '가상 TV 전용' : '가정용') + '  ' + app.url + '  |  TV  ' + app.url + '/tv/'
);
for (const sig of ['SIGINT', 'SIGTERM'])
  process.once(sig, async () => {
    localDns?.close();
    await app.stop();
    process.exit(0);
  });
