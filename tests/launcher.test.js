import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectTv } from '../server/tv.js';
import { start } from '../server/app.js';
import Services from '../tv/services.cjs';

test('설치 앱의 한국어 제목, 지역별 ID, 미설치 상태, 중복 없는 우선 표시와 즐겨찾기', () => {
  const apps = [
    { id: 'regional.yt', name: '유튜브' },
    { id: 'a', name: '쿠팡 플레이' },
    { id: 'b', name: 'Plex: Stream Movies' },
    { id: 'other', name: '날씨' },
    { id: 'unselected', name: '음악' },
    { id: 'com.private.onair', name: 'MyTV 매니저' },
  ];
  const result = Services.rows(apps, [
    apps[2],
    apps[0],
    apps[3],
    apps[5],
    { id: 'removed', name: '이전 앱' },
  ]);
  assert.deepEqual(
    result.main.map((x) => x.id),
    ['b', 'regional.yt', '', 'a']
  );
  assert.deepEqual(result.more, [apps[3]]);
  assert.equal(Services.kind({ id: 'a', name: 'YouTube Music' }), '');
  assert.equal(Services.kind({ id: 'plex', name: 'Plex' }), 'plex');
  assert.equal(Services.kind({ id: 'youtube.leanback.v4', name: 'TV' }), 'youtube');
});
test('관리 화면의 실행 경로에서도 미승인 모든 영상 앱과 설치 목록에 없는 앱을 거부', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'apps-'));
  const app = await start({ port: 0, dir, demo: true });
  t.after(async () => {
    await app.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  let cookie = '';
  async function post(op, a = {}) {
    const res = await fetch(app.url + '/api/' + op, {
      method: 'POST',
      headers: { cookie, 'X-OnAir': '1', 'content-type': 'application/json' },
      body: JSON.stringify(a),
    });
    if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    return res;
  }
  await post('demo');
  const launch = (id) => post('remote', { launch: id });
  assert.equal((await launch('youtube.leanback.v4')).status, 400);
  assert.equal((await launch('demo.plex')).status, 400);
  assert.equal((await launch('missing')).status, 400);
  // 승인 전에는 모든 영상 앱을 차단하고 공통 승인 뒤에는 같은 잔여 시간을 사용한다.
  const s0 = await (await post('state')).json();
  assert.equal((await post('approve', { id: s0.asked.id, minutes: 15 })).status, 200);
  assert.equal((await launch('demo.plex')).status, 200);
  const s1 = await (await post('state')).json();
  assert.equal(s1.device.current, 'demo.plex');
  assert.ok(s1.credit > 0 && s1.credit <= 900);
  assert.equal(s1.asked, null);
  assert.equal((await launch('missing')).status, 400);
  const s2 = await (await post('state')).json();
  assert.ok(s2.credit <= s1.credit);
  assert.equal((await launch('youtube.leanback.v4')).status, 200);
});
async function eventually(pred) {
  for (let i = 0; i < 100; i++) {
    if (pred()) return;
    await wait(20);
  }
  assert.fail('모의 TV 응답 대기 시간 초과');
}
test('48C2 · 대기 복귀와 LG 홈을 모두 확인해야 MyTV 한 번 실행 · 401, HDMI, 앱 복귀 및 화면 경쟁 보호', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mytv-home-'));
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const home = 'com.webos.app.home', pc = 'com.webos.app.hdmi3';
  const writes = [];
  let power, change, current = home, paired = true, approved = false, race = false, reads = 0;
  server.on('connection', (c) => c.on('message', (raw) => {
    const {type, id, uri, payload} = JSON.parse(raw);
    const send = (data) => c.send(JSON.stringify({type:'response', id, payload:{returnValue:true,...data}}));
    if (type === 'register') return c.send(JSON.stringify({id, type:'registered', payload:{'client-key':'mock'}}));
    if (uri.endsWith('/getSystemInfo')) return send({modelName:'OLED48C2KNA'});
    if (uri.endsWith('/listLaunchPoints')) return c.send(JSON.stringify({id,type:'error',error:'401 insufficient permissions'}));
    if (uri.endsWith('/getPowerState')) {
      power = (state) => send({state});
      return power('Active');
    }
    if (uri.endsWith('/getForegroundAppInfo')) {
      if (type === 'subscribe') {
        change = (appId) => { current = appId; send({appId}); };
        return change(current);
      }
      reads++;
      const old = current;
      if (race) { race = false; change(pc); }
      return send({appId:old});
    }
    writes.push([uri,payload.id]);
    send({});
  }));
  const device = connectTv({
    host:'127.0.0.1', port:server.address().port, dir, arm:'C2_TEST', legacy:true,
    wakeLauncher:'C2_HOME', launcherPaired:() => paired, stillApproved:()=>approved, inventory:() => ['netflix','youtube.leanback.v4'],
    source() {}, message() {}, pollMs:60000,
  });
  t.after(async () => {
    await device.stop();
    server.close();
    rmSync(dir, {recursive:true,force:true});
  });
  await eventually(() => power && change && device.info.apps.length);
  const wake = () => { power('Suspend'); power('Active'); power('Active'); };
  power('Screen Off'); power('Active');
  change(Services.c2Id); change(home);
  await wait(800);
  assert.equal(reads,0);
  assert.deepEqual(writes, []);
  wake();
  await eventually(() => writes.length);
  assert.deepEqual(writes, [['ssap://system.launcher/launch', Services.c2Id]]);
  change(Services.c2Id); change(home); power('Active');
  await wait(800);
  assert.equal(reads, 1, 'LG 홈 바로가기를 눌러도 MyTV를 다시 열지 않음');
  for (const id of [pc, 'netflix', 'com.webos.app.livetv', Services.c2Id]) {
    change(id); wake();
    await eventually(() => device.info.current === id);
  }
  change(home); wake(); change(pc);
  await wait(800);
  assert.equal(reads,1);
  change(home); wake();
  await wait(80);
  paired = false;
  await wait(720);
  assert.equal(reads, 1);
  paired = true;
  change(home); wake();
  await wait(80);
  current = pc;
  await eventually(() => reads === 2);
  change(home); race = true; wake();
  await eventually(() => device.info.current === pc);
  await wait(60);
  assert.equal(reads,3);
  assert.deepEqual(writes, [['ssap://system.launcher/launch', Services.c2Id]]);
  approved=true;
  const youtube='youtube.leanback.v4';
  change(Services.c2Id); change(youtube); change(youtube); change(home); change(home);
  await eventually(()=>writes.length===2);
  assert.deepEqual(writes[1],['ssap://system.launcher/launch',Services.c2Id]);
  change(Services.c2Id); change(home); // explicit LG Home shortcut
  await wait(480);
  change(Services.c2Id); change('netflix'); change(home); change(pc);
  await wait(480);
  change(Services.c2Id); change(youtube); change(pc); change(home);
  change(Services.c2Id); change(youtube); power('Suspend'); change(home);
  await wait(480);
  assert.equal(writes.length,2,'no return over LG shortcut, HDMI or standby');
  power('Active');
  change(pc);
  change(Services.c2Id); change('netflix');change(home);
  await eventually(()=>writes.length===3);
  await wait(550);
  assert.deepEqual(writes.slice(1),Array(2).fill(['ssap://system.launcher/launch',Services.c2Id]));
});
for (const [model, enabled, installed] of [
  ['75SJ8570', true, true],
  ['OLED48C2KNA', true, true],
  ['75SJ8570', false, true],
  ['75SJ8570', true, false],
]) {
  test('대기 복귀 자동 실행 · ' + model + ' · 설정 ' + enabled + ' · 설치 ' + installed, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'tv-wake-'));
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    let power,
      foreground = 'com.webos.app.home',
      launchChecks = 0;
    const commands = [];
    server.on('connection', (c) =>
      c.on('message', (raw) => {
        const { type, id, uri, payload: args } = JSON.parse(raw);
        const send = (payload) =>
          c.send(JSON.stringify({ id, type: type === 'register' ? 'registered' : 'response', payload }));
        if (type === 'register') return send({ 'client-key': 'fake-local' });
        if (uri.endsWith('getSystemInfo')) return send({ returnValue: true, modelName: model });
        if (uri.endsWith('listLaunchPoints'))
          return send({
            returnValue: true,
            launchPoints: [
              { id: 'netflix', title: 'Netflix' },
              ...(installed ? [{ id: 'com.private.onair', title: 'MyTV 매니저' }] : []),
            ],
          });
        if (uri.endsWith('getForegroundAppInfo')) {
          if (type !== 'subscribe') launchChecks++;
          return send({ returnValue: true, appId: foreground });
        }
        if (uri.endsWith('getPowerState')) {
          power = (state) => send({ state, returnValue: true });
          return power('Active');
        }
        commands.push([uri, args.id]);
        send({ returnValue: true });
      })
    );
    const device = connectTv({
      host: '127.0.0.1',
      port: server.address().port,
      arm: true,
      legacy: true,
      dir,
      source: () => {},
      message: () => {},
      wakeLauncher: enabled,
    });
    t.after(async () => {
      await device.stop();
      server.close();
      rmSync(dir, { recursive: true, force: true });
    });
    await eventually(() => device.info.apps.length > 0);
    if (!installed || !enabled || model.includes('C2')) {
      await wait(70);
      assert.equal(power, undefined);
      assert.deepEqual(commands, []);
      return;
    }
    await eventually(() => !!power);
    power('Active');
    power('Screen Off');
    power('Active');
    await wait(60);
    assert.equal(launchChecks, 0);
    assert.deepEqual(commands, []);
    for (const skip of ['netflix', 'com.webos.app.hdmi1', 'com.private.onair', 'youtube.leanback.v4']) {
      foreground = skip;
      const before = launchChecks;
      power('Active Standby');
      power('Active');
      await eventually(() => launchChecks > before);
      await wait(30);
      assert.deepEqual(commands, []);
    }
    foreground = 'com.webos.app.home';
    power('Suspend');
    power('Active');
    power('Active');
    await eventually(() => commands.length >= 1);
    await wait(50);
    assert.deepEqual(commands, [['ssap://system.launcher/launch', 'com.private.onair']]);
  });
}
