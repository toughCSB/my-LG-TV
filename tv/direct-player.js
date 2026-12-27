// 48C2 only. Demux the NAS file locally. Compressed video samples are copied
// unchanged into short fMP4 fragments. Adjust decoder timing separately.
(function () {
  'use strict';
  const M=window.Mediabunny, clock=90000;
  const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const text=s=>Uint8Array.from(s,c=>c.charCodeAt(0));
  const u32=(...v)=>new Uint8Array(v.flatMap(x=>[x>>>24,x>>>16,x>>>8,x]));
  const u16=(...v)=>new Uint8Array(v.flatMap(x=>[x>>>8,x]));
  const zeros=n=>new Uint8Array(n);
  function join(...items){
    const result=zeros(items.reduce((n,x)=>n+x.length,0));
    let p=0;
    for(const item of items){result.set(item,p);p+=item.length;}
    return result;
  }
  function box(id,...items){
    return join(u32(8+items.reduce((n,x)=>n+x.length,0)),text(id),...items);
  }
  function init(cfg,description) {
    const width=cfg.codedWidth,height=cfg.codedHeight,codec=cfg.codec.slice(0,4);
    if(!['avc1','avc3','hvc1','hev1'].includes(codec)||!cfg.description)throw Error('video codec');
    const matrix=u32(65536,0,0,0,65536,0,0,0,1073741824);
    const sample=box(codec,zeros(6),u16(1),zeros(16),u16(width,height),u32(0x480000,0x480000,0),
      u16(1),zeros(32),u16(24,65535),box(codec.startsWith('avc')?'avcC':'hvcC',description));
    const stbl=box('stbl',box('stsd',u32(0,1),sample),box('stts',u32(0,0)),box('stsc',u32(0,0)),
      box('stsz',u32(0,0,0)),box('stco',u32(0,0)));
    const minf=box('minf',box('vmhd',u32(1,0,0)),box('dinf',box('dref',u32(0,1),box('url ',u32(1)))),stbl);
    const mdia=box('mdia',box('mdhd',u32(0,0,0,clock,0),u16(0x55c4,0)),
      box('hdlr',u32(0,0),text('vide'),zeros(13)),minf);
    const track=box('trak',box('tkhd',u32(7,0,0,1,0,0),zeros(16),matrix,u32(width*65536,height*65536)),mdia);
    return join(box('ftyp',text('iso6'),u32(1),text('isomiso6mp41')),
      box('moov',box('mvhd',u32(0,0,0,clock,0,65536),u16(256),zeros(10),matrix,zeros(24),u32(2)),
        track,box('mvex',box('trex',u32(0,1,1,0,0,0)))));
  }
  function fragment(seq, dts, rows) {
    const entries=rows.map(r=>u32(r.ticks,r.data.length,r.key?0x02000000:0x01010000,r.offset));
    const make=offset=>box('moof',box('mfhd',u32(0,seq)),box('traf',box('tfhd',u32(0x020000,1)),
      box('tfdt',u32(0x01000000,Math.floor(dts/4294967296),dts)),
      box('trun',u32(0x01000f01,rows.length,offset),...entries)));
    const moof=make(0);
    return join(make(moof.length+8),box('mdat',...rows.map(x=>x.data)));
  }
  // Short synchronized overlapping PCM grains. Correlate the last overlap
  // with the next one to preserve speech pitch without producing an audio file.
  function tempo(ctx, samples, hz, speed) {
    const length=samples[0].length,n=Math.round(length/speed);
    const out=ctx.createBuffer(samples.length,n,hz);
    const dst=samples.map((_,c)=>out.getChannelData(c));
    const hop=Math.round(.016*hz),blend=Math.round(.008*hz),search=Math.round(.004*hz);
    for(let p=0;p<n;p+=hop){
      let start=Math.round(p*speed),score=-Infinity;
      if(p&&speed!==1) {
        for(let j=Math.max(0,start-search);j<Math.min(length-blend,start+search);j+=4){
          let corr=0,norm=.000001;
          for(let i=0;i<blend && p+i<n;i+=4){
            const s=samples[0][j+i];
            corr+=dst[0][p+i]*s;norm+=s*s;
          }
          const value=corr/Math.sqrt(norm);
          if(value>score){start=j;score=value;}
        }
      }
      const count=Math.min(hop+blend,length-start,n-p);
      for(let c=0;c<dst.length;c++)for(let i=0;i<count;i++){
        const w=p?Math.min(1,i/blend):1;
        dst[c][p+i]=dst[c][p+i]*(1-w)+samples[c][start+i]*w;
      }
    }
    return out;
  }
  function stereo(ch) {
    if(ch.length<=2)return ch;
    const left=new Float32Array(ch[0].length),right=new Float32Array(left.length);
    for(let i=0;i<left.length;i++){
      const center=ch[2][i]*.7;
      left[i]=(ch[0][i]+center+(ch[4]?ch[4][i]*.45:0))*.56;
      right[i]=(ch[1][i]+center+(ch[5]?ch[5][i]*.45:0))*.56;
    }
    return [left,right];
  }
  async function* audioPackets(track, start, ctx, active) {
    const codec=await track.getCodec();
    if(codec==='ac3'||codec==='eac3') {
      const sink=new M.EncodedPacketSink(track);
      const initial=await sink.getPacket(start)||await sink.getFirstPacket();
      const decoder=await window.MyTvAc3();
      try {
        for await(const packet of sink.packets(initial)){
          if(!active())return;
          const decoded=decoder.decode(packet.data);
          if(decoded.channelData.length) yield {start:packet.timestamp,hz:decoded.sampleRate,ch:stereo(decoded.channelData)};
          else if(decoder.errors>4)throw Error('AC3 decode');
        }
      }finally{decoder.free();}
    } else {
      const sink=new M.AudioBufferSink(track);
      for await(const a of sink.buffers(start)){
        if(!active())return;
        yield {start:a.timestamp,hz:a.buffer.sampleRate,
          ch:stereo(Array.from({length:a.buffer.numberOfChannels},(_,c)=>a.buffer.getChannelData(c)))};
      }
    }
  }
  // In open GOP Matroska, the last packet before a cluster boundary can
  // advertise the duration of several B pictures. Look across that boundary
  // in presentation order, while still feeding the decoder in decode order.
  async function* pictures(packets,start,fps) {
    const ahead=[],recent=[];
    let ended=false;
    while(!ended || ahead.length) {
      while(!ended && ahead.length<20){
        const next=await packets.next();
        if(next.done)ended=true;
        else if(next.value.timestamp>=start-.00001)ahead.push(next.value);
      }
      if(!ahead.length)return;
      const p=ahead.shift(), t=p.timestamp;
      let after=Infinity;
      for(const x of recent)if(x>t+.00001 && x<after)after=x;
      for(const x of ahead)if(x.timestamp>t+.00001 && x.timestamp<after)after=x.timestamp;
      const duration=Number.isFinite(after)&&after-t<.5?after-t:p.duration>0&&p.duration<.5?p.duration:1/(fps||24);
      recent.push(t);if(recent.length>20)recent.shift();
      yield {timestamp:t,duration,type:p.type,data:p.data};
    }
  }
  // Short, jittery *presentation-ordered* AVC runs sometimes contain
  // samples only one 90 kHz tick apart. Keep both boundaries and every
  // picture, spacing the timestamps within that small span. Leave B-frame
  // order, long holds, discontinuities and the audio clock alone.
  function pace(group,start,total,profile){
    if(!profile.jitter || !profile.variable || profile.codec!=='avc' || !profile.fps || group.length<3 ||
       total>.55 || Math.abs(group[0].timestamp-start)>.002)return;
    const step=total/group.length, norm=1/profile.fps;
    if(step<norm*.65 || step>norm*1.12)return;
    let tight=false;
    for(let i=0;i<group.length;i++){
      const p=group[i];
      if((i && p.timestamp<=group[i-1].timestamp) || p.duration>norm*1.55 ||
         Math.abs(p.timestamp-start-i*step)>norm*1.16)return;
      if(p.duration<norm*.76)tight=true;
    }
    if(tight)group.forEach((p,i)=>{p.timestamp=start+i*step;p.duration=step;});
  }
  function append(sb,chunk) {
    return new Promise((ok,fail)=>{
      const cleanup=()=>{sb.removeEventListener('updateend',done);sb.removeEventListener('error',bad);sb.removeEventListener('abort',bad);};
      function done(){cleanup();ok();}
      function bad(){cleanup();fail(Error('buffer'));}
      sb.addEventListener('updateend',done);
      sb.addEventListener('error',bad);
      sb.addEventListener('abort',bad);
      try{if(typeof chunk==='number')sb.remove(0,chunk);else sb.appendBuffer(chunk);}catch(e){bad();}
    });
  }
  // Bounded, cancellable inspection of the same authorised Range URL. Reading
  // packet timestamps does not decode pictures or create a second rendition.
  window.MyTvProbe=function(url,done){
    const source=new M.UrlSource(url,{maxCacheSize:4*1024*1024,parallelism:1,getRetryDelay:()=>null});
    const input=new M.Input({source,formats:M.ALL_FORMATS}), info={};
    let stopped=false;
    function cancel(){
      if(stopped)return;
      stopped=true;clearTimeout(deadline);input.dispose();
    }
    function finish(){if(!stopped){cancel();done(info);}}
    const deadline=setTimeout(finish,3500);
    async function read(){
      const [v,a]=await Promise.all([input.getPrimaryVideoTrack(),input.getPrimaryAudioTrack()]);
      if(!v||stopped)return;
      info.codec=await v.getCodec();
      info.audio=a?await a.getCodec():'';
      const cfg=await v.getDecoderConfig();
      if(!cfg||stopped)return;
      info.width=cfg.codedWidth;info.height=cfg.codedHeight;
      const type='video/mp4; codecs="'+cfg.codec+'"';
      const supported=/^(avc1|avc3|hev1|hvc1)\./.test(cfg.codec) && cfg.description &&
        window.MediaSource && MediaSource.isTypeSupported(type) && !(await v.getRotation());
      if(!supported)info.reason='영상 형식';
      else if(a && !(['ac3','eac3'].includes(info.audio) || await a.canDecode()))info.reason='음성 형식';
      const timing=window.MyTvFrameTiming(cfg);
      info.fps=timing.nominal||0;
      info.hdr=await v.hasHighDynamicRange();
      info.bytes=await source.getSize().catch(()=>0);
      info.bitrate=await v.getAverageBitrate();
      if(stopped)return;
      const m=await v.computeFrameRateMetrics({targetPacketCount:256});
      if(m.probedPacketCount>=12 && m.bestGuessFrameRate>0 && m.bestGuessFrameRate<=300){
        info.fps=m.bestGuessFrameRate;
        info.variable=!m.frameRateIsConstant && !m.underlyingFrameRate;
        info.average=m.averageFrameRate;
        // A few near-coincident timestamps can push a nominal 30 fps
        // measurement just over 30. Real high-rate videos keep their cap.
        if(info.codec==='avc' && info.variable && info.fps>=29 && info.fps<=30 && info.average<=30.5 &&
            info.width<=1920 && info.height<=1088 &&
            m.maxFrameRate>2*info.fps)info.jitter=true;
      }
    }
    read().then(finish,finish);
    return cancel;
  };
  window.MyTvDirect=function(video,url,requested,initial,notify,failed,profile={}){
    const fast=profile.width>1920 || profile.height>1080 || profile.bitrate*initial>30000000;
    let reserve=fast ? .88 : .66;
    const limit=fast?1.95:2.4;
    function cushion(){ reserve=Math.min(limit,reserve+.26); }
    const audio=new AudioContext(), input=new M.Input({source:new M.UrlSource(url,{
      maxCacheSize:24*1024*1024,parallelism:2,getRetryDelay:()=>null
    }),formats:M.ALL_FORMATS});
    let stopped=false, switched=false, ready=false, media, objectURL, rate=initial;
    const sourceAt=()=>video.currentSrc===url?Math.max(requested,video.currentTime||0):requested;
    let at=requested, audioIterator, nextAudio, audioBase, audioHz, audioFinished=false;
    let dead, ticker, lastProgress=Date.now(), lastTime=-1, growing=false, phase='prepare';
    const scheduled=new Set(), queue=[], timeline=[];
    const active=()=>!stopped;
    const alive=()=>{if(stopped)throw Error('closed');};
    function position(){
      if(!switched)return sourceAt();
      if(!ready)return at;
      const t=video.currentTime;
      let idx=timeline.length-1;
      while(idx>0&&timeline[idx].out>t)idx--;
      const span=timeline[idx];
      return span?span.src+(t-span.out)*span.rate:at;
    }
    function mute(){
      for(const n of scheduled){try{n.stop();n.disconnect();}catch{}}
      scheduled.clear();
      audioBase=null;
    }
    function close(){
      if(stopped)return;
      delete video.dataset.cadence;
      stopped=true;clearTimeout(dead);clearInterval(ticker);
      mute();audio.close().catch(()=>{});
      if(audioIterator)audioIterator.return().catch(()=>{});
      input.dispose();
      if(objectURL)URL.revokeObjectURL(objectURL);
    }
    function failure(reason){
      if(stopped)return;
      const pos=position();
      close();failed(pos,switched,phase+(reason&&reason.name?'-'+reason.name:''));
    }
    function schedule(){
      if(!ready||stopped)return;
      if (video.paused || video.ended) {
        lastProgress=Date.now();
        if(scheduled.size)mute();
        return;
      }
      if(video.seeking||video.readyState<3){
        if(scheduled.size)mute();
        if(Date.now()-lastProgress>3500)failure();
        return;
      }
      const t=video.currentTime,now=audio.currentTime;
      // webOS counts queued frames in batches. A flat counter is normal while
      // a decoded batch is draining. Use media time and readiness for stalls.
      if(Math.abs(lastTime-t)>.005){
        if(lastTime>=0 && (t<lastTime-.06 || t>lastTime+.65))mute();
        lastTime=t;lastProgress=Date.now();
      }
      if(Date.now()-lastProgress>650){mute();if(Date.now()-lastProgress>2700)failure();return;}
      if(audioBase==null)audioBase=now-t;
      const drift=now-t-audioBase;
      if(Math.abs(drift)>.36){mute();audioBase=now-t;}
      while(queue.length&&queue[0].out+queue[0].buffer.duration<t-.55)queue.shift();
      for(const part of queue){
        if(part.out>t+.6)break;
        if(part.node&&scheduled.has(part.node))continue;
        const when=audioBase+part.out,offset=Math.max(0,now-when);
        if(offset>=part.buffer.duration-.001)continue;
        const node=audio.createBufferSource();
        node.buffer=part.buffer;node.connect(audio.destination);scheduled.add(node);part.node=node;
        node.onended=()=>{scheduled.delete(node);node.disconnect();};
        node.start(Math.max(when,now),offset);
      }
      while(timeline.length>1 && timeline[1].out<=t)timeline.shift();
      const span=timeline[0];
      if(span)notify(span.rate);
    }
    async function pcmSpan(span,end){
      const chunks=[];
      let hz=audioHz;
      while(!audioFinished){
        if(!nextAudio) {
          const step=await audioIterator.next();alive();
          if(step.done){audioFinished=true;break;}
          nextAudio=step.value;
        }
        const x=nextAudio;
        hz=audioHz=x.hz;
        if(x.start>=end)break;
        const tail=x.start+x.ch[0].length/hz;
        if(tail>span.src)chunks.push(x);
        if(tail>end)break;
        nextAudio=null;
      }
      if(!hz)throw Error('no sound');
      const len=Math.round((end-span.src)*hz);
      if(len<1||len>hz*8)throw Error('audio timing');
      const planes=[new Float32Array(len),new Float32Array(len)];
      for(const x of chunks){
        const delta=Math.round((x.start-span.src)*hz);
        const from=Math.max(0,-delta),to=Math.min(len-delta,x.ch[0].length);
        if(to>from)for(let c=0;c<2;c++)planes[c].set((x.ch[c]||x.ch[0]).subarray(from,to),Math.max(delta,0));
      }
      if(chunks.length)growing=true;
      if(!growing&&end>at+1)throw Error('empty audio');
      queue.push({out:span.out,buffer:tempo(audio,planes,hz,span.rate)});
    }
    async function run(){
      await audio.resume();alive();
      const [v,a]=await Promise.all([input.getPrimaryVideoTrack(),input.getPrimaryAudioTrack()]);
      alive(); if(!v)throw Error('no track');
      const cfg=await v.getDecoderConfig(), sink=new M.EncodedPacketSink(v);
      const mime='video/mp4; codecs="'+cfg.codec+'"';
      if(!MediaSource.isTypeSupported(mime))throw Error('unsupported');
      let key=await sink.getKeyPacket(at)||await sink.getFirstKeyPacket();
      alive();if(!key||at-key.timestamp>35)throw Error('keyframe');
      at=Math.max(key.timestamp,sourceAt());
      let base=key.timestamp;
      const packets=pictures(sink.packets(key),key.timestamp,profile.fps);
      if(a){
        audioIterator=audioPackets(a,Math.max(0,at-.45),audio,active);
        const firstAudio=await audioIterator.next();alive();
        if(firstAudio.done)throw Error('no audio');
        nextAudio=firstAudio.value;
      }
      const timing=window.MyTvFrameTiming(cfg,profile);
      const header=init(cfg,timing.bytes);
      video.dataset.cadence=timing.ceiling ? timing.ceiling.toFixed(3) : 'original';
      at=Math.max(at,sourceAt());
      const startRate=rate,offset=Math.max(0,(at-base)/startRate);
      media=new MediaSource();
      objectURL=URL.createObjectURL(media);
      phase='open';
      const opened=new Promise(resolve=>media.addEventListener('sourceopen',resolve,{once:true}));
      switched=true;
      video.src=objectURL;
      await opened;alive();
      const sb=media.addSourceBuffer(mime);
      await append(sb,header);alive();
      phase='buffer';
      let seq=0,ticks=0,nextTrim=9,started=false;
      let bufferedAt=0;
      let packet=(await packets.next()).value;
      while(packet&&active()){
        if(ready && !video.paused && video.readyState<3 && Date.now()-bufferedAt>800){
          cushion();bufferedAt=Date.now();
        }
        if((ready && ticks/clock-video.currentTime>reserve) ||
           (!ready && started && ticks/clock-offset>2.0)){await delay(30);continue;}
        if(ready && video.currentTime>nextTrim) {await append(sb,video.currentTime-5);nextTrim=video.currentTime+5;}
        const span={src:base,out:ticks/clock,rate:ready?rate:startRate};
        const group=[];
        let bytes=0,total=0,latest=base;
        while(packet && group.length<64 && bytes<6291456) {
          group.push(packet);bytes+=packet.data.length;
          total+=packet.duration;
          latest=Math.max(latest,packet.timestamp+packet.duration);
          packet=(await packets.next()).value;alive();
          if(total>=.17*span.rate && Math.abs(latest-base-total)<.006)break;
        }
        if(!group.length)break;
        if(Math.abs(latest-base-total)<.012)total=latest-base;
        pace(group,base,total,profile);
        const end=base+total;
        const firstTicks=ticks, rows=[];
        let elapsed=0;
        for(const p of group){
          const pts=Math.round((span.out+(p.timestamp-base)/span.rate)*clock);
          elapsed+=p.duration;
          const endTicks=firstTicks+Math.round((p===group[group.length-1]?total:elapsed)*clock/span.rate);
          rows.push({ticks:Math.max(1,endTicks-ticks),offset:pts-ticks,data:timing.sample(p.data),key:p.type==='key'});
          ticks=Math.max(ticks+1,endTicks);
        }
        if(a && end>at-.12)await pcmSpan(span,end);
        timeline.push(span);
        await append(sb,fragment(++seq,firstTicks,rows));alive();
        base=end;
        if(!started && (ticks/clock>offset+Math.min(1,reserve-.01)||!packet)){
          if((a && !growing)||!sb.buffered.length)throw Error('empty timeline');
          started=true;
          phase='play';
          if(offset>.025)video.currentTime=offset;
          // A TV may need more than a second of preroll. Do not wait for
          // play() here: waiting would block the producer of the next sample.
          Promise.resolve(video.play()).then(()=>{
            if(!active())return;
            ready=true;lastProgress=Date.now();clearTimeout(dead);
            ticker=setInterval(schedule,38);schedule();
          }).catch(failure);
        }
      }
      if(active()&&media.readyState==='open'&&!sb.updating)media.endOfStream();
    }
    dead=setTimeout(failure,11500);
    run().catch(failure);
    return {close,position,mute,cushion,rate(x){rate=x;},failure,
      get ready(){return ready;},get loading(){return switched&&!ready;},get switched(){return switched;}};
  };
})();
