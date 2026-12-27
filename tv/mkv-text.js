// Text tracks not exposed by the TV are read through the existing Range ticket.
(function () {
  'use strict';
  function vint(b,p,id=false) {
    if (!b[p]) throw Error('vint');
    const n=Math.clz32(b[p])-23;
    if (n>8 || p+n>b.length) throw Error('vint size');
    let v=id?b[p]:(b[p]&(255>>n));
    for(let i=1;i<n;i++) v=v*256+b[p+i];
    return [v,p+n];
  }
  function children(b,from=0,end=b.length) {
    const out=[];
    try {
      while(from<end && out.length<50000) {
        const [id,p]=vint(b,from,true),[size,start]=vint(b,p);
        out.push({id,start,end:Math.min(end,start+size),size,offset:from});
        from=start+size;
      }
    } catch {}
    return out;
  }
  const inside=(b,e)=>e?children(b,e.start,e.end):[];
  const child=(b,e,id)=>inside(b,e).find(x=>x.id===id);
  const bytes=(b,e)=>e?b.subarray(e.start,e.end):new Uint8Array();
  const num=(b,e)=>bytes(b,e).reduce((v,x)=>v*256+x,0);
  const str=(b,e)=>new TextDecoder().decode(bytes(b,e)).replace(/\0+$/,'');
  window.MyTvMkv=async function(url,ready,alive){
    const control=new AbortController();
    let cues=[],closed=false,windowStart=-1,windowEnd=-1,busy=false;
    async function range(offset,length) {
      if(closed||!alive()||!Number.isSafeInteger(offset)||offset<0)throw Error('closed');
      const res=await fetch(url,{signal:control.signal,headers:{Range:'bytes='+offset+'-'+(offset+length-1)}});
      if(res.status!==206){if(res.body) await res.body.cancel();throw Error('range');}
      return new Uint8Array(await res.arrayBuffer());
    }
    function close(){closed=true;control.abort();cues=[];}
    try {
      const b=await range(0,262144),seg=children(b).find(x=>x.id===0x18538067);
      const scale=(num(b,child(b,child(b,seg,0x1549a966),0x2ad7b1))||1000000)/1e9;
      const tracks=inside(b,child(b,seg,0x1654ae6b)).filter(x=>x.id===0xae).map(e=>({
        id:num(b,child(b,e,0xd7)),type:str(b,child(b,e,0x86)),lang:str(b,child(b,e,0x22b59c))+' '+str(b,child(b,e,0x536e))
      })).filter(t=>/^S_TEXT\/(UTF8|ASS|SSA|WEBVTT)$/.test(t.type));
      const track=tracks.find(t=>/^(ko|kor)\b|한국|한글|korean/i.test(t.lang))||tracks[0];
      if(!track)return ready(null);
      const seek=inside(b,child(b,seg,0x114d9b74)).find(x=>num(b,child(b,x,0x53ab))===0x1c53bb6b);
      if(!seek)return ready(null);
      const base=seg.start,idx=base+num(b,child(b,seek,0x53ac));
      const index=await range(idx,2097152),root=children(index).find(x=>x.id===0x1c53bb6b);
      const clusterIndex=[],subIndex=[];
      for(const point of inside(index,root)){
        if(point.id!==0xbb)continue;
        const t=num(index,child(index,point,0xb3))*scale;
        for(const loc of inside(index,point).filter(e=>e.id===0xb7)){
          const pos=base+num(index,child(index,loc,0xf1)),rel=child(index,loc,0xf0);
          if(num(index,child(index,loc,0xf7))===track.id && rel)subIndex.push({t,pos,rel:num(index,rel)});
          else if(!clusterIndex.length||clusterIndex[clusterIndex.length-1].pos!==pos)clusterIndex.push({t,pos});
        }
      }
      if(!subIndex.length&&!clusterIndex.length)return ready(null);
      function block(buf,e,baseTime,known) {
        const data=e.id===0xa0?child(buf,e,0xa1):e.id===0xa3?e:null;
        if(!data||data.end-data.start<5||data.end-data.start!==data.size||data.size>65536)return;
        const [id,p]=vint(buf,data.start);
        if(id!==track.id)return;
        const start=known==null?baseTime+new DataView(buf.buffer,buf.byteOffset+p,2).getInt16(0)*scale:known;
        const duration=e.id===0xa0?num(buf,child(buf,e,0x9b))*scale:0;
        let text=new TextDecoder().decode(buf.subarray(p+3,data.end));
        if(/ASS|SSA/.test(track.type))text=text.split(',').slice(8).join(',');
        return {start,end:start+(duration||3.5),text};
      }
      async function load(ts) {
        busy=true;
        const found=[];
        try {
          if(subIndex.length) {
            const index=subIndex.filter(x=>x.t>=ts-10&&x.t<=ts+32).slice(0,50);
            const heads=new Map();
            for(const x of index){
              if(!heads.has(x.pos)){
                const h=await range(x.pos,12);heads.set(x.pos,vint(h,4)[1]);
              }
              const piece=await range(x.pos+heads.get(x.pos)+x.rel,8192);
              const el=children(piece)[0];
              if(el){const cue=block(piece,el,0,x.t);if(cue)found.push(cue);}
            }
            windowEnd=ts+24;
          } else {
            let first=0;
            while(first+1<clusterIndex.length&&clusterIndex[first+1].t<=ts)first++;
            const point=clusterIndex[first];
            const next=clusterIndex[first+1];
            const buf=await range(point.pos,Math.min(6291456,next?next.pos-point.pos:6291456));
            const cluster=children(buf)[0];
            if(cluster&&cluster.id===0x1f43b675){
              const time=num(buf,child(buf,cluster,0xe7))*scale;
              for(const e of inside(buf,cluster)){
                const cue=block(buf,e,time);if(cue)found.push(cue);
              }
            }
            windowEnd=next?next.t:ts+5;
          }
          windowStart=ts-1;
          cues=cues.filter(x=>x.end>ts-2 && x.start<ts+1&&!found.some(y=>y.start===x.start)).concat(found).sort((x,y)=>x.start-y.start);
        }catch{windowStart=ts;windowEnd=ts+6;}finally{busy=false;}
      }
      ready({at(ts){if(!busy&&!closed&&(ts<windowStart||ts>=windowEnd))load(ts);return cues;},close});
    } catch { close();ready(null); }
  };
})();


// MP4 timed text. Read only the movie index and nearby text samples, never
// download the mdat payload to discover subtitles.
window.MyTvMp4 = async function(url, ready, alive) {
  const cancel=new AbortController();
  let closed=false,busy=false,from=-1,to=-1,cues=[];
  function close(){closed=true;cancel.abort();cues=[];}
  async function range(offset,n){
    if(closed||!alive()||!Number.isSafeInteger(offset)||offset<0||n<=0||n>12582912)throw Error('bounds');
    const res=await fetch(url,{headers:{Range:'bytes='+offset+'-'+(offset+n-1)},signal:cancel.signal});
    if(res.status!==206){if(res.body)await res.body.cancel();throw Error('range');}
    return new DataView(await res.arrayBuffer());
  }
  const u=(b,p)=>b.getUint32(p);
  const big=(b,p)=>u(b,p)*4294967296+u(b,p+4);
  const code=(b,p)=>String.fromCharCode(b.getUint8(p),b.getUint8(p+1),b.getUint8(p+2),b.getUint8(p+3));
  const box=(b,p)=>{
    const s=u(b,p);
    return {type:code(b,p+4),size:s===1?big(b,p+8):s,start:p+(s===1?16:8)};
  };
  try {
    let movie,pos=0;
    for(let j=0;j<24;j++){
      const h=await range(pos,16),info=box(h,0);
      if(info.size<info.start)break;
      if(info.type==='moov'){movie=await range(pos+info.start,info.size-info.start);break;}
      pos+=info.size;
    }
    if(!movie)return ready(null);
    const all=(parent,type)=>{
      if(!parent)return [];
      const out=[];
      for(let p=parent.start;p+8<=parent.end;){
        const found=box(movie,p);
        if(found.size<8||p+found.size>parent.end)break;
        if(found.type===type)out.push({...found,end:p+found.size});
        p+=found.size;
      }
      return out;
    };
    const find=(p,type)=>all(p,type)[0];
    const field=(p,n)=>u(movie,p.start+n);
    const root={start:0,end:movie.byteLength};
    const tracks=[];
    for(const tr of all(root,'trak')){
      const mdia=find(tr,'mdia'),tbl=find(find(mdia,'minf'),'stbl');
      const sd=find(tbl,'stsd'),md=find(mdia,'mdhd');
      if(!sd||!md||code(movie,sd.start+12)!=='tx3g')continue;
      const v1=movie.getUint8(md.start),lang=movie.getUint16(md.start+(v1?32:20));
      const name=String.fromCharCode((lang>>10&31)+96,(lang>>5&31)+96,(lang&31)+96);
      const scale=field(md,v1?20:12);
      let offset=0;
      const edit=find(find(tr,'edts'),'elst'),header=find(root,'mvhd');
      if(edit&&header){
        const mvScale=field(header,movie.getUint8(header.start)?20:12);
        const wide=movie.getUint8(edit.start);
        for(let i=0;i<Math.min(32,field(edit,4));i++){
          const p=edit.start+8+i*(wide?20:12);
          const len=wide?big(movie,p):u(movie,p);
          const begin=wide?movie.getInt32(p+8)*4294967296+u(movie,p+12):movie.getInt32(p+4);
          if(begin===-1)offset+=len/mvScale;
          else {offset-=begin/scale;break;}
        }
      }
      if(scale)tracks.push({tbl,name,scale,offset});
    }
    const t=tracks.find(x=>x.name==='kor')||tracks[0];
    if(!t)return ready(null);
    const sizes=find(t.tbl,'stsz'),stsc=find(t.tbl,'stsc'),stts=find(t.tbl,'stts');
    const off=find(t.tbl,'stco')||find(t.tbl,'co64');
    if(!sizes||!stsc||!stts||!off)return ready(null);
    const count=field(sizes,8),chunks=field(off,4),each=field(sizes,4);
    if(count>100000||chunks>100000||!count)return ready(null);
    const entries=[];
    let sample=0,row=0,run=0,left=0,step=0,time=t.offset;
    for(let c=1;c<=chunks&&sample<count;c++){
      if(row+1<field(stsc,4)&&field(stsc,8+12*(row+1))<=c)row++;
      const samples=field(stsc,12+row*12);
      let addr=off.type==='stco'?field(off,8+(c-1)*4):big(movie,off.start+8+(c-1)*8);
      for(let k=0;k<samples&&sample<count;k++){
        if(!left){left=field(stts,8+8*run);step=field(stts,12+8*run)/t.scale;run++;}
        const bytes=each||field(sizes,12+sample*4);
        if(bytes>2&&bytes<=65536)entries.push({addr,bytes,start:time,end:time+step});
        addr+=bytes;time+=step;sample++;left--;
      }
    }
    if(!entries.length)return ready(null);
    async function load(ts) {
      busy=true;
      const batch=entries.filter(x=>x.end>ts-.5&&x.start<=ts+25).slice(0,40);
      try{
        for(const x of batch){
          if(x.text==null){
            const b=await range(x.addr,x.bytes),n=Math.min(b.getUint16(0),b.byteLength-2);
            const chars=new Uint8Array(b.buffer,2,n);
            const encoding=chars[0]===254&&chars[1]===255?'utf-16be':chars[0]===255&&chars[1]===254?'utf-16le':'utf-8';
            x.text=new TextDecoder(encoding).decode(chars);
          }
          if(!closed&&!cues.includes(x))cues.push(x);
        }
        cues=batch;from=ts-.5;to=ts+18;
      }catch{from=ts;to=ts+3;}finally{busy=false;}
    }
    ready({at(ts){if(!busy&&!closed&&(ts<from||ts>=to))load(ts);return cues;},close});
  }catch{close();ready(null);}
};
