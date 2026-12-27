import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const window={};
runInNewContext(readFileSync(new URL('../tv/frame-timing.js',import.meta.url),'utf8'),{window});
const configure=window.MyTvFrameTiming;
// Sequence parameters only. HEVC Main10, VUI timing 24000/1001 with HRD.
// No actual picture or audio data is required.
const sps=Buffer.from('420101022000000300900000030000030096a001e0200641365959e490846bc05a84880482000007d20000bb80c22924bc0002625a00005f5e19','hex');
function config(unit=sps){
  const b=Buffer.alloc(28);
  b[0]=1;b[21]=15;b[22]=1;b[23]=33;b[25]=1;b.writeUInt16BE(unit.length,26);
  return {codec:'hev1.2.4.L150.90',description:Buffer.concat([b,unit])};
}
function nal(data) {
  const size=Buffer.alloc(4);size.writeUInt32BE(data.length);
  return Buffer.concat([size,data]);
}
test('HEVC Main10 with HRD doubles only the VUI clock and keeps original configuration intact',()=>{
  const cfg=config(),original=Buffer.from(cfg.description),out=configure(cfg);
  assert.equal(out.nominal,24000/1001);
  // At bit offset 287 in the unescaped payload, timescale spans adjacent bytes.
  const expected=Buffer.from(sps);
  expected.set([1,119,0],42);
  assert.deepEqual(Buffer.from(out.bytes),config(expected).description);
  assert.deepEqual(cfg.description,original);
  const again=configure({...cfg,description:out.bytes});
  assert.equal(again.nominal,0);
  assert.deepEqual(Buffer.from(again.bytes),Buffer.from(out.bytes));
});
test('Repeated parameter sets change in memory while picture, SEI and unrelated NAL bytes stay identical',()=>{
  const out=configure(config());
  const picture=nal(Buffer.from([38,1,3,19,67])),sei=nal(Buffer.from([78,1,4,0x80]));
  const key=Buffer.concat([sei,nal(sps),picture]),copy=Buffer.from(key);
  assert.deepEqual(Buffer.from(out.sample(key)),Buffer.concat([sei,nal(Buffer.from(out.bytes).subarray(28)),picture]));
  assert.deepEqual(key,copy);
  assert.equal(out.sample(picture),picture);
  const bad=key.subarray(0,-1);
  assert.equal(out.sample(bad),bad);
});
test('Incomplete, unsupported or fast streams retain the original bytes',()=>{
  for(const cfg of [{codec:'av01.0',description:sps},config(sps.subarray(0,23)),config(Buffer.from([64,1,0])),config().description.subarray(0,15)]){
    const c=cfg.codec?cfg:{codec:'hvc1.1',description:cfg};
    const out=configure(c);
    assert.equal(out.nominal,0);
    assert.deepEqual(Buffer.from(out.bytes),c.description);
  }
});
test('1080p AVC in-band High SPS overrides Main avcC. Scale HRD timing, retain SEI/PPS and every picture byte',()=>{
  const description=Buffer.from('014d401fffe1001c674d401feca03c0113f2e02d4040405000000640000176a8f183196001000568eae08cb2','hex');
  const sps=Buffer.from('67640028acd940780227e5c04400000fa40003a9838280004c4b4000dbba9acc01e30632c0','hex');
  const before=Buffer.from(description);
  const timing=configure({codec:'avc1.4d401f',description});
  assert.equal(timing.nominal,29.97);
  const aud=nal(Buffer.from('09f0','hex')),other=Buffer.concat(['68e938232c8b','0601010080','6588842100','419af0'].map(s=>nal(Buffer.from(s,'hex'))));
  const key=Buffer.concat([aud,nal(sps),other]),copy=Buffer.from(key);
  const out=Buffer.from(timing.sample(key));
  const expected=Buffer.from('67640028acd940780227e5c04400000fa4000753018280004c4b4000dbba9acc01e30632c0','hex');
  assert.deepEqual(out,Buffer.concat([aud,nal(expected),other]));
  assert.deepEqual(timing.sample(out),out);
  assert.deepEqual(description,before);assert.deepEqual(key,copy);
  const short=nal(sps.subarray(0,23));
  assert.equal(timing.sample(short),short);
});
test('only measured near-30 fps jitter gets extra AVC decoder headroom; sample payload is unchanged',()=>{
  const bytes=Buffer.from('0164002affe1001a6764002aac2c6a81e0089f966a02020280000003008000001e4201000568ee3cb000','hex');
  const cfg={codec:'avc1.64002a',description:bytes,codedWidth:1920,codedHeight:1080};
  const p={codec:'avc',fps:29.97,variable:true,jitter:true,average:30.21};
  const a=configure(cfg,p);
  assert.equal(a.nominal,30);assert.equal(a.ceiling,120);
  const picture=nal(Buffer.from([0x65,0x33,0x22,0x11]));
  const frame=Buffer.concat([nal(bytes.subarray(8,34)),picture]);
  const out=Buffer.from(a.sample(frame));
  assert.deepEqual(out.subarray(-picture.length),picture);
  assert.deepEqual(out.subarray(4,-picture.length),Buffer.from(a.bytes).subarray(8,-8));
  for(const t of [{jitter:false},{variable:false},{fps:60},{average:31}]){
    assert.equal(configure(cfg,{...p,...t}).ceiling,60);
  }
  assert.equal(configure({...cfg,codedWidth:3840},p).ceiling,60);
  assert.equal(configure(cfg).ceiling,60);
});
