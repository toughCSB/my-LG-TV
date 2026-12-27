import fs from 'node:fs';
import path from 'node:path';
import { check } from './time.js';

const types = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.ts': 'video/mp2t',
  '.avi': 'video/x-msvideo',
};
function parts(rel) {
  check(typeof rel === 'string' && rel.length <= 1500);
  if (!rel) return [];
  const pieces = rel.split('/');
  check(
    pieces.every((k) => k && !/^[.@#]/.test(k) && k !== '$RECYCLE.BIN' && !/[\\:\x00-\x1f]/.test(k) && !/[. ]$/.test(k)),
    '허용 범위 밖의 경로입니다.'
  );
  return pieces;
}
export function library(root, mounts) {
  // Separate Docker bind mounts may have different device IDs. Only an explicitly
  // named first-level directory can establish a new filesystem boundary.
  if (mounts !== undefined) {
    check(root && Array.isArray(mounts) && mounts.length && mounts.every((name) => parts(name).length === 1),
      '공유할 동영상 폴더 이름을 확인하세요.');
  }
  function resolve(rel) {
    check(root && fs.existsSync(root), '미디어 원본을 연결한 후 폴더를 선택하세요.');
    let curr = fs.realpathSync(root);
    let disk = fs.statSync(curr).dev;
    for (const [index, k] of parts(rel).entries()) {
      const atMount = mounts && index === 0;
      if (atMount) check(mounts.includes(k), '공유 대상이 아닌 폴더입니다.');
      curr = path.join(curr, k);
      const info = fs.lstatSync(curr);
      if (atMount) {
        check(info.isDirectory() && !info.isSymbolicLink(), '공유 폴더를 확인하세요.');
        disk = info.dev;
      }
      check(!info.isSymbolicLink() && info.dev === disk, '다른 영역에 연결된 폴더는 열 수 없습니다.');
    }
    return curr;
  }
  function list(rel, folders = false) {
    const dir = resolve(rel);
    const out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (mounts && !rel && !mounts.includes(e.name)) continue;
      if (
        e.name.startsWith('.') ||
        e.name.startsWith('@') ||
        e.name.startsWith('#') ||
        e.name === '$RECYCLE.BIN'
      )
        continue;
      const ext = path.extname(e.name).toLowerCase();
      if (!e.isDirectory() && (folders || !e.isFile() || !types[ext])) continue;
      const id = [rel, e.name].filter(Boolean).join('/');
      try {
        const info = fs.statSync(resolve(id));
        out.push({ name: e.name, id, folder: e.isDirectory(), modified: Math.floor(info.mtimeMs), addedAt: Math.floor(info.birthtimeMs || info.ctimeMs || info.mtimeMs), size: e.isDirectory() ? 0 : info.size });
      } catch {
        continue;
      }
    }
    return out.sort(
      (a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name, 'ko', { numeric: true })
    );
  }
  function file(rel, withCaption = true) {
    const type = types[path.extname(rel).toLowerCase()];
    check(type, '지원하지 않는 형식입니다.');
    const source = resolve(rel),
      stat = fs.statSync(source);
    check(stat.isFile() && stat.size > 0);
    const caption = withCaption ? findCaption(resolve, rel) : undefined;
    return { source, size: stat.size, type, caption };
  }
  return {
    list,
    file,
    select(rel) {
      check(fs.statSync(resolve(rel)).isDirectory());
      return library(resolve(rel), rel ? undefined : mounts);
    },
  };
}
const captionTypes = ['.vtt', '.srt', '.smi', '.sami', '.ass', '.ssa'];
const key = s => s.normalize('NFC').toLowerCase().trim();
const ko = /(?:^|[\s_.\-[\(])(ko|kor|kr|korean|korea|한글|한국어|한글자막)(?:$|[\s_.\-\]\)])/i;
function findCaption(resolve, rel) {
  const slash = rel.lastIndexOf('/');
  const parent = rel.slice(0, slash + 1), name = rel.slice(slash + 1);
  const stem = key(name.slice(0, -path.extname(name).length));
  const candidates = [];
  function visit(dir, depth, dedicated) {
    let items;
    try { items = fs.readdirSync(resolve(dir), { withFileTypes: true }); } catch { return; }
    const videos = items.filter(x => x.isFile() && types[path.extname(x.name).toLowerCase()]);
    const only = depth === 0 && videos.length === 1;
    for (const e of items) {
      if (/^[.@#]/.test(e.name)) continue;
      const file = [dir,e.name].filter(Boolean).join('/');
      if (e.isDirectory()) {
        if (depth === 0 && /^(subs?|subtitles?|자막|한글자막)$/i.test(e.name)) visit(file, 1, false);
        if (depth === 1 && [stem, key(name)].includes(key(e.name))) visit(file, 2, true);
        continue;
      }
      if (!e.isFile()) continue;
      const ext = path.extname(e.name).toLowerCase(), index = captionTypes.indexOf(ext);
      if (index < 0) continue;
      const base = key(e.name.slice(0, -ext.length));
      const exact = base === stem;
      const tagged = base.startsWith(stem) && /^[ ._[(\-]/.test(base.slice(stem.length));
      const korean = ko.test(tagged ? base.slice(stem.length) : base);
      if (!exact && !tagged && !dedicated && !(only && korean)) continue;
      const score = (korean ? 0 : exact ? 20 : 60) + index + depth * 2 + (dedicated ? 2 : 0) +
        (/forced|signs|강제/i.test(base) ? 12 : 0);
      candidates.push({file, score});
    }
  }
  visit(parent.slice(0,-1), 0, false);
  for (const c of candidates.sort((a,b) => a.score-b.score || a.file.localeCompare(b.file,'ko',{numeric:true}))) {
    try {
      const f = resolve(c.file), stat = fs.statSync(f);
      if (stat.isFile() && stat.size > 0 && stat.size < 4000000) return f;
    } catch {}
  }
}
function captionTime(ms) {
  return new Date(Math.max(0,Math.min(86399999,ms))).toISOString().slice(11,23);
}
function plainCue(s) {
  return s.replace(/<br\s*\/?>/gi,'\n').replace(/<[^>\r\n]*>/g,'').replace(/\{\\[^}]*\}/g,'')
    .replace(/&nbsp;|&#160;/gi,' ').replace(/\r/g,'').split('\n').map(x=>x.trim()).filter(Boolean).join('\n');
}
export function captionText(bytes, ext) {
  let text;
  if (bytes[0]===255 && bytes[1]===254) text = new TextDecoder('utf-16le').decode(bytes);
  else if (bytes[0]===254 && bytes[1]===255) text = new TextDecoder('utf-16be').decode(bytes);
  else {
    try { text = new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
    catch { text = new TextDecoder('euc-kr').decode(bytes); }
  }
  text = text.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
  let vtt = 'WEBVTT\n\n';
  function add(start,end,raw) {
    const clean = plainCue(raw);
    if (clean && end>start) vtt += captionTime(start)+' --> '+captionTime(end)+'\n'+clean+'\n\n';
  }
  // Some NAS exports retain the .smi extension after conversion to SRT.
  if (/<sync\b[^>]*\bstart\s*=/i.test(text)) {
    const sync = /<sync\b[^>]*?\bstart\s*=\s*["']?(\d+)[^>]*>/gi;
    let prev = sync.exec(text);
    while (prev) {
      const next = sync.exec(text);
      const part = text.slice(prev.index+prev[0].length,next ? next.index : text.length);
      const rows = part.split(/<p\b/i).slice(1);
      const line = rows.find(x=>/class\s*=\s*["']?(?:kr|ko|kor|korean)/i.test(x)) || rows[0];
      add(+prev[1],next ? +next[1] : +prev[1]+4000,line ? line.slice(line.indexOf('>')+1) : part);
      prev=next;
    }
  } else if (/^Dialogue:/im.test(text) && (/^\.(ass|ssa)$/.test(ext) || /\[Events\]/i.test(text))) {
    const ms = x => { const t=x.split(':'); return Math.round((+t[0]*3600 + +t[1]*60 + +t[2])*1000); };
    for (const line of text.split('\n')) if (/^Dialogue:/i.test(line)) {
      const row = line.split(',');
      add(ms(row[1]||''), ms(row[2]||''), row.slice(9).join(',').replace(/\\[Nn]/g,'\n'));
    }
  } else {
    const body = text.replace(/^WEBVTT[^\n]*\n+/i,'').replace(/(\d\d:\d\d),(\d{3})/g,'$1.$2');
    return vtt + body;
  }
  return vtt;
}
export function range(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!m || (!m[1] && !m[2])) return null;
  const a = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const b = m[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1;
  return a >= size || b < a ? null : [a, b];
}
export function stream(req, res, item, sub) {
  if (sub) {
    check(item.caption);
    const vtt = captionText(fs.readFileSync(item.caption), path.extname(item.caption).toLowerCase());
    res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8' });
    return res.end(vtt);
  }
  const { source, size, type } = item;
  const requested = req.headers.range;
  const window = requested ? range(requested, size) : [0, size - 1];
  if (!window) {
    res.writeHead(416, { 'Content-Range': 'bytes */' + size });
    return res.end();
  }
  const [start, end] = window;
  if (requested) res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + size);
  res.writeHead(requested ? 206 : 200, {
    'Content-Length': end - start + 1,
    'Accept-Ranges': 'bytes',
    'Content-Type': type,
  });
  if (req.method === 'HEAD') return res.end();
  const reader = fs.createReadStream(source, { start, end });
  reader.on('error', () => res.destroy());
  res.on('close', () => reader.destroy());
  reader.pipe(res);
}
