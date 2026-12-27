// Run after build:tv. Exercise the packaged file:// branch with fake webOS and LAN responses.
import { chromium } from 'playwright-core';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
const url = pathToFileURL(resolve('.local/ipk-app/index.html')).href;
const sampleVideo = resolve(
  'node_modules/@webos-tools/cli/files/templates/signage-sdk-templates/Widget_Overlay/res/videos/tpl_07_video.mp4'
);
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', headless: true });
const streamRoutes = [];
try {
  const p = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  p.setDefaultTimeout(5500);
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  let serverDown = false;
  const state = {
    demo: false,
    credit: 0,
    left: 0,
    asked: false,
    requests: [],
    approved: [],
    denied: [],
    pending: false,
    tvOnline: true,
    tvCanControl: false,
    app: 'nas',
    folder: '가족 영화',
    books: [{ name: 'EBS', url: 'https://www.ebs.co.kr/' }],
    youtubeId: 'region.09',
    favorites: [
      { id: 'region.09', name: 'YouTube' },
      { id: 'local.netflix', name: '넷플릭스' },
      { id: 'region.33', name: '쿠팡플레이' },
      { id: 'media.plex', name: 'Plex' },
      { id: 'other', name: '다른 앱' },
    ],
  };
  const calls = [],
    positionPayloads = [],
    statePayloads = [];
  let playSeq = 0,
    delayPlay = false;
  await p.route('http://127.0.0.1:4381/stream/**', async (route) => {
    if (route.request().url().endsWith('/1')) {
      streamRoutes.push(route);
      return;
    }
    await route.fulfill({
      path: sampleVideo,
      contentType: 'video/mp4',
      headers: { 'Access-Control-Allow-Origin': '*' },
    });
  });
  await p.route('http://127.0.0.1:4381/api/**', async (route) => {
    const req = route.request();
    const op = req.url().split('/').pop();
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'X-OnAir,X-TV,Content-Type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
    };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (serverDown) return route.abort('failed');
    calls.push(op);
    const body = JSON.parse(req.postData() || '{}');
    if (op === 'state') {
      statePayloads.push(body);
      if (body.playing === false && state.app === 'nas-play') state.app = 'nas';
    }
    if (op === 'request') {
      const target = body.target || 'youtube';
      if (!state.requests.some((r) => r.target === target)) {
        state.requests.push({ target, name: target, kind:'watch', minutes:body.minutes, at: Date.now() });
      }
      state.asked = state.requests.length > 0;
    }
    if (op === 'play') {
      if (delayPlay) {
        delayPlay = false;
        await new Promise((r) => setTimeout(r, 150));
      }
      playSeq++;
      state.app = 'nas-play';
    }
    if (op === 'position') {
      positionPayloads.push(body);
      if (body.stopped || body.ended) state.app = 'nas';
      else if (body.playing) state.app = 'nas-play';
    }
    await route.fulfill({
      json:
        op === 'state' || op === 'request'
          ? state
          : op === 'join'
            ? { key: 'test-device' }
            : op === 'media'
              ? { items: [{ id: 'a.mp4', name: '샘플.mp4', folder: false, size: 1024, position: 65 }] }
              : op === 'play'
                ? { url: '/stream/' + playSeq, sub: null, position: 65, playId: 'p-' + playSeq, app: 'nas-play' }
                : op === 'position' && body.playing
                  ? { playing: true, playId: 'p-' + playSeq, app: 'nas-play', left: state.left }
                  : {},
      headers,
    });
  });
  // 1) 초기 등록 및 앱 아트워크(file://.../art/*) 로드 확인
  await p.goto(url);
  await p.locator('#address').fill('http://127.0.0.1:4381');
  await p.locator('#pin').fill('12345678');
  await p.getByRole('button', { name: '연결하기' }).click();
  await p.locator('.channel.youtube').waitFor();
  await p.waitForFunction(() => Array.from(document.querySelectorAll('.channel img')).every(x => x.complete));
  const artLoaded = await p.evaluate(() =>
    Array.from(document.querySelectorAll('.channel img')).every((img) => img.complete && img.naturalWidth > 0)
  );
  assert.deepEqual(await p.locator('.channel img').evaluateAll(images => images.map(i=>i.getAttribute('src'))),
    ['art/youtube.png','art/netflix.png','art/coupang.webp','art/plex.png','art/nas.png']);
  assert.equal(await p.locator('.channel.nas img').count(), 1);
  assert.ok(artLoaded, '패키지 IPK 내부 공개용 아트워크 이미지 로드 실패');
  await p.locator('body[data-theme="ambient"] #panorama img').waitFor();
  assert.match(await p.locator('#weather').innerText(), /날씨 정보 없음/);

  // 2) Cold boot: a late LAN must not look like a lost pairing or grant access.
  serverDown = true;
  await p.reload();
  await p.getByText('거실 TV 연결 확인 중').waitFor();
  assert.equal(await p.locator('.channel:disabled').count(), 5);
  assert.ok(await p.locator('#homeTime').isVisible());
  assert.equal(await p.locator('#page [data-op]').count(), 0);
  await p.keyboard.press('Enter');
  await p.waitForTimeout(5100);
  assert.ok(await p.getByText('거실 TV 연결 확인 중').isVisible());
  assert.ok(await p.locator('#offlineBanner').isHidden());
  serverDown = false;
  const readyAt = Date.now();
  await p.locator('.channel.youtube:enabled').waitFor({timeout: 1500});
  console.log('Cold start after a 5.1 s simulated outage, ready in', Date.now() - readyAt, 'ms');

  // A lasting outage still exposes recovery and settings without re-registering.
  serverDown = true;
  await p.reload();
  await p.getByText('거실 TV 연결 확인 중').waitFor();
  await p.waitForTimeout(3000);
  await p.getByText('관리 서버 재연결 중').waitFor();
  assert.equal(await p.locator('#pin').count(), 0);
  serverDown = false;
  await p.evaluate(() => window.dispatchEvent(new Event('online')));
  await p.locator('.channel.youtube:enabled').waitFor({ timeout: 1500 });
  // Queue a late network failure before a suspend. Resuming must issue a fresh
  // read even when the previous one was still pending. Its old error is inert.
  await p.evaluate(() => {
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function () {
      XMLHttpRequest.prototype.send = send;
      window.lateFailure = this.onerror.bind(this);
      this.addEventListener('abort', () => { window.oldReadAborted = true; });
      send.call(this, '{}');
    };
  });
  let deferred;
  await p.route('**/api/state', route => {
    if (route.request().method() === 'OPTIONS' || deferred) return route.fallback();
    deferred = route;
  });
  await p.waitForFunction(() => !!window.lateFailure);
  await p.evaluate(() => {
    window.dispatchEvent(new Event('pagehide'));
    window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true}));
  });
  await p.locator('.channel.youtube:enabled').waitFor({timeout: 1500});
  assert.equal(await p.evaluate(() => window.oldReadAborted), true);
  await p.evaluate(() => window.lateFailure());
  await p.unroute('**/api/state');
  if (deferred) await deferred.abort();
  assert.ok(await p.locator('#offlineBanner').isHidden());
  assert.equal(await p.locator('#highlight').innerText(), '시청 요청하기');

  await p.evaluate(() => {
    if (!window.webOS || !window.webOS.service) throw new Error('SDK load failed');
    window.commands = [];
    window.webOS.service.request = (uri, command) =>
      window.commands.push([uri, command.method, command.parameters.id]);
  });
  const keyboard = p.keyboard,
    commands = () => p.evaluate(() => window.commands);
  const folderHeading = p.getByRole('heading', { name: 'My Video' });
  const videoButton = p.getByRole('button', { name: /샘플\.mp4/ });
  const watch = p.locator('#watch');

  state.tvCanControl = true;
  const available = await p.waitForResponse(res => res.url().endsWith('/api/state') && res.request().method()==='POST');
  assert.equal((await available.json()).tvCanControl,true);
  // 3) 승인 전 YouTube/Netflix/Coupang/Plex/My Video 모두 요청만 보내고 Luna 실행 0건
  await p.locator('.channel.youtube').hover();
  await p.locator('body[data-scene="youtube"] #panorama img:last-child').waitFor();
  await keyboard.press('Enter');
  await p.locator('.request-choice').waitFor();
  assert.ok(!calls.includes('request'));
  assert.deepEqual(await commands(), []);
  await p.locator('.request-choice [data-op=duration][data-v="30"]').click();
  await p.getByRole('button',{name:'승인 대기 중',exact:true}).waitFor();
  assert.equal(state.requests[0].minutes, 30);
  await keyboard.press('Enter');
  assert.deepEqual(await commands(), []);
  assert.equal(calls.filter((x) => x === 'request').length, 1);

  // 4) 승인됐더라도 tvCanControl=false(C2/관찰/미확인)에서는 영상 앱·LG 홈 포함 모든 Luna 호출 0건
  state.requests = [];
  state.asked = false;
  state.credit = 1800;
  state.left = 1800;
  state.approved = ['youtube', 'netflix', 'coupang', 'plex', 'nas'];
  state.tvCanControl = false;
  await p.getByText('제어 확인 필요').waitFor({ timeout: 5000 });
  await keyboard.press('Enter');
  await p.locator('[data-op="lg"]').click();
  assert.deepEqual(await commands(), []);

  // 5) 유효한 SJ8570 + online + armed + 전경 확인(tvCanControl=true)일 때만 Luna launch 허용
  state.tvCanControl = true;
  await p.getByText('YouTube 열기').waitFor({ timeout: 5000 });
  await p.locator('.channel.youtube').focus();
  await keyboard.press('Enter');
  await p.waitForFunction(() => window.commands.length === 1);
  assert.deepEqual((await commands())[0], ['luna://com.webos.applicationManager', 'launch', 'region.09']);
  for (const [n, id] of ['local.netflix', 'region.33', 'media.plex'].entries()) {
    await keyboard.press('ArrowRight');
    await keyboard.press('Enter');
    await p.waitForFunction((k) => window.commands.length === k, n + 2);
    assert.deepEqual((await commands())[n + 1], ['luna://com.webos.applicationManager', 'launch', id]);
  }

  // 6) 서버 끊김 중에는 캐시된 승인으로 우회 실행 금지
  serverDown = true;
  await keyboard.press('Enter');
  await p.locator('#offlineBanner').waitFor({ state: 'visible' });
  assert.equal((await commands()).length, 4);
  serverDown = false;
  await p.locator('#offlineBanner').waitFor({ state: 'hidden', timeout: 6000 });
  await p.getByText('Plex 열기', {exact:true}).waitFor();

  // 7) body 포커스 유실 시 방향키 복원 + 미설치 앱 차단 + My Video 이어보기 선택 화면 확인
  await p.evaluate(() => document.activeElement.blur());
  await keyboard.press('ArrowLeft');
  assert.equal(await p.evaluate(() => document.activeElement.tagName), 'BUTTON');
  await p.locator('.channel.nas').click();
  await videoButton.click();
  await p.getByText(/이어보기/).waitFor();
  await p.getByText(/처음부터 보기/).waitFor();
  await keyboard.press('Escape');
  await folderHeading.waitFor();
  await keyboard.press('Escape');
  await p.locator('.channel.youtube').waitFor();
  state.favorites = state.favorites.filter((x) => x.id !== 'local.netflix');
  await p.locator('.netflix.missing').waitFor();
  await p.locator('.netflix.missing').click();
  await p.getByText('다시 확인', { exact: true }).waitFor();
  assert.equal((await commands()).length, 4);
  // 8) My Video 확인 키 연타 중복 시작 방지, 로딩 중 뒤로가기 시 이어보기 위치(0 덮어쓰기) 보존, 단절 후 복귀 시 nas-play 즉시 해소
  await p.locator('.channel.nas').click();
  await videoButton.click();
  await p.getByText(/이어보기/).waitFor();
  delayPlay = true;
  const playCountBefore = calls.filter((x) => x === 'play').length;
  await Promise.all([
    p.waitForRequest('http://127.0.0.1:4381/stream/1'),
    p.locator('[data-op="playResume"]').evaluate((btn) => {
      btn.click();
      btn.click();
    }),
  ]);
  await watch.waitFor({ state: 'visible' });
  assert.equal(await p.locator('#video').evaluate((video) => video.readyState), 0);
  assert.equal(calls.filter((x) => x === 'play').length, playCountBefore + 1);
  assert.equal(state.app, 'nas-play');
  // 로딩 중(메타데이터 미완료) 뒤로가기 -> stopped:true만 전송하고 at(0) 덮어쓰지 않음
  await Promise.all([
    p.waitForResponse((response) =>
      response.url() === 'http://127.0.0.1:4381/api/position' && response.request().method() === 'POST'
    ),
    keyboard.press('Escape'),
  ]);
  await watch.waitFor({ state: 'hidden' });
  await folderHeading.waitFor();
  assert.equal(calls.filter((x) => x === 'play').length, playCountBefore + 1);
  assert.ok(positionPayloads.length >= 1);
  const lastStop = positionPayloads.at(-1);
  assert.equal(lastStop.stopped, true);
  assert.equal(lastStop.at, undefined);
  assert.equal(state.app, 'nas');
  // 재생 중 네트워크 단절 -> 로컬 즉시 정지 + 서버 복귀 시 playing:false로 nas-play 즉시 해소
  await videoButton.click();
  await p.getByText(/이어보기/).click();
  await watch.waitFor({ state: 'visible' });
  await p.waitForFunction(() => {
    const video = document.getElementById('video');
    return !video.paused && video.currentTime > 0;
  });
  assert.equal(state.app, 'nas-play');
  serverDown = true;
  await p.locator('#offlineBanner').waitFor({ state: 'visible', timeout: 6000 });
  assert.equal(await watch.isHidden(), true);
  const stateCountBeforeReconnect = statePayloads.length;
  serverDown = false;
  await p.locator('#offlineBanner').waitFor({ state: 'hidden', timeout: 6000 });
  assert.equal(state.app, 'nas');
  assert.ok(statePayloads.slice(stateCountBeforeReconnect).some((b) => b.playing === false && b.playId === 'p-2'));
  await keyboard.press('Escape');
  await folderHeading.waitFor();
  await keyboard.press('Escape');
  await p.locator('.channel.youtube').waitFor();
  assert.equal(await p.locator('body').evaluate((el) => el.scrollHeight), 1080);
  await p.screenshot({ path: resolve('.local/tv-installed-1080.png') });
  assert.deepEqual(errors, []);
  console.log(
    '패키지 file:// · 1920×1080 · 공개용 아트워크, 재연결 복구, tvCanControl 제어 가드, 전체 앱 선승인, 오프라인 우회 차단, 이어보기 선택, body 포커스 복구 확인 (모의 서버와 Luna)'
  );
} finally {
  try {
    for (const route of streamRoutes) await route.abort('aborted');
  } finally {
    await browser.close();
  }
}
