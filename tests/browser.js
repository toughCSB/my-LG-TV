import { chromium } from 'playwright-core';
import { start } from '../server/app.js';
import path from 'node:path';
import assert from 'node:assert/strict';
import { testHome } from './home.js';
const local = path.resolve('.local');
let weather;
const app = await start({ port: 0, dir: path.join(local, 'ui-demo'), demo: true, weather: () => weather });
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', headless: true });
try {
  const errors = [];
  async function page(width, height) {
    const p = await browser.newPage({ viewport: { width, height } });
    p.setDefaultTimeout(5000);
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('console', (e) => {
      if (e.type() === 'error' || e.text().includes('not found')) errors.push(e.text().slice(0, 180));
    });
    return p;
  }
  await testHome(await page(1920, 1080), app.url, (w) => { weather = w; });
  const pc = await page(1420, 990),
    galaxy = await page(384, 854),
    galaxy360 = await page(360, 800),
    tv = await page(1600, 900);
  const button = (p, id) =>
    p
      .locator('[data-act="' + id + '"]')
      .first()
      .click();

  const capture = async (p, name) => {
    await p.evaluate(() => document.fonts.ready);
    await p.screenshot({
      path: path.join(local, name + '.png'),
      fullPage: name === 'desktop' || name === 'launcher',
    });
  };
  const fits = async (p) =>
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await Promise.all([
    pc.goto(app.url),
    galaxy.goto(app.url),
    galaxy360.goto(app.url),
    tv.goto(app.url + '/tv/'),
  ]);
  await pc.locator('#incoming').getByText('TV 시청 30분 요청', {exact:true}).waitFor();
  assert.equal(await pc.locator('.notice-banner').count(), 0);
  await tv.getByRole('button',{name:'승인 대기 중',exact:true}).waitFor();
  await button(galaxy, 'profile');
  await button(galaxy, 'switch');
  await galaxy.getByText('엄마', { exact: true }).first().waitFor({ state: 'attached' });
  // 모바일에서 대기 요청이 있을 때 요청 카드가 Hero보다 최상단에 배치됨
  const mobileOrderOk = await galaxy.evaluate(() => {
    const req = document.querySelector('.request.has-request');
    const hero = document.querySelector('.hero');
    return !!req && !!hero && req.getBoundingClientRect().top < hero.getBoundingClientRect().top;
  });
  assert.ok(mobileOrderOk, '모바일 요청 카드가 Hero보다 위에 표시되어야 함');
  // 앱 아트워크 5종 (4앱 + DS923+ My Video) 로드 검증 (TV & 부모 양쪽)
  for (const asset of [
    '/tv/orbit.png',
    '/tv/scenes/day.png',
    '/tv/scenes/night.png',
    '/tv/scenes/twilight.png',
    '/tv/scenes/cloud.png',
    '/tv/scenes/rain.png',
    '/tv/scenes/snow.png',
    '/tv/scenes/youtube.png',
    '/tv/scenes/netflix.png',
    '/tv/scenes/coupang.png',
    '/tv/scenes/plex.png',
    '/tv/scenes/nas.png',
    '/tv/art/youtube.png',
    '/tv/art/netflix.png',
    '/tv/art/coupang.webp',
    '/tv/art/plex.png',
    '/tv/art/nas.png',
    '/tv/art/library.png',
    '/tv/art/variety.png',
    '/tv/art/movie-shelf.png',
    '/tv/art/collector.png',
    '/tv/art/cinema.png',
    '/tv/art/covers.png',
    '/tv/mytv-80.png',
  ]) {
    assert.equal((await tv.request.get(app.url + asset)).status(), 200);
  }
  const tvArtOk = await tv.evaluate(() =>
    Array.from(document.querySelectorAll('.channel img')).every((img) => img.complete && img.naturalWidth > 0)
  );
  const webArtOk = await pc.evaluate(() =>
    Array.from(document.querySelectorAll('.station img')).every((img) => img.complete && img.naturalWidth > 0)
  );
  assert.ok(tvArtOk, 'TV 앱 공개용 아트워크 이미지 로드 실패');
  assert.ok(webArtOk, '부모 화면 공개용 아트워크 이미지 로드 실패');
  await capture(pc, 'desktop');
  await capture(galaxy, 'mobile');
  await capture(galaxy360, 'mobile-360');
  await capture(tv, 'launcher');
  await fits(galaxy);
  await fits(galaxy360);
  await fits(tv);
  assert.equal(await tv.evaluate(() => document.documentElement.scrollHeight), 900);
  assert.equal(await tv.locator('.channel').count(), 5);
  assert.equal(await tv.locator('.channel:focus').getAttribute('data-v'), 'youtube');
  assert.ok(await tv.locator('.channel.nas').getByText('My Video').isVisible());

  // 1) 엄마(galaxy)가 YouTube 30분 최초 승인 -> TV에서 실행 -> 10분 경과 -> 20분 잔여
  await button(galaxy, 'quickApprove');
  await pc.locator('#counter').filter({hasText:'30:00'}).waitFor();
  await tv.getByText(/YouTube 열기/).waitFor();
  await tv.keyboard.press('Enter');
  await pc.getByText('시청 중', { exact: true }).waitFor();
  await button(pc, 'skip');
  await pc.locator('[data-act="sim"][data-v="nas"]').click();
  await pc.getByText('일시 정지', { exact: true }).waitFor();

  // The first TV approval covers every subsequent app, without a second phone action.
  for (const [i,key] of ['netflix','coupang','plex'].entries()) {
    await tv.keyboard.press('ArrowRight');
    assert.equal(await tv.locator('.channel:focus').getAttribute('data-v'),key);
    await tv.keyboard.press('Enter');
    await pc.locator('.logo-' + key).getByText('실행 중').waitFor();
    const observed=await pc.evaluate(()=>api('state'));
    assert.equal(observed.requests.length,0);
    assert.ok(observed.credit <= 1200 && observed.credit >= 1180);
    await pc.locator('[data-act="sim"][data-v="nas"]').click();
    await pc.getByText('일시 정지',{exact:true}).waitFor();
  }
  console.log('TV 한 번 승인 뒤 YouTube, 넷플릭스, 쿠팡플레이, Plex 연속 실행 확인');
  // 5) NAS 폴더 탐색(일시 정지) 중 10분 경과해도 20분 잔여 유지 -> YouTube 복귀 후 20분 소진 종료
  await pc.locator('[data-act="sim"][data-v="nas"]').click();
  await pc.getByText('일시 정지', { exact: true }).waitFor();
  await button(pc, 'skip');
  const left = await pc.locator('#counter').innerText();
  assert.match(left, /^(19:4[5-9]|19:5[0-9]|20:00)$/);
  await pc.locator('[data-act="sim"][data-v="youtube"]').click();
  await button(pc, 'skip');
  await button(pc, 'skip');
  await pc.getByText('시청 시간 만료 · MyTV 복귀', {exact:true}).waitFor();
  assert.equal(await pc.getByText('전원 끄기 명령', {exact:true}).count(),0);
  console.log('두 브라우저 승인, 리모컨 실행, NAS 잔여', left, '종료 확인');

  // 6) 관리 화면에서 폴더 교체 및 MP4 재생, My Video 선승인 후 TV 재생 및 진행바 HUD 확인
  await pc.locator('a[href="#media"]').click();
  await button(pc, 'folders');
  await pc.getByText('짧은 영상', { exact: true }).click();
  await button(pc, 'select');
  await pc.getByText('테스트 영상 2.mp4', { exact: false }).first().waitFor();
  await button(pc, 'play');
  await pc.waitForFunction(() => document.querySelector('video')?.currentTime > 0);
  await pc.keyboard.press('Escape');
  await pc.locator('a[href="#home"]').click();
  // Demo intentionally retains a 60-minute schedule. Only 15 remain after 15 + 30 minutes.
  const grantable = await pc.evaluate(async () => (await api('state')).maxMinutes);
  assert.equal(grantable,15);
  await pc.locator('[data-act=give][data-v="15"]').click();
  await pc.locator('.logo-nas').getByText('승인됨').waitFor();
  await tv.locator('.channel.nas .badge.approved').waitFor();
  await tv.locator('.channel.nas').click();
  await tv.getByRole('button',{name:/테스트 영상 2/}).click();
  await tv.waitForFunction(() => document.querySelector('video')?.currentTime > 0);
  assert.ok(await tv.locator('#watchBar').isVisible());
  const playingState = await pc.evaluate(() =>
    fetch('/api/state', {
      method: 'POST',
      headers: { 'X-OnAir': '1', 'Content-Type': 'application/json' },
      body: '{}',
    }).then((r) => r.json())
  );
  assert.equal(playingState.app, 'nas-play');
  // 일시 정지 시 서버가 nas-play에서 빠져 차감을 멈추고, 확인 키 재개 시 서버 승인 후 다시 nas-play 복원
  await tv.keyboard.press('Enter');
  await tv.waitForFunction(() => document.querySelector('video')?.paused === true);
  await pc.getByText('일시 정지', { exact: true }).waitFor();
  await tv.keyboard.press('Enter');
  await tv.waitForFunction(() => document.querySelector('video')?.paused === false);
  await pc.getByText('My Video (재생 중)').first().waitFor();
  await tv.keyboard.press('Escape');
  await tv.waitForFunction(() => document.getElementById('watch')?.hidden === true);
  console.log('관리 화면 폴더 교체, My Video 선승인 후 TV MP4 재생·일시정지/재개 동기화·진행바 HUD 확인');

  // 7) 모바일(384px/360px) 5개 메뉴 가로 넘침 없음 + 앱 관리 탭 5개 앱 통합 승인 + 설정 준비 점검 + pinAuto 차단 확인
  for (const dest of ['apps', 'settings', 'history', 'media', 'home']) {
    await galaxy.locator('.nav a[href="#' + dest + '"]').click();
    await galaxy360.locator('.nav a[href="#' + dest + '"]').click();
    await galaxy.waitForTimeout(140);
    await fits(galaxy);
    await fits(galaxy360);
    if (dest === 'apps') {
      await tv.keyboard.press('Escape');
      await tv.locator('.channel').first().waitFor();
      assert.equal(await galaxy.locator('.stations .station-wrap').count(), 5);
      assert.equal(await galaxy.locator('.stations [data-act=grantTarget],.stations [data-act=denyTarget]').count(),0);
      await galaxy.getByRole('button', { name: 'Plex 앞에 두기' }).click();
      await tv.waitForFunction(() => document.querySelector('.channel').dataset.v === 'plex');
      await galaxy.getByRole('button', { name: 'Plex 우선 해제' }).click();
      await tv.waitForFunction(() => document.querySelector('.channel').dataset.v === 'youtube');
      await capture(galaxy, 'apps');
      await button(galaxy, 'package');
      await galaxy.getByText(/SHA-256/).waitFor();
      assert.equal(await galaxy.locator('[data-act="install"]').count(), 0);
      await galaxy.keyboard.press('Escape');
    }
    if (dest === 'settings') {
      await galaxy.getByRole('heading', { name: '운영 준비 점검' }).waitFor();
      await galaxy.getByText(/체험 화면은 이 PC에서만/).waitFor();
      assert.equal(await galaxy.locator('[data-act="copyWifi"]').count(), 0);
      assert.equal(await galaxy.locator('input[name=pinAuto]:enabled').count(), 0);
      assert.equal((await galaxy.evaluate(()=>api('state'))).policy.pinAuto, false);
      await capture(galaxy, 'settings');
      // The demo's 15-minute seed plus the first session spent 45 minutes. The new grant holds the rest.
      assert.equal(await galaxy.evaluate(async () => (await api('state')).extraMinutes), 0);
      assert.equal(await galaxy.locator('#rules').isVisible(),false);
      await galaxy.locator('.rules-fold summary').click();
      await galaxy.locator('input[name=weekday]').fill('90');
      await galaxy.locator('input[name=weekend]').fill('95');
      await galaxy.locator('#rules button[type=submit],#rules button:not([type])').first().click();
      await galaxy.getByText('시청 규칙을 저장했습니다.').waitFor();
    }
  }
  console.log('TV MP4 재생, 384px/360px 5개 메뉴 가로 넘침 없음, 앱 관리 5개 앱 통합 승인, 운영 준비 점검 확인');
  await tv.locator('.channel').first().waitFor();
  await galaxy.locator('.nav a[href="#settings"]').click();
  const timerButton = tv.locator('[data-op="time"]');
  await tv.getByRole('button', { name: /시간 추가 요청/ }).waitFor();
  const beforeExtra = await galaxy.evaluate(async () => (await api('state')).left);
  await timerButton.click();
  await galaxy.locator('#incoming').getByText(/시청 시간 10분 추가 요청/).waitFor();
  await fits(galaxy);
  await capture(galaxy, 'extension-notice');
  await capture(tv, 'tv-extension');
  await galaxy.locator('#incoming [data-act=quickApprove]').click();
  await galaxy.locator('#incoming .decision').waitFor({ state: 'detached' });
  const afterExtra = await galaxy.evaluate(async () => (await api('state')).left);
  assert.ok(afterExtra >= beforeExtra + 596 && afterExtra <= beforeExtra + 600);
  await tv.getByRole('button', { name: /시간 추가 요청/ }).waitFor();
  await timerButton.click();
  await galaxy.locator('#incoming [data-act=hideRequest]').click();
  await button(galaxy, 'bell');
  await galaxy.locator('#modal [data-act=quickDeny]').click();
  await galaxy.locator('#modal').waitFor({ state: 'hidden' });
  await tv.getByRole('button', { name: /시간 추가 요청/ }).waitFor();
  console.log('TV 연장 요청 → 부모폰 설정 화면 알림 → 한 번 승인 및 종 모양에서 거절 확인');
  // 8) 전경 미확인(current 빈 값) 시 부모 UI가 실행·리모컨을 실행 불가로 차단 표시하는지 검증
  const blockedUi = await page(1280, 800);
  await blockedUi.route('**/api/events', route => route.fulfill({status:204}));
  await blockedUi.route('**/api/account', (route) => route.fulfill({ json: { demo: false, user: 'mom', setup: false } }));
  await blockedUi.route('**/api/state', (route) =>
    route.fulfill({
      json: {
        demo: false,
        user: 'mom',
        rev: 1,
        now: Date.now(),
        app: 'offline',
        watching: false,
        used: 0,
        left: 1200,
        credit: 1200,
        cap: 3600,
        reason: '',
        policy: { mode: 'B', grant: 30, weekday: 60, weekend: 120, from: '07:00', to: '21:00', continuous: 0, rest: 10, pinAuto: false },
        asked: null,
        requests: [],
        approved: ['youtube','netflix','coupang','plex','nas'],
        unified:true,
        denied: [],
        blocked: false,
        until: 0,
        events: [],
        pending: false,
        shutdown: null,
        days: {},
        favorites: [],
        books: [],
        folder: '가족 영상',
        root: true,
        tvPaired: true,
        notifications: 0,
        canPush: false,
        youtubeId: 'youtube.leanback.v4',
        config: { hasHost: true, hasRoot: true, hasOrigin: false, hasTvBind: false, armConfigured: true, wakeLauncher: false, installConfigured: false },
        device: {
          online: true,
          armed: true,
          model: '75SJ8570',
          current: '',
          status: '전경 미확인',
          apps: [{ id: 'youtube.leanback.v4', name: 'YouTube' }],
        },
      },
    })
  );
  await blockedUi.goto(app.url);
  await blockedUi.getByText('전경 미확인 · 실행 불가').waitFor();
  const launchBtn = blockedUi.getByRole('button', { name: 'YouTube 실행 불가' }).first();
  assert.equal(await launchBtn.isDisabled(), true);
  const remoteBtn = blockedUi.getByRole('button', { name: '리모컨 실행 불가' }).first();
  assert.equal(await remoteBtn.isDisabled(), true);
  await blockedUi.close();
  // Simulate the HTTPS address in Chrome without opening any network listener.
  const origin = 'https://onair.family.test:8443';
  const phone = await page(360, 800);
  const snapshot = await galaxy.evaluate(() => api('state'));
  snapshot.config.hasOrigin = true;
  snapshot.demo = false;
  let account = { local: true, setup: true };
  const qr = 'Q'.repeat(43);
  let phoneLogins = 0;
  await phone.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text) => { window.copiedAddress = text; } },
    });
  });
  // Include the service worker's independent request for /sw.js.
  await phone.context().route(origin + '/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/events') return route.fulfill({status:204});
    if (path === '/api/account') return route.fulfill({ json: account });
    if (path === '/api/login') {
      const payload = route.request().postDataJSON();
      assert.equal(phone.url().includes('#register='), false);
      assert.deepEqual(payload, phoneLogins === 0 ? { user: 'dad', pin: '0042' } : { user: 'mom', qr });
      phoneLogins++;
      account.user = payload.user;
      snapshot.user = payload.user;
      return route.fulfill({ json: {} });
    }
    if (path === '/api/state') return route.fulfill({ json: snapshot });
    const response = await phone.request.get(app.url + path);
    return route.fulfill({ response });
  });
  await phone.goto(origin + '/');
  await phone.getByText('보호자 등록 대기 중').waitFor();
  assert.equal(await phone.locator('#setup').count(), 0);
  account = { setup: false, phoneLogin: true, user: null };
  await phone.reload();
  await phone.getByText('부모 휴대폰 등록').waitFor();
  await fits(phone);
  await capture(phone, 'phone-register');
  await phone.locator('input[name=user][value=dad]').check();
  await phone.locator('input[name=pin]').fill('0042');
  await phone.getByRole('button', { name: '이 휴대폰 등록' }).click();
  await phone.locator('[data-act=profile]').first().waitFor();
  assert.equal(phoneLogins, 1);
  await phone.reload();
  await phone.locator('[data-act=profile]').first().waitFor();
  assert.equal(await phone.locator('#login').count(), 0);
  account.user = null;
  await phone.goto(origin + '/?start=1#register=mom.' + qr);
  await phone.locator('[data-act=profile]').first().waitFor();
  assert.equal(phoneLogins, 2);
  assert.equal(phone.url(), origin + '/');
  await phone.goto(origin + '/?ignored=1#settings');
  await phone.getByText(origin + '/', { exact: true }).waitFor();
  await phone.waitForFunction(() => navigator.serviceWorker.getRegistration().then((r) => !!r?.active));
  await button(phone, 'copyWifi');
  assert.equal(await phone.evaluate(() => window.copiedAddress), origin + '/');
  await fits(phone);
  await capture(phone, 'wifi-settings');
  const direct = 'http://192.168.50.10:4382';
  const testToken = 'D'.repeat(43);
  snapshot.config.hasOrigin = false;
  snapshot.config.homeWifi = true;
  let registrations = 0, registrationEnded = false;
  await phone.context().route(direct + '/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const known = !registrationEnded && req.headers()['x-onair-device'] === testToken;
    if (path === '/api/events') {
      assert.equal(known,true);
      return route.fulfill({status:204});
    }
    if (path === '/api/account') return route.fulfill({ json: { phoneLogin: true, user: known ? 'mom' : null } });
    if (path === '/api/login') {
      assert.deepEqual(req.postDataJSON(), { user: 'mom', qr });
      registrations++;
      return route.fulfill({ json: { deviceToken: testToken } });
    }
    if (path === '/api/state') {
      if (registrationEnded) return route.fulfill({status:400, body:''});
      assert.equal(known, true);
      return route.fulfill({ json: snapshot });
    }
    return route.fulfill({ response: await phone.request.get(app.url + path) });
  });
  await phone.goto(direct + '/#register=mom.' + qr);
  await phone.locator('[data-act=profile]').first().waitFor();
  assert.equal(phone.url(), direct + '/');
  await phone.reload();
  await phone.locator('[data-act=profile]').first().waitFor();
  assert.equal(registrations, 1);
  await phone.goto(direct + '/#settings');
  await phone.getByText(direct + '/', { exact: true }).waitFor();
  await phone.getByText('화면에서 확인', { exact: true }).waitFor();
  await fits(phone);
  await capture(phone, 'phone-direct');
  registrationEnded = true;
  await phone.locator('#login').waitFor();
  await phone.getByText('이 휴대폰은 등록이 필요해요.').waitFor();
  assert.equal(await phone.locator('[data-act=profile]').count(),0);
  assert.equal(registrations,1);
  // Playwright reports the deliberately simulated HTTP 400 on the console.
  assert.equal(errors.filter(e=>e.includes('400')).length,1);
  errors.splice(errors.findIndex(e=>e.includes('400')),1);
  await phone.close();
  console.log('집 Wi-Fi 직접 연결, QR·4자리 번호 등록, 다시 열 때 자동 접속 확인');
  console.log('집 Wi-Fi 접속 안내, HTTPS 주소만 복사, 체험 주소 공유 방지, 360px 화면 확인');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await app.stop();
}
