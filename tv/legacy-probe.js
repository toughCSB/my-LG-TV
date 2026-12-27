// SJ8570 / Chromium 38. Inspect headers only, without loading a demuxer or WASM.
(function () {
  'use strict';
  var names = {
    avc1:'avc',avc3:'avc',hvc1:'hevc',hev1:'hevc',mp4a:'aac','ac-3':'ac3','ec-3':'eac3',
    'V_MPEG4/ISO/AVC':'avc','V_MPEGH/ISO/HEVC':'hevc','V_VP9':'vp9','V_AV1':'av1',
    'A_AAC':'aac','A_AC3':'ac3','A_EAC3':'eac3','A_DTS':'dts','A_OPUS':'opus'
  };
  function headers(data,info) {
    var b=new Uint8Array(data), budget=2048;
    function num(i,n) {
      if(i<0 || n>8 || i+n>b.length)throw Error('short header');
      var r=0;
      while(n--)r=r*256+b[i++];
      return r;
    }
    function str(i,n) {
      if(i+n>b.length || n>40)return '';
      var r='';
      while(n--)r+=String.fromCharCode(b[i++]);
      return r;
    }
    var videoId,videoScale,defaultDelta,intervals=[];
    // Fragmented MP4 has an empty stts. Match track IDs before sampling
    // trun/tfhd so audio durations never enter the video estimate.
    function fragment(id,p,limit,track){
      var flags=num(p+1,3),off=p+8;
      if(id==='trex' && num(p+4,4)===videoId)defaultDelta=num(p+12,4);
      if(id==='tfhd'){
        track.id=num(p+4,4);
        off+=(flags&1?8:0)+(flags&2?4:0);
        track.delta=flags&8?num(off,4):defaultDelta;
      }
      if(id!=='trun' || !videoId || track.id!==videoId || !videoScale)return;
      var count=num(p+4,4),step=(flags&256?4:0)+(flags&512?4:0)+(flags&1024?4:0)+(flags&2048?4:0);
      off+=(flags&1?4:0)+(flags&4?4:0);
      for(var k=0;k<count && off+step<=limit && intervals.length<128;k++,off+=step){
        var dt=flags&256?num(off,4):track.delta;
        if(!dt)break;
        intervals.push(dt);
      }
    }
    function boxes(i,end,track,depth){
      while(i+8<=end && --budget>0 && depth<8){
        var size=num(i,4), id=str(i+4,4), p=i+8;
        if(size===1){size=num(p,8);p+=8;}
        if(size<p-i || size>9007199254740991-i)return;
        var next=i+size, limit=Math.min(end,next);
        if(id==='tkhd')track.id=num(p+(b[p]?20:12),4);
        if(id==='mvex'||id==='moof'||id==='traf')boxes(p,limit,{},depth+1);
        if(id==='trex'||id==='tfhd'||id==='trun')fragment(id,p,limit,track);
        if(id==='moov'||id==='trak'||id==='mdia'||id==='minf'||id==='stbl')
          boxes(p,limit,id==='trak'?{}:track,depth+1);
        if(id==='mdhd')track.scale=num(p+(b[p]?20:12),4);
        if(id==='hdlr'){
          track.kind=str(p+8,4);
          if(track.kind==='vide'){videoId=track.id;videoScale=track.scale;}
        }
        if(id==='stsd'){
          var codec=str(p+12,4);
          if(track.kind==='vide')info.codec=names[codec]||codec;
          if(track.kind==='soun')info.audio=names[codec]||codec;
        }
        if(id==='stts' && track.kind==='vide' && track.scale){
          var count=Math.min(256,num(p+4,4)), frames=0, duration=0,first=0;
          for(var k=0;k<count && p+16+8*k<=limit;k++){
            var n=num(p+8+8*k,4),delta=num(p+12+8*k,4);
            if(first && Math.abs(delta-first)>1)info.variable=true;
            if(!first)first=delta;
            frames+=n;duration+=delta*n;
          }
          if(duration)info.fps=track.scale*frames/duration;
        }
        if(!depth && next>=end && id==='mdat')return next;
        i=next;
      }
    }
    function width(x,max){
      for(var j=1;j<=max;j++)if(x & (256>>j))return j;
      throw Error('bad element');
    }
    function ebml(i,end,t,depth){
      while(i<end && --budget>0 && depth<7){
        var w=width(b[i],4), id=num(i,w);
        i+=w;w=width(b[i],8);
        var n=b[i] & (255>>w);
        for(var j=1;j<w;j++)n=n*256+b[i+j];
        i+=w;
        if(id===0x1f43b675)return;
        if(id===0x18538067||id===0x1654ae6b||id===0xae){
          var entry=id===0xae?{}:t;
          ebml(i,Math.min(end,i+n),entry,depth+1);
          if(id===0xae && entry.kind===1 && !info.codec){
            info.codec=names[entry.codec]||'';
            if(entry.ns)info.fps=1e9/entry.ns;
          }
          if(id===0xae && entry.kind===2 && !info.audio)info.audio=names[entry.codec]||'';
        }
        if(id===0x83)t.kind=num(i,n);
        if(id===0x86)t.codec=str(i,n);
        if(id===0x23e383)t.ns=num(i,n);
        i+=n;
      }
    }
    if(num(0,4)===0x1a45dfa3)ebml(0,b.length,{},0);
    else {
      var next=boxes(0,b.length,{},0);
      if(!info.fps && intervals.length){
        intervals.sort(function(a,b){return a-b;});
        var median=intervals[Math.floor(intervals.length/2)];
        info.fps=videoScale/median;
        if(intervals.length>8 && intervals[Math.floor(intervals.length*.9)]-intervals[Math.floor(intervals.length*.1)]>1)
          info.variable=true;
      }
      return next;
    }
  }
  window.MyTvProbe=function(url,done){
    var xhr,stopped=false,info={},limit=98304,timeout=setTimeout(finish,2600);
    function cancel(){
      if(stopped)return;
      stopped=true;clearTimeout(timeout);
      if(xhr && xhr.readyState!==4)xhr.abort();
    }
    function finish(){if(!stopped){cancel();done(info);}}
    function read(offset){
      var req=xhr=new XMLHttpRequest();
      req.open('GET',url,true);
      req.setRequestHeader('Range','bytes='+offset+'-'+(offset+limit-1));
      req.responseType='arraybuffer';
      req.onreadystatechange=function(){
        if(req.readyState===2 && (req.status!==206 || Number(req.getResponseHeader('Content-Length'))>limit))finish();
      };
      req.onprogress=function(e){if(e.loaded>limit)finish();};
      req.onerror=req.ontimeout=finish;
      req.onload=function(){
        if(stopped || req!==xhr)return;
        try{
          var m=/\/(\d+)$/.exec(req.getResponseHeader('Content-Range')||'');
          if(m)info.bytes=+m[1];
          var next=headers(req.response,info);
          if(!offset && next && next<info.bytes && !info.codec)return read(next);
        }catch(ignore){}
        finish();
      };
      req.send();
    }
    try{read(0);}catch(ignore){finish();}
    return cancel;
  };
})();
