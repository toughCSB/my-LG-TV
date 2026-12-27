// Exercise the staged TV package without contacting the TV, the NAS or any public host.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';

const sj=process.argv.includes('--sj');
const out=sj?'.local/visual-sj-0419/':'.local/visual-045/';
fs.mkdirSync(out,{recursive:true});
// Local JPEG fixtures exercise the same MIME check as a Plex response.
const sample=[
 ['기묘한 이야기', 'movies.jpg', 52, 1225, 2016, '미스터리 · SF', '작은 마을에서 한 소년이 사라진다. 친구들은 그를 찾던 중 특별한 능력을 가진 소녀와 마주치고, 마을에 감춰진 또 다른 세계의 흔적을 발견한다.'],
 ['왕좌의 게임','tv-home.jpg',61,0,2011,'판타지','일곱 왕국을 둘러싼 왕가의 갈등이 시작된다.'],
 ['퀸스 갬빗','my-video.jpg',58,2420,2020,'드라마','체스에 천부적인 재능을 지닌 소녀가 세계 최강에 도전한다.'],
 ['폴아웃','tv-request.jpg',65,0,2024,'SF','지하 벙커에서 살아온 루시가 바깥세상으로 첫발을 내딛는다.'],
 ['하우스 오브 드래곤','phone-time.jpg',63,0,2022,'판타지','왕위를 잇기 위한 가문의 선택이 전쟁의 불씨가 된다.'],
 ['사랑의 불시착','phone-stats.jpg',75,0,2019,'로맨스','우연한 만남으로 시작된 두 사람의 이야기.']
];
const state={credit:2700,left:2700,unified:true,requests:[],approved:[],denied:[],tvOnline:true,tvCanControl:true,tvStatus:'48C2 테스트 · 연결됨',app:'nas',folder:'미디어',books:[],favorites:[],youtubeId:'youtube.leanback.v4'};
if(sj)state.tvStatus='연결됨';
const target='추천 시리즈';
const rows=sample.map(([title,poster,minutes,position,year,genre,overview],i)=>{
 const name=title+' ('+year+').1080p.WEB-DL.HEVC.AAC.mkv';
 return {name,id:target+'/'+name,size:Math.round((2+i/4)*1073741824),position,modified:Date.UTC(2026,11,25-i),
   movie:{title,year,overview,genre,duration:minutes*60,poster:true,art:i===0}};
});
for(let i=0;i<8;i++){
 const name='후속작 '+(i+1)+' (2025) 2160p HDR10 HEVC.mkv';
 rows.push({name,id:target+'/'+name,size:1024*1024*900,position:0,modified:Date.UTC(2026,11,10-i)});
}
const b=await chromium.launch({channel:'chrome',headless:true});
try {
 const p=await b.newPage({viewport:{width:1920,height:1080},deviceScaleFactor:0.625});
 p.setDefaultTimeout(4500);
 const errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 await p.addInitScript(()=>{const interval=window.setInterval;window.setInterval=(cb,n)=>{if(n===60000)window.refreshTitles=cb;return interval(cb,n);};localStorage.setItem('server','http://127.0.0.1:4381');localStorage.setItem('tv-key','fixture');});
 let count=0;
 await p.route('**/*',async route=>{
   const req=route.request(),url=req.url(); if(url.startsWith('file:'))return route.continue();
   if(!url.startsWith('http://127.0.0.1:4381/api/'))return route.abort();
   const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'X-OnAir,X-TV,Content-Type'};
   if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
   const q=JSON.parse(req.postData()||'{}'),op=url.split('/').pop();
   let json=state;
   if(op==='media'&&q.artwork){
     const idx=rows.findIndex(x=>x.id===q.path);
     const name=q.artwork==='art'?'movies.jpg':sample[idx][1];
     const buf=fs.readFileSync('docs/screenshots/'+name);
     json={image:'data:image/jpeg;base64,'+buf.toString('base64')};
     count++;
   } else if(op==='media'){
     if(!q.tv || !q.details)errors.push('missing TV metadata request');
     json={items:q.path===target?rows:[{name:target,id:target,folder:true}]};
   }
   else if(op==='play') errors.push('unexpected playback');
   await route.fulfill({headers,json});
 });
 const press=k=>p.keyboard.press(k);
 const snap=async name=>{await p.waitForTimeout(270);await p.screenshot({path:out+name+'.png'});};
 const chosen=()=>p.locator('.title-item:focus').getAttribute('data-v');
 const fits=()=>p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth && document.documentElement.scrollHeight<=innerHeight+1 &&
  Array.from(document.querySelectorAll('.title-item,.title-actions,.title-nav button')).every(el=>{
   const r=el.getBoundingClientRect();return r.top>=0 && r.left>=0 && r.right<=innerWidth+1 && r.bottom<innerHeight;
  }));
 await p.goto(pathToFileURL(path.resolve(sj?'.local/ipk-app/index.html':'.local/ipk-c2/index.html')).href);
 await p.locator('.channel.nas').click();
 await p.locator('.collection').first().click();
 await p.locator('.title-back.has-picture').waitFor();
 await p.waitForFunction(()=>document.querySelectorAll('.title-image.has-picture').length===6);
 await snap('posters');
 assert.equal(await chosen(),rows[0].id);
 assert.ok(await fits(),'poster bounds');
 assert.equal(count,7);
 await press('0');
 await p.locator('.details-poster.has-picture').waitFor();
 assert.equal(await p.locator('#detailsTitle').textContent(),rows[0].movie.title);
 assert.ok((await p.locator('.details-scroll').textContent()).includes(rows[0].movie.overview));
 await snap('details-0414');
 await press('ArrowRight');await press('Enter');
 assert.equal(await chosen(),rows[0].id);
 await p.locator('[data-op=detailsVideo]').click();
 await p.locator('#detailsLayer').waitFor();
 await press('0');assert.equal(await chosen(),rows[0].id);
 assert.ok(await p.locator('.title-item:focus .seen-bar i').evaluate(e=>Math.abs(e.getBoundingClientRect().width/e.parentElement.getBoundingClientRect().width - 1225/3120)<0.005));
 await press('1');await p.locator('.title-back.has-picture').waitFor();await snap('list');
 assert.ok(await fits(),'list bounds');
 await press('0');await p.locator('#detailsLayer').waitFor();await press('Escape');
 assert.equal(await p.locator('#detailsLayer').count(),0);
 assert.equal(await chosen(),rows[0].id);
 await press('2');await press('ArrowDown');await press('ArrowDown');await snap('drawer');
 assert.equal(await p.locator('.sort-menu button:focus').textContent(),'최신순');
 await press('Escape');assert.equal(await chosen(),rows[0].id);
 await press('ArrowDown'); const second=await chosen();
 await press('ArrowUp');await press('ArrowUp');
 await p.locator('[data-op=viewVideo].chosen:focus').waitFor();
 await press('ArrowRight');await press('Enter');assert.equal(await chosen(),rows[0].id);
 await press('ArrowRight');assert.equal(await chosen(),second);
 await press('2');await press('ArrowDown');await press('Enter');
 assert.equal(await chosen(),second);assert.match(await p.locator('[data-op=sortVideo]').innerText(),/역순/);
 await p.locator('[data-op=sortVideo]').click();
 await p.getByRole('button',{name:'이름순',exact:true}).click();
 assert.equal(await chosen(),second);
 await press('ArrowDown');
 assert.equal(await p.locator('.title-item:focus b').textContent(),'후속작 2');
 await snap('fallback');
 await press('ArrowUp');await press('ArrowDown');
 assert.equal(await p.locator('.title-item:focus b').textContent(),'후속작 2');
 await press('ArrowLeft');await press('ArrowLeft');
 assert.equal(await p.locator('.title-item:focus b').textContent(),'하우스 오브 드래곤');
 await p.locator('[data-op=jumpResume]').click();
 assert.equal(await chosen(),rows[0].id);
 await press('Enter');await p.locator('[data-op=playResume]').waitFor();await press('Escape');
 await p.locator('.title-item:focus').waitFor();assert.equal(await chosen(),rows[0].id);
 await press('1');await press('Escape');await p.locator('.collection:focus').waitFor();await press('Enter');
 await p.locator('.view-list').waitFor();
 await p.setViewportSize({width:1280,height:720});
 assert.ok(await fits(),'720p bounds');
 await press('1');assert.ok(await fits(),'720p poster bounds');
 const oldSelection=await chosen();
 const extra='신작 (2026).1080p.mkv';
 rows.push({id:target+'/'+extra,name:extra,size:1048576,position:0,modified:Date.now()});
 await p.evaluate(()=>window.refreshTitles());
 await p.waitForFunction(()=>document.querySelector('#titleCount').textContent.endsWith('/ 15'));
 assert.equal(await chosen(),oldSelection);
 const selectedRow=rows.find(row=>row.id===oldSelection);
 selectedRow.movie={title:'새로운 제목',overview:'Plex 자동 갱신 완료'};
 await p.evaluate(()=>window.refreshTitles());
 await p.getByText('Plex 자동 갱신 완료').waitFor();
 assert.equal(await chosen(),oldSelection);
 rows[3].movie.addedAt=Date.UTC(2026,11,31);
 await p.evaluate(()=>window.refreshTitles());
 await p.waitForTimeout(250);
 await press('2');
 const addedButton=p.getByRole('button',{name:'최근 추가순',exact:true});
 assert.ok(await addedButton.evaluate(e=>e.getBoundingClientRect().bottom<=innerHeight));
 await addedButton.click();
 assert.equal(await chosen(),rows[3].id,'Plex addition takes precedence over mtime');
 await press('2');state.unified=false;state.credit=state.left=0;
 await p.locator('.channel.nas').waitFor();
 assert.equal(await p.locator('#sortLayer').count(),0);
 assert.deepEqual(errors,[]);
 console.log('PASS titles · six visible covers only, resume progress, both views, sort apply/cancel, paging, saved view, live additions, metadata refresh, revoke, 720p/1080p');
} finally {await b.close();}
