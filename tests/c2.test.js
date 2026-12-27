import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { start } from '../server/app.js';
import { controllable, connectTv } from '../server/tv.js';
import { scryptSync, randomBytes } from 'node:crypto';
import { clock } from '../server/time.js';
import Services from '../tv/services.cjs';

const model = 'OLED48C2KNA', arm = 'C2_TEST', launcher = Services.c2Id;
const youtube = 'youtube.leanback.v4', hdmi = 'com.webos.app.hdmi1';
const apps = [youtube, 'netflix', 'coupangplay', 'plex', hdmi, 'com.webos.app.home', launcher, 'unknown']
  .map((id) => ({ id, name: 'YouTube' }));

test('48C2 전용 설정 및 앱 ID 허용 목록은 다른 모델과 HDMI 별칭을 거부한다', () => {
  assert.equal(controllable(model, arm), true);
  assert.equal(controllable(model, true), false);
  assert.equal(controllable(model, false), false);
  for (const id of ['', 'OLED48C2KNAevil', 'OLED55C2KNA', '75SJ8570', 'OLED48C3KNA', 'OLED48C2'])
    assert.equal(controllable(id, arm), false);
  assert.deepEqual(apps.map((x) => Services.c2Kind(x.id)).filter(Boolean), ['youtube','netflix','coupang','plex']);
  for (const id of ['hdmi2', 'com.webos.app.externalinput', 'hdmi.netflix', 'power', 'com.private.onair'])
    assert.equal(Services.c2Kind(id), '');
});

for (const restricted of [false, true])
test('48C2 SSAP 전송 검사 · 전원, HDMI, 자동 실행, 원격 키 금지 및 전경 재확인' +
  (restricted ? ' · 목록 권한 401' : ' · 정상 목록'), async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mytv-c2-'));
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const writes = [];
  let current = youtube, sub, socket, race = false, mode = 'normal', approved = false;
  function report(id) {
    current = id;
    socket.send(JSON.stringify({ id: sub, type: 'response', payload: { appId: id, returnValue: true } }));
  }
  server.on('connection', (c) => {
    socket = c;
    c.on('message', (msg) => {
      const { type, id, uri, payload: args } = JSON.parse(msg);
      const payload = { returnValue: true };
      if (type === 'register') payload['client-key'] = 'fake';
      else if (uri.endsWith('/getSystemInfo')) payload.modelName = model;
      else if (uri.endsWith('/listLaunchPoints')) {
        if (restricted) return c.send(JSON.stringify({ id, type:'error', error:'401 insufficient permissions' }));
        payload.launchPoints = apps.map((x) => ({ id: x.id, title: x.name }));
      }
      else if (uri.endsWith('/getForegroundAppInfo')) {
        if (type === 'subscribe') sub = id;
        payload.appId = current;
        if (race) { race = false; report(hdmi); }
      } else {
        writes.push([uri, args?.id]);
        if (uri.endsWith('/close')) {
          if (mode === 'normal') report(launcher);
          else if (mode !== 'ignored')
            return c.send(JSON.stringify({ id, type: 'error', error: '403 access denied' }));
        }
        if (uri.endsWith('/pause')) {
          if (mode === 'switch') report(hdmi);
          if (mode === 'renew') approved = true;
          if (mode === 'ignored') payload.returnValue = false;
        }
        if (uri.endsWith('/launch') && mode !== 'stuck') current = args.id; // no subscription event
      }
      c.send(JSON.stringify({ id, type: type === 'register' ? 'registered' : 'response', payload }));
    });
  });
  const d = connectTv({ host: '127.0.0.1', port: server.address().port, arm, dir, legacy: true,
    inventory: () => [youtube, 'coupangplay', 'netflix', 'netflix', hdmi, 'unknown'],
    wakeLauncher: true, source() {}, message() {}, pollMs: 60000, stillApproved: () => approved });
  t.after(async () => {
    await d.stop();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  async function foreground(id) {
    report(id);
    for (let i = 0; i < 100 && d.info.current !== id; i++) await wait(10);
    assert.equal(d.info.current, id);
  }
  for (let i = 0; i < 100 && !d.info.apps.length; i++) await wait(15);
  assert.ok(d.info.armed && sub && d.info.apps.length);
  if (restricted) assert.deepEqual(d.info.apps.map((x) => x.id), [youtube, 'coupangplay', 'netflix']);
  const close = () => d.effects(['close', 'off'], { targetId: youtube });
  await close(); // already watching before opening the test launcher
  await foreground(launcher);
  for (const a of [{launch: hdmi}, {launch: youtube}, {button: 'HOME'}, {button: 'ENTER'}, {button: 'POWER'}])
    await assert.rejects(d.remote(a));
  await foreground(youtube);
  await d.effects(['off']);
  await d.effects(['close', 'off'], { targetId: hdmi });
  assert.deepEqual(writes, []);
  assert.equal((await close()).closeOutcome, 'acked');
  await foreground(youtube);
  current = hdmi; // no subscription event
  assert.equal((await close()).state, 'protected');
  assert.equal(d.info.current, hdmi);
  await foreground(youtube);
  await close();
  await foreground(launcher);
  await foreground(youtube);
  race = true; // HDMI event followed by an older query result
  assert.equal((await close()).state, 'protected');
  await d.effects(['close', 'off'], { targetId: hdmi });
  assert.deepEqual(writes, [['ssap://system.launcher/close', youtube]]);
  const fallback = [['ssap://system.launcher/close', youtube], ['ssap://media.controls/pause', undefined],
    ['ssap://system.launcher/launch', launcher]];
  for (mode of (restricted ? ['403', 'ignored', 'switch', 'renew', 'stuck'] : ['403'])) {
    approved = false;
    writes.length = 0;
    await foreground(launcher);
    await foreground(youtube);
    const out = await close();
    assert.equal(out.offOutcome, 'skipped');
    if (mode === 'switch' || mode === 'renew') {
      assert.notEqual(out.state, 'acked');
      assert.deepEqual(writes, fallback.slice(0, 2));
    } else {
      assert.deepEqual(writes, fallback);
      assert.equal(out.state, mode === 'stuck' ? 'failed' : 'acked');
      assert.equal(d.info.current, mode === 'stuck' ? youtube : launcher);
      if (mode !== 'stuck') assert.match(out.note, /MyTV 복귀 확인/);
    }
  }
});

test('48C2 승인·연장·만료·즉시 중지, My Video 및 운영 기록 분리', async (t) => {
  let now = Date.parse('2026-12-21T12:00:00+09:00');
  t.mock.method(Date, 'now', () => now);
  const dir = mkdtempSync(join(tmpdir(), 'mytv-c2-api-')), root = join(dir, 'media');
  mkdirSync(root);
  writeFileSync(join(root, 'sample.mp4'), 'local test');
  const production = { clock: clock(now), root, folder: '', positions: { family: 83 },
    tvKey: 'living-room', favorites: [{ id: hdmi, name: 'PC' }], books: [] };
  production.clock.used = 15000;
  const store = join(dir, 'state.json');
  writeFileSync(store, JSON.stringify(production));
  let adapter;
  const actions = [];
  const info = { online: true, armed: true, model, current: launcher, apps, status: '연결됨' };
  const app = await start({ port: 0, host: '192.168.1.20', dir, root, arm, wakeLauncher: true,
    installDevice: 'unsafe', connect(o) {
      adapter = o;
      return { info, stop() {}, remote() { actions.push('remote'); },
        async effects(list, meta) {
          for (const item of list) if (item !== 'notify') actions.push([item, meta.targetId]);
          return { state: 'acked' };
        } };
    } });
  t.after(async () => { await app.stop(); rmSync(dir, { recursive: true, force: true }); });
  const front = (name, id) => {
    info.current = id;
    adapter.source(name, false, { appId: id });
  };
  front('nas', launcher);
  let cookie = '';
  async function call(op, body = {}, key = '', expected = 200) {
    const resp = await fetch(app.url + '/api/' + op, { method: 'POST', body: JSON.stringify(body),
      headers: { 'x-tv': key, cookie: key ? '' : cookie, 'X-OnAir':'1', 'Content-Type':'application/json' } });
    if (resp.headers.has('set-cookie')) cookie = resp.headers.get('set-cookie').split(';')[0];
    assert.equal(resp.status, expected, op);
    return resp.json();
  }
  await call('setup', { user: 'dad', mom: 'local-test-mom', dad: 'local-test-dad' });
  const saved = readFileSync(store, 'utf8');
  const key = (await call('join', { pin: (await call('pair')).pin })).key;
  assert.ok(key);
  const s = await call('state');
  assert.equal(s.policy.grant, 1);
  assert.equal(s.used, 0);
  assert.equal(s.config.wakeLauncher || s.config.installConfigured || adapter.wakeLauncher, false);
  const tvState = () => call('state', {}, key);
  const screen = await tvState();
  assert.ok(screen.tvCanControl);
  assert.deepEqual(screen.favorites.map((x) => x.id), [youtube, 'netflix', 'coupangplay', 'plex']);
  for (const payload of [{ launch: hdmi }, { button: 'HOME' }, { launch: youtube }])
    await call('remote', payload, '', 400);
  await call('request', { target: 'app:' + hdmi }, key, 400);
  await call('request', { target: 'app:unknown' }, key, 400);
  front('hdmi', hdmi);
  assert.equal((await tvState()).tvCanControl, false);
  await call('request', { target: 'youtube' }, key, 400);
  front('nas', launcher);
  async function approve(request) {
    await call('request', request, key);
    const current = await call('state');
    return call('approve', { rev: current.rev, id: current.requests[0].id, minutes: 1 });
  }
  await call('request', {target:'tv',minutes:60}, key);
  const waiting = (await call('state')).requests[0];
  now += 59999;
  assert.equal((await tvState()).asked,true);
  now++;
  await call('approve',{id:waiting.id,minutes:60},'',400);
  assert.equal((await tvState()).asked,false);
  const first = await approve({ target: 'youtube' });
  assert.equal(first.credit, 60);
  now += 5000;
  assert.equal((await tvState()).credit, 60);
  front('youtube', youtube);
  now += 59000;
  assert.equal((await tvState()).credit, 1);
  assert.deepEqual(actions, [['warn:1', youtube]]);
  actions.length = 0;
  now += 1000;
  assert.equal((await tvState()).credit, 0);
  assert.deepEqual(actions, [['close', youtube]]);
  front('nas', launcher);
  await approve({ target: 'youtube' });
  await call('request', { target: 'netflix' }, key, 400);
  const second = await tvState();
  assert.ok(second.unified && second.approved.includes('netflix'));
  assert.equal(second.credit, first.credit);
  assert.ok((await approve({ kind: 'extend' })).credit > first.credit);
  front('youtube', youtube);
  now += 12 * 60000;
  assert.equal((await tvState()).credit, 0);
  assert.equal((await tvState()).pending, false);
  front('nas', launcher);
  await approve({ target: 'netflix' });
  front('netflix', 'netflix');
  await call('stop', {rev: (await call('state')).rev});
  front('nas', launcher);
  await approve({ target: 'nas' });
  const playback = await call('play', { path:'sample.mp4' }, key);
  assert.ok(playback.playId);
  assert.equal((await tvState()).app, 'nas-play');
  for (let i = 0; i < 11; i++) {
    now += 5000;
    await call('position', { playing:true, playId: playback.playId, path:'sample.mp4', at: i * 5 }, key);
  }
  now += 5000;
  const end = await tvState();
  assert.equal(end.app, 'nas');
  assert.equal(end.pending, false);
  assert.equal(end.credit, 0);
  assert.notEqual((await fetch(app.url + playback.url)).status, 200);
  assert.deepEqual(actions, [['close', youtube], ['close', youtube], ['warn:1','netflix'], ['close', 'netflix']]);
  const salt = randomBytes(16).toString('hex'), fake = '0159';
  writeFileSync(join(dir,'parent-pin.json'),JSON.stringify({salt,digest:scryptSync(fake,salt,32).toString('hex')}));
  const enter = (pin,code = 200) => call('parentMode',{enabled:true,pin},key,code);
  await call('parentMode',{enabled:true,pin:fake},'',400);
  front('hdmi',hdmi);
  await enter(fake,400);
  front('nas',launcher);
  for(let i=0;i<5;i++) await enter('1111',400);
  await enter(fake,400);
  assert.equal((await tvState()).parentMode,false);
  now+=60000;
  const prior=(await call('state')).used;
  assert.equal((await enter(fake)).parentMode,true);
  const media=await call('play',{path:'sample.mp4'},key);
  assert.equal((await fetch(app.url+media.url)).status,200);
  assert.equal((await tvState()).watching,true);
  adapter.onStandby();
  assert.equal((await tvState()).unified,false);
  assert.notEqual((await fetch(app.url+media.url)).status,200);
  for (const id of ['hdmi','offline']) {
    front('nas',launcher);
    await enter(fake);
    front('netflix','netflix');
    now+=61*60000;
    assert.equal((await call('state')).used,prior);
    assert.equal((await tvState()).parentMode,true);
    front(id,id==='hdmi'?hdmi:'');
    assert.equal((await tvState()).parentMode,false);
  }
  front('nas',launcher);
  await enter(fake);
  assert.equal((await call('parentMode',{enabled:false})).parentMode,false);
  await enter(fake);
  await call('unpair');
  assert.equal((await call('state')).parentMode,false);
  await call('state', {}, key, 401);
  assert.equal(readFileSync(store, 'utf8'), saved);
  assert.equal(JSON.parse(saved).tvKey, production.tvKey);
});
