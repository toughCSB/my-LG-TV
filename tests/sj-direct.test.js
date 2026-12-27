// Real MyTV HTTP + time policy + SSAP adapter, with a loopback TV only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { start } from '../server/app.js';
import { connectTv } from '../server/tv.js';

const home='com.webos.app.home', launcher='com.private.onair', youtube='youtube.leanback.v4';
const hdmi='com.webos.app.hdmi3';
async function until(check) {
  for (let i=0;i<220;i++) {
    if (await check()) return;
    await wait(25);
  }
  assert.fail('Timed out waiting for '+check);
}
test('SJ8570 · LG 홈 직행도 차감, 거부·종료 지연·HDMI·재승인 보호, 부모 종료만 전원 끄기',async t=>{
  const dir = mkdtempSync(join(tmpdir(),'sj-direct-'));
  const mock = new WebSocketServer({host:'127.0.0.1',port:0});
  await once(mock,'listening');
  const writes=[];
  let now=Date.parse('2026-12-27T12:00:00+09:00');
  t.mock.method(Date,'now',()=>now);
  let socket,sub,powerSub,device,current=home,mode='reject',attempts=0;
  function power(state) {
    socket.send(JSON.stringify({id:powerSub,type:'response',payload:{returnValue:true,state}}));
  }
  function report(appId) {
    current=appId;
    socket.send(JSON.stringify({id:sub,type:'response',payload:{returnValue:true,appId}}));
  }
  mock.on('connection',c=>{
    socket=c;
    c.on('message',data=>{
      const {type,id,uri,payload:args}=JSON.parse(data);
      const payload={returnValue:true};
      if(type==='register') payload['client-key']='simulated';
      else if (uri.endsWith('/getSystemInfo')) payload.modelName='75SJ8570-UB';
      else if (uri.endsWith('/listLaunchPoints')) {
        payload.launchPoints=[launcher,youtube,'netflix','plex','coupangplay',hdmi].map(id=>({id,title:id}));
      } else if (uri.endsWith('/getForegroundAppInfo')) {
        if(type==='subscribe') sub=id;
        payload.appId=current;
      } else if (uri.endsWith('/getPowerState')) {
        powerSub=id;
        payload.state='Active';
      }
      else {
        const op=uri.split('/').at(-1);
        writes.push([op,args?.id]);
        if(op==='close') {
          if(mode==='reject') return c.send(JSON.stringify({id,type:'error',error:'403 denied'}));
          if(mode==='home') report(home);
          if(mode==='silentHDMI') current=hdmi;
        }
        if(op==='pause' && mode==='hdmi') report(hdmi);
        if(op==='launch' && !(mode==='retry' && attempts++===0)) current=args.id;
      }
      c.send(JSON.stringify({id,type:type==='register'?'registered':'response',payload}));
    });
  });
  const app = await start({dir,host:'192.168.1.20',port:0,arm:true,connect(options) {
    device=connectTv({...options,host:'127.0.0.1',port:mock.address().port,legacy:true,pollMs:300});
    return device;
  }});
  t.after(async()=>{await app.stop();mock.close();rmSync(dir,{recursive:true,force:true});});
  let cookie='';
  async function post(op='state',body={}) {
    const res=await fetch(app.url+'/api/'+op,{method:'POST',headers:{
      'content-type':'application/json','x-onair':'1',cookie},body:JSON.stringify(body)});
    assert.equal(res.status,200,op);
    if(res.headers.has('set-cookie')) cookie=res.headers.get('set-cookie').split(';')[0];
    return res.json();
  }
  async function change(id) {
    report(id);
    await until(()=>device.info.current===id);
  }
  await post('setup',{user:'dad',mom:'simulated-mom',dad:'simulated-dad'});
  await post('join',{pin:(await post('pair')).pin});
  await until(()=>device.info.current===home);
  await until(()=>powerSub);
  // A connected TV can be asleep and continue to advertise a stale video.
  power('Active Standby');
  await until(()=>device.info.standby);
  assert.equal((await post()).app,'off');
  report(youtube);
  await wait(50);
  assert.equal(device.info.current,'');
  await post('grant',{rev:(await post()).rev,minutes:30});
  now+=45*60000;
  assert.equal((await post()).left,1800);
  assert.equal((await post()).used,0);
  assert.deepEqual(writes,[]);
  // Wake without any fresh foreground notification. Grant is ready, no auto-launch.
  power('Active');
  await until(()=>device.info.current===youtube);
  assert.equal((await post()).watching,true);
  power('Suspend');
  await until(()=>device.info.standby);
  now+=60000;
  assert.equal((await post()).left,1800);
  await post('stop',{rev:(await post()).rev});
  current=home;
  power('Active');
  await until(()=>device.info.current===home);
  assert.deepEqual(writes,[]);
  await change(youtube);
  await until(()=>device.info.current===launcher);
  assert.deepEqual(writes.splice(0),[['close',youtube],['pause',undefined],['launch',launcher]]);
  assert.equal((await post()).credit,0);
  await post('grant',{rev:(await post()).rev,minutes:6});
  await change(home);
  now+=60000;
  assert.equal((await post()).left,360);
  await change(youtube);
  now+=60000;
  assert.equal((await post()).left,300);
  await change(home);
  now+=30000;
  assert.equal((await post()).left,300);
  for (const id of ['coupangplay','plex']) {
    await change(id);
    now+=60000;
    await post();
  }
  await change('netflix');
  now+=120000;
  assert.equal((await post()).left,60);
  await change(youtube);
  mode='home';
  now+=60000;
  assert.equal((await post()).credit,0);
  await until(()=>device.info.current===launcher);
  assert.deepEqual(writes.splice(0),[['createToast',undefined],['createToast',undefined],
    ['close',youtube],['launch',launcher]]);
  const finished=await post();
  assert.equal(finished.used,360);
  assert.equal(finished.policy.rulesEnabled,false);
  assert.deepEqual(finished.usage[finished.date],{youtube:120000,coupang:60000,plex:60000,netflix:120000});
  // Relaunching without a new grant must not start a second session.
  for (mode of ['silentHDMI','hdmi']) {
    await change(youtube);
    await until(()=>device.info.current===hdmi);
    await wait(70);
    assert.deepEqual(writes.splice(0),mode==='hdmi'?[['close',youtube],['pause',undefined]]:[['close',youtube]]);
  }
  mode='retry';
  await change('plex');
  await until(()=>device.info.current===launcher);
  assert.deepEqual(writes.splice(0).map(x=>x[0]),['close','pause','launch','close','pause','launch']);
  await until(async()=> (await post()).shutdown?.state==='acked');
  mode='ignore';
  await change(youtube);
  await until(()=>writes.length);
  await post('grant',{rev:(await post()).rev,minutes:20});
  await wait(450);
  assert.equal((await post()).left,1200);
  assert.deepEqual(writes.splice(0),[['close',youtube]]);
  await post('stop',{rev:(await post()).rev});
  await until(()=>writes.length>=2);
  assert.deepEqual(writes,[['close',youtube],['turnOff',undefined]]);
});
