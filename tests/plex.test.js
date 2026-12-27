import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { plexCatalog } from '../server/plex.js';

const dir = '21.MOVIE/New Movie';
const media = file => [{Part:[{file:'/volume3/'+file}]}];
const movie = (name, id) => ({
  title:name, ratingKey:String(id), type:'movie', duration:5400000, addedAt:1750000000, year:2025, Genre:[{tag:'드라마'}],
  summary:'줄거리', thumb:'/library/metadata/'+id+'/thumb/101', art:'/library/metadata/'+id+'/art/202',
  Media:media(dir+'/'+name+'.mkv')
});

function fixture(t) {
  const tokenFile = 'test-only-credential', key = randomBytes(18).toString('hex');
  const state = {clock:0,mode:0o600,calls:[],rows:[movie('가',1)],good:true};
  const {lstatSync,readFileSync} = fs;
  t.mock.method(fs,'lstatSync',(file,...args)=>file === tokenFile ?
    {size:key.length,isFile:()=>true,mode:state.mode} : lstatSync(file,...args));
  t.mock.method(fs,'readFileSync',(file,...args)=>file === tokenFile ? key : readFileSync(file,...args));
  const request = async (url, options) => {
    const u = new URL(url);
    state.calls.push(u.pathname+u.search);
    if (u.origin !== 'http://127.0.0.1:32400' || url.includes(key) || options.method !== 'GET' ||
        options.redirect !== 'error' || options.headers['X-Plex-Token'] !== key) state.good=false;
    if (state.down) throw Error('offline');
    if (u.pathname === '/photo/:/transcode') {
      return new Response(Uint8Array.from(state.badImage ? [60,47,62] : [255,216,255,10]));
    }
    let payload;
    if (u.pathname === '/library/sections') payload={Directory:[
      {type:'movie',key:1,Location:[{path:'/volume3/'+dir}]},
      {type:'movie',key:9,Location:[{path:'/volume3/'+dir},{path:'/volume3/other'}]},
      {type:'show',key:2,Location:[{path:'/volume3/22.한국 드라마'}]}
    ]};
    else if (u.pathname.endsWith('/2/all')) payload = {Metadata: u.searchParams.get('type')==='2' ?
      [{ratingKey:'4',title:'작품',summary:'시리즈 소개',thumb:'/library/metadata/4/thumb/1'}] :
      [{type:'episode',title:'시작',addedAt:1750000123,grandparentTitle:'작품',grandparentRatingKey:'4',parentIndex:1,index:2,
        Media:media('22.한국 드라마/작품/시즌1/02.mp4')}]};
    else {
      const offset=Number(options.headers['X-Plex-Container-Start']);
      payload={offset,totalSize:state.rows.length,Metadata:state.rows.slice(offset,offset+1)};
    }
    return new Response(JSON.stringify({MediaContainer:payload}));
  };
  return {state, api:plexCatalog({tokenFile,request,now:()=>state.clock})};
}

test('PMS uses exact NAS paths, bounded local images, GET only and allowed libraries only',async t=>{
  const {state,api}=fixture(t);
  state.rows.push({...movie('다',4),thumb:'https://example.invalid/elsewhere',art:'/library/../art/2'});
  const list=[{name:'가.mkv'},{name:'가.mp4'},{name:'다.mkv'}];
  await api.decorate('21.MOVIE/../other',list);
  await api.decorate('other',list);
  assert.equal(state.calls.length,0);
  await api.decorate(dir,list);
  assert.equal(list[0].movie.duration,5400);
  assert.equal(list[0].movie.addedAt,1750000000000);
  assert.equal(list[0].movie.genre,'드라마');
  assert.equal(list[1].movie,undefined);
  assert.equal(list[2].movie.poster,false);
  assert.equal(await api.artwork(dir+'/다.mkv','art'),'');
  assert.equal(await api.artwork(dir+'/가.mkv','../other'),'');
  assert.equal(await api.artwork('other/가.mkv','poster'),'');
  assert.match(await api.artwork(dir+'/가.mkv','poster'),/^data:image\/jpeg;base64,/);
  state.badImage=true;
  assert.equal(await api.artwork(dir+'/가.mkv','art'),'');
  assert.doesNotMatch(JSON.stringify(list),/library\/|volume3|Token/);
  assert.ok(!state.calls.some(x=>x.includes('/9/')));
  assert.ok(state.good);
});

test('PMS updates new titles after cache expiry and falls back to files on disconnect',async t=>{
  const {state,api}=fixture(t);
  let list=[{name:'나.mkv'}];
  await Promise.all([api.decorate(dir,list),api.decorate(dir,list)]);
  assert.equal(state.calls.length,2);
  state.rows.push(movie('나',2));
  await api.decorate(dir,list);
  assert.equal(list[0].movie,undefined);
  state.clock+=46000;
  await api.decorate(dir,list);
  assert.equal(list[0].movie.title,'나');
  state.clock+=46000;
  state.down=true;
  list=[{name:'나.mkv'}];
  await api.decorate(dir,list);
  assert.deepEqual(list,[{name:'나.mkv'}]);
  state.down=false;
  await api.decorate(dir,list);
  assert.equal(list[0].movie.title,'나');
  state.mode=0o644;
  assert.equal(await api.artwork(dir+'/나.mkv','poster'),'');
  const fresh=[{name:'나.mkv'}];
  await api.decorate(dir,fresh);
  assert.equal(fresh[0].movie,undefined);
});

test('PMS series folder shows series details while the file shows season and episode',async t=>{
  const {api}=fixture(t);
  const group=[{name:'작품'}], eps=[{name:'02.mp4'}];
  await api.decorate('22.한국 드라마',group);
  await api.decorate('22.한국 드라마/작품/시즌1',eps);
  assert.equal(group[0].movie.overview,'시리즈 소개');
  assert.equal(group[0].movie.addedAt,1750000123000);
  assert.equal(eps[0].movie.title,'작품 · S01E02 · 시작');
});
