import { test } from 'node:test';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { connectTv, classifyApp } from '../server/tv.js';
import { clock, act, view, watchTarget, targetLabel } from '../server/time.js';
for (const [model, backToLauncher] of [
  ['75SJ8570', false],
  ['OLED48C2KNA', false],
  ['75SJ8570', true],
]) {
  test(
    'SSAP · ' + model + (backToLauncher ? ' 종료 응답 전 MyTV 매니저 복귀' : ' 앱 종료 거절과 전원 제어 제한'),
    async (t) => {
      const dir = mkdtempSync(join(tmpdir(), 'ssap-'));
      const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
      await once(server, 'listening');
      const writes = [],
        events = [];
      let foreground;
      server.on('connection', (c) =>
        c.on('message', (raw) => {
          const { type, id, uri } = JSON.parse(raw);
          let payload = { returnValue: true };
          if (type === 'register') payload = { 'client-key': 'simulated-local-session' };
          else if (uri.endsWith('getSystemInfo')) payload.modelName = model;
          else if (uri.endsWith('getForegroundAppInfo')) {
            if (type === 'subscribe') foreground = id;
            payload.appId = 'youtube.leanback.v4';
          } else if (uri.endsWith('listLaunchPoints')) payload.launchPoints = [];
          else {
            writes.push(uri);
            if (uri.endsWith('/close')) {
              if (backToLauncher)
                c.send(
                  JSON.stringify({
                    id: foreground,
                    type: 'response',
                    payload: { returnValue: true, appId: 'com.private.onair' },
                  })
                );
              else payload.returnValue = false;
            }
          }
          c.send(JSON.stringify({ id, type: type === 'register' ? 'registered' : 'response', payload }));
        })
      );
      const device = connectTv({
        host: '127.0.0.1',
        port: server.address().port,
        legacy: true,
        arm: true,
        dir,
        source: (a) => events.push(a),
        message: () => {},
      });
      t.after(async () => {
        await device.stop();
        server.close();
        rmSync(dir, { recursive: true, force: true });
      });
      for (let i = 0; i < 50 && !events.length; i++) await wait(40);
      assert.equal(events[0], 'youtube');
      await device.effects(['close', 'off']);
      if (backToLauncher) assert.deepEqual(events, ['youtube', 'nas']);
      assert.deepEqual(
        writes,
        model.includes('C2') ? [] : ['ssap://system.launcher/close', 'ssap://system/turnOff']
      );
    }
  );
}
test('SSAP 전경 전환: 미승인 진입 현재 ID 정확 종료(HOME->Netflix, Netflix->Plex, OnAir->YouTube), PIN 자동승인 차단, HDMI 보호, ID 불일치 가드', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ssap-multi-'));
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const writes = [],
    pinFlags = [];
  let fgSub,
    sock,
    currentFg = 'com.webos.app.home',
    switchToHdmiOnClose = false,
    silentSwitchOnClose = false;
  server.on('connection', (c) => {
    sock = c;
    c.on('message', (raw) => {
      const { type, id, uri, payload: args } = JSON.parse(raw);
      let payload = { returnValue: true };
      if (type === 'register') payload = { 'client-key': 'sim' };
      else if (uri.endsWith('getSystemInfo')) payload.modelName = '75SJ8570';
      else if (uri.endsWith('getForegroundAppInfo')) {
        if (type === 'subscribe') fgSub = id;
        payload.appId = currentFg;
      } else if (uri.endsWith('listLaunchPoints')) {
        payload.launchPoints = [
          { id: 'youtube.leanback.v4', title: 'YouTube' },
          { id: 'netflix', title: 'Netflix' },
          { id: 'plex', title: 'Plex' },
          { id: 'com.private.onair', title: 'MyTV 매니저' },
        ];
      } else {
        writes.push([uri, args?.id || '']);
        if (uri.endsWith('/close') && switchToHdmiOnClose) {
          currentFg = 'com.webos.app.hdmi1';
          if (!silentSwitchOnClose) {
            c.send(
              JSON.stringify({
                id: fgSub,
                type: 'response',
                payload: { returnValue: true, appId: currentFg },
              })
            );
          }
        }
      }
      c.send(JSON.stringify({ id, type: type === 'register' ? 'registered' : 'response', payload }));
    });
  });
  const now = Date.parse('2026-12-21T12:00:00+09:00');
  const state = clock(now);
  // Even if pinAuto were enabled in state, SSAP adapter must never infer pinVerified=true.
  act(state, 'policy', { ...state.policy, pinAuto: true }, now);
  let step = 0;
  const device = connectTv({
    host: '127.0.0.1',
    port: server.address().port,
    legacy: true,
    arm: true,
    dir,
    source: (app, pinVerified, meta) => {
      pinFlags.push(pinVerified);
      const res = act(state, 'source', { app, pinVerified, appId: meta?.appId || '', name: meta?.name || '' }, now + ++step * 1000);
      if (res.effects.length) {
        void device.effects(res.effects, {
          targetId: meta?.appId || state.appId,
          label: targetLabel(watchTarget(state), meta?.name),
        });
      }
    },
    message: () => {},
  });
  t.after(async () => {
    await device.stop();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const pushFg = (appId) => {
    currentFg = appId;
    sock.send(JSON.stringify({ id: fgSub, type: 'response', payload: { returnValue: true, appId } }));
  };
  for (let i = 0; i < 60 && !fgSub; i++) await wait(25);
  await wait(80);
  assert.deepEqual(writes, []);
  // 1) HOME -> netflix (unapproved): must close 'netflix'
  pushFg('netflix');
  for (let i = 0; i < 40 && writes.length < 1; i++) await wait(25);
  assert.deepEqual(writes[0], ['ssap://system.launcher/close', 'netflix']);
  // 2) netflix -> plex (unapproved): must close 'plex', NEVER 'netflix'
  pushFg('plex');
  for (let i = 0; i < 40 && writes.length < 2; i++) await wait(25);
  assert.deepEqual(writes[1], ['ssap://system.launcher/close', 'plex']);
  // 3) OnAir -> youtube.leanback.v4 (unapproved, even with pinAuto=true): must close 'youtube.leanback.v4', NEVER 'com.private.onair', and pinVerified must be false
  pushFg('com.private.onair');
  await wait(40);
  pushFg('youtube.leanback.v4');
  for (let i = 0; i < 40 && writes.length < 3; i++) await wait(25);
  assert.deepEqual(writes[2], ['ssap://system.launcher/close', 'youtube.leanback.v4']);
  assert.equal(view(state).left, 0);
  assert.ok(pinFlags.every((f) => f === false));
  // 4) Stale targetId mismatch guard: attempting to close 'netflix' while current is 'youtube.leanback.v4' is blocked
  const mismatch = await device.effects(['close'], { targetId: 'netflix' });
  assert.equal(mismatch.state, 'protected');
  assert.equal(writes.length, 3);
  // 5) HDMI protection during close -> off: if TV switches to HDMI before turnOff, turnOff is skipped
  act(state, 'grant', { rev: state.rev, minutes: 20, target: 'netflix' }, now + ++step * 1000);
  pushFg('netflix');
  await wait(40);
  switchToHdmiOnClose = true;
  const hdmiRes = await device.effects(['close', 'off'], { targetId: 'netflix', label: '넷플릭스' });
  assert.equal(hdmiRes.state, 'protected');
  assert.deepEqual(writes.slice(3), [['ssap://system.launcher/close', 'netflix']]);
  // 5b) 구독 이벤트가 누락된 채 HDMI로 전환돼도 turnOff 직전 getForegroundAppInfo 재조회로 전원 차단 중단
  pushFg('netflix');
  await wait(40);
  silentSwitchOnClose = true;
  const silentHdmiRes = await device.effects(['close', 'off'], { targetId: 'netflix', label: '넷플릭스' });
  assert.equal(silentHdmiRes.state, 'protected');
  assert.deepEqual(writes.slice(4), [['ssap://system.launcher/close', 'netflix']]);
  // 6) 즐겨찾기에서 빠진 일반 설치 영상 앱도 분류·차감 유지, 보호 대상(홈/HDMI/설정/실시간TV)은 보호
  const installed = [
    { id: 'com.disney.disneyplus', name: 'Disney+' },
    { id: 'com.webos.app.hdmi1', name: 'HDMI 1' },
    { id: 'com.webos.app.home', name: '홈' },
    { id: 'com.webos.app.livetv', name: '실시간 TV' },
  ];
  assert.equal(classifyApp('com.disney.disneyplus', installed, []), 'app:com.disney.disneyplus');
  assert.equal(classifyApp('com.webos.app.hdmi1', installed, []), 'hdmi');
  assert.equal(classifyApp('com.webos.app.home', installed, []), 'home');
  for (const id of ['com.palmdts.devmode', 'com.webos.app.devmode']) {
    assert.equal(classifyApp(id, [{id, name:'Developer Mode'}], []), 'system');
  }
  assert.equal(classifyApp('com.webos.app.livetv', installed, []), 'other');
});
test('SSAP 전원 직전 전경 재조회 중 HDMI 구독 이벤트 도착 시 과거 응답 무시하고 turnOff 취소, 전경 미확인 시 부모 실행·리모컨 fail-closed', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ssap-race-'));
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const writes = [];
  let fgSub = '',
    sock = null,
    currentFg = 'netflix',
    failFgPoll = false,
    raceHdmiDuringFg = false,
    normalReturnDuringQuery = false,
    returnHomeOnClose = false;
  server.on('connection', (c) => {
    sock = c;
    c.on('message', (raw) => {
      const { type, id, uri, payload: args } = JSON.parse(raw);
      if (type === 'register') {
        return c.send(JSON.stringify({ id, type: 'registered', payload: { 'client-key': 'sim-race' } }));
      }
      if (uri.endsWith('getSystemInfo')) {
        return c.send(JSON.stringify({ id, type: 'response', payload: { returnValue: true, modelName: '75SJ8570' } }));
      }
      if (uri.endsWith('listLaunchPoints')) {
        return c.send(
          JSON.stringify({
            id,
            type: 'response',
            payload: {
              returnValue: true,
              launchPoints: [
                { id: 'netflix', title: 'Netflix' },
                { id: 'youtube.leanback.v4', title: 'YouTube' },
              ],
            },
          })
        );
      }
      if (uri.endsWith('getForegroundAppInfo')) {
        if (type === 'subscribe') {
          fgSub = id;
          return c.send(JSON.stringify({ id, type: 'response', payload: { returnValue: true, appId: currentFg } }));
        }
        if (failFgPoll) {
          return c.send(JSON.stringify({ id, type: 'error', error: '500 fg failed', payload: {} }));
        }
        if (normalReturnDuringQuery) {
          normalReturnDuringQuery = false;
          currentFg = 'com.webos.app.home';
          c.send(JSON.stringify({ id: fgSub, type: 'response', payload: { returnValue: true, appId: currentFg } }));
        }
        if (raceHdmiDuringFg) {
          raceHdmiDuringFg = false;
          // 1) 재조회 응답 전에 더 최신 HDMI 구독 이벤트를 먼저 전달
          currentFg = 'com.webos.app.hdmi1';
          c.send(
            JSON.stringify({
              id: fgSub,
              type: 'response',
              payload: { returnValue: true, appId: 'com.webos.app.hdmi1' },
            })
          );
          // 2) 잠시 뒤 과거 전경(netflix)을 담은 지연 재조회 응답 도착
          setTimeout(() => {
            c.send(
              JSON.stringify({
                id,
                type: 'response',
                payload: { returnValue: true, appId: 'netflix' },
              })
            );
          }, 40);
          return;
        }
        return c.send(JSON.stringify({ id, type: 'response', payload: { returnValue: true, appId: currentFg } }));
      }
      writes.push([uri, args?.id || '']);
      if (uri.endsWith('/close') && returnHomeOnClose) {
        returnHomeOnClose = false;
        currentFg = 'com.webos.app.home';
        c.send(
          JSON.stringify({
            id: fgSub,
            type: 'response',
            payload: { returnValue: true, appId: 'com.webos.app.home' },
          })
        );
      }
      c.send(JSON.stringify({ id, type: 'response', payload: { returnValue: true } }));
    });
  });
  const device = connectTv({
    host: '127.0.0.1',
    port: server.address().port,
    legacy: true,
    arm: true,
    pollMs: 80,
    dir,
    source: () => {},
    message: () => {},
  });
  t.after(async () => {
    await device.stop();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  for (let i = 0; i < 60 && !device.info.current; i++) await wait(25);
  assert.equal(device.info.current, 'netflix');
  // 1) 전원 직전 전경 재조회 중 HDMI 구독 이벤트가 끼어들면 과거 netflix 응답을 믿지 않고 turnOff 취소
  raceHdmiDuringFg = true;
  const raceRes = await device.effects(['close', 'off'], { targetId: 'netflix', label: '넷플릭스' });
  assert.equal(raceRes.state, 'protected');
  assert.deepEqual(writes, [['ssap://system.launcher/close', 'netflix']]);
  // 2) close 성공 후 이미 LG 홈으로 복귀한 정상 케이스는 보존(turnOff 발행)
  currentFg = 'youtube.leanback.v4';
  sock.send(JSON.stringify({ id: fgSub, type: 'response', payload: { returnValue: true, appId: currentFg } }));
  await wait(40);
  returnHomeOnClose = true;
  const prevWrites = writes.length;
  const normalRes = await device.effects(['close', 'off'], { targetId: 'youtube.leanback.v4', label: 'YouTube' });
  assert.equal(normalRes.state, 'acked');
  assert.equal(device.info.current, 'com.webos.app.home');
  assert.deepEqual(writes.slice(prevWrites), [
    ['ssap://system.launcher/close', 'youtube.leanback.v4'],
    ['ssap://system/turnOff', ''],
  ]);
  // 3) 전경 조회 실패(poll 실패)로 current가 비면 부모 launch·리모컨·effects 모두 fail-closed
  currentFg = 'youtube.leanback.v4';
  sock.send(JSON.stringify({ id: fgSub, type: 'response', payload: { returnValue: true, appId: currentFg } }));
  await wait(40);
  failFgPoll = true;
  for (let i = 0; i < 40 && device.info.current; i++) await wait(30);
  assert.equal(device.info.online, true);
  assert.equal(device.info.armed, true);
  assert.equal(device.info.current, '');
  assert.equal(device.info.status, '전경 미확인');
  const beforeBlocked = writes.length;
  await assert.rejects(() => device.remote({ launch: 'netflix' }));
  await assert.rejects(() => device.remote({ button: 'HOME' }));
  const blockedEff = await device.effects(['close', 'off'], { targetId: 'netflix' });
  assert.equal(blockedEff.state, 'unconfirmed');
  assert.equal(writes.length, beforeBlocked);
  // 4) 전경 조회가 복구되면 실행 허용 복원
  failFgPoll = false;
  for (let i = 0; i < 40 && !device.info.current; i++) await wait(30);
  assert.equal(device.info.current, 'youtube.leanback.v4');
  await device.remote({ launch: 'netflix' });
  assert.deepEqual(writes.at(-1), ['ssap://system.launcher/launch', 'netflix']);
  // The close already succeeded when the foreground subscription confirms a normal return.
  normalReturnDuringQuery = true;
  const result = await device.effects(['close', 'off'], { targetId: currentFg });
  assert.equal(result.state, 'acked');
  assert.equal(writes.at(-1)[0], 'ssap://system/turnOff');
  currentFg = '';
  sock.send(JSON.stringify({ id: fgSub, type: 'response', payload: { returnValue: true, appId: '' } }));
  for (let i = 0; i < 40 && device.info.current; i++) await wait(20);
  assert.equal(device.info.current, '');
  await assert.rejects(() => device.remote({ button: 'HOME' }));
});
