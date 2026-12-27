import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'acorn';
import { createHash } from 'node:crypto';
import { tvIcons } from './tv-icons.js';
import { scenes } from './scenes.js';
import Services from '../tv/services.cjs';
const c2 = process.argv.includes('--c2');
const output = path.resolve(c2 ? 'dist/c2-test' : 'dist');
const cli = path.resolve('node_modules/@webos-tools/cli');
const home = path.resolve('.local/cli'),
  stage = path.resolve(c2 ? '.local/ipk-c2' : '.local/ipk-app'),
  stageArt = path.join(stage, 'art');
const templates = path.join(cli, 'files/templates/tv-sdk-templates');
for (const dir of [output, home, stage, stageArt]) fs.mkdirSync(dir, { recursive: true });
fs.mkdirSync(path.join(stage, 'scenes'), { recursive: true });
for (const name of scenes)
  fs.copyFileSync('tv/scenes/' + name, path.join(stage, 'scenes', name));
for (const name of ['screen.js', 'horizon.js', 'screen.css', 'index.html', 'appinfo.json', 'orbit.png'])
  fs.copyFileSync('tv/' + name, path.join(stage, name));
const manifest = JSON.parse(fs.readFileSync(path.join(stage, 'appinfo.json'), 'utf8'));
if (c2) {
  manifest.id = Services.c2Id;
  fs.writeFileSync(path.join(stage, 'appinfo.json'), JSON.stringify(manifest, null, 2));
  const page = path.join(stage, 'index.html');
  const vendor = 'node_modules/@audio/decode-eac3/';
  // webOS file applications can't import adjacent ES modules via CORS. Adapt
  // the two local decoder exports to a classic script, with no external calls.
  const wasm = fs.readFileSync(vendor+'src/eac3.wasm.js','utf8')
    .replace('import.meta.url','document.baseURI').replace('export default createEac3;', '');
  const ac3 = fs.readFileSync(vendor+'decode-eac3.js','utf8')
    .replace("import createEac3 from './src/eac3.wasm.js'",'')
    .replace('export default async function decode','async function decode')
    .replace('export async function decoder','async function decoder');
  fs.writeFileSync(path.join(stage,'audio-decoder.js'),'(function(){\n'+wasm+'\n'+ac3+'\nwindow.MyTvAc3=decoder;\n})();\n');
  fs.copyFileSync('node_modules/mediabunny/dist/bundles/mediabunny.min.cjs',path.join(stage,'media-reader.js'));
  fs.copyFileSync('node_modules/mediabunny/LICENSE',path.join(stage,'media-reader-license.txt'));
  for(const name of ['LICENSE','LICENSE.ffmpeg'])fs.copyFileSync(vendor+name,path.join(stage,'audio-'+name+'.txt'));
  const mediaScripts=['media-reader.js','audio-decoder.js','frame-timing.js','direct-player.js','mkv-text.js'];
  for(const file of mediaScripts.slice(2))fs.copyFileSync(path.join('tv',file),path.join(stage,file));
  for(const file of mediaScripts)parse(fs.readFileSync(path.join(stage,file),'utf8'),{ecmaVersion:'latest'});
  const html = fs.readFileSync(page, 'utf8').replace('<html lang="ko">', '<html lang="ko" data-c2="test">')
    .replace('<script src="screen.js">',mediaScripts.map(f=>'<script src="'+f+'"></script>').join('\n    ')+'\n    <script src="screen.js">');
  if (!html.includes('data-c2="test"')) throw new Error('48C2 테스트 표시 누락');
  fs.writeFileSync(page, html);
} else {
  const probe = fs.readFileSync('tv/legacy-probe.js','utf8');
  parse(probe,{ecmaVersion:5});
  fs.writeFileSync(path.join(stage,'legacy-probe.js'),probe);
  const page = path.join(stage, 'index.html');
  fs.writeFileSync(page, fs.readFileSync(page,'utf8').replace('<script src="screen.js">',
    '<script src="legacy-probe.js"></script>\n    <script src="screen.js">'));
}
for (const name of ["youtube.png","netflix.png","coupang.webp","plex.png","nas.png","library.png","variety.png","movie-shelf.png","collector.png","cinema.png","covers.png"]) {
  fs.copyFileSync(path.join('tv', 'art', name), path.join(stageArt, name));
}
fs.copyFileSync('tv/services.cjs', path.join(stage, 'services.js'));
fs.copyFileSync('node_modules/lucide/LICENSE', path.join(stage, 'lucide-license.txt'));
fs.writeFileSync(path.join(stage, 'tv-icons.js'), tvIcons);
for (const [name, size] of [[manifest.icon, 80], [manifest.largeIcon, 130]]) {
  const icon = fs.readFileSync(path.join('tv/brand', name));
  if (icon.toString('ascii', 1, 4) !== 'PNG' || icon.readUInt32BE(16) !== size || icon.readUInt32BE(20) !== size)
    throw new Error('MyTV PNG 규격 오류 · ' + name);
  fs.writeFileSync(path.join(stage, name), icon);
}
// Older staging folders may still contain the LG CLI's sample globe.
for (const old of ['icon.png', 'largeIcon.png']) {
  const file = path.join(stage, old);
  if (fs.existsSync(file) && fs.readFileSync(file).equals(fs.readFileSync(path.join(templates, 'webicon', old))))
    fs.unlinkSync(file);
}
fs.copyFileSync(
  path.join(templates, 'bootplate-web/webOSTVjs-1.2.13/webOSTV.js'),
  path.join(stage, 'webOSTV.js')
);
for (const name of ['screen.js', 'horizon.js', 'services.js', 'tv-icons.js'])
  parse(fs.readFileSync(path.join(stage, name), 'utf8'), { ecmaVersion: 5 });
console.log('TV JavaScript ES5 OK');
if (process.argv.includes('--stage-only')) process.exit(0);
const result = spawnSync(
  process.execPath,
  [path.join(cli, 'bin/ares-package.js'), '-n', '-o', output, stage],
  {
    stdio: 'inherit',
    env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home },
  }
);
process.exitCode = result.status ?? 1;
if (result.status === 0) {
  const { id, version, title } = manifest;
  const file = id + '_' + version + '_all.ipk';
  const sha256 = createHash('sha256')
    .update(fs.readFileSync(path.join(output, file)))
    .digest('hex');
  fs.writeFileSync(
    path.join(output, c2 ? 'c2.json' : 'onair.json'),
    JSON.stringify({ id, version, file, sha256, name: title, source: '이 PC에서 빌드' }, null, 2) + '\n'
  );
}
