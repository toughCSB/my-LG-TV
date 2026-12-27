// Packaged SJ app and mobile UI share a local server. Only the device interfaces are simulated.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { start } from '../server/app.js';
const dir = mkdtempSync(join(tmpdir(), 'mytv-sj-'));
const out = resolve('.local/sj-ui');
mkdirSync(out,{recursive:true});
const launcher = 'com.private.onair', yt = 'youtube.leanback.v4';
const info = { model:'75SJ8570-UB', online:true, armed:true, current:launcher, status:'연결됨',
  apps:[yt,'netflix','coupangplay','plex'].map(id=>({id,name:id})) };
const events = [], errors = [];
let source, browser, server;
const now = Date.now;
let t = Date.parse('2026-12-27T12:00:00+09:00');
Date.now = () => t;
try {
  server = await start({port:0,dir,arm:true,host:'192.168.1.20',connect(options) {
    source=options.source;
    return { info, stop(){}, async effects(list) {
      events.push(...list.filter(x=>x!=='notify'));
      return {state:'acked'};
    }};
  }});
  const front = (kind,id) => {info.current=id; source(kind,false,{appId:id});};
  front('nas',launcher);
  browser = await chromium.launch({channel:process.env.BROWSER||'chrome',headless:true});
  const phone = await browser.newPage({viewport:{width:384,height:854}});
  const tv = await browser.newPage({viewport:{width:1920,height:1080},deviceScaleFactor:2/3});
  for (const p of [phone,tv]) {
    p.setDefaultTimeout(7500);
    p.on('pageerror', e=>errors.push(e.message));
  }
  async function api(op,data={}) {
    const r = await phone.request.post(server.url+'/api/'+op,{data,headers:{'X-OnAir':'1'}});
    assert.equal(r.status(),200,op);
    return r.json();
  }
  await api('setup',{user:'dad',mom:'simulated-mom',dad:'simulated-dad'});
  await phone.goto(server.url);
  await tv.goto(pathToFileURL(resolve('.local/ipk-app/index.html')).href);
  await tv.locator('#address').fill(server.url);
  await tv.locator('#pin').fill((await api('pair')).pin);
  await tv.locator('[data-op=join]').click();
  await tv.locator('.channel.youtube').waitFor();
  await tv.evaluate(()=>{window.calls=[];window.webOS.service.request=(uri,cmd)=>window.calls.push(cmd.parameters.id);});
  const quick = phone.locator('#incoming [data-act=quickApprove]');
  const counter = text => phone.locator('#counter').filter({hasText:text}).waitFor();
  await counter('00:00');
  for (const minutes of [60,30,35]) {
    await tv.locator('.channel.youtube').click();
    await tv.locator('.request-choice').waitFor();
    assert.equal((await api('state')).requests.length,0);
    assert.equal(await tv.locator('.time-options button').count(),3);
    if (minutes===35) {
      await tv.keyboard.press('ArrowRight');
      await tv.keyboard.press('Enter');
      await tv.locator('#chosenTime').waitFor();
      await tv.keyboard.press('ArrowUp');
      await tv.keyboard.press('Enter');
    } else {
      if (minutes===60) {
        await tv.waitForTimeout(450);
        await tv.screenshot({path:join(out,'request.png')});
        await tv.keyboard.press('ArrowLeft');
      }
      await tv.keyboard.press('Enter');
    }
    await quick.waitFor();
    assert.ok((await quick.innerText()).includes(minutes+'분 승인'));
    const [req]=(await api('state')).requests;
    assert.equal(req.target,'youtube');
    assert.equal(req.minutes,minutes);
    if (minutes===60) await phone.screenshot({path:join(out,'approval.png')});
    await quick.click();
    await counter(minutes+':00');
    await tv.waitForFunction(()=>window.calls.length===1);
    assert.deepEqual(await tv.evaluate(()=>window.calls.splice(0)),[yt]);
    assert.equal((await api('state')).left,minutes*60);
    front('youtube',yt);
    if (minutes===35) {
      t+=30000;
      await counter('34:30');
      await phone.screenshot({path:join(out,'watching.png')});
      for (const [m,expected] of [[5,'39:30'],[-5,'34:30']]) {
        await phone.locator('.session-buttons [data-act=adjust][data-v="'+m+'"]').click();
        await counter(expected);
      }
      t+=29.5*60000;
      await api('state');
      t+=4*60000;
      await api('state');
      assert.deepEqual(events.slice(-2),['warn:5','warn:1']);
    }
    await phone.locator('.session-buttons [data-act=stop]').click();
    await phone.locator('[data-act=confirm]').click();
    await counter('00:00');
    assert.deepEqual(events.slice(-2),['close','off']);
    front('nas',launcher);
    await tv.locator('.channel.youtube .badge.approved').waitFor({state:'hidden'});
    console.log(minutes+'m: request, notification, approval, remaining, launch once, mock close/off OK');
  }
  assert.deepEqual(errors,[]);
} finally {
  Date.now=now;
  await browser?.close();
  await server?.stop();
  rmSync(dir,{recursive:true,force:true});
}
