// Local-only end-to-end timer. The webOS Luna launch and SSAP TV are simulated.
// No time acceleration or client polling while YouTube is in the foreground.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { WebSocketServer } from 'ws';
import { start } from '../server/app.js';
import { connectTv } from '../server/tv.js';
import Services from '../tv/services.cjs';

const dir = mkdtempSync(join(tmpdir(), 'c2-minute-'));
const mock = new WebSocketServer({host: '127.0.0.1', port: 0});
await once(mock, 'listening');
const realNow = Date.now, offset = Date.parse('2026-12-21T12:00:00+09:00') - realNow();
Date.now = () => realNow() + offset;
const youtube = 'youtube.leanback.v4', launcher = Services.c2Id, writes = [];
let powerReads = 0;
let current = launcher, report, app, browser, adapter, started, ended;
mock.on('connection', (socket) => {
  socket.on('message', (msg) => {
    const {type, id, uri, payload: args} = JSON.parse(msg);
    const payload = {returnValue: true};
    if (type === 'register') payload['client-key'] = 'local-fixture';
    else if (uri.endsWith('/getSystemInfo')) payload.modelName = 'OLED48C2KNA';
    else if (uri.endsWith('/listLaunchPoints'))
      return socket.send(JSON.stringify({id, type:'error', error:'401 insufficient permissions'}));
    else if (uri === 'ssap://com.webos.service.tvpower/power/getPowerState') {
      assert.equal(type, 'subscribe');
      powerReads++;
      payload.state = 'Active';
    }
    else if (uri.endsWith('/getForegroundAppInfo')) {
      payload.appId = current;
      if (type === 'subscribe') report = (appId) => {
        current = appId;
        socket.send(JSON.stringify({type:'response', id, payload:{appId, returnValue:true}}));
      };
    } else {
      writes.push([uri, args?.id]);
      if (uri.endsWith('/createToast')) assert.match(args.message,/1분/);
      if (uri.endsWith('/close')) {
        ended = performance.now();
        return socket.send(JSON.stringify({id, type:'error', error:'403 access denied'}));
      }
      if (uri.endsWith('/launch')) report(args.id);
    }
    socket.send(JSON.stringify({id, type: type === 'register' ? 'registered' : 'response', payload}));
  });
});
try {
  app = await start({port: 0, dir, root: dir, host:'192.168.1.20', arm:'C2_TEST',
    connect: (options) => {
      adapter = connectTv({...options, host:'127.0.0.1', port:mock.address().port, legacy:true,
        inventory: () => [youtube]});
      return adapter;
    }});
  browser = await chromium.launch({channel:process.env.BROWSER || 'chrome', headless:true});
  const tv = await browser.newPage({viewport:{width:1920, height:1080}});
  tv.setDefaultTimeout(8000);
  const parent = await browser.newContext();
  async function api(op, data = {}) {
    const r = await parent.request.post(app.url + '/api/' + op, {data, headers:{'X-OnAir':'1'}});
    assert.equal(r.status(), 200, op);
    return r.json();
  }
  await api('setup', {user:'dad', dad:'test-local-dad', mom:'test-local-mom'});
  await tv.goto(pathToFileURL(resolve('.local/ipk-c2/index.html')).href);
  await tv.locator('#address').fill(app.url);
  await tv.locator('#pin').fill((await api('pair')).pin);
  await tv.locator('[data-op=join]').click();
  await tv.locator('.channel.youtube').waitFor();
  await tv.evaluate(() => {
    window.calls = [];
    window.webOS.service.request = (uri, cmd) => window.calls.push([uri, cmd.method, cmd.parameters.id]);
  });
  await tv.locator('.channel.youtube').click();
  await tv.locator('.request-choice [data-op=duration][data-v="1"]').click();
  await tv.locator('.channel.youtube .badge.waiting').waitFor();
  const s = await api('state');
  assert.equal(s.requests[0].target, 'youtube');
  assert.deepEqual(await tv.evaluate(() => window.calls), []);
  await api('approve', {rev:s.rev, id:s.requests[0].id, minutes:1});
  await tv.waitForFunction(() => window.calls.length);
  assert.deepEqual(await tv.evaluate(() => window.calls),
    [['luna://com.webos.applicationManager', 'launch', youtube]]);
  await tv.close();
  started = performance.now();
  report(youtube);
  console.log('C2: approved, auto-launched YouTube. Waiting 60 real seconds with no viewer open.');
  while ((current !== launcher || adapter.info.current !== launcher) && performance.now() - started < 66000)
    await wait(100);
  assert.equal(current, launcher);
  assert.ok(ended - started >= 59990 && ended - started < 62500);
  assert.equal(powerReads,1);
  assert.deepEqual(writes, [['ssap://system.notifications/createToast',undefined], ['ssap://system.launcher/close', youtube], ['ssap://media.controls/pause', undefined],
    ['ssap://system.launcher/launch', launcher]]);
  const after = await api('state');
  assert.equal(after.credit, 0);
  assert.equal(after.app, 'nas');
  assert.equal(after.shutdown?.state, 'acked');
  assert.match(after.shutdown.note, /MyTV 복귀 확인/);
  console.log('C2: close at ' + ((ended - started) / 1000).toFixed(3) +
    's, 403 -> pause -> MyTV verified, zero credit, no power/input.');
} finally {
  await browser?.close();
  await app?.stop();
  for (const s of mock.clients) s.terminate();
  mock.close();
  Date.now = realNow;
  rmSync(dir, {recursive:true, force:true});
}
