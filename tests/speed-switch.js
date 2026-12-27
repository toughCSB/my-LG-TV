// Run after build:c2 with an existing 1080p AVC/AAC clip (at least 40s). No encoder.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
const clip=readFileSync(process.argv[2]||'.local/mse-044.mp4');
const b=await chromium.launch({channel:'chrome',headless:true});
try{
 const p=await b.newPage({viewport:{width:1920,height:1080}});
 const movie='21.MOVIE', set=movie+'/Collection (소장용)', anime=set+'/Animation';
 const dirs=(...paths)=>paths.map(id=>({name:id.split('/').pop(),id,folder:true}));
 p.setDefaultTimeout(5500);
 const errors=[], requests=[], signals=[],opened=[];
 const state={credit:900,left:900,unified:true,requests:[],approved:[],denied:[],tvOnline:true,tvCanControl:true,
   tvStatus:'48C2 테스트 · 연결됨',app:'nas',folder:'미디어',books:[],favorites:[],youtubeId:'youtube.leanback.v4'};
 p.on('pageerror',e=>errors.push(e.message));
 await p.addInitScript(()=>{localStorage.setItem('server','http://127.0.0.1:4381');localStorage.setItem('tv-key','fixture');});
 const headers={'Access-Control-Expose-Headers':'Content-Range,Accept-Ranges','Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'POST, GET, OPTIONS','Access-Control-Allow-Headers':'X-OnAir,X-TV,Content-Type,Range'};
 await p.route('**/*',async route=>{
   const r=route.request(),url=new URL(r.url());
   if(url.protocol==='file:')return route.continue();
   if(url.hostname!=='127.0.0.1')return route.abort();
   if(r.method()==='OPTIONS')return route.fulfill({headers,status:204});
   if(url.pathname==='/stream/demo/sub')return route.fulfill({headers,contentType:'text/vtt',body:'WEBVTT\n\n00:00:00.000 --> 00:00:35.000\n<font color="red">한국어 자막</font>\n둘째 줄\n'});
   if(url.pathname.startsWith('/stream/')){
     requests.push(url.pathname + url.search);
     if(url.pathname!=='/stream/demo'){errors.push('unexpected rendition');return route.abort();}
     const range=/^bytes=(\d+)-(\d*)$/.exec(r.headers().range||'');
     const from=range?Number(range[1]):0, to=range&&range[2]?Math.min(clip.length-1,Number(range[2])):clip.length-1;
     const extra={'Accept-Ranges':'bytes'};
     if(range)extra['Content-Range']='bytes '+from+'-'+to+'/'+clip.length;
     return route.fulfill({status:range?206:200,headers:{...headers,...extra},contentType:'video/mp4',body:clip.subarray(from,to+1)});
   }
   const op=url.pathname.split('/').pop(),input=r.postDataJSON();
   let json=state;
   if(op==='media'){
     const dir=input.path;
     json={items:!dir?dirs(movie,'22.한국 드라마','24.TV'):
       dir==='22.한국 드라마'?[1,2,3].map(i=>({id:dir+'/Episode '+i+'.mp4',name:'Episode '+i+'.mp4',size:clip.length,position:0})):
       dir===movie?dirs(movie+'/New Movie',set):
       dir===set?dirs(set+'/Korean',anime):
       dir==='24.TV'||dir===anime ? dirs(dir+'/Movie'):
       [{name:'sample.mp4',id:dir+'/sample.mp4',size:clip.length,position:0},...dirs(dir+'/Subs')]};
   }
   if(op==='play'){opened.push(input.path);state.app='nas-play';json={playId:'sample'+opened.length,app:state.app,url:'/stream/demo',sub:'/stream/demo/sub',speedStream:false,fastStream:false};}
   if(op==='position'){signals.push(input);json={playId:'sample',app:'nas-play',playing:true};}
   return route.fulfill({headers,json});
 });
 await p.goto(pathToFileURL(resolve('.local/ipk-c2/index.html')).href);
 await p.locator('.channel.nas').click();
 const cards=p.locator('.collection');
 const order=()=>cards.evaluateAll(nodes=>nodes.map(el=>el.dataset.v));
 const enter=async id=>p.locator('.collection[data-v="'+id+'"]').click();
 await cards.first().waitFor();
 assert.deepEqual(await order(),[movie,'22.한국 드라마','24.TV']);
 await enter('24.TV');
 assert.equal(await p.evaluate(()=>localStorage.getItem('video-recent-covers')),null);
 await p.locator('.title-item').first().click();
 const watch=p.locator('#rates');
 const video=p.locator('video');
 await p.waitForFunction(()=>document.querySelector('video').currentTime>.15);
 await p.waitForFunction(()=>document.querySelector('#watchProfile').textContent.includes('fps'));
 const profile=await p.locator('#watchProfile').textContent();
 console.log('PROFILE',profile);
 assert.match(profile,/1920×1080.*H\.264.*fps.*AAC.*Mbps/);
 assert.equal(await video.getAttribute('data-limit'),'20');
 const original=await video.evaluate(v=>v.currentSrc);
 assert.match(original,/\/stream\/demo$/);
 await p.locator('#subtitle').waitFor();
 assert.equal(await p.locator('#subtitle').textContent(),'한국어 자막\n둘째 줄');
 await p.keyboard.press('s');
 assert.equal(await p.locator('#subtitle').isVisible(),false);
 await p.keyboard.press('s');
 await p.locator('#subtitle').waitFor();
 await p.evaluate(async()=>{
   window.PalmServiceBridge=function(){};
   const dec=await window.MyTvAc3();
   dec.free();
   const v=document.querySelector('video');
   window.loads=0;v.addEventListener('loadstart',()=>window.loads++);
 });
 const check=async n=>{
  try{
    await p.waitForFunction(n=>{
     const v=document.querySelector('video'),r=document.querySelector('#rates');
     return r.dataset.status==='local' && +r.dataset.actual===n/10 && v.readyState>=3 && !v.paused;
    },n,{timeout:12500});
  }catch(e){
    console.log(await watch.evaluate(x=>[x.dataset.status,x.dataset.failure,x.dataset.actual]),errors);
    throw e;
  }
  assert.equal(await video.evaluate(v=>v.videoWidth),1920);
  assert.equal(await video.evaluate(v=>v.videoHeight),1080);
 };
 const picture=p.locator('#pictureSwitch');
 const yellow=async(repeat=false)=>p.evaluate(repeat=>document.dispatchEvent(new KeyboardEvent('keydown',{keyCode:405,bubbles:true,repeat})),repeat);
 const rect=async()=>video.evaluate(v=>[v.offsetLeft,v.offsetTop,v.offsetWidth,v.offsetHeight,getComputedStyle(v).objectFit]);
 const area=async(width,height)=>{await p.setViewportSize({width,height});await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));};
 assert.deepEqual(await rect(),[0,0,1920,1080,'contain']);
 await area(1440,1080);
 assert.deepEqual(await rect(),[0,135,1440,810,'contain']);
 await yellow();await yellow(true);
 assert.equal(await picture.innerText(),'꽉 채우기');
 assert.deepEqual(await rect(),[-240,0,1920,1080,'contain']);
 await picture.click();
 assert.deepEqual(await rect(),[0,0,1440,1080,'fill']);
 await p.keyboard.press('a');
 assert.deepEqual(await rect(),[-576,-189,2592,1458,'contain']);
 await yellow();await area(1920,800);
 assert.deepEqual(await rect(),[249,0,1422,800,'contain']);
 await yellow();
 assert.deepEqual(await rect(),[0,-140,1920,1080,'contain']);
 await area(1920,1080);
 assert.equal(await p.evaluate(()=>window.loads),0);
 assert.equal(await video.evaluate(v=>v.currentSrc),original);
 assert.equal(await p.evaluate(()=>localStorage.getItem('video-recent-covers')),'["24.TV"]');
 await p.keyboard.press('ArrowDown');
 assert.equal(await p.locator('#watchHud').getAttribute('class'),'hidden-hud');
 await p.keyboard.press('ArrowUp');
 assert.equal(await p.locator('#watchHud').getAttribute('class'),'');
 assert.equal(await watch.locator('[aria-pressed="true"]').getAttribute('data-rate'),'10');
 await p.keyboard.press('5');
 await check(15);
 await yellow();await check(15);
 assert.equal(await picture.innerText(),'늘이기');
 await yellow();await check(15);
 assert.equal(await picture.innerText(),'확대 135%');
 await p.locator('#subtitle').waitFor();
 assert.ok(await p.evaluate(()=>{
   const box=key=>document.getElementById(key).getBoundingClientRect(), rates=box('rates');
   const first=document.querySelector('#rates span').getBoundingClientRect();
   const last=document.querySelector('#rates button:last-child').getBoundingClientRect();
   return ['pictureSwitch','subSwitch'].every(k=>box(k).top>box('watchBar').bottom && box(k).bottom<box('watchHint').top) &&
     box('pictureSwitch').right<first.left && last.right<box('subSwitch').left &&
     box('subtitle').bottom<rates.top && document.documentElement.scrollWidth<=innerWidth;
 }));
 await p.screenshot({path:'.local/player-0414.png'});
 const frames=await video.evaluate(v=>v.getVideoPlaybackQuality().totalVideoFrames);
 await p.waitForTimeout(1700);
 const live=await video.evaluate(v=>[v.getVideoPlaybackQuality().totalVideoFrames,v.getVideoPlaybackQuality().droppedVideoFrames,v.currentTime]);
 assert.ok(live[0]-frames>=45,'expected rendered video frames '+JSON.stringify(live));
 await p.keyboard.press('0');await check(20);
 const doubleStart=await video.evaluate(v=>[v.getVideoPlaybackQuality().totalVideoFrames,v.getVideoPlaybackQuality().droppedVideoFrames,v.currentTime]);
 await p.waitForTimeout(2200);
 const doubleEnd=await video.evaluate(v=>[v.getVideoPlaybackQuality().totalVideoFrames,v.getVideoPlaybackQuality().droppedVideoFrames,v.currentTime]);
 const outputFps=(doubleEnd[0]-doubleStart[0]-doubleEnd[1]+doubleStart[1])/(doubleEnd[2]-doubleStart[2]);
 console.log('2x AVC delivered frames/sec',outputFps.toFixed(1));
 assert.ok(outputFps>=42,'missing pictures at 2x');
 await p.keyboard.press('ArrowDown');await check(20);
 await p.keyboard.press('ArrowUp');await check(20);
 await p.keyboard.press('5');await check(15);
 for(const n of [14,13,12,11]){await p.keyboard.press(String(n-10));await check(n);}
 assert.equal(await p.evaluate(()=>window.loads),1);
 assert.ok(!signals.some(s=>s.stopped));
 await p.keyboard.press('ArrowRight');
 await check(11);
 await p.keyboard.press('ArrowLeft');
 await check(11);
 assert.equal(await picture.innerText(),'확대 135%');
 await p.keyboard.press('Enter');
 await p.waitForFunction(()=>document.querySelector('video').paused);
 await p.keyboard.press('Enter');
 await p.waitForFunction(()=>!document.querySelector('video').paused);
 await p.keyboard.press('9');
 await p.waitForFunction(()=>document.querySelector('video').currentSrc.startsWith('http:')&&!document.querySelector('video').paused);
 await p.keyboard.press('1');
 await check(11);
 await p.keyboard.press('Escape');
 await p.locator('#watch').waitFor({state:'hidden'});
 await p.locator('.title-item:focus').waitFor();
 assert.equal(await p.locator('#subtitle').isVisible(),false);
 await p.keyboard.press('Escape');
 await cards.first().waitFor();
 assert.deepEqual(await order(),['24.TV',movie,'22.한국 드라마']);
 assert.equal(await p.locator('.collection:focus').getAttribute('data-v'),'24.TV');
 await enter(movie); await enter(set); await enter(anime);
 await p.locator('.title-item').first().click();
 await p.waitForFunction(()=>document.querySelector('video').currentTime>.15);
 assert.equal(await picture.innerText(),'화면 맞춤');
 assert.deepEqual(await rect(),[0,0,1920,1080,'contain']);
 await p.keyboard.press('Escape');
 await p.locator('.title-item:focus').waitFor();
 await p.keyboard.press('Escape');
 await cards.first().waitFor();
 assert.deepEqual(await order(),[anime,set+'/Korean']);
 await p.keyboard.press('Escape');
 await p.locator('.collection[data-v="'+set+'"]:focus').waitFor();
 assert.deepEqual(await order(),[set,movie+'/New Movie']);
 await p.keyboard.press('Escape');
 await p.locator('.collection[data-v="'+movie+'"]:focus').waitFor();
 assert.deepEqual(await order(),[movie,'24.TV','22.한국 드라마']);
 await p.reload();
 await p.locator('.channel.nas').click();
 await cards.first().waitFor();
 assert.deepEqual(await order(),[movie,'24.TV','22.한국 드라마']);
 await p.evaluate(()=>{window.PalmServiceBridge=function(){};});
 await enter('24.TV');
 await p.locator('.title-item').first().click();
 await check(11);
 assert.equal(await picture.innerText(),'확대 135%');
 const prefs=await p.evaluate(()=>localStorage.getItem('mytv-video-options-v1'));
 assert.equal(JSON.parse(prefs).length,1);
 assert.doesNotMatch(prefs,/Movie|stream|sample|fixture|TV/);
 await p.keyboard.press('Enter');
 await p.waitForFunction(()=>document.querySelector('video').paused);
 await p.keyboard.press('ArrowRight');
 await p.waitForFunction(()=>document.querySelector('video').currentSrc.startsWith('http:') && !document.querySelector('video').seeking);
 await p.keyboard.press('Enter');
 await check(11);
 await p.keyboard.press('Escape');
 await p.locator('#watch').waitFor({state:'hidden'});
 await p.locator('.title-item:focus').waitFor();
 await p.keyboard.press('Escape');
 await cards.first().waitFor();
 await enter('22.한국 드라마');
 await p.locator('.title-item').first().focus();
 await p.keyboard.press('0');
 await p.locator('#detailsLayer button').first().waitFor();
 await p.keyboard.press('Enter');
 const episode=async n=>{
   await p.waitForFunction(n=>document.querySelector('#caption').textContent.includes('Episode '+n)&&document.querySelector('video').currentTime>0&&!document.querySelector('video').paused,n);
   assert.equal(opened.at(-1),'22.한국 드라마/Episode '+n+'.mp4');
 };
 await episode(1);
 assert.ok(await p.locator('#previousVideo').isDisabled());
 await p.keyboard.press('8');await episode(2);
 await p.locator('#nextVideo').click();await episode(3);
 assert.ok(await p.locator('#nextVideo').isDisabled());
 await p.keyboard.press('7');await episode(2);
 await p.locator('#previousVideo').click();await episode(1);
 await p.keyboard.press('Escape');
 assert.equal(await p.locator('#watch').isVisible(),false);
 console.log('PASS details to playback, previous/next keys & buttons, bounds and 0 context');
 console.log('PASS file-specific 1.1x/zoom restored after reload and paused seek, bounded local options');
 console.log('PASS recent covers across 3 levels, reload, yellow key/hold and click, fit/crop/stretch/zoom, no stream reload');
 assert.deepEqual([...new Set(requests)],['/stream/demo']);
 assert.deepEqual(errors,[]);
 console.log('PASS single-folder OK, 2-line subtitle on/off, real 1080p MSE and WebAudio clock, +'+(live[0]-frames)+' frames, dropped='+live[1]+', rates 1.1-1.5/2, one source, pause, resume, original, stop');
}finally{await b.close()}
