// Real HTTP server + packaged file:// app + mobile Chrome. Only the TV and its LAN are simulated.
import assert from 'node:assert/strict';
import { scryptSync, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { pathToFileURL } from 'node:url';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, mkdirSync, copyFileSync, readFileSync } from 'node:fs';
import { start } from '../server/app.js';
import Services from '../tv/services.cjs';
const dir = mkdtempSync(join(tmpdir(), 'c2-ui-')), root = join(dir, 'media');
mkdirSync(root);
const salt = randomBytes(16).toString('hex'), testPin = '0824';
writeFileSync(join(dir,'parent-pin.json'), JSON.stringify({salt,digest:scryptSync(testPin,salt,32).toString('hex')}));
for (const n of ['21.MOVIE','22.한국 드라마','23.해외 드라마','24.TV']) mkdirSync(join(root,n));
const movieDirs = ['New Movie','Old Movie','KOR Movie','Eastern Movie','Collection (소장용)'];
const collectionDirs = ['Western','Korean','Eastern','Classic','Series','Animation'];
for (const name of movieDirs) mkdirSync(join(root,'21.MOVIE',name));
for (const name of collectionDirs) mkdirSync(join(root,'21.MOVIE','Collection (소장용)',name));
copyFileSync('node_modules/@webos-tools/cli/files/templates/signage-sdk-templates/Widget_Overlay/res/videos/tpl_07_video.mp4',
  join(root, '22.한국 드라마', 'sample.mp4'));
mkdirSync(join(root,'22.한국 드라마','시즌 1'));
mkdirSync(join(root,'22.한국 드라마','시즌 2'));
mkdirSync('.local/visual-045',{recursive:true});
const stage = resolve('.local/ipk-c2');
const manifest = JSON.parse(readFileSync(join(stage, 'appinfo.json')));
assert.equal(manifest.id, Services.c2Id);
assert.equal(manifest.title, 'MyTV 매니저');
for (const [name, size] of [[manifest.icon, 80], [manifest.largeIcon, 130]]) {
  const png = readFileSync(join(stage, name));
  assert.deepEqual(png, readFileSync('tv/brand/mytv-' + size + '.png'));
  assert.equal(png.readUInt32BE(16), size);
  assert.equal(png.readUInt32BE(20), size);
}
const info = { online: true, armed: true, status: '연결됨', model: 'OLED48C2KNA', current: Services.c2Id,
  apps: ['youtube.leanback.v4', 'netflix', 'coupangplay', 'plex', 'com.webos.app.hdmi1'].map((id) => ({id,name:id})) };
const errors = [], writes = [];
let device;
const originalNow = Date.now, offset = Date.parse('2026-12-21T12:00:00+09:00') - originalNow();
Date.now = () => originalNow() + offset;
const app = await start({ port: 0, dir, root, arm: 'C2_TEST', host: '192.168.1.20', connect(options) {
  device = options;
  return { info, stop() {}, async effects(list) { writes.push(...list.filter((e) => e !== 'notify')); } };
} });
device.source('nas', false, { appId: Services.c2Id });
let browser;
try {
  browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', headless: true });
  const phone = await browser.newPage({ viewport: {width: 384, height: 854} });
  const tv = await browser.newPage({ viewport: {width: 1920, height: 1080}, deviceScaleFactor: 0.5 });
  for (const page of [phone,tv]) {
    page.setDefaultTimeout(8500);
    page.on('pageerror', (e) => errors.push(e.message));
  }
  async function api(op, data = {}) {
    const resp = await phone.request.post(app.url + '/api/' + op, { data, headers: {'X-OnAir':'1'} });
    assert.equal(resp.status(), 200, op);
    return resp.json();
  }
  await api('setup', {user:'dad', mom:'simulated-mom', dad:'simulated-dad'});
  await api('select', {path:''});
  await api('policy', {...(await api('state')).policy,weekday:120});
  await phone.goto(app.url);
  await phone.getByText('48C2 테스트 · 전원 및 HDMI 보호').waitFor();
  assert.equal(await phone.locator('[data-act="remote"]').count(), 0);
  await tv.goto(pathToFileURL(join(stage, 'index.html')).href);
  assert.equal(await tv.locator('#address').inputValue(), 'http://192.168.50.10:4381');
  await tv.locator('#address').fill(app.url);
  await tv.locator('#pin').fill((await api('pair')).pin);
  await tv.locator('[data-op="join"]').click();
  await tv.locator('.channel.youtube').waitFor();
  await tv.evaluate(() => {
    window.calls = [];
    window.webOS.service.request = (uri, cmd) => window.calls.push([uri, cmd.method, cmd.parameters.id]);
  });
  assert.equal(await tv.locator('[data-op=apps]').count(), 0);
  const lg = tv.getByRole('button', {name:'LG 홈'});
  const settings = tv.locator('[data-op=setup]');
  assert.ok((await lg.boundingBox()).width < (await settings.boundingBox()).width / 2);
  await settings.focus();
  await tv.keyboard.press('ArrowRight');
  assert.ok(await lg.evaluate((el) => document.activeElement === el));
  assert.match(await tv.locator('#context').textContent(), /48C2 테스트/);
  const commands = () => tv.evaluate(() => window.calls);
  const quick = phone.locator('#incoming [data-act=quickApprove]');
  await tv.locator('.channel.youtube').focus();
  await tv.waitForFunction(()=> Array.from(document.querySelectorAll('.channel img')).every(i=>i.complete && i.naturalWidth));
  await tv.screenshot({path:'.local/visual-045/home.png'});
  await tv.keyboard.press('Enter');
  await tv.locator('.request-choice').waitFor();
  assert.equal((await api('state')).requests.length,0);
  await tv.screenshot({path:'.local/visual-045/choose.png'});
  await tv.locator('.request-choice [data-op=duration][data-v="1"]').click();
  await quick.waitFor();
  assert.match(await quick.innerText(), /1분 승인/);
  assert.deepEqual(await commands(), []);
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await phone.screenshot({path:'.local/c2-phone.png'});
  await quick.click();
  await tv.locator('.channel.youtube .badge.approved').waitFor();
  await tv.screenshot({path:'.local/c2-home.png'});
  await tv.waitForFunction(() => window.calls.length === 1);
  assert.deepEqual(await commands(), [['luna://com.webos.applicationManager', 'launch', 'youtube.leanback.v4']]);
  await tv.locator('[data-op=time]').click();
  await quick.waitFor();
  assert.match(await quick.innerText(), /10분 추가 승인/);
  await quick.click();
  await quick.waitFor({state:'hidden'});
  assert.equal((await api('state')).credit, 660);
  for (const [minutes, expected] of [[5,960],[-5,660]]) {
    await phone.locator('.session-buttons [data-act=adjust][data-v="'+minutes+'"]').click();
    await phone.waitForFunction(n=>document.querySelector('#counter').innerText.includes(n+':00'),expected/60);
    assert.equal((await api('state')).left, expected);
  }
  await phone.screenshot({path:'.local/visual-045/mobile-active.png'});
  await tv.locator('.channel.nas').click();
  await tv.locator('.collection').first().waitFor();
  assert.equal((await api('state')).requests.length,0);
  assert.equal(await tv.locator('.collection').count(),4);
  await tv.locator('#flash').waitFor({state:'hidden'});
  await tv.locator('.collection').first().focus();
  for (const [i,name] of ['library','drama','series','variety'].entries()) {
    if (i) await tv.keyboard.press('ArrowRight');
    assert.equal(await tv.locator('.collection:focus').count(),1);
    await tv.waitForFunction(()=>Array.from(document.querySelectorAll('.cover img')).every(img=>img.complete && img.naturalWidth>0));
    assert.equal(await tv.locator('#featureArt img').count(), i === 1 || i === 2 ? 5 : 0);
    assert.ok(await tv.evaluate(()=>Array.from(document.querySelectorAll('.collection-label')).every(l=>{
      const r=l.getBoundingClientRect();
      return l.contains(document.elementFromPoint(r.left+r.width/2,r.bottom-15));
    })), 'poster layers should never cover folder names');
    assert.equal(await tv.locator('#featureTitle').textContent(),['영화','국내 드라마','해외 드라마','TV 예능'][i]);
    await tv.waitForTimeout(320);
    await tv.screenshot({path:'.local/visual-045/'+name+'.png'});
  }
  await tv.keyboard.press('ArrowUp');
  await tv.locator('.open-feature:focus').waitFor();
  await tv.keyboard.press('ArrowDown');
  assert.match(await tv.locator('.collection:focus').innerText(),/TV 예능/);
  assert.ok(await tv.evaluate(()=>document.documentElement.scrollWidth<=innerWidth && document.querySelectorAll('.collection').length===4 &&
    Array.from(document.querySelectorAll('.collection')).every(c=>c.getBoundingClientRect().bottom<innerHeight)));
  await tv.locator('.collection').first().click();
  async function inspectMovieRow(names, captions, parent, shots) {
    await tv.locator('.movie-row.count-' + names.length + ' .collection:focus').waitFor();
    assert.deepEqual(await tv.locator('.movie-row .collection-label').allTextContents(),captions);
    for (let i=0; i<names.length; i++) {
      if (i) await tv.keyboard.press('ArrowRight');
      const path = parent + '/' + names[i];
      assert.equal(await tv.locator('.collection:focus').getAttribute('data-v'),path);
      assert.equal(await tv.locator('.open-feature').getAttribute('data-v'),path);
      assert.equal(await tv.locator('#featureTitle').textContent(),captions[i]);
      const art = await tv.evaluate(async () => {
        const cover = document.querySelector('#featureArt .cinematic');
        const selected = document.querySelector('.collection:focus .cinematic');
        const img = new Image();
        img.src = getComputedStyle(cover).backgroundImage.slice(5,-2);
        await img.decode();
        return {loaded:img.naturalWidth > 0, same:cover.className===selected.className,
          signature:img.src + getComputedStyle(cover).backgroundPosition,
          fits:Array.from(document.querySelectorAll('.movie-row .collection')).every(el=>{
            const r = el.getBoundingClientRect();
            return r.left > 0 && r.right < innerWidth && r.bottom < innerHeight &&
              Math.abs(r.top - document.querySelector('.movie-row').getBoundingClientRect().top) < innerWidth*.01 &&
              el.scrollWidth <= el.clientWidth + 1;
          })};
      });
      assert.ok(art.loaded && art.same && art.fits, path);
      distinct.add(art.signature);
      if (shots[i]) {
        await tv.waitForTimeout(350);
        await tv.screenshot({path:'.local/visual-045/'+shots[i]+'.png'});
      }
    }
  }
  const distinct = new Set();
  await inspectMovieRow(movieDirs, ['최신영화','올드무비','한국영화','동양영화','소장용영화'],
    '21.MOVIE',['movies','retro','korean','asian','collector']);
  await tv.keyboard.press('ArrowUp');
  await tv.locator('.open-feature:focus').waitFor();
  await tv.keyboard.press('Enter');
  await inspectMovieRow(collectionDirs, ['서양','한국','동양','고전','시리즈','애니메이션'],
    '21.MOVIE/Collection (소장용)',['western','korea','eastern','classics','series-movies','animation']);
  assert.equal(distinct.size,11);
  await tv.keyboard.press('Enter');
  await tv.locator('.empty-library').waitFor();
  assert.equal(await tv.locator('.shelf-title h1').textContent(),'애니메이션');
  await tv.keyboard.press('Escape');
  await tv.locator('.movie-row.count-6 .collection:focus').waitFor();
  assert.equal(await tv.locator('#featureTitle').textContent(),'애니메이션');
  await tv.keyboard.press('Escape');
  await tv.locator('.movie-row.count-5 .collection:focus').waitFor();
  assert.equal(await tv.locator('#featureTitle').textContent(),'소장용영화');
  await tv.locator('.collection').nth(2).hover();
  assert.equal(await tv.locator('#featureTitle').textContent(),'한국영화');
  await tv.keyboard.press('Enter');
  await tv.locator('.empty-library').waitFor();
  assert.equal(await tv.locator('.shelf-title h1').textContent(),'한국영화');
  await tv.keyboard.press('Escape');
  await tv.locator('.movie-row.count-5 .collection:focus').waitFor();
  assert.equal(await tv.locator('#featureTitle').textContent(),'한국영화');
  // Unknown directories and standalone videos remain accessible beside the pinned row.
  mkdirSync(join(root,'21.MOVIE','추가 폴더'));
  copyFileSync(join(root,'22.한국 드라마','sample.mp4'),join(root,'21.MOVIE','standalone.mp4'));
  await tv.keyboard.press('Escape');
  await tv.locator('.collection:focus .film').waitFor();
  await tv.keyboard.press('Enter');
  await tv.locator('.movie-row.count-5 .collection:focus').waitFor();
  assert.equal(await tv.locator('.episode').count(),2);
  await tv.keyboard.press('ArrowDown');
  assert.equal(await tv.locator('.directory:focus').textContent(),'추가 폴더');
  await tv.keyboard.press('ArrowUp');
  await tv.keyboard.press('ArrowLeft');
  await tv.locator('.collection:focus').waitFor();
  assert.equal(await tv.locator('#featureTitle').textContent(),'최신영화');
  await tv.keyboard.press('Escape');
  await tv.locator('.collection:focus .film').waitFor();
  console.log('Movie shelves: 5 + 6 distinct covers, path, focus, empty and mixed folders OK');
  await tv.locator('[data-op=sortVideo]').click();
  await tv.screenshot({path:'.local/visual-045/sort.png'});
  await tv.keyboard.press('ArrowDown');
  await tv.keyboard.press('Enter');
  assert.match(await tv.locator('[data-op=sortVideo]').innerText(), /역순/);
  await tv.locator('[data-op=sortVideo]').click();
  await tv.getByRole('button',{name:'최신순'}).click();
  await tv.locator('.collection').filter({hasText:'국내 드라마'}).focus();
  await tv.keyboard.press('ArrowUp');
  await tv.keyboard.press('Enter');
  await tv.locator('.shelf-title').waitFor();
  assert.equal(await tv.locator('.directory').count(),2);
  await tv.screenshot({path:'.local/visual-045/folder.png'});
  await tv.getByRole('button', {name:/sample\.mp4/}).click();
  await tv.locator('#watch').waitFor();
  await tv.waitForFunction(() => document.querySelector('video').currentTime > 0);
  await api('adjust',{rev:(await api('state')).rev,minutes:-10});
  await tv.locator('#timeWarning').waitFor();
  assert.match(await tv.locator('#timeWarning').innerText(), /시청 종료까지 (1분|\d+초) 남았어요/);
  await api('adjust',{rev:(await api('state')).rev,minutes:10});
  await tv.locator('#timeWarning').waitFor({state:'hidden'});
  await tv.locator('[data-rate="13"]').click();
  assert.ok(Math.abs(await tv.locator('video').evaluate(v => v.playbackRate) - 1.3)<0.01);
  await tv.keyboard.press('ArrowUp');
  assert.ok(Math.abs(await tv.locator('video').evaluate(v => v.playbackRate) - 1.3)<0.01);
  await tv.keyboard.press('4');
  assert.ok(Math.abs(await tv.locator('video').evaluate(v => v.playbackRate) - 1.4)<0.01);
  await tv.screenshot({path:'.local/visual-045/speed.png'});
  await phone.locator('.session-buttons [data-act=stop]').click();
  await phone.locator('[data-act=confirm]').click();
  await tv.locator('#watch').waitFor({state:'hidden'});
  await tv.locator('.channel.youtube').waitFor();
  assert.deepEqual(await commands(), [['luna://com.webos.applicationManager', 'launch', 'youtube.leanback.v4']]);
  await tv.locator('#flash').waitFor({state:'hidden'});
  await tv.locator('.channel.youtube').focus();
  await tv.screenshot({path:'.local/c2-launcher.png'});
  for (const minutes of [60,30]) {
    await tv.locator('[data-op=duration][data-v="' + minutes + '"]').click();
    await quick.waitFor();
    assert.match(await quick.innerText(), new RegExp(minutes + '분 승인'));
    const request = (await api('state')).requests[0];
    assert.equal(request.target, 'tv');
    assert.equal(request.minutes, minutes);
    if (minutes === 60) await phone.screenshot({path:'.local/visual-045/phone.png'});
    await phone.locator('#incoming [data-act="quickDeny"]').click();
    await tv.locator('[data-op=duration]').first().waitFor();
  }
  await phone.locator('[data-act=custom]').click();
  const amount = phone.locator('#custom [name=minutes]');
  await amount.fill('6');
  assert.equal(await amount.evaluate(input=>input.checkValidity()), false);
  await amount.fill('5');
  await phone.locator('#custom [data-v="-5"]').click();
  assert.equal(await amount.inputValue(),'5');
  await amount.fill('30');
  await phone.locator('#custom [data-v="5"]').click();
  assert.equal(await amount.inputValue(),'35');
  await phone.screenshot({path:'.local/visual-045/phone-time.png'});
  await phone.locator('#custom [data-v="-5"]').click();
  assert.equal(await amount.inputValue(),'30');
  await phone.locator('#custom .primary').click();
  await phone.locator('#counter').filter({hasText:'30:00'}).waitFor();
  await phone.locator('[data-act=stop]').click();
  await phone.locator('[data-act=confirm]').click();
  await phone.locator('#counter').filter({hasText:'00:00'}).waitFor();
  await tv.locator('[data-op="otherTime"]').click();
  for (let k=0;k<6;k++) await tv.keyboard.press('ArrowLeft');
  assert.equal(await tv.locator('#chosenTime').innerText(),'5분');
  for (let k=0;k<5;k++) await tv.keyboard.press('ArrowRight');
  await tv.locator('[data-op=stepTime][data-v="-5"]').click();
  assert.equal(await tv.locator('#chosenTime').innerText(),'25분');
  await tv.locator('[data-op=stepTime][data-v="5"]').click();
  await tv.keyboard.press('ArrowDown');
  assert.equal(await tv.locator('#chosenTime').innerText(),'25분');
  await tv.keyboard.press('ArrowUp');
  await tv.keyboard.press('ArrowRight');
  await tv.keyboard.press('ArrowUp');
  await tv.locator('#flash').waitFor({state:'hidden'});
  await tv.screenshot({path:'.local/visual-045/duration.png'});
  await tv.keyboard.press('Enter');
  await quick.waitFor();
  assert.match(await quick.innerText(), /40분 승인/);
  await phone.locator('#incoming [data-act="quickDeny"]').click();
  await tv.locator('[data-op=duration][data-v="30"]').waitFor();
  await tv.locator('.channel.netflix').focus();
  await tv.locator('[data-op=duration][data-v="30"]').click();
  await quick.waitFor();
  await quick.click();
  await tv.waitForFunction(()=>window.calls.length===2);
  assert.equal((await commands())[1][2],'netflix','duration preserves the selected channel');
  await api('stop', {rev:(await api('state')).rev});
  await tv.locator('[data-op=duration]').first().waitFor();
  await tv.locator('.channel.netflix').click();
  await tv.locator('.request-choice [data-op=duration][data-v="30"]').click();
  await quick.waitFor();
  assert.match(await quick.innerText(), /30분 승인/);
  await tv.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await quick.click();
  await tv.locator('.channel.netflix .badge.approved').waitFor();
  assert.equal((await commands()).length, 2, 'a late approval must not reopen a dismissed request');
  await tv.locator('.channel.youtube').focus();
  await tv.keyboard.down('Enter');
  await tv.locator('#dots').waitFor();
  await tv.keyboard.up('Enter');
  await tv.keyboard.press('A');
  assert.equal(await tv.locator('#dots').innerText(), '');
  for(const digit of '3434') await tv.keyboard.press(digit);
  await tv.locator('#pinError').filter({hasText:/맞지/}).waitFor();
  assert.equal((await api('state')).parentMode,false);
  for (const k of testPin.slice(0,3)) await tv.keyboard.press(k);
  assert.equal(await tv.locator('#dots').innerText(), '***');
  await tv.screenshot({path:'.local/visual-045/parent.png'});
  await tv.keyboard.press(testPin[3]);
  await tv.locator('[data-op=exitParent]').waitFor();
  assert.equal((await api('state')).parentMode,true);
  await tv.waitForFunction(()=>window.calls.length===3);
  assert.equal((await commands())[2][2],'youtube.leanback.v4','PIN auto-launches held app exactly once');
  await tv.locator('[data-op=exitParent]').click();
  await tv.locator('[data-op=duration]').first().waitFor();
  assert.equal((await api('state')).unified,false);
  await phone.locator('[data-act=give][data-v="30"]').click();
  await phone.locator('#counter').filter({hasText:'30:00'}).waitFor();
  assert.equal((await api('state')).left,1800);
  await phone.locator('.session-buttons [data-act=stop]').click();
  await phone.locator('[data-act=confirm]').click();
  await phone.locator('#counter').filter({hasText:'00:00'}).waitFor();
  assert.equal((await api('state')).left,0);
  await tv.locator('[data-op=duration]').first().waitFor();
  await lg.focus();
  await tv.keyboard.press('Enter');
  await tv.waitForFunction(() => window.calls.length === 4);
  assert.deepEqual((await commands())[3], ['luna://com.webos.applicationManager','launch','com.webos.app.home']);
  info.current = 'com.webos.app.hdmi3';
  device.source('hdmi', false, {appId:info.current});
  await lg.click();
  await tv.locator('#flash').filter({hasText:/리모컨의 홈 버튼/}).waitFor();
  assert.equal((await commands()).length, 4);
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
  console.log('48C2 file:// + 부모폰 승인 즉시 YouTube 1회 실행·연장 + My Video 자동 진입·중지 + LG 홈 이동 및 HDMI 보호 OK');
} finally {
  await browser?.close();
  await app.stop();
  Date.now = originalNow;
  rmSync(dir, {recursive:true,force:true});
}
