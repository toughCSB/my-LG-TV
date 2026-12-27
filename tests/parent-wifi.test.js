import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start, sameHomeNetwork } from '../server/app.js';
import { permissions } from '../server/auth.js';

test('NAS 직접 연결은 동일 /24에서만 허용하고 기기 등록은 브라우저 주소별로 격리', () => {
  const bind = '192.168.50.10';
  assert.ok(sameHomeNetwork('192.168.50.11', bind));
  for (const addr of ['127.0.0.1', '::1', '192.168.21.22', '192.168.50.300', '100.64.0.4', '192.168.50.01'])
    assert.equal(sameHomeNetwork(addr, bind), false);
  const data = {};
  const auth = permissions(data, false, null, true);
  const local = { headers: {}, socket: { remoteAddress: '127.0.0.1' } };
  const remote = { headers: { origin: 'http://' + bind + ':4382' }, socket: { remoteAddress: '192.168.50.11' } };
  assert.throws(() => auth.access('setup', { issue: true, user: 'dad' }, null, remote, {}, 'home'));
  const { qr } = auth.access('setup', { issue: true, user: 'mom' }, null, local, {}, false);
  const { deviceToken } = auth.access('login', { user: 'mom', qr }, null, remote, {}, 'home');
  assert.equal(auth.authorize(remote, 'home'), null);
  remote.headers['x-onair-device'] = deviceToken;
  assert.equal(auth.authorize(remote, 'home'), 'mom');
  assert.equal(auth.authorize(remote, true), null);
  assert.equal(auth.authorize(remote, false), null);
  const reloaded = permissions(JSON.parse(JSON.stringify(data)), false, null, true);
  assert.equal(reloaded.authorize(remote, 'home'), 'mom');
  reloaded.access('logout', {}, 'mom', remote, {}, 'home');
  assert.equal(reloaded.authorize(remote, 'home'), null);
});

// Exercise the HTTP hop from DSM to the loopback server. No external listener,
// real phones, certificates, account data or network access to the TV needed.
test('집 Wi-Fi HTTPS 경유 엄마·아빠 개별 로그인, 시청 요청 공유 및 중복 승인 차단', async (t) => {
  const origin = 'https://onair.family.test:8443';
  const dir = mkdtempSync(join(tmpdir(), 'onair-wifi-'));
  t.mock.method(Date, 'now', () => Date.parse('2026-12-21T12:00:00+09:00'));
  const app = await start({ port: 0, dir, origin });
  t.after(async () => {
    await app.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const call = (op, data = {}, headers = {}) => new Promise((resolve, reject) => {
    const req = request(app.url + '/api/' + op, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-OnAir': '1', ...headers },
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (part) => { body += part; });
      res.on('end', () => resolve({
        status: res.statusCode, data: JSON.parse(body), cookie: res.headers['set-cookie']?.[0],
      }));
    });
    req.on('error', reject);
    req.end(JSON.stringify(data));
  });
  const proxy = { host: new URL(origin).host, origin, 'x-forwarded-for': '192.168.1.21' };
  const accounts = { user: 'dad', mom: randomUUID(), dad: randomUUID() };
  assert.equal((await call('setup', accounts, proxy)).status, 400);
  assert.equal((await call('setup', accounts)).status, 200);
  assert.equal((await call('state', {}, proxy)).status, 401);
  async function phone(user, ip) {
    const headers = { ...proxy, 'x-forwarded-for': ip };
    const login = await call('login', { user, password: accounts[user] }, headers);
    assert.equal(login.status, 200);
    for (const attr of ['HttpOnly', 'Secure', 'SameSite=Strict']) assert.ok(login.cookie.includes(attr));
    headers.cookie = login.cookie.split(';')[0];
    const api = (op, data, extra) => call(op, data, { ...headers, ...extra });
    const state = (await api('state')).data;
    assert.equal(state.user, user);
    assert.equal(state.config.hasOrigin, true);
    assert.equal(state.canPush, false);
    return api;
  }
  const mom = await phone('mom', '192.168.1.21');
  const dad = await phone('dad', '192.168.1.22');
  assert.equal((await mom('state', {}, { origin: 'https://other.test' })).status, 400);
  assert.equal((await dad('state', {}, { host: 'other.test' })).status, 400);
  const pin = (await dad('pair')).data.pin;
  const key = (await call('join', { pin })).data.key;
  const tv = { 'x-tv': key, origin: 'null' };
  assert.equal((await call('request', { target: 'nas' }, tv)).status, 200);
  const id = (await mom('state')).data.requests[0].id;
  assert.equal((await dad('state')).data.requests[0].id, id);
  const decisions = await Promise.all([mom('approve', { id, minutes: 30 }), dad('approve', { id, minutes: 30 })]);
  assert.equal(decisions.filter((r) => r.status === 200).length, 1);
  assert.equal((await mom('state')).data.left, 1800);
  assert.equal((await call('state', {}, tv)).data.unified, true);
  const noDevice = await call('play', { path: 'a.mp4' }, tv);
  assert.equal(noDevice.status, 400);
  assert.match(noDevice.data.error, /SJ8570/);
  await mom('logout');
  assert.equal((await mom('state')).status, 401);
  assert.equal((await dad('state')).status, 200);
});

test('부모폰 일회용 QR·4자리 번호, 재시작 후 유지, 분실·교체·해제, 미등록 기기 차단', async (t) => {
  const origin = 'https://onair.family.test:8443';
  const dir = mkdtempSync(join(tmpdir(), 'onair-phones-'));
  const opts = { port: 0, dir, origin, phoneLogin: true };
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let app = await start(opts);
  t.after(async () => {
    await app.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const proxy = { host: new URL(origin).host, origin, 'x-forwarded-for': '192.168.1.21' };
  const call = (op, data = {}, headers = proxy) => new Promise((resolve, reject) => {
    const req = request(app.url + '/api/' + op, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-OnAir': '1', ...headers },
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (part) => { body += part; });
      res.on('end', () => resolve({
        status: res.statusCode, data: JSON.parse(body), cookie: res.headers['set-cookie']?.[0],
      }));
    });
    req.on('error', reject);
    req.end(JSON.stringify(data));
  });
  const issue = async (user) => {
    const r = await call('setup', { user, issue: true }, {});
    assert.equal(r.status, 200);
    assert.match(r.data.pin, /^\d{4}$/);
    return r.data;
  };
  const login = async (user, code) => {
    const r = await call('login', { user, ...code });
    assert.equal(r.status, 200);
    for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Max-Age=31536000', '__Host-onair='])
      assert.ok(r.cookie.includes(flag));
    return { ...proxy, cookie: r.cookie.split(';')[0] };
  };
  const checkUser = async (headers, expected) => {
    const r = await call('state', {}, headers);
    assert.equal(r.status, expected ? 200 : 401);
    if (expected) assert.equal(r.data.user, expected);
  };
  assert.equal((await call('account')).data.phoneLogin, true);
  await checkUser(proxy, null);
  assert.equal((await call('approve', { minutes: 30 })).status, 401);
  for (const headers of [proxy, { host: proxy.host }, { 'x-forwarded-for': '192.168.1.21' },
    { origin: app.url }]) {
    assert.equal((await call('setup', { user: 'mom', issue: true }, headers)).status, 400);
  }
  const m = await issue('mom'), d = await issue('dad');
  assert.notEqual(m.pin, d.pin);
  assert.equal((await call('login', { user: 'dad', qr: m.qr })).status, 400);
  assert.equal((await call('login', { user: 'mom', qr: m.qr }, {})).status, 400);
  for (const pin of ['123', 1234, '12345', '1234x']) {
    assert.equal((await call('login', { user: 'mom', pin })).status, 400);
  }
  const mom = await login('mom', { qr: m.qr });
  const dad = await login('dad', { pin: d.pin });
  assert.equal((await call('login', { user: 'mom', pin: m.pin })).status, 400);
  assert.equal((await call('login', { user: 'dad', qr: d.qr })).status, 400);
  assert.equal((await call('login', { user: 'mom', qr: m.qr })).status, 400);
  await app.stop();
  const saved = readFileSync(join(dir, 'state.json'), 'utf8');
  for (const token of [m.qr, d.qr, mom.cookie.split('=')[1], dad.cookie.split('=')[1]])
    assert.equal(saved.includes(token), false);
  now += 31 * 86400000;
  app = await start(opts);
  await checkUser(mom, 'mom');
  await checkUser(dad, 'dad');
  await checkUser({ cookie: mom.cookie }, null);
  const replacement = await issue('mom');
  const wrong = replacement.pin === '0000' ? '0001' : '0000';
  for (let i = 0; i < 5; i++) assert.equal((await call('login', { user: 'mom', pin: wrong })).status, 400);
  assert.equal((await call('login', { user: 'mom', pin: replacement.pin })).status, 400);
  await checkUser(mom, 'mom');
  const newer = await login('mom', { qr: replacement.qr });
  await checkUser(mom, null);
  await checkUser(newer, 'mom');
  assert.equal((await call('logout', {}, newer)).status, 200);
  await checkUser(newer, null);
  await checkUser(dad, 'dad');
  const old = await issue('mom');
  now += 600001;
  assert.equal((await call('login', { user: 'mom', pin: old.pin })).status, 400);
  assert.equal((await call('login', { user: 'mom', qr: old.qr })).status, 400);
  assert.equal((await call('setup', { user: 'dad', revoke: true }, proxy)).status, 400);
  await checkUser(dad, 'dad');
  assert.equal((await call('setup', { user: 'dad', revoke: true }, {})).status, 200);
  await checkUser(dad, null);
});
