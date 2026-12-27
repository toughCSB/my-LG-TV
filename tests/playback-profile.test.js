import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {parse} from 'acorn';

const legacy=readFileSync('tv/legacy-probe.js','utf8');
const screen=readFileSync('tv/screen.js','utf8');
const policy=screen.slice(screen.indexOf('  var prefName='),screen.indexOf('  function originalPosition()'));
function harness(){
  const calls=[],attrs={},storage=new Map();
  let now=0,frames=0,dropped=0;
  const ctx=vm.createContext({
    rates:[10,11,12,13,14,15,20],server:'http://local',pictureMode:0,playing:'sample',
    playLoaded:true,playConfirmed:true,speed:20,c2:true,rateStatus:'local',document:{hidden:false},
    video:{setAttribute:(k,v)=>attrs[k]=v,removeAttribute:k=>delete attrs[k],buffered:{length:0},
      getVideoPlaybackQuality:()=>({totalVideoFrames:frames,droppedVideoFrames:dropped})},
    direct:{cushion:()=>calls.push('buffer')},loadingFile:()=>false,flash:()=>{},
    Date:{now:()=>now},changeSpeed:(n,auto)=>calls.push([n,auto]),
    el:()=>({removeAttribute:()=>{}}),setInterval:()=>1,clearInterval:()=>{},
    localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},
    refreshRates:()=>{},restoreSpeed:()=>{},window:{}
  });
  vm.runInContext(policy,ctx);
  ctx.beginProfile('one.mp4');
  return {ctx,attrs,calls,storage,step(d){now+=4000;frames+=160;dropped+=d;ctx.monitorFrames();}};
}
test('frame budget handles fractional rates, variable video and incompatible tracks',()=>{
  const {ctx}=harness();
  for(const [fps,limit] of [[23.976,20],[25,20],[29.97,20],[30,20],[40,15],[48,12],[50,12],[59.94,10],[60,10],[120,10]])
    assert.equal(ctx.rateCeiling({fps}),limit);
  assert.equal(ctx.rateCeiling({fps:24,variable:true,average:50}),12);
  assert.equal(ctx.rateCeiling({fps:24,reason:'audio'}),10);
});
test('ignore isolated drops, paused frames and reset counters, two bad windows step down without changing saved speed',()=>{
  const {ctx,step,calls,storage}=harness();
  ctx.savePreference(20);
  step(0);step(23);step(0);step(20);
  ctx.video.paused=true;step(50);ctx.video.paused=false;
  step(0);step(22);
  assert.deepEqual(calls.filter(Array.isArray),[]);
  step(21);
  assert.deepEqual(calls.filter(Array.isArray),[[15,true]]);
  assert.equal(JSON.parse(storage.get(ctx.prefName))[0][1],20);
});
test('preference bounds, invalid records, unavailable storage and cancelled probe',()=>{
  const {ctx,storage}=harness();
  storage.set(ctx.prefName,'malformed');
  assert.equal(ctx.preferences().length,0);
  storage.set(ctx.prefName,'[null,["a-b",12,8],["a-b",40,0]]');
  assert.equal(ctx.preferences().length,0);
  let cancelled=false,late;
  ctx.window.MyTvProbe=(url,done)=>{late=done;return ()=>{cancelled=true;};};
  ctx.inspectFile('one');
  ctx.beginProfile('two');
  late({fps:60});
  assert.equal(cancelled,true);
  assert.equal(ctx.session.ready,false);
  for(let i=0;i<402;i++){ctx.beginProfile('dir/'+i);ctx.savePreference(11);}
  assert.equal(ctx.preferences().length,400);
  assert.equal(storage.get(ctx.prefName).includes('dir/'),false);
  ctx.localStorage.setItem=()=>{throw Error('quota');};
  assert.doesNotThrow(()=>ctx.savePreference(10));
});
function legacyProbe(parts,status=206){
  let result;
  const requests=[];
  class Xhr{
    open(){}
    setRequestHeader(name,range){assert.equal(name,'Range');requests.push(range);}
    getResponseHeader(name){return name==='Content-Range'?'bytes 0-98303/9999999':'1000';}
    abort(){}
    send(){
      this.readyState=2;this.status=status;this.onreadystatechange();
      if(status!==206)return;
      this.readyState=4;
      this.response=Uint8Array.from(parts.shift()).buffer;
      this.onload();
    }
  }
  const ctx=vm.createContext({window:{},XMLHttpRequest:Xhr,setTimeout,clearTimeout});
  vm.runInContext(legacy,ctx);
  ctx.window.MyTvProbe('unused',info=>{result=info;});
  return {result,requests};
}
test('legacy ES5 reads a tail moov with two bounded requests and does not consume a 200 body',()=>{
  parse(legacy,{ecmaVersion:5});
  const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b;};
  const box=(name,...items)=>{const b=Buffer.concat(items);return Buffer.concat([u32(b.length+8),Buffer.from(name),b]);};
  const head=Buffer.concat([u32(999999),Buffer.from('mdat')]);
  const tail=box('moov',box('trak',box('mdia',box('mdhd',Buffer.alloc(12),u32(24000)),
    box('hdlr',Buffer.alloc(8),Buffer.from('vide')),box('minf',box('stbl',
      box('stsd',Buffer.alloc(12),Buffer.from('hvc1')),box('stts',u32(0),u32(1),u32(300),u32(1001)))))));
  const {result,requests}=legacyProbe([head,tail]);
  assert.equal(result.codec,'hevc');
  assert.equal(result.fps,24000/1001);
  assert.deepEqual(requests,['bytes=0-98303','bytes=999999-1098302']);
  assert.equal(legacyProbe([],200).result.codec,undefined);
  assert.equal(legacyProbe([Buffer.alloc(3)]).result.codec,undefined);
});
test('legacy EBML uses track-specific codec IDs and default frame duration',()=>{
  const elem=(id,payload)=>Buffer.concat([Buffer.from(id,'hex'),Buffer.of(128+payload.length),payload]);
  const entry=(type,codec,more)=>elem('ae',Buffer.concat([elem('83',Buffer.of(type)),elem('86',Buffer.from(codec)),...more]));
  const tracks=elem('1654ae6b',Buffer.concat([entry(2,'A_EAC3',[]),entry(1,'V_MPEG4/ISO/AVC',[elem('23e383',Buffer.from('02625a00','hex'))])]));
  const {result}=legacyProbe([Buffer.concat([elem('1a45dfa3',Buffer.alloc(0)),elem('18538067',tracks)])]);
  assert.equal(result.fps,25);assert.equal(result.codec,'avc');assert.equal(result.audio,'eac3');
});
test('fragmented MP4 uses video trun or tfhd durations without mixing in audio or a long opening picture',()=>{
  const u=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b;};
  const box=(id,...parts)=>{const b=Buffer.concat(parts);return Buffer.concat([u(b.length+8),Buffer.from(id),b]);};
  const moov=box('moov',box('trak',box('tkhd',Buffer.alloc(12),u(1)),box('mdia',
    box('mdhd',Buffer.alloc(12),u(15360)),box('hdlr',Buffer.alloc(8),Buffer.from('vide')),
    box('minf',box('stbl',box('stsd',Buffer.alloc(12),Buffer.from('avc1')),box('stts',u(0),u(0)))))));
  const sound=box('traf',box('tfhd',u(8),u(2),u(1024)),box('trun',u(0),u(100)));
  for(const fragment of [box('traf',box('tfhd',u(8),u(1),u(512)),box('trun',u(0),u(15))),
    box('traf',box('tfhd',u(0),u(1)),box('trun',u(256),u(4),u(840),u(512),u(512),u(512)))]) {
    const {result}=legacyProbe([Buffer.concat([moov,box('moof',sound,fragment)])]);
    assert.equal(result.fps,30);
  }
});
test('tight AVC VFR packets keep all pictures, endpoints and total duration; B-frame order is untouched',()=>{
  const code=readFileSync('tv/direct-player.js','utf8');
  const pace=vm.runInNewContext('('+code.slice(code.indexOf('function pace('),code.indexOf('function append(')).trim()+')');
  const profile={codec:'avc',variable:true,jitter:true,fps:29.97,average:30.2};
  assert.equal(harness().ctx.rateCeiling(profile),20);
  const times=[0,.03337,.06674,.066751,.09303,.1264,.15977];
  const group=times.slice(0,-1).map((timestamp,i)=>({timestamp,duration:times[i+1]-timestamp,data:[i]}));
  const original=structuredClone(group);
  pace(group,0,times.at(-1),profile);
  assert.equal(group[0].timestamp,0);
  assert.ok(Math.abs(group.at(-1).timestamp+group.at(-1).duration-times.at(-1))<1e-8);
  assert.ok(group.every(p=>p.duration>.025));
  assert.deepEqual(group.map(p=>p.data),original.map(p=>p.data));
  [original[2],original[3]]=[original[3],original[2]];
  const copy=structuredClone(original);
  pace(original,0,times.at(-1),profile);
  assert.deepEqual(original,copy);
});
