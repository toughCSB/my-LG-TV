// Decoder metadata for the 48C2 accelerated MSE path only.
// Keep the original samples, HDR information, colour, profile and dimensions.
// Give the decoder the maximum cadence of this session. Fragment PTS/DTS still
// select the instantaneous rate, so the remote can change it without a reload.
(function () {
  'use strict';
  function requireField(ok) { if (!ok) throw Error('unsupported timing'); }
  function reader(data) {
    let pos=0;
    function skip(n) { pos+=n; requireField(pos<=data.length*8); }
    function get(n=1) {
      let v=0;
      for(let i=0;i<n;i++) {
        requireField(pos<data.length*8);
        v=2*v+((data[pos>>3]>>(7-(pos&7)))&1);
        pos++;
      }
      return v;
    }
    function ue(limit=0x7fffffff) {
      let k=0;
      while(!get())requireField(++k<31);
      const v=2**k-1+get(k);
      requireField(v<=limit);
      return v;
    }
    function put(at,n,v) {
      for(let i=0;i<n;i++) {
        const bit=at+i,mask=128>>(bit&7),index=bit>>3;
        data[index]=(data[index]&~mask)|(((v>>>(n-i-1))&1)?mask:0);
      }
    }
    return {skip,get,ue,put,offset:()=>pos};
  }
  function commonVui(b) {
    if(b.get() && b.get(8)===255)b.skip(32); // extended sample aspect ratio
    if(b.get())b.skip(1);
    if(b.get()) { b.skip(4);if(b.get())b.skip(24); }
    if(b.get()) { b.ue();b.ue(); }
  }
  function hevc(b,vps) {
    b.skip(vps?12:4);
    const layers=b.get(3);
    requireField(layers<7);
    b.skip(vps?17:1);
    b.skip(96); // general profile_tier_level
    const sub=[];
    for(let i=0;i<layers;i++)sub.push(88*b.get()+8*b.get());
    if(layers)b.skip((8-layers)*2);
    sub.forEach(b.skip);
    function ordering() {
      for(let i=b.get()?0:layers;i<=layers;i++){b.ue();b.ue();b.ue();}
    }
    if(vps) {
      ordering();
      const maxId=b.get(6),sets=b.ue(1023);
      b.skip((maxId+1)*sets);
      return b.get();
    }
    b.ue(15);
    if(b.ue(3)===3)b.skip(1);
    b.ue();b.ue();
    if(b.get())for(let i=0;i<4;i++)b.ue();
    b.ue();b.ue();
    const pocBits=b.ue(12)+4;
    ordering();
    for(let i=0;i<6;i++)b.ue();
    if(b.get()&&b.get()) {
      for(let i=0;i<4;i++) for(let j=0;j<6;j+=i===3?3:1) {
        if(!b.get()){b.ue();continue;}
        if(i>1)b.ue();
        for(let k=0;k<(i?64:16);k++)b.ue();
      }
    }
    b.skip(2);
    if(b.get()){b.skip(8);b.ue();b.ue();b.skip(1);}
    const sets=b.ue(64);
    let refs=0;
    for(let i=0;i<sets;i++){
      if(i && b.get()){
        b.skip(1);b.ue();
        let count=0;
        for(let j=0;j<=refs;j++)if(b.get() || b.get())count++;
        refs=count;
      }else{
        refs=b.ue(16)+b.ue(16);
        for(let j=0;j<refs;j++){b.ue();b.skip(1);}
      }
    }
    if(b.get())b.skip(b.ue(32)*(pocBits+1));
    b.skip(2);
    if(!b.get())return false;
    commonVui(b);
    b.skip(1);
    if(b.get())return false; // field sequence
    b.skip(1);
    if(b.get())for(let i=0;i<4;i++)b.ue();
    return b.get();
  }
  function avc(b) {
    const profile=b.get(8);
    b.skip(16);b.ue(31);
    if([100,110,122,244,44,83,86,118,128,138,139,134,135].includes(profile)){
      const chroma=b.ue(3);
      if(chroma===3)b.skip(1);
      b.ue();b.ue();b.skip(1);
      if(b.get())for(let i=0;i<(chroma===3?12:8);i++)if(b.get()){
        let next=8;
        for(let j=0;j<(i<6?16:64)&&next;j++){
          const code=b.ue(255);
          next=(next+(code%2?(code+1)/2:-code/2)+256)%256;
        }
      }
    }else requireField([66,77,88].includes(profile));
    b.ue(12);
    const poc=b.ue(2);
    if(!poc)b.ue();
    if(poc===1){
      b.skip(1);b.ue();b.ue();
      const n=b.ue(255);for(let i=0;i<n;i++)b.ue();
    }
    b.ue();b.skip(1);b.ue();b.ue();
    if(!b.get())return false;
    b.skip(1);
    if(b.get())for(let i=0;i<4;i++)b.ue();
    if(!b.get())return false;
    commonVui(b);
    return b.get();
  }
  function rewriteNal(nal,h265,values,burst) {
    const header=h265?2:1,type=h265?(nal[0]>>1)&63:nal[0]&31;
    if(h265?type!==32&&type!==33:type!==7)return nal;
    requireField(nal.length>header && !(nal[0]&128));
    const bytes=[];
    for(let i=header,zeros=0;i<nal.length;i++){
      const x=nal[i];
      if(zeros===2 && x===3){requireField(nal[i+1]<=3);zeros=0;continue;}
      bytes.push(x);zeros=x===0?zeros+1:0;
    }
    const b=reader(bytes);
    if(!(h265?hevc(b,type===32):avc(b)))return nal;
    const units=b.get(32), at=b.offset(),scale=b.get(32);
    const ticks=h265?(b.get()?b.ue(255)+1:1):2;
    const hz=scale/(units*ticks);
    if(!h265){
      b.get(); // fixed_frame_rate_flag
      // Reject truncated AVC HRD before touching the parameter set.
      for(let i=0;i<2;i++)if(b.get()){
        const cpb=b.ue(31)+1;
        b.skip(8);
        for(let j=0;j<cpb;j++){b.ue(0x7fffffff);b.ue(0x7fffffff);b.skip(1);}
        b.skip(20);
      }
    }
    // An in-band SPS can supersede avcC, including its entire VUI. HRD
    // delays use clock ticks too. Retain HRD and SEI; adjust the clock even
    // when the keyframe carries a different profile with buffering periods.
    if(!(hz>=20 && hz<=30 && scale<=0x7fffffff))return nal;
    // A C2 treats the SPS clock as a ceiling even with fixed_frame_rate
    // cleared. Supply headroom for brief >60/s bursts in near-30 fps AVC.
    // Actual timestamps and tempo are still chosen by each fragment.
    if(burst && hz>=29 && !h265){
      b.put(at-32,32,1000);
      b.put(at,32,240000);
    }else b.put(at,32,scale*2);
    if(!h265)b.put(at+32,1,0); // variable duration AVC in the MSE stream
    const out=Array.from(nal.subarray(0,header));
    let zeros=0;
    for(const x of bytes){
      if(zeros===2 && x<=3){out.push(3);zeros=0;}
      out.push(x);zeros=x===0?zeros+1:0;
    }
    values.push(hz);
    return Uint8Array.from(out);
  }
  function join(list) {
    let n=0;for(const a of list)n+=a.length;
    const block=new Uint8Array(n);
    n=0;for(const a of list){block.set(a,n);n+=a.length;}
    return block;
  }
  function configure(cfg,profile) {
    const burst=!!(profile && profile.jitter && profile.variable && profile.codec==='avc' &&
      profile.fps>=29 && profile.fps<=30 && profile.average<=30.5 &&
      cfg.codedWidth>0 && cfg.codedWidth<=1920 && cfg.codedHeight>0 && cfg.codedHeight<=1088 &&
      /^avc[13]\./.test(cfg.codec));
    const h265=/^(hvc1|hev1)\./.test(cfg.codec), c=cfg.description;
    const src=ArrayBuffer.isView(c)?new Uint8Array(c.buffer,c.byteOffset,c.byteLength):new Uint8Array(c);
    const unchanged={bytes:src,nominal:0,sample:data=>data};
    if(!h265&&!/^avc[13]\./.test(cfg.codec)||src[0]!==1)return unchanged;
    try{
      let pos=h265?23:6;
      const values=[],out=[src.slice(0,pos)];
      const len=(arr,p,n)=>{let val=0;while(n--)val=val*256+arr[p++];return val;};
      const prefix=(n,size)=>{
        requireField(n>0 && n<2**(8*size));
        return Uint8Array.from({length:size},(_,i)=>n>>>(8*(size-i-1)));
      };
      const width=(src[h265?21:4]&3)+1;
      requireField(src.length>pos && width!==3);
      function array(n){
        for(let i=0;i<n;i++){
          const size=len(src,pos,2);
          pos+=2;requireField(size>0&&pos+size<=src.length);
          const nal=rewriteNal(src.subarray(pos,pos+size),h265,values,burst);
          pos+=size;out.push(prefix(nal.length,2),nal);
        }
      }
      if(h265){
        for(let i=0;i<src[22];i++){
          requireField(pos+3<=src.length);
          const count=len(src,pos+1,2);
          out.push(src.subarray(pos,pos+3));pos+=3;array(count);
        }
        requireField(pos===src.length);
      }else{
        array(src[5]&31);requireField(pos<src.length);
        out.push(src.subarray(pos));
      }
      if(!values.length||values.some(v=>Math.abs(v-values[0])>.01))return unchanged;
      if(h265){out[0][19]=out[0][20]=0;out[0][21]&=63;} // unspecified average and variable cadence
      const bytes=join(out);
      function sample(data) {
        // Only parameter sets may change. Preserve every compressed picture.
        try {
          let p=0,begin=0;
          const list=[];
          while(p<data.length){
            const size=len(data,p,width),start=p+width,end=start+size;
            if(!size||end>data.length)return data;
            const kind=h265?(data[start]>>1)&63:data[start]&31;
            if(h265?kind===32||kind===33:kind===7){
              const seen=[],unit=rewriteNal(data.subarray(start,end),h265,seen,burst);
              if(seen.length&&Math.abs(seen[0]-values[0])<.01){
                list.push(data.subarray(begin,p),prefix(unit.length,width),unit);begin=end;
              }
            }
            p=end;
          }
          if(!list.length)return data;
          list.push(data.subarray(begin));return join(list);
        }catch{return data;}
      }
      return {bytes,nominal:values[0],ceiling:burst && values[0]>=29?120:values[0]*2,sample};
    }catch{return unchanged;}
  }
  window.MyTvFrameTiming=configure;
})();
