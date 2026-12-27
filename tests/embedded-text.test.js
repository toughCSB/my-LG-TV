// Minimal text-only containers, no media encoder or NAS access.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {setImmediate} from 'node:timers/promises';

const source=readFileSync(new URL('../tv/mkv-text.js',import.meta.url),'utf8');
const join=(...items)=>Buffer.concat(items);
const n=(...nums)=>{const b=Buffer.alloc(nums.length*4);nums.forEach((v,i)=>b.writeUInt32BE(v>>>0,i*4));return b;};
const box=(name,...args)=>{const body=join(...args);return join(n(body.length+8),Buffer.from(name),body);};
const hex=s=>Buffer.from(s,'hex');
async function parse(name,data,status=206) {
  const window={},ranges=[];
  let reader;
  const fetch=async (url,{signal,headers})=>{
    assert.equal(url,'test');
    assert.equal(signal.aborted,false);
    const [,lo,hi]=/^bytes=(\d+)-(\d+)$/.exec(headers.Range);
    ranges.push([+lo,+hi]);
    const bytes=Uint8Array.from(data.subarray(+lo,+hi+1));
    return {status,arrayBuffer:async()=>bytes.buffer};
  };
  runInNewContext(source,{window,AbortController,TextDecoder,fetch});
  await window[name]('test',r=>{reader=r;},()=>true);
  return {reader,ranges};
}
test('MP4 tx3g uses Korean track, edit list and byte ranges, stops on close or HTTP 200',async()=>{
  const text=Buffer.from('한글 자막'),sample=join(Buffer.from([0,text.length]),text);
  const mdat=box('mdat',Buffer.alloc(64),sample);
  function track(lang,location){
    const code=[...lang].reduce((v,x)=>(v<<5)|(x.charCodeAt(0)-96),0);
    return box('trak',
      box('edts',box('elst',n(0,2,1500,-1,65536,5000,0,65536))),
      box('mdia',box('mdhd',n(0,0,0,1000,5000,code<<16)),
        box('minf',box('stbl',box('stsd',n(0,1),box('tx3g')),
         box('stts',n(0,1,1,5000)),box('stsz',n(0,0,1,sample.length)),
         box('stsc',n(0,1,1,1,1)),box('co64',n(0,1,0,location))))));
  }
  const data=join(mdat,box('moov',box('mvhd',n(0,0,0,1000)),track('eng',36),track('kor',72)));
  const {reader,ranges}=await parse('MyTvMp4',data);
  assert.ok(reader);
  reader.at(2);await setImmediate();
  const cue=reader.at(2)[0];
  assert.deepEqual([cue.text,cue.start,cue.end],['한글 자막',1.5,6.5]);
  assert.deepEqual(ranges.at(-1),[72,72+sample.length-1]);
  const count=ranges.length;
  reader.close();assert.equal(reader.at(123).length,0);assert.equal(ranges.length,count);
  assert.equal((await parse('MyTvMp4',data,200)).reader,null);
  assert.equal((await parse('MyTvMp4',hex('00000000'))).reader,null);
});
test('MKV SeekHead, Cues and a timed UTF-8 BlockGroup are read by position',async()=>{
  function ebml(id,...args){
    const body=join(...args);
    assert.ok(body.length<16383);
    return join(hex(id),Buffer.from([64+(body.length>>8),body.length&255]),body);
  }
  const track=ebml('1654ae6b',ebml('ae',ebml('d7',hex('02')),ebml('86',Buffer.from('S_TEXT/UTF8')),ebml('22b59c',Buffer.from('kor'))));
  const seek=offset=>ebml('114d9b74',ebml('4dbb',ebml('53ab',hex('1c53bb6b')),ebml('53ac',n(offset))));
  const item=ebml('a0',ebml('a1',hex('8200fa00'),Buffer.from('테스트')),ebml('9b',n(2500)));
  const cluster=ebml('1f43b675',ebml('e7',n(1000)),item);
  const start=seek(0).length+track.length;
  const cues=ebml('1c53bb6b',ebml('bb',ebml('b3',n(1000)),ebml('b7',ebml('f7',hex('01')),ebml('f1',n(start)))));
  const data=ebml('18538067',seek(start+cluster.length),track,cluster,cues);
  const {reader}=await parse('MyTvMkv',data);
  assert.ok(reader);
  reader.at(2);await setImmediate();
  const cue=reader.at(2)[0];
  assert.deepEqual([cue.text,cue.start,cue.end],['테스트',1.25,3.75]);
  reader.close();
  assert.equal((await parse('MyTvMkv',data,200)).reader,null);
});
