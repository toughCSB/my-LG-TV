import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clock, act, view } from '../server/time.js';
const noon = Date.parse('2026-12-21T12:00:00+09:00');
const min = 60000;
test('짧은 승인·차감도 5분/1분 경고, 중복 억제, 시간 연장 뒤 재경고', () => {
  const s = clock(noon);
  act(s, 'grant', {minutes:5,rev:s.rev}, noon);
  act(s, 'source', {app:'youtube'}, noon);
  const tick = at => act(s, 'tick', {}, noon + at).effects;
  assert.deepEqual(tick(0), ['warn:5']);
  assert.deepEqual(tick(100), []);
  act(s, 'adjust', {minutes:-4,rev:s.rev}, noon + 200);
  assert.deepEqual(tick(250), ['warn:1']);
  assert.deepEqual(tick(300), []);
  act(s,'adjust',{minutes:5,rev:s.rev},noon+300);
  assert.equal(view(s,noon+300).left,360);
  assert.deepEqual(tick(min), ['warn:5']);
  assert.deepEqual(tick(5*min), ['warn:1']);
  assert.deepEqual(tick(6*min), ['close','return']);
});
test('두 부모의 중복 승인 방지, NAS에서는 정지, 20분 재개 후 순서대로 종료', () => {
  const s = clock(noon);
  const ask = act(s, 'request', {}, noon);
  act(s, 'approve', { id: ask.id, minutes: 30 }, noon);
  assert.throws(() => act(s, 'approve', { id: ask.id, minutes: 30 }, noon));
  act(s, 'source', { app: 'youtube' }, noon);
  act(s, 'source', { app: 'nas' }, noon + 10 * min);
  assert.equal(view(s, noon + 35 * min).left, 1200);
  act(s, 'source', { app: 'youtube' }, noon + 40 * min);
  assert.equal(view(s, noon + 59 * min).left, 60);
  const result = act(s, 'tick', {}, noon + 60 * min);
  assert.deepEqual(result.effects.slice(-2), ['close', 'return']);
  assert.equal(view(s, noon + 60 * min).used, 1800);
  assert.deepEqual(act(s, 'tick', {}, noon + 61 * min).effects, []);
});
test('시청 한 번 승인 후 모든 앱 전환, 폴더 탐색 정지, 만료 시 일괄 회수', () => {
  const s=clock(noon);
  const req=act(s,'request',{target:'tv',minutes:30},noon);
  const second=act(s,'request',{target:'youtube',minutes:60},noon+3000);
  assert.equal(req.id,second.id);
  assert.equal(s.requests.length,1);
  assert.equal(s.asked.minutes,30);
  act(s,'approve',{id:req.id},noon+5000);
  assert.equal(view(s).credit,1800);
  for (const [i,app] of ['youtube','netflix','coupang','plex','nas-play','nas'].entries()) {
    const result=act(s,'source',{app},noon+(i+1)*min);
    assert.ok(!result.effects.includes('close'));
    assert.equal(view(s).left,1800-i*60);
    assert.equal(view(s).watching,app!=='nas');
  }
  act(s,'source',{app:'youtube'},noon+16*min);
  assert.equal(view(s).left,1500);
  assert.deepEqual(act(s,'tick',{},noon+41*min).effects,['close','return']);
  assert.equal(view(s).unified,false);
  assert.deepEqual(s.approved,[]);
});
test('부모 모드는 자녀 한도, 금지 및 자정과 독립적이고 입력 이탈·전원·연결 종료 후 남지 않는다', () => {
  for(const end of ['hdmi','off','offline','parentExit']){
    const s=clock(noon);
    act(s,'source',{app:'nas'},noon);
    act(s,'block',{rev:s.rev},noon);
    act(s,'parentEnter',{},noon);
    assert.deepEqual(act(s,'source',{app:'netflix'},noon).effects,[]);
    act(s,'tick',{},noon+17*60*min);
    assert.equal(view(s).used,0);
    assert.equal(view(s).parentMode,true);
    const at=noon+18*60*min;
    act(s,end==='parentExit'?end:'source',{app:end},at);
    assert.equal(view(s).unified,false);
    assert.equal(view(s).parentMode,false);
    assert.equal(view(s).credit,0);
  }
});
test('일반·연장 요청은 60초에 취소되며 재요청 후 이전 승인도 거절한다',()=>{
  for(const kind of ['watch','extend']){
    const s=clock(noon);
    if(kind==='extend') act(s,'grant',{rev:s.rev,minutes:20},noon);
    const request=()=>kind==='extend'?{kind}:{target:'tv',minutes:30};
    const prev=act(s,'request',request(),noon);
    assert.equal(view(s,noon+59999).requests.length,1);
    act(s,'tick',{},noon+min);
    assert.equal(s.requests.length,0);
    const current=act(s,'request',request(),noon+min);
    assert.notEqual(current.id,prev.id);
    assert.throws(()=>act(s,'approve',{id:prev.id},noon+min));
    assert.equal(s.asked.id,current.id);
  }
});
