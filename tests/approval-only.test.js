import {test} from 'node:test';
import assert from 'node:assert/strict';
import {clock, act, view, hasViewing} from '../server/time.js';
import {start} from '../server/app.js';
import {mkdtempSync, readFileSync, writeFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const minute = 60000;
const t = Date.parse('2026-12-27T23:59:30+09:00');
function ready() {
  const s = clock(t);
  act(s, 'policy', {...s.policy, rulesEnabled:false, mode:'C', weekday:1, weekend:1, continuous:1, pinAuto:true}, t);
  return s;
}
test('미리 승인 · TV 꺼짐, 연결 단절, 자정, 홈·HDMI 대기 중 차감 없이 첫 영상부터 합산',()=>{
  const s=ready();
  act(s,'source',{app:'offline'},t);
  assert.deepEqual(act(s,'grant',{rev:s.rev,minutes:30},t).effects,[]);
  assert.throws(()=>act(s,'grant',{rev:s.rev,minutes:30},t));
  act(s,'tick',{},t+minute); // The first poll after midnight advances the daily revision.
  act(s,'adjust',{rev:s.rev,minutes:10},t+minute);
  act(s,'source',{app:'off'},t+2*minute);
  act(s,'adjust',{rev:s.rev,minutes:-5},t+3*minute);
  for (const [i,app] of ['offline','hdmi','home','nas','youtube'].entries()) {
    assert.deepEqual(act(s,'source',{app},t+(600+i)*minute).effects,[]);
    assert.equal(view(s).left,2100);
    assert.equal(view(s).used,0);
  }
  act(s,'source',{app:'offline'},t+605*minute);
  assert.equal(view(s).left,2040);
  act(s,'source',{app:'netflix'},t+660*minute);
  assert.equal(view(s).left,2040);
  assert.deepEqual(act(s,'tick',{},t+694*minute).effects,['close','return']);
  assert.equal(view(s).credit,0);
});
test('부모 승인 전용 · 네 앱과 My Video 합산, 자정 분리, 승인 소진 후 다시 차단', () => {
  const s = ready();
  assert.deepEqual(act(s,'source',{app:'youtube',pinVerified:true},t).effects,['close']);
  assert.equal(view(s).maxMinutes,1440);
  act(s,'grant',{rev:s.rev,minutes:5},t);
  act(s,'source',{app:'home'},t+minute);
  assert.equal(view(s).left,240);
  assert.equal(view(s).used,30);
  assert.deepEqual(s.usage['2026-12-27'],{youtube:30000});
  for (const [i,app] of ['netflix','coupang','plex','nas-play'].entries()) {
    act(s,'source',{app},t+(i+2)*minute);
    const result=act(s,'tick',{},t+(i+3)*minute);
    assert.equal(view(s).left,180-60*i);
    if (i===3) assert.deepEqual(result.effects,['close','return']);
  }
  assert.equal(hasViewing(s),false);
  assert.equal(view(s).credit,0);
  assert.deepEqual(s.usage['2026-12-28'],{youtube:30000,netflix:minute,coupang:minute,plex:minute,nas:minute});
  assert.deepEqual(s.days,{'2026-12-27':30000,'2026-12-28':270000});
  assert.deepEqual(act(s,'source',{app:'youtube'},t+7*minute).effects,['close']);
  assert.equal(view(s).used,270);
});
test('앱별 통계 · 부모 모드, 홈, 오프라인 제외. 과거 합계 보존, 세부 기록은 30일만 유지',()=>{
  const s=ready();
  s.days[s.date]=s.used=5*minute;
  act(s,'source',{app:'nas'},t);
  act(s,'parentEnter',{},t);
  act(s,'source',{app:'netflix'},t);
  act(s,'source',{app:'offline'},t+1000);
  assert.equal(s.parentMode,false);
  act(s,'grant',{rev:s.rev,minutes:10},t+1000);
  act(s,'source',{app:'home'},t+2000);
  act(s,'source',{app:'app:test'},t+3000);
  act(s,'adjust',{rev:s.rev,minutes:-10},t+5000);
  assert.deepEqual(s.usage,{'2026-12-27':{other:2000}});
  assert.equal(s.used,302000);
  act(s,'tick',{},t+30*86400000);
  assert.deepEqual(s.usage,{});
  assert.equal(s.days['2026-12-27'],302000);
});
test('자정 전 요청 60초 유지, 두 폰 중복 조작 방지, 차감 0과 즉시 종료 구별',()=>{
  const s=ready();
  const {id}=act(s,'request',{minutes:30},t);
  act(s,'approve',{id},t+59000);
  const rev=s.rev;
  act(s,'adjust',{rev,minutes:10},t+minute);
  assert.throws(()=>act(s,'adjust',{rev,minutes:10},t+minute));
  assert.equal(view(s).left,2400);
  act(s,'source',{app:'plex'},t+minute);
  const end=act(s,'adjust',{rev:s.rev,minutes:-40},t+minute+1000);
  assert.deepEqual(end.effects,['close','return']);
  assert.equal(view(s).credit,0);
  act(s,'source',{app:'nas'},t+minute+2000);
  act(s,'grant',{minutes:30,rev:s.rev},t+minute+3000);
  act(s,'source',{app:'coupang'},t+minute+4000);
  assert.deepEqual(act(s,'stop',{rev:s.rev},t+minute+5000).effects,['close','off']);
  const next=ready();
  act(next,'request',{minutes:10},t);
  act(next,'tick',{},t+minute);
  assert.equal(next.asked,null);
});
test('규칙 끄기 · 저장해 둔 설정 보존, 구버전 저장과 켜기, 수동 금지 별도',()=>{
  const s=ready();
  const {rulesEnabled,...old}=s.policy;
  act(s,'policy',old,t);
  assert.equal(s.policy.rulesEnabled,false);
  assert.throws(()=>act(s,'policy',{...old,rulesEnabled:'false'},t));
  act(s,'block',{rev:s.rev},t);
  assert.throws(()=>act(s,'grant',{rev:s.rev,minutes:5},t));
  act(s,'unblock',{},t);
  act(s,'policy',{...old,rulesEnabled:true},t);
  assert.equal(view(s).reason,'허용 시간 외');
  assert.equal(s.policy.weekend,1);
});
test('NAS 재시작 · 기존 규칙을 한 번만 끄고 재활성화와 시청 기록 보존',async ctx=>{
  const dir=mkdtempSync(join(tmpdir(),'mytv-rules-'));
  const file=join(dir,'state.json');
  const c=clock(Date.now());
  c.policy.weekday=45;
  c.days[c.date]=c.used=12345;
  writeFileSync(file,JSON.stringify({clock:c,folder:null,positions:{},favorites:[],books:[]}));
  ctx.after(()=>rmSync(dir,{recursive:true,force:true}));
  for(const enabled of [false,true]){
    const app=await start({port:0,dir});
    try{
      const prior=JSON.parse(readFileSync(file,'utf8')).clock;
      assert.equal(prior.policy.rulesEnabled,enabled);
      assert.equal(prior.policy.weekday,45);
      assert.equal(prior.days[c.date],12345);
    }finally{await app.stop()}
    const data=JSON.parse(readFileSync(file,'utf8'));
    data.clock.policy.rulesEnabled=true;
    writeFileSync(file,JSON.stringify(data));
  }
});
