import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { start, launcherOrigin } from '../server/app.js';
test('SJ8570 Chrome 38의 정확한 앱 출처만 기기 전용 리스너에서 처리한다', () => {
  const id = 'file://com.private.onair';
  assert.ok(launcherOrigin(id, true, true));
  for (const origin of [id + '.c2',id + '.other',id + '/', 'file://other','https://com.private.onair']) {
    assert.equal(launcherOrigin(origin, true, true),false);
  }
  assert.equal(launcherOrigin(id,false,true),false);
  assert.equal(launcherOrigin(id,true,'C2_TEST'),false);
  assert.equal(launcherOrigin(id,true,false),false);
  for (const origin of ['null','file://','file:']) assert.ok(launcherOrigin(origin,true,true));
});
// Only tests supply an in-memory, armed SJ8570. No device is contacted.
const simulatedTV = {
  host: '192.168.1.53',
  arm: true,
  connect: () => ({
    info: { online: true, armed: true, current: 'com.private.onair', model: '75SJ8570', apps: [] },
    stop() {},
    async effects() { return { state: 'acked' }; },
  }),
};
test('실사용 모드는 첫 등록 후 부모만 승인 가능하고 TV는 허가한 영상만 요청한다', async (t) => {
  const noon = Date.parse('2026-12-21T12:00:00+09:00');
  t.mock.method(Date, 'now', () => noon);
  const dir = mkdtempSync(join(tmpdir(), 'onair-')),
    root = join(dir, 'source');
  mkdirSync(root);
  mkdirSync(join(root, 'A'));
  writeFileSync(join(root, 'A', 'a.mp4'), 'abcdefg');
  const app = await start({ dir: join(dir, 'data'), root, port: 0, ...simulatedTV });
  t.after(async () => {
    await app.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  let cookie = '';
  async function call(action, data = {}, tv = '') {
    const r = await fetch(app.url + '/api/' + action, {
      method: 'POST',
      body: JSON.stringify(data),
      headers: { 'Content-Type': 'application/json', 'x-onair': '1', cookie: tv ? '' : cookie, 'x-tv': tv },
    });
    if (r.headers.has('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
    return { code: r.status, ...(await r.json()) };
  }
  assert.equal((await call('state')).code, 401);
  const setup = { mom: 'a-random-test-word', dad: 'another-long-word', user: 'dad' };
  assert.equal((await call('setup', setup)).code, 200);
  assert.notEqual((await call('setup', setup)).code, 200);
  const pin = (await call('pair')).pin;
  const tv = (await call('join', { pin })).key;
  assert.ok(tv);
  const appPost = (action, key) =>
    fetch(app.url + '/api/' + action, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-onair': '1', 'x-tv': key, origin: 'null' },
      body: '{}',
    });
  const status = await appPost('state', tv);
  assert.equal(status.headers.get('access-control-allow-origin'), 'null');
  assert.equal(status.status, 200);
  const tvView = await status.json();
  assert.equal(tvView.policy, undefined);
  assert.equal(tvView.usage, undefined);
  assert.equal(tvView.days, undefined);
  assert.notEqual((await appPost('approve', tv)).status, 200);
  assert.notEqual((await appPost('state', 'bad')).status, 200);
  assert.equal((await call('install', { confirm: true })).code, 400);
  assert.notEqual((await call('join', { pin })).code, 200);
  assert.notEqual((await call('approve', { minutes: 30 }, tv)).code, 200);
  assert.notEqual((await call('sim', { app: 'off' })).code, 200);
  assert.notEqual((await call('media', {}, tv)).code, 200);
  assert.equal((await call('select', { path: 'A' })).code, 200);
  // My Video도 최초 실행 전 부모 승인 필요
  assert.notEqual((await call('media', {}, tv)).code, 200);
  assert.notEqual((await call('play', { path: 'a.mp4' }, tv)).code, 200);
  // 위조된 요청 대상 차단
  assert.equal((await call('request', { target: 'app:evil.unregistered' }, tv)).code, 400);
  assert.equal((await call('request', { target: 'web:https://evil.example/' }, tv)).code, 400);
  // My Video 요청 -> 부모 승인 후 목록·재생·구간 스트림 허용 (TV 응답에 요청 id 미노출)
  const tvReq = await call('request', { target: 'nas' }, tv);
  assert.equal(tvReq.code, 200);
  assert.equal(tvReq.requests[0].id, undefined);
  const parentState = await call('state');
  assert.equal(parentState.requests[0].target, 'nas');
  assert.equal((await call('approve', { id: parentState.requests[0].id, minutes: 20 })).code, 200);
  assert.equal((await call('media', {}, tv)).code, 200);
  const { url, fastStream, speedStream } = await call('play', { path: 'a.mp4' }, tv);
  assert.equal(speedStream, false);
  assert.equal(fastStream, false);
  for (const suffix of ['/11/fast.mp4?at=0','/13/index.m3u8','/15/0.ts']) {
    const retired = await fetch(app.url + url + suffix);
    assert.ok(retired.status >= 400 && retired.status < 500);
  }
  assert.equal(await (await fetch(app.url + url)).text(), 'abcdefg');
  const r = await fetch(app.url + url, { headers: { range: 'bytes=1-3' } });
  assert.equal(r.status, 206);
  assert.equal(await r.text(), 'bcd');
  assert.notEqual((await call('play', { path: '../b.mp4' }, tv)).code, 200);
  // 부모가 종료(stop)하면 기존 TV 스트림 티켓도 즉시 무효화
  const afterPlay = await call('state');
  assert.equal((await call('stop', { rev: afterPlay.rev })).code, 200);
  assert.notEqual((await fetch(app.url + url)).status, 200);
  // unpair는 stop과 분리하여 살아있는 새 티켓을 발급한 상태에서 독립 무효화 검증
  const beforeRegrant = await call('state');
  assert.equal((await call('grant', { rev: beforeRegrant.rev, minutes: 10, target: 'nas' })).code, 200);
  const { url: liveUrl } = await call('play', { path: 'a.mp4' }, tv);
  const liveStream = await fetch(app.url + liveUrl, { headers: { range: 'bytes=0-2' } });
  assert.equal(liveStream.status, 206);
  assert.equal(await liveStream.text(), 'abc');
  assert.equal((await call('unpair')).code, 200);
  assert.notEqual((await call('media', {}, tv)).code, 200);
  assert.notEqual((await fetch(app.url + liveUrl)).status, 200);
  // Public artwork and MIME checks.
  for (const [asset, type] of [
    ['/tv/scenes/day.png', 'image/png'],
    ['/tv/scenes/night.png', 'image/png'],
    ['/tv/scenes/twilight.png', 'image/png'],
    ['/tv/scenes/cloud.png', 'image/png'],
    ['/tv/scenes/rain.png', 'image/png'],
    ['/tv/scenes/snow.png', 'image/png'],
    ['/tv/scenes/youtube.png', 'image/png'],
    ['/tv/scenes/netflix.png', 'image/png'],
    ['/tv/scenes/coupang.png', 'image/png'],
    ['/tv/scenes/plex.png', 'image/png'],
    ['/tv/scenes/nas.png', 'image/png'],
    ['/tv/art/youtube.png', 'image/png'],
    ['/tv/art/netflix.png', 'image/png'],
    ['/tv/art/coupang.webp', 'image/webp'],
    ['/tv/art/plex.png', 'image/png'],
    ['/tv/art/nas.png', 'image/png'],
    ['/tv/art/library.png', 'image/png'],
    ['/tv/art/variety.png', 'image/png'],
    ['/tv/art/movie-shelf.png', 'image/png'],
    ['/tv/art/collector.png', 'image/png'],
    ['/tv/art/cinema.png', 'image/png'],
    ['/tv/art/covers.png', 'image/png'],
    ['/tv/mytv-80.png', 'image/png'],
  ]) {
    const res = await fetch(app.url + asset);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), type);
  }
});
test('부모 로그인, 정책과 폴더는 재시작해도 보존되며 이전 브라우저 세션은 만료', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'onair-save-')),
    root = join(dir, 'source');
  mkdirSync(root);
  mkdirSync(join(root, '가족'));
  const opts = { dir: join(dir, 'data'), root, port: 0 };
  let server = await start(opts),
    cookie = '';
  t.after(async () => {
    await server.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  async function post(op, payload = {}) {
    const r = await fetch(server.url + '/api/' + op, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-onair': '1', cookie },
      body: JSON.stringify(payload),
    });
    if (r.headers.has('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
    return { ...(await r.json()), status: r.status };
  }
  const dad = 'random-test-credential';
  await post('setup', { mom: 'other-random-test', dad, user: 'mom' });
  const state = await post('state');
  await post('policy', { ...state.policy, weekend: 77 });
  await post('select', { path: '가족' });
  await server.stop();
  server = await start(opts);
  assert.equal((await post('state')).status, 401);
  assert.equal((await post('login', { user: 'dad', password: dad })).status, 200);
  const loaded = await post('state');
  assert.equal(loaded.folder, '가족');
  assert.equal(loaded.policy.weekend, 77);
  assert.equal(loaded.user, 'dad');
});
test('My Video 재생·일시정지/재개·중복/역전 stopped 격리·로딩중 위치 보존·단절 만료 및 복귀 즉시 해소', async (t) => {
  let fakeNow = Date.parse('2026-12-21T12:00:00+09:00');
  t.mock.method(Date, 'now', () => fakeNow);
  const dir = mkdtempSync(join(tmpdir(), 'onair-mv-')),
    root = join(dir, 'source');
  mkdirSync(root);
  mkdirSync(join(root, 'A'));
  writeFileSync(join(root, 'A', 'a.mp4'), '0123456789');
  const writes = [];
  const app = await start({ dir: join(dir, 'data'), root, port: 0, ...simulatedTV,
    connect: () => ({...simulatedTV.connect(), async effects(list) {
      writes.push(...list);
      return {state:'acked'};
    }})
  });
  t.after(async () => {
    await app.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  let cookie = '';
  async function call(action, data = {}, tv = '') {
    const r = await fetch(app.url + '/api/' + action, {
      method: 'POST',
      body: JSON.stringify(data),
      headers: { 'Content-Type': 'application/json', 'x-onair': '1', cookie: tv ? '' : cookie, 'x-tv': tv },
    });
    if (r.headers.has('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
    return { code: r.status, ...(await r.json()) };
  }
  await call('setup', { mom: 'a-random-test-word', dad: 'another-long-word', user: 'dad' });
  const pin = (await call('pair')).pin;
  const tv = (await call('join', { pin })).key;
  await call('select', { path: 'A' });
  const s0 = await call('state');
  await call('grant', { rev: s0.rev, minutes: 20, target: 'nas' });
  // 1) 재생 시작 -> 위치 125초 저장 -> 로딩 중 뒤로가기(at 생략 + stopped:true) 시 위치 0 덮어쓰기 금지
  const play1 = await call('play', { path: 'a.mp4' }, tv);
  assert.equal(play1.code, 200);
  assert.ok(play1.playId);
  assert.equal(play1.app, 'nas-play');
  assert.equal((await call('position', { path: 'a.mp4', at: 125, playing: true, playId: play1.playId }, tv)).code, 200);
  const firstStop = await call('position', { path: 'a.mp4', stopped: true, playId: play1.playId }, tv);
  assert.equal(firstStop.code, 200, firstStop.error);
  const afterStop1 = await call('state');
  assert.equal(afterStop1.app, 'nas');
  const media1 = await call('media', {}, tv);
  assert.equal(media1.items[0].position, 125);
  // 2) 일시정지/복귀 후 서버 승인 재개(resume:true) -> nas-play 복원 및 B형 차감 동작
  const resumed = await call(
    'position',
    { path: 'a.mp4', playing: true, resume: true, playId: play1.playId },
    tv
  );
  assert.equal(resumed.code, 200);
  assert.equal(resumed.playing, true);
  assert.equal(resumed.app, 'nas-play');
  assert.ok(resumed.playId && resumed.playId !== play1.playId);
  fakeNow += 5000;
  const hb = await call('position', { path: 'a.mp4', at: 130, playing: true, playId: resumed.playId }, tv);
  assert.equal(hb.code, 200);
  assert.equal(hb.app, 'nas-play');
  // A second idle preview, an unscoped stop and an old resume cannot take over.
  await call('position', { stopped: true, tv: true });
  await call('state', { playing: false }, tv);
  await call('position', { path: 'a.mp4', at: 22 });
  assert.equal((await call('position', {
    path: 'a.mp4', at: 8, playing: true, resume: true, playId: play1.playId,
  }, tv)).code, 400);
  // 3) 이전 play1의 지연 stopped 응답이 새 세션(resumed.playId)과 위치(130)를 망가뜨리지 않음
  assert.equal(
    (await call('position', { path: 'a.mp4', at: 10, stopped: true, playId: play1.playId }, tv)).code,
    200
  );
  const stillPlaying = await call('state');
  assert.equal(stillPlaying.app, 'nas-play');
  assert.equal((await call('media', {}, tv)).items[0].position, 130);
  // 4) 네트워크 단절로 최신 재생 신호가 8초 이상 사라지면 서버가 nas-play 자동 해제, 차감 오차 ≤8초, close/off 미발행
  const beforeDrop = await call('state');
  fakeNow += 60000;
  const afterDrop = await call('state');
  assert.equal(afterDrop.app, 'nas');
  assert.equal(afterDrop.pending, false);
  assert.equal(afterDrop.shutdown, null);
  assert.ok(beforeDrop.left - afterDrop.left <= 9 && beforeDrop.left - afterDrop.left >= 7);
  // 만료된 뒤 일반 heartbeat는 거부됨(resume 재확인 없이 재개 불가)
  const staleHb = await call('position', { path: 'a.mp4', playing: true, playId: resumed.playId }, tv);
  assert.equal(staleHb.code, 400);
  // 5) 단절 후 TV가 복귀해 멈춘 상태(playing:false)를 알리면 8초 전이라도 nas-play 즉시 해소
  const play3 = await call('play', { path: 'a.mp4' }, tv);
  assert.equal((await call('state')).app, 'nas-play');
  fakeNow += 2000;
  const recovered = await call('state', { playing: false, playId: play3.playId }, tv);
  assert.equal(recovered.code, 200);
  assert.equal(recovered.app, 'nas');
  assert.equal((await call('state')).app, 'nas');
  await call('position', { path: 'a.mp4', at: 45, stopped: true, playId: play3.playId }, tv);
  await call('position', { path: 'a.mp4', at: 3, stopped: true, playId: play1.playId }, tv);
  assert.equal((await call('media', {}, tv)).items[0].position, 45);
  assert.equal((await call('position', {
    path: 'a.mp4', at: 5, playing: true, playId: play3.playId,
  }, tv)).code, 400);
  assert.equal((await call('media', {}, tv)).items[0].position, 45);
  // 6) SJ8570 시간 만료는 재생 권한만 회수한다. MyTV 앱을 닫거나 TV를 끄지 않는다.
  await call('stop', {rev:(await call('state')).rev});
  await call('grant', {rev:(await call('state')).rev,minutes:1});
  const last = await call('play',{path:'a.mp4'},tv);
  assert.ok(last.playId);
  writes.length = 0;
  for (let i=1;i<12;i++) {
    fakeNow+=5000;
    assert.equal((await call('position',{path:'a.mp4',playing:true,playId:last.playId,at:i*5},tv)).code,200);
  }
  fakeNow+=5000;
  const expired = await call('state');
  assert.equal(expired.app,'nas');
  assert.equal(expired.credit,0);
  assert.equal(expired.pending,false);
  assert.deepEqual(writes,[]);
  assert.notEqual((await fetch(app.url+last.url)).status,200);
});
