import {strict as assert} from 'node:assert';
import {chromium} from 'playwright-core';
import {start} from '../server/app.js';
import {clock} from '../server/time.js';
import {resolve,join} from 'node:path';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';

// All state and accounts are disposable. No external device or parent network connection.
const round = Number(process.argv[2] || 1);
const dest = resolve(process.argv[3] || '.local/parent-qa');
for (const f of ['session','loop']) mkdirSync(join(dest,f),{recursive:true});
const audit=[], steps=[], errors=[];
const save = (file,data) => writeFileSync(join(dest,file),JSON.stringify(data,null,2));
const actual = Date.now;
let t;
Date.now=()=>t;
const browser = await chromium.launch({channel:process.env.BROWSER||'chrome'});
try {
  for (const [name,width,height] of [['mobile',384,854],['desktop',1420,990],['compact',360,800]]) {
    const dir=mkdtempSync(join(tmpdir(),'mytv-parent-'));
    const launcher='com.private.onair';
    const info={model:'75SJ8570-UB',online:true,armed:true,current:launcher,status:'연결됨',
      apps:['youtube.leanback.v4','netflix','coupangplay','plex'].map(id=>({id,name:id}))};
    t=Date.parse('2026-12-27T22:02:15+09:00');
    const c=clock(t);
    for (const [i,n] of [34,52,25,41,62,22].entries()) {
      const date='2026-12-'+(21+i);
      c.days[date]=n*60000;
      c.usage[date]={[['nas','netflix','youtube','plex','coupang','nas'][i]]:n*60000};
    }
    let source;
    const events=[];
    writeFileSync(join(dir,'state.json'),JSON.stringify({clock:c,folder:null,positions:{},books:[],favorites:[],tvKey:'mock-paired'}));
    const app=await start({dir,port:0,arm:true,host:'192.168.1.20',connect(options){
      source=options.source;
      return {info,stop(){},async effects(e){events.push(...e);return {state:'acked'}}};
    }});
    const front=(kind,id)=>{info.current=id;source(kind,false,{appId:id})};
    const p=await browser.newPage({viewport:{width,height}});
    try {
      p.setDefaultTimeout(6500);
      p.on('pageerror',e=>errors.push(e.message));
      async function api(op,data={}) {
        const r=await p.request.post(app.url+'/api/'+op,{data,headers:{'X-OnAir':'1'}});
        assert.equal(r.status(),200,op);
        return r.json();
      }
      const check=async label=>{
        await p.evaluate(()=>document.fonts.ready);
        const checks=await p.evaluate(()=>{
          const boxes=[...document.querySelectorAll('button,.nav a,.hero,.panel,.periods,.decision')].filter(el=>el.offsetWidth>0);
          const buttons=[...document.querySelectorAll('.minute-actions button,.end-session,.decision button,.periods button')];
          const failures=boxes.filter(el=>el.getBoundingClientRect().right>innerWidth+1 || el.getBoundingClientRect().left < -1 || el.scrollWidth>el.clientWidth+2);
          return {overflow:Math.max(document.documentElement.scrollWidth-innerWidth,0),
            clipped:failures.map(el=>el.className),
            missing:[...document.images].filter(im=>im.complete&&!im.naturalWidth).length,
            tiny:[...document.querySelectorAll('.usage-icon img')].filter(im=>im.width<44).length,
            touch:buttons.filter(b=>b.getBoundingClientRect().height<44||b.getBoundingClientRect().width<44).map(b=>b.innerText),
            hidden:buttons.filter(b=>{const r=b.getBoundingClientRect();return r.bottom>innerHeight||!b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}).map(b=>b.innerText)};
        });
        audit.push({name,label,...checks});
      };
      const tap=(act,n)=>p.locator('[data-act="'+act+'"]'+(n===undefined?'':'[data-v="'+n+'"]')).first().click();
      const at=async text=>{await p.locator('#counter').filter({hasText:text}).waitFor();steps.push([name,text])};
      const shot=async (page,fullPage=false)=>{await p.evaluate(()=>document.fonts.ready);await p.screenshot({path:join(dest,'session',name+'-'+page+'.jpg'),quality:92,fullPage})};
      await api('setup',{user:'dad',mom:'simulated-mom',dad:'simulated-dad'});
      front('nas',launcher);
      await p.goto(app.url);
      await at('00:00');
      assert.equal((await api('state')).policy.rulesEnabled,false);
      assert.match(await p.locator('#localTime').innerText(),/^22:02:/);
      assert.equal(await p.locator('.rule-state').count(),0);
      await check('idle');
      await shot('idle');
      if(name==='mobile'){
        const requests=[];
        p.on('request',req=>{
          const path=new URL(req.url()).pathname;
          if (path.startsWith('/api/')) requests.push(path);
        });
        const visibility=hidden=>p.evaluate(value=>{
          Object.defineProperty(document,'hidden',{configurable:true,value});
          document.dispatchEvent(new Event('visibilitychange'));
        },hidden);
        const offline=()=>{
          Object.assign(info,{online:false,armed:false,current:'',status:'연결 끊김'});
          source('offline',false,{appId:''});
        };
        const wake=()=>{
          Object.assign(info,{online:true,armed:true,status:'연결됨'});
          front('nas',launcher);
        };
        const status=text=>p.locator('header.top .tag').filter({hasText:text}).first().waitFor();
        await p.waitForFunction(()=>!!stream && !polling && !dirty);
        await p.waitForTimeout(450);
        requests.length=0;
        await p.waitForTimeout(3200);
        assert.deepEqual(requests,[],'visible idle page is not polling every second');
        const signal=await p.evaluateHandle(()=>stream.signal);
        await visibility(true);
        assert.ok(await signal.evaluate(s=>s.aborted));
        offline();
        await p.evaluate(()=>{
          window.dispatchEvent(new Event('online'));
          window.dispatchEvent(new Event('pageshow'));
        });
        await p.waitForTimeout(4200);
        assert.deepEqual(requests,[],'hidden page has no requests even on a reconnect');
        await visibility(false);
        await status('TV 연결 대기');
        assert.equal(requests.filter(path=>path==='/api/events').length,1);
        console.log('idle 3.2s / hidden 4.2s API requests: 0, aborted stream, resumed with one stream');
        wake();
        await status('연결됨');
        offline();
        await status('TV 연결 대기');
        await p.getByText('시청 시간 미리 승인',{exact:true}).waitFor();
        await check('pre-grant');
        await shot('pre-grant');
        await tap('give',30);
        await at('30:00');
        t+=45*60000;
        assert.equal((await api('state')).left,1800);
        await tap('adjust',5);
        await at('35:00');
        await tap('adjust',-5);
        await at('30:00');
        await shot('reserved');
        await p.locator('a[href="#settings"]').click();
        await p.locator('.rules-fold summary').click();
        const field=p.locator('#rules [name=grant]');
        await field.fill('45');
        const detail=p.locator('#deviceStatus [role=status]');
        assert.equal(await detail.textContent(),'TV 연결 대기');
        assert.ok(await p.locator('#deviceStatus [data-act=remote]').isDisabled());
        // All reads take longer than the poll period. No new navigation or reload.
        const slow=async route=>{
          await new Promise(resolve=>setTimeout(resolve,1250));
          await route.continue();
        };
        await p.route('**/api/state',slow);
        wake();
        await status('연결됨');
        await detail.filter({hasText:'연결됨'}).waitFor();
        assert.ok(await p.locator('#deviceStatus [data-act=remote]').isEnabled());
        assert.equal(await field.inputValue(),'45');
        assert.ok(await field.evaluate(el=>document.activeElement===el));
        await p.unroute('**/api/state',slow);
        offline();
        await detail.filter({hasText:'TV 연결 대기'}).waitFor();
        assert.equal(await field.inputValue(),'45');
        assert.ok(await p.locator('.rules-fold').evaluate(el=>el.open));
        assert.ok(await p.locator('header [data-act=remote]').isDisabled());
        await shot('settings-live',true);
        // Losing Wi-Fi while editing must not reset inputs or repeat the grant.
        await p.context().setOffline(true);
        await p.locator('#connection').waitFor({state:'visible'});
        wake();
        await p.context().setOffline(false);
        await p.locator('#connection').waitFor({state:'hidden'});
        await detail.filter({hasText:'연결됨'}).waitFor();
        assert.equal(await field.inputValue(),'45');
        assert.equal((await api('state')).left,1800);
        await p.locator('a[href="#home"]').click();
        await status('연결됨');
        await at('30:00');
        assert.deepEqual(events,[]);
        await tap('stop');
        await tap('confirm');
        await at('00:00');
        assert.deepEqual(events,[]);
        console.log('offline pre-grant / delayed Wi-Fi / settings input / auto-resume OK');
      }
      await tap('give',30);
      await at('30:00');
      t+=60000;
      assert.equal((await api('state')).left,1800);
      front('youtube','youtube.leanback.v4');
      t+=6*60000+18000;
      await at('23:42');
      await tap('adjust',5);
      await at('28:42');
      await tap('adjust',-5);
      await at('23:42');
      await p.locator('#toast').filter({hasText:/./}).waitFor({state:'hidden'});
      await check('watching');
      await shot('0');
      await tap('history');
      await p.locator('.usage-item').first().waitFor();
      await check('7d');
      assert.equal(await p.locator('.usage-icon.logo-youtube').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(255, 255, 255)');
      await shot('1');
      // Keep the real fixed navigation in the viewport proof. For a long export,
      // move it to the end so it cannot cover the middle of an app row.
      const flow = await p.addStyleTag({content:'@media(max-width:620px){aside{position:absolute;top:auto;bottom:0}body{position:relative}}'});
      await shot('stats-full',true);
      await flow.evaluate(n=>n.remove());
      for(const days of [1,30,7]){
        await tap('period',days);
        await p.locator('[aria-pressed=true][data-v="'+days+'"]').waitFor();
        assert.equal(await p.locator('.usage-item').count(),days===1?1:5);
        await check(days+'d');
      }
      await p.locator('a[href="#home"]').click();
      await at('23:42');
      front('netflix','netflix');
      t+=1422000;
      await at('00:00');
      await p.waitForFunction(()=>!!document.querySelector('[data-act=give]'));
      assert.equal((await api('state')).used,1800);
      assert.deepEqual(events.slice(-2),['close','return']);
      front('nas',launcher);
      await p.locator('.current-app').filter({hasText:'MyTV'}).waitFor();
      await tap('custom');
      await p.locator('#custom input').fill('35');
      await p.locator('#custom .primary').click();
      await at('35:00');
      await tap('adjust',-10);
      await at('25:00');
      await tap('adjust',-30);
      await tap('confirm');
      await at('00:00');
      assert.ok(!events.includes('off'));
      await p.locator('a[href="#settings"]').click();
      assert.equal(await p.locator('#rules').isVisible(),false);
      await p.locator('.rules-fold summary').click();
      const toggle=p.locator('[name=rulesEnabled]');
      assert.equal(await toggle.isChecked(),false);
      await toggle.check();
      await p.locator('#rules button[type=submit]').click();
      await p.locator('#rules').waitFor({state:'hidden'});
      assert.equal((await api('state')).reason,'허용 시간 외');
      await p.locator('.rules-fold summary').click();
      await toggle.uncheck();
      await p.locator('#rules button[type=submit]').click();
      await p.locator('#rules').waitFor({state:'hidden'});
      assert.equal((await api('state')).reason,'');
      await p.locator('a[href="#home"]').click();
      await api('request',{target:'youtube',minutes:60});
      await p.locator('#incoming .decision').waitFor();
      await p.locator('#toast').filter({hasText:/./}).waitFor({state:'hidden'});
      await check('request');
      await shot('2');
      await tap('custom');
      await p.locator('#custom input').fill('15');
      await p.locator('#custom .primary').click();
      await at('15:00');
      assert.equal((await api('state')).left,900);
      console.log(name,'grant / adjust / 0 / hours / custom request OK');
    } finally {
      await p.close();await app.stop();rmSync(dir,{recursive:true,force:true});
    }
  }
  assert.deepEqual(errors,[]);
  const pass=audit.every(a=>!a.overflow&&!a.clipped.length&&!a.hidden.length&&!a.tiny&&!a.missing&&!a.touch.length);
  save('loop/audit-r'+round+'.json',{pass,audit,errors});
  save('loop/task-r'+round+'.json',{pass:!errors.length,steps,result_text:'30분 지급, 앱 전환, 5분 추가와 차감, 만료 00:00, 35분 수동 지급 및 전액 차감, 규칙 복원, 요청 변경 승인 15:00'});
  console.log('audit',pass,'scenarios',audit.length);
  assert.ok(pass);
} finally {
  Date.now=actual;
  await browser.close();
}
