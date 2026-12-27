import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { watchTV } from '../server/wake.js';
import { start } from '../server/app.js';

const host = '192.168.1.20', address = '192.168.1.10';
function listener(fail = false) {
  const socket = new EventEmitter();
  socket.bind = (port,group,ready) => {
    assert.equal(port,1900);
    assert.equal(group,'239.255.255.250');
    ready();
  };
  socket.addMembership = (group,ip) => {
    assert.equal(ip,address);
    if (fail) throw Error('multicast unavailable');
  };
  socket.close = () => socket.emit('close');
  return socket;
}
test('SJ wake · passive trigger, source filtering, missed-signal fallback and no polling while connected',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const socket = listener(), attempts = [];
  const watch = watchTV({socket,host,address,connect:()=>attempts.push(1)});
  function announce(from,kind) {
    socket.emit('message',Buffer.from('NOTIFY * HTTP/1.1\r\nNTS: ssdp:'+kind+'\r\n\r\n'),{address:from});
  }
  announce('192.168.1.99','alive');
  announce(host,'byebye');
  t.mock.timers.tick(29999);
  assert.equal(attempts.length,0);
  t.mock.timers.tick(1);
  assert.equal(attempts.length,1);
  announce(host,'alive');
  announce(host,'alive');
  assert.equal(attempts.length,2);
  t.mock.timers.tick(1000);
  assert.equal(attempts.length,3);
  watch.online();
  t.mock.timers.tick(60000);
  announce(host,'alive');
  assert.equal(attempts.length,3);
  watch.offline();
  announce(host,'alive');
  assert.equal(attempts.length,4);
  watch.stop();
  t.mock.timers.tick(60000);
  assert.equal(attempts.length,4);
});
test('SJ wake · multicast failure retains the previous eight second fallback',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let calls = 0;
  const watch=watchTV({socket:listener(true),host,address,connect:()=>calls++});
  t.mock.timers.tick(8000);
  assert.equal(calls,1);
  t.mock.timers.tick(8000);
  assert.equal(calls,2);
  watch.stop();
});
test('parent stream · authentication, no session details, foreground event, unattended expiry',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'mytv-eco-'));
  let at=Date.parse('2026-12-27T17:00+09:00'), cookie='', source;
  t.mock.method(Date,'now',()=>at);
  const effects=[];
  const app=await start({dir,host,port:0,arm:true,connect(options){
    source=options.source;
    return {info:{armed:true,online:true,model:'75SJ8570',current:'youtube.leanback.v4',apps:[]},
      async effects(actions){effects.push(...actions);return {state:'acked'}}, stop(){}};
  }});
  t.after(async()=>{await app.stop();rmSync(dir,{recursive:true,force:true})});
  const request=(op,body={},signal)=>fetch(app.url+'/api/'+op,{method:'POST',headers:{
    'Content-Type':'application/json','X-OnAir':'1',cookie
  },body:JSON.stringify(body),signal});
  assert.equal((await request('events')).status,401);
  const login=await request('setup',{user:'mom',mom:'simulated-mom',dad:'simulated-dad'});
  cookie=login.headers.get('set-cookie').split(';')[0];
  const signal=new AbortController();
  const stream=await request('events',{},signal.signal);
  assert.match(stream.headers.get('content-type'),/^text\/event-stream/);
  const reader=stream.body.getReader();
  const read=async()=>new TextDecoder().decode((await reader.read()).value);
  assert.equal(await read(),'data: ready\n\n');
  const state=await (await request('state')).json();
  assert.equal((await request('grant',{rev:state.rev,minutes:1})).status,200);
  assert.equal(await read(),'data: refresh\n\n');
  signal.abort();
  at+=3600000;
  source('youtube',false,{appId:'youtube.leanback.v4'});
  assert.deepEqual(effects,[]);
  at+=61000;
  await delay(1400);
  assert.deepEqual(effects,['close','return']);
  assert.equal((await (await request('state')).json()).credit,0);
});
