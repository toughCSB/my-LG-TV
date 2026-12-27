// Read-only PMS on this NAS. Never proxy arbitrary Plex URLs or return account data.
import fs from 'node:fs';

const allowed = ['21.MOVIE', '22.한국 드라마', '23.해외 드라마', '24.TV'];
const allowedPath = p => allowed.some(root => p === root || p.startsWith(root + '/')) &&
  !p.split('/').some(part => !part || /^[.@#]/.test(part) || part === '$RECYCLE.BIN' || part.includes('\\'));
const localPath = p => typeof p === 'string' && p.startsWith('/volume3/') && allowedPath(p.slice(9)) ? p.slice(9) : '';
const clean = (s, n) => typeof s === 'string' ? s.replace(/\s+/g,' ').trim().slice(0,n) : '';
const imageKey = v => typeof v === 'string' && /^\/library\/metadata\/\d+\/(?:art|thumb)\/\d+$/.test(v) ? v : '';
const bounded = async (response, limit) => {
  if (!response.ok || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw Error('Plex unavailable');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw Error('Plex reply too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
};

function metadata(row, series) {
  const episode = row.type === 'episode';
  const label = episode && row.index ? 'S' + String(row.parentIndex || 0).padStart(2,'0') + 'E' + String(row.index).padStart(2,'0') : '';
  const title = series ? clean(row.grandparentTitle,120) :
    [episode && clean(row.grandparentTitle,120),label,clean(row.title,145)].filter(Boolean).join(' · ');
  const poster = imageKey(episode && row.grandparentThumb) || imageKey(row.thumb);
  const art = imageKey(row.art) || imageKey(row.grandparentArt) || imageKey(episode && row.thumb);
  const year = Number(row.year);
  return {poster, art, meta:{
    addedAt:Number.isSafeInteger(Number(row.addedAt)) && row.addedAt > 0 ? Number(row.addedAt)*1000 : 0,
    title, year:!series && year >= 1880 && year <= 2200 ? year : 0,
    overview:series ? '' : clean(row.summary,420),
    duration:!series && row.duration > 0 && row.duration <= 86400000 ? Math.round(row.duration / 1000) : 0,
    genre:(row.Genre || []).slice(0,2).map(g=>clean(g.tag,28)).filter(Boolean).join(' · '),
    poster:!!poster, art:!!art
  }};
}

export function plexCatalog({tokenFile, request = fetch, now = Date.now}) {
  const cache = new Map(), jobs = new Map(), pictures = new Map();
  function token() {
    try {
      const stat = fs.lstatSync(tokenFile);
      if (!stat.isFile() || stat.size > 1024 || (stat.mode & 0o077)) return '';
      return fs.readFileSync(tokenFile,'utf8').trim();
    } catch { return ''; }
  }
  function read(key, path, signal, extra = {}) {
    return request('http://127.0.0.1:32400' + path, {
      method:'GET', redirect:'error', signal,
      headers:{ Accept:'application/json', 'X-Plex-Token':key, ...extra }
    });
  }
  async function get(key, path, signal, extra) {
    return JSON.parse((await bounded(await read(key,path,signal,extra), 10 * 1024 * 1024)).toString()).MediaContainer;
  }
  function cached(name, work) {
    const last = cache.get(name);
    if (last && last.until > now()) return Promise.resolve(last.value);
    if (jobs.has(name)) return jobs.get(name);
    const job = work().then(value => {
      cache.set(name,{value,until:now()+45000});
      return value;
    }).catch(()=>{
      // Fall back to the original file instead of blocking playback on a PMS error.
      cache.delete(name);
      return null;
    }).finally(()=>jobs.delete(name));
    jobs.set(name,job);
    return job;
  }
  async function section(key, section, signal) {
    const records = new Map(), dirs = new Map(), shows = new Map();
    const type = section.type === 'show' ? 4 : 1;
    if (type === 4) {
      const series = await get(key,'/library/sections/'+section.key+'/all?type=2',signal,
        {'X-Plex-Container-Start':'0','X-Plex-Container-Size':'400'});
      for (const row of series.Metadata || []) shows.set(row.ratingKey, metadata(row,false));
    }
    for (let start = 0; start < 30000; ) {
      const page = await get(key,'/library/sections/'+section.key+'/all?type='+type, signal,
        {'X-Plex-Container-Start':String(start),'X-Plex-Container-Size':'250'});
      const rows = page.Metadata || [];
      if (Number(page.offset || 0) !== start || !rows.length) break;
      for (const row of rows) {
        for (const media of row.Media || []) for (const part of media.Part || []) {
          const file = localPath(part.file);
          const base = section.roots.find(root => file.startsWith(root + '/'));
          if (!base) continue;
          const record = metadata(row,false);
          records.set(file, record);
          const group = row.type === 'episode' ? row.grandparentRatingKey : row.ratingKey;
          if (!group) continue;
          let parent = file.slice(0,file.lastIndexOf('/'));
          while (parent.length > base.length) {
            const existing = dirs.get(parent);
            if (!existing) {
              const info = type === 4 ? shows.get(group) || metadata(row,true) : record;
              dirs.set(parent,{group,record:info});
            } else if (existing.group !== group && !existing.mixed) {
              // A series folder can contain many films. Only borrow the first cover.
              existing.mixed = true;
              const {poster,art} = existing.record;
              existing.record = {poster,art,meta:{poster:!!poster,art:!!art,addedAt:existing.record.meta.addedAt}};
            }
            // A new episode or a new member counts as a recent addition to its folder.
            const entry = dirs.get(parent);
            const addedAt = Math.max(entry.record.meta.addedAt || 0,record.meta.addedAt);
            if (addedAt !== entry.record.meta.addedAt)
              entry.record = {...entry.record,meta:{...entry.record.meta,addedAt}};
            parent = parent.slice(0,parent.lastIndexOf('/'));
          }
        }
      }
      start += rows.length;
      if (start >= (page.totalSize ?? start)) break;
    }
    for (const [path,dir] of dirs) records.set(path,dir.record);
    return records;
  }
  async function decorate(dir, list) {
    if (!dir || !allowedPath(dir) || !list.length || dir === '21.MOVIE' || dir === '21.MOVIE/Collection (소장용)') return;
    const key = token();
    if (!key) return;
    const signal = AbortSignal.timeout(3400);
    const sections = await cached('sections',async()=>{
      const data = await get(key,'/library/sections',signal);
      return (data.Directory || []).map(x=>({
        type:x.type, key:String(x.key), roots:(x.Location || []).map(l=>localPath(l.path))
      })).filter(x=>/^\d+$/.test(x.key) && ['show','movie'].includes(x.type) && x.roots.length && x.roots.every(Boolean));
    });
    for (const s of sections || []) {
      if (!s.roots.some(root=>root === dir || dir.startsWith(root + '/'))) continue;
      const table = await cached(s.key,()=>section(key,s,signal));
      if (!table) continue;
      for (const item of list) {
        const path = dir + '/' + item.name;
        const record = table.get(path);
        if (!record) continue;
        item.movie = record.meta;
        pictures.set(path,{poster:record.poster,art:record.art,until:now()+6*3600000});
      }
    }
    for (const [path,record] of pictures) if (record.until <= now()) pictures.delete(path);
  }
  async function artwork(path, kind) {
    const entry = pictures.get(path);
    if (!entry || entry.until <= now() || !['poster','art'].includes(kind) || !entry[kind]) return '';
    const key = token();
    if (!key) return '';
    try {
      const dimensions = kind === 'poster' ? [340,510] : [1120,630];
      const query = new URLSearchParams({url:entry[kind],width:dimensions[0],height:dimensions[1],minSize:1,format:'jpeg'});
      const response = await read(key,'/photo/:/transcode?'+query,AbortSignal.timeout(3800),{Accept:'image/jpeg'});
      const buf = await bounded(response,1800000);
      if (buf[0] !== 255 || buf[1] !== 216 || buf[2] !== 255) return '';
      return 'data:image/jpeg;base64,'+buf.toString('base64');
    } catch { return ''; }
  }
  return {decorate, artwork};
}
