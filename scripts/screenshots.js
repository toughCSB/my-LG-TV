// Capture only the packaged UI. No connection to a NAS, TV, network API or account.
import { chromium } from 'playwright-core';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';
const out = resolve('docs/screenshots');
mkdirSync(out,{recursive:true});
const start = Date.parse('2026-04-18T00:00:00+09:00');
const now = start + 20 * 3600000 + 28 * 60000;
const folders = ['21.MOVIE','22.한국 드라마','23.해외 드라마','24.TV'];
const movies = ['New Movie','Old Movie','KOR Movie','Eastern Movie','Collection (소장용)'];
const forecast = [[[1,12,16,10],[2,17,22,20],[0,14,17,0]],[[3,12,17,30],[61,15,18,70],[2,13,16,20]]]
  .map((rows,i)=>({at:start+86400000*i,periods:rows.map(([code,low,high,rain])=>({code,low,high,rain}))}));
const state = {now, credit:0,left:0,unified:true,requests:[],approved:[],denied:[],tvOnline:true,
  tvCanControl:true,app:'nas',folder:'미디어',books:[],youtubeId:'youtube.leanback.v4',
  favorites:['youtube.leanback.v4','netflix','coupangplay','plex'].map(id=>({id,name:id})),
  weather:{status:'current',at:now,degrees:16,code:0,day:false,feels:15,low:12,high:22,humidity:47,wind:1.8,
    sunrise:start+6*3600000,sunset:start+19*3600000,forecast}};
const browser=await chromium.launch({channel:process.env.BROWSER||'chrome'});
try {
  const p=await browser.newPage({viewport:{width:1920,height:1080},deviceScaleFactor:0.8});
  p.setDefaultTimeout(5500);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  await p.clock.setFixedTime(new Date(now));
  await p.addInitScript(()=>{
    localStorage.setItem('server','http://127.0.0.1:4381');
    localStorage.setItem('tv-key','screenshot-fixture');
  });
  await p.route('**/*', async route=>{
    const req=route.request();
    if(req.url().startsWith('file:'))return route.continue();
    if(!req.url().startsWith('http://127.0.0.1:4381/api/')) return route.abort();
    const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'X-OnAir,X-TV,Content-Type','Access-Control-Allow-Methods':'POST, OPTIONS'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    const op=req.url().split('/').pop();
    if(op==='state')return route.fulfill({json:state,headers});
    if(op==='media'){
      const parent=JSON.parse(req.postData()).path;
      const items=(parent?movies:folders).map(name=>({name,id:parent?parent+'/'+name:name,folder:true}));
      return route.fulfill({json:{items},headers});
    }
    return route.abort();
  });
  const snap=async name=>{
    await p.waitForTimeout(580);
    await p.waitForFunction(()=>Array.from(document.images).every(i=>i.complete&&i.naturalWidth>0));
    await p.screenshot({path:join(out,name+'.jpg'),quality:92});
  };
  await p.goto(pathToFileURL(resolve('.local/ipk-app/index.html')).href);
  await p.locator('body[data-scene="night"] .channel.youtube:enabled').waitFor();
  assert.equal(await p.locator('.forecast-cell').count(),6);
  await snap('tv-home');
  await p.locator('.channel.youtube').click();
  await p.locator('[data-op=otherTime]').first().waitFor();
  await snap('tv-request');
  await p.keyboard.press('Escape');
  Object.assign(state,{credit:1800,left:1800,approved:['nas']});
  await p.locator('.channel.nas .badge.approved').waitFor();
  await p.locator('.channel.nas').click();
  await p.locator('.collection').first().waitFor();
  await snap('my-video');
  await p.locator('.collection').first().click();
  await p.locator('.movie-row .collection').first().waitFor();
  await snap('movies');
  assert.deepEqual(errors,[]);
  console.log('Captured SJ home, request, library and movies from the staged app');
} finally {await browser.close()}
