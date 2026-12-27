import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clock, act, view, resolveShutdown } from '../server/time.js';
import { controllable } from '../server/tv.js';
const t = Date.parse('2026-12-21T12:00:00+09:00'),
  m = 60000;
function ready(policy = {}, at = t) {
  const c = clock(at);
  act(c, 'policy', { ...c.policy, ...policy }, at);
  act(c, 'grant', { minutes: 30, rev: c.rev }, at);
  return c;
}
const src = (s, app, minutes) => act(s, 'source', { app }, t + minutes * m);
test('시간 추가는 통합 시간만 1회 늘리고 앱 승인·사용량을 유지', () => {
  const s = ready();
  src(s, 'youtube', 0);
  const ask = act(s, 'request', { kind: 'extend' }, t + 5 * m);
  const again = act(s, 'request', { kind: 'extend' }, t + 5 * m);
  assert.deepEqual(ask.effects, ['notify']);
  assert.deepEqual(again.effects, []);
  assert.equal(ask.id, again.id);
  assert.throws(() => act(s,'request',{target:'netflix'},t+5*m));
  assert.equal(view(s).left, 25 * 60);
  act(s, 'approve', { id: ask.id, minutes: 999 }, t + 5 * m);
  assert.equal(view(s).left, 35 * 60);
  assert.equal(view(s).used, 300);
  assert.ok(view(s).unified && view(s).approved.includes('nas'));
  assert.throws(() => act(s, 'approve', { id: ask.id }, t + 5 * m));
  assert.deepEqual(src(s, 'netflix', 5).effects, []);
  assert.equal(view(s).left, 35 * 60);
  assert.equal(view(s).unified, true);
  const denied = act(s, 'request', { kind: 'extend' }, t + 5 * m);
  act(s, 'deny', { id: denied.id }, t + 5 * m);
  assert.deepEqual(s.denied, []);
  assert.equal(view(s).left, 35 * 60);
});
test('요청한 연장 시간은 하루·연속·종료 시각 이내이며 만료·수동 조정 후 재승인 불가', () => {
  const request = (s) => act(s, 'request', { kind: 'extend' }, t);
  assert.throws(() => request(clock(t)));
  assert.throws(() => request(ready({ weekday: 30 })));
  for (const rule of [{ weekday: 34 }, { continuous: 34 }, { to: '12:34' }]) {
    const s = ready(rule);
    const r = request(s);
    assert.equal(s.asked.minutes, 4);
    act(s, 'approve', { id: r.id }, t);
    assert.equal(view(s).left, 34 * 60);
    assert.throws(() => request(s));
  }
  const s = ready();
  let r = request(s);
  act(s, 'adjust', { minutes: 10, rev: s.rev }, t);
  assert.throws(() => act(s, 'approve', { id: r.id }, t));
  r = request(s);
  assert.throws(() => act(s, 'approve', { id: r.id }, t + 10 * m));
  assert.equal(view(s).left, 40 * 60);
  const a = ready({ mode: 'A' });
  act(a, 'approve', { id: request(a).id }, t + m - 1);
  assert.equal(view(a, t + 30 * m).left, 10 * 60);
  assert.equal(view(a, t + 40 * m).left, 0);
});
test('A형은 다른 앱에서도 만료하되 해당 TV 전원은 유지', () => {
  const s = ready({ mode: 'A' });
  src(s, 'youtube', 0);
  src(s, 'nas', 10);
  assert.deepEqual(act(s, 'tick', {}, t + 31 * m).effects, []);
  assert.equal(view(s).left, 0);
  assert.equal(view(s).used, 600);
});
test('C형 종료 후 새 승인 필요, 중복 연장 거절', () => {
  const s = ready({ mode: 'C' }),
    rev = s.rev;
  src(s, 'youtube', 0);
  act(s, 'adjust', { minutes: 10, rev }, t);
  assert.throws(() => act(s, 'adjust', { minutes: 10, rev }, t));
  src(s, 'home', 3);
  assert.equal(view(s).left, 0);
  assert.deepEqual(src(s, 'youtube', 5).effects, ['close']);
});
test('요일 한도와 휴식, 허용 시간대, 자정 초기화', () => {
  const s = ready({ weekday: 20, continuous: 10, rest: 5 });
  src(s, 'youtube', 0);
  assert.deepEqual(act(s, 'tick', {}, t + 10 * m).effects, ['close', 'return']);
  src(s, 'off', 10);
  assert.equal(view(s).reason, '휴식 중');
  assert.throws(() => act(s, 'request', {}, t + 14 * m));
  act(s, 'grant', { minutes: 30, rev: s.rev }, t + 15 * m);
  src(s, 'youtube', 15);
  assert.equal(view(s).left, 600);
  act(s, 'tick', {}, t + 25 * m);
  assert.equal(view(s).reason, '오늘 한도 소진');
  src(s, 'off', 25);
  act(s, 'tick', {}, t + 720 * m);
  assert.equal(view(s).used, 0);
  assert.equal(view(s).reason, '허용 시간 외');
  act(s, 'tick', {}, t + 5 * 1440 * m);
  assert.equal(view(s).cap, 7200);
});
test('연결 두절 시 미확인 구간을 시청 시간에 더하지 않으며 경고 3회만 전달', () => {
  const s = ready();
  src(s, 'youtube', 0);
  src(s, 'offline', 10);
  src(s, 'youtube', 25);
  assert.equal(view(s).left, 1200);
  for (const n of [10, 5, 1]) {
    const at = t + (45 - n) * m;
    assert.deepEqual(act(s, 'tick', {}, at).effects, ['warn:' + n]);
    assert.deepEqual(act(s, 'tick', {}, at + 500).effects, []);
  }
  assert.deepEqual(act(s, 'tick', {}, t + 45 * m).effects, ['close', 'return']);
});
test('취침 시간 도달은 잔여 승인보다 우선한다', () => {
  const s = ready({ to: '12:07' });
  src(s, 'youtube', 0);
  assert.deepEqual(act(s, 'tick', {}, t + 10 * m).effects, ['close', 'return']);
  assert.equal(view(s).used, 420);
});
test('요청 취소, PIN 검증 전 자동 승인 금지, 차단 시 재진입 거절', () => {
  const s = clock(t);
  const r = act(s, 'request', {}, t);
  assert.equal(act(s, 'request', {}, t).id, r.id);
  act(s, 'deny', r, t);
  assert.throws(() => act(s, 'approve', { id: r.id, minutes: 30 }, t));
  assert.deepEqual(src(s, 'youtube', 1).effects, ['close']);
  src(s, 'home', 2);
  act(s, 'policy', { ...s.policy, pinAuto: true }, t + 2 * m);
  act(s, 'source', { app: 'youtube', pinVerified: true }, t + 3 * m);
  assert.equal(view(s).left, 1800);
  assert.deepEqual(act(s, 'block', { rev: s.rev }, t + 5 * m).effects, ['close', 'off']);
  src(s, 'off', 6);
  assert.deepEqual(act(s, 'source', { app: 'youtube', pinVerified: true }, t + 7 * m).effects, ['close']);
});
test('작업용 C2, 다른 모델, 미확인 기기는 제어하지 않음', () => {
  for (const model of ['OLED48C2KNA', 'OLED65C2', '75SJ8570evil', '', 'webOS TV'])
    assert.equal(controllable(model, true), false);
  assert.equal(controllable('75SJ8570', false), false);
  assert.equal(controllable('75SJ8570-UB', true), true);
});
test('PIN 해제 대기 상태에서 사용자가 승인 없이 YouTube를 열어도 시청 시간이 시작되지 않음', () => {
  const s = clock(t);
  const denied = src(s, 'youtube', 0);
  assert.deepEqual(denied.effects, ['close']);
  assert.equal(view(s, t + m).left, 0);
});
test('만료된 승인과 중복 복귀 명령은 재시작 후 재발행하지 않음', () => {
  const s = ready();
  src(s, 'youtube', 0);
  assert.deepEqual(act(s, 'tick', {}, t + 30 * m).effects, ['close', 'return']);
  const back = JSON.parse(JSON.stringify(s));
  assert.deepEqual(act(back, 'tick', {}, t + 33 * m).effects, []);
});
test('pinAuto로 임의 앱을 열 수 없고 승인 중에는 새 시간을 주지 않음', () => {
  const s = clock(t);
  act(s, 'policy', { ...s.policy, pinAuto: true }, t);
  for (const app of ['netflix', 'coupang', 'plex']) {
    const res = act(s, 'source', { app, pinVerified: true }, t + m);
    assert.deepEqual(res.effects, ['close']);
    assert.equal(view(s).left, 0);
    assert.deepEqual(view(s).approved, []);
  }
  // 기존 승인 시간 안에서 시청
  act(s, 'source', { app: 'home' }, t + 2 * m);
  act(s, 'grant', { rev: s.rev, minutes: 20, target: 'netflix' }, t + 2 * m);
  const ytEnter = act(s, 'source', { app: 'youtube', pinVerified: true }, t + 3 * m);
  assert.deepEqual(ytEnter.effects, []);
  assert.equal(view(s).left,1200);
});
test('요청 1분 만료, 부모 rev 경합, 통합 차감, pending 고착 해소 및 잔여 승인 부활 금지', () => {
  const s = clock(t);
  const req = act(s, 'request', { target: 'netflix' }, t);
  act(s, 'tick', {}, t + m);
  assert.throws(() => act(s, 'approve', { id: req.id, minutes: 20 }, t + m));
  const rev = s.rev;
  act(s, 'grant', { rev, minutes: 20, target: 'youtube' }, t + 11 * m, '엄마');
  assert.throws(() => act(s, 'grant', { rev, minutes: 20, target: 'netflix' }, t + 11 * m, '아빠'));
  assert.throws(() => act(s, 'grant', { rev: s.rev, target: 'netflix' }, t + 11 * m));
  act(s, 'source', {app:'netflix'}, t + 11 * m);
  assert.throws(() => act(s, 'deny', {rev:s.rev, target:'netflix'},t+12*m));
  assert.equal(view(s).left,19*60);
  // 만료 후 무응답/관찰 해소 시 pending 해제 및 잔여 승인 부활 금지
  act(s, 'source', { app: 'youtube', appId: 'youtube.leanback.v4' }, t + 12 * m);
  assert.deepEqual(act(s, 'tick', {}, t + 32 * m).effects, ['close', 'return']);
  assert.equal(view(s).pending, true);
  resolveShutdown(s, t + 32 * m + 2000, 'observe', '관찰 전용 모드');
  assert.equal(view(s).pending, false);
  assert.equal(view(s).left, 0);
  assert.deepEqual(view(s).approved, []);
  // pending 해소 후 새 요청/승인 가능
  const fresh = act(s, 'request', { target: 'plex' }, t + 33 * m);
  assert.ok(fresh.id);
});
test('시청 중 일일 한도 축소 시 close/return 1회씩 발행, 만료 시점 source 전환 분리(새 미승인 close 1회 / 보호 화면 0회)', () => {
  // (1) 30분 YouTube 시청 6분째 policy.weekday=5 축소 -> close, return 1회씩
  const s1 = ready({ weekday: 60 });
  src(s1, 'youtube', 0);
  const reduced = act(s1, 'policy', { ...s1.policy, weekday: 5 }, t + 6 * m);
  assert.deepEqual(reduced.effects, ['close', 'return']);
  assert.equal(view(s1).left, 0);
  assert.deepEqual(view(s1).approved, []);
  // (2a) 30분 만료와 같은 시점에 미승인 Plex로 전환 -> 새 미승인 앱 close만 1회 (off 없음)
  const s2 = ready();
  src(s2, 'youtube', 0);
  const toPlex = act(s2, 'source', { app: 'plex', appId: 'plex' }, t + 30 * m);
  assert.deepEqual(toPlex.effects, ['close']);
  assert.equal(view(s2).left, 0);
  assert.deepEqual(view(s2).approved, []);
  // (2b) 30분 만료와 같은 시점에 MyTV 매니저 폴더/LG 홈/HDMI 전환 -> 0회 (다른 화면 전원 차단 방지)
  for (const safeApp of ['nas', 'home', 'hdmi']) {
    const s3 = ready();
    src(s3, 'youtube', 0);
    const toSafe = act(s3, 'source', { app: safeApp }, t + 30 * m);
    assert.deepEqual(toSafe.effects, []);
    assert.equal(view(s3).left, 0);
    assert.deepEqual(view(s3).approved, []);
  }
  // (3) app:com.webos.app.browser 명시 승인 시 browser 전경 차감 유지
  const s4 = clock(t);
  act(s4, 'grant', { rev: s4.rev, minutes: 20, target: 'app:com.webos.app.browser' }, t);
  act(s4, 'source', { app: 'browser', appId: 'com.webos.app.browser' }, t);
  act(s4, 'tick', {}, t + 5 * m);
  assert.equal(view(s4).left, 900);
  assert.equal(view(s4).used, 300);
});
test('브라우저·일반 설치 앱은 승인 전 차단, 시청 승인 후 통합 차감, 중지와 차단 시 모두 회수', () => {
  for (const app of ['browser','app:com.test.video','web:https://example.com']) {
    for (const stop of ['stop','block']) {
      const s=clock(t);
      assert.deepEqual(src(s,app,0).effects,['close']);
      assert.equal(view(s).watching,false);
      src(s,'nas',1);
      act(s,'grant',{rev:s.rev,minutes:20},t+m);
      assert.deepEqual(src(s,app,1).effects,[]);
      assert.equal(view(s,t+2*m).left,1140);
      assert.deepEqual(act(s,stop,{rev:s.rev},t+2*m).effects,['close','off']);
      assert.equal(view(s).unified,false);
      src(s,'home',3);
      assert.deepEqual(src(s,app,4).effects,['close']);
    }
  }
});
