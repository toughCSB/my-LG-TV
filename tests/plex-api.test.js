import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {start} from '../server/app.js';
import test from 'node:test';

for (const [model,arm,appId] of [
  ['OLED48C2KNA','C2_TEST','com.private.onair.c2'],
  ['75SJ8570-UB',true,'com.private.onair'],
]) test(model+' Plex metadata only reaches an approved foreground TV, even if approval ends mid-request',async ()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mytv-view-'));
  const root=path.join(dir,'media'), mounts=['21.MOVIE','22.한국 드라마','23.해외 드라마','24.TV'];
  const folder='21.MOVIE/New Movie';
  fs.mkdirSync(path.join(root,folder),{recursive:true});
  fs.writeFileSync(path.join(root,folder,'sample.mp4'),'fixture');
  const pending=Promise.withResolvers(), image=Promise.withResolvers();
  const plex={
    async decorate(dir,rows){if (dir===folder) rows[0].movie={title:'신작',poster:true,art:true};},
    async artwork(){pending.resolve();return image.promise;}
  };
  const info={online:true,armed:true,status:'연결됨',model,current:appId,apps:[]};
  const originalNow=Date.now, offset=Date.parse('2026-12-21T12:00:00+09:00')-originalNow();
  Date.now=()=>originalNow()+offset;
  let device,app,cookie='';
  try {
    app=await start({dir,root,mounts,port:0,host:'192.168.1.20',arm,plex,
      connect(options){device=options;return {info,stop(){},async effects(){}};}
    });
    device.source('nas',false,{appId});
    async function call(op,body={},tv=''){
      const r=await fetch(app.url+'/api/'+op,{method:'POST',body:JSON.stringify(body),
        headers:{'Content-Type':'application/json','x-onair':'1','x-tv':tv,cookie:tv?'':cookie}});
      if(r.headers.has('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];
      const result=await r.json();
      return {...result,code:r.status};
    }
    const secret=()=>randomBytes(16).toString('hex');
    assert.equal((await call('setup',{user:'dad',mom:secret(),dad:secret()})).code,200);
    const tv=(await call('join',{pin:(await call('pair')).pin})).key;
    assert.ok(tv);
    const req={tv:true,path:folder,details:true};
    assert.notEqual((await call('media',req,tv)).code,200);
    assert.equal((await call('grant',{rev:(await call('state')).rev,minutes:20})).code,200);
    const result=await call('media',req,tv);
    assert.equal(result.code,200);
    const item=result.items.find(x=>x.movie?.poster && x.movie?.art);
    assert.ok(item);
    assert.equal((await call('media',req)).items.some(x=>x.movie),false);
    const picture={tv:true,path:item.id,artwork:'poster'};
    assert.notEqual((await call('media',picture)).code,200);
    info.current='com.webos.app.hdmi3';
    assert.notEqual((await call('media',picture,tv)).code,200);
    assert.equal((await call('media',req,tv)).items.some(x=>x.movie),false);
    info.current=appId;
    info.online=false;
    assert.notEqual((await call('media',picture,tv)).code,200);
    info.online=true;
    const serving=call('media',picture,tv);
    await Promise.race([pending.promise,serving.then(()=>assert.fail('image finished before approval check'))]);
    assert.equal((await call('stop',{rev:(await call('state')).rev})).code,200);
    image.resolve('image');
    const denied=await serving;
    assert.notEqual(denied.code,200);
    assert.equal(denied.image,undefined);
    assert.notEqual((await call('media',req,tv)).code,200);
  } finally {
    if(app)await app.stop();
    Date.now=originalNow;
    if(path.dirname(dir)===os.tmpdir() && path.basename(dir).startsWith('mytv-view-')) fs.rmSync(dir,{recursive:true,force:true});
  }
});
