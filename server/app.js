import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { permissions, secret, hash, parentPin } from './auth.js';
import { clock, act, view, note, check, resolveShutdown, targetLabel, watchTarget, hasViewing } from './time.js';
import { library, stream } from './media.js';
import { plexCatalog } from './plex.js';
import { connectTv, youtubeIds, classifyApp, controllable, c2HomeEnabled } from './tv.js';
import { parentEvents } from './parent-events.js';
import { catalog } from './catalog.js';
import Services from '../tv/services.cjs';
import { tvIcons } from '../scripts/tv-icons.js';
import { scenes } from '../scripts/scenes.js';

const project = fileURLToPath(new URL('..', import.meta.url));
const staticFiles = {
  '/': 'web/index.html',
  '/app.js': 'web/app.js',
  '/install.js': 'web/install.js',
  '/offline.html': 'web/offline.html',
  '/mytv-192.png': 'web/mytv-192.png',
  '/mytv-512.png': 'web/mytv-512.png',
  '/style.css': 'web/style.css',
  '/sw.js': 'web/sw.js',
  '/manifest.webmanifest': 'web/manifest.webmanifest',
  '/tv/': 'tv/index.html',
  '/tv/screen.js': 'tv/screen.js',
  '/tv/horizon.js': 'tv/horizon.js',
  ...Object.fromEntries(scenes.map((name) => ['/tv/scenes/' + name, 'tv/scenes/' + name])),
  '/tv/screen.css': 'tv/screen.css',
  '/tv/orbit.png': 'tv/orbit.png',
  ...Object.fromEntries(["youtube.png","netflix.png","coupang.webp","plex.png","nas.png","library.png","variety.png","movie-shelf.png","collector.png","cinema.png","covers.png"].map(name => ['/tv/art/' + name, 'tv/art/' + name])),
  '/tv/services.js': 'tv/services.cjs',
  '/tv/webOSTV.js':
    'node_modules/@webos-tools/cli/files/templates/tv-sdk-templates/bootplate-web/webOSTVjs-1.2.13/webOSTV.js',
  '/font.woff2': 'node_modules/pretendard/dist/web/variable/woff2/PretendardVariable.woff2',
  '/icons.js': 'node_modules/lucide/dist/umd/lucide.min.js',
  '/tv/icon.png': 'tv/brand/mytv-80.png',
  '/tv/mytv-80.png': 'tv/brand/mytv-80.png',
  '/icon.png': 'tv/brand/mytv-130.png',
  '/mytv-130.png': 'tv/brand/mytv-130.png',
};
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.cjs': 'text/javascript',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.webmanifest': 'application/manifest+json',
};
const parents = { mom: '엄마', dad: '아빠', tv: 'TV' };
const simulatedApps = [
  { id: 'youtube.leanback.v4', name: 'YouTube' },
  { id: 'demo.netflix', name: 'Netflix' },
  { id: 'demo.coupang', name: '쿠팡플레이' },
  { id: 'demo.plex', name: 'Plex' },
  { id: 'com.private.onair', name: 'MyTV 매니저' },
  { id: 'com.webos.app.livetv', name: '실시간 TV' },
  { id: 'com.webos.app.hdmi1', name: 'HDMI 1' },
];
function demoFiles(dir) {
  const root = path.join(dir, 'media'),
    base = path.join(project, 'node_modules/@webos-tools/cli/files/templates/signage-sdk-templates');
  for (const [folder, src, name] of [
    ['가족 영상', 'Widget_Overlay/res/videos/tpl_07_video.mp4', '테스트 영상 1.mp4'],
    ['짧은 영상', 'Fashion_Multimedia_Ad/res/videos/tpl_01_video.mp4', '테스트 영상 2.mp4'],
  ]) {
    fs.mkdirSync(path.join(root, folder), { recursive: true });
    const target = path.join(root, folder, name);
    if (!fs.existsSync(target) && fs.existsSync(path.join(base, src)))
      fs.copyFileSync(path.join(base, src), target);
  }
  return root;
}
// webOS 3.9 (Chromium 38) includes the package ID in file origins. The
// named form is only valid on the LAN listener already pinned to this TV.
export function launcherOrigin(origin, kiosk, arm) {
  return ['null', 'file://', 'file:'].includes(origin) ||
    (kiosk === true && arm === true && origin === 'file://com.private.onair');
}
function privateIp(ip) {
  return (
    /^(?:192\.168\.\d+|10\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+)\.\d+$/.test(ip) &&
    ip.split('.').every((x) => String(Number(x)) === x && +x <= 255)
  );
}
export function sameHomeNetwork(address, bind) {
  return privateIp(bind) && privateIp(address) && address.split('.').slice(0, 3).join('.') === bind.split('.').slice(0, 3).join('.');
}
export function parentProxyAllowed(remote, headers, bind) {
  return remote === '127.0.0.1' && headers['x-forwarded-proto'] === 'https' &&
    typeof headers['x-forwarded-for'] === 'string' && sameHomeNetwork(headers['x-forwarded-for'], bind) &&
    !headers['x-tv'];
}
export async function start({
  demo = false,
  dir,
  root,
  mounts,
  port,
  origin,
  phoneBind,
  phoneLogin = !!phoneBind,
  contact,
  host,
  arm = false,
  wakeLauncher = false,
  legacy = false,
  youtubeId,
  installDevice,
  tvBind,
  weather,
  plex,
  connect = connectTv,
}) {
  const pinFile = path.join(dir, 'parent-pin.json');
  const verifyPin = parentPin(() => fs.existsSync(pinFile) && JSON.parse(fs.readFileSync(pinFile, 'utf8')));
  const c2 = arm === 'C2_TEST';
  const artwork = !demo && (c2 || arm === true)
    ? (plex || plexCatalog({tokenFile:path.join(project,'.mytv-plex')})) : null;
  const launcherId = c2 ? Services.c2Id : 'com.private.onair';
  if (c2) {
    check(!demo && host && !legacy, '48C2 테스트는 전용 TV 주소와 보안 연결이 필요합니다.');
    wakeLauncher = c2HomeEnabled(host) ? 'C2_HOME' : false;
    installDevice = undefined;
    youtubeId = undefined;
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (origin)
    check(
      new URL(origin).origin === origin && origin.startsWith('https://'),
      'PUBLIC_ORIGIN에 HTTPS 주소를 지정하세요.'
    );
  if (host) check(privateIp(host), 'TV는 사설망 IPv4 주소로 지정하세요.');
  if (tvBind)
    check(
      !demo && host && privateIp(tvBind) && tvBind !== host,
      'TV 전용 주소는 서버의 사설망 IP로 지정하세요.'
    );
  if (c2 && tvBind) check(sameHomeNetwork(host, tvBind), '48C2와 NAS의 집 안 주소를 확인하세요.');
  const store = path.join(dir, 'state.json');
  let offset = demo ? Date.parse('2026-12-21T12:00:00+09:00') - Date.now() : 0;
  const now = () => Date.now() + offset;
  function example() {
    const start = now() - 35 * 60000;
    const c = clock(start);
    for (const [i, minutes] of [32, 45, 26, 51, 68, 41].entries())
      c.days[new Date(start - (6 - i) * 86400000).toISOString().slice(0, 10)] = minutes * 60000;
    act(c, 'grant', { rev: 0, minutes: 15, target: 'youtube' }, start, '엄마');
    act(c, 'source', { app: 'youtube', appId: 'youtube.leanback.v4' }, start);
    act(c, 'tick', {}, start + 15 * 60000);
    act(c, 'source', { app: 'off', appId: '' }, start + 15 * 60000);
    c.shutdown = null;
    act(c, 'source', { app: 'home', appId: 'com.webos.app.home' }, start + 34 * 60000);
    act(c, 'request', { target: 'youtube' }, now());
    return c;
  }
  const saved = !demo && fs.existsSync(store);
  const household = saved
    ? JSON.parse(fs.readFileSync(store, 'utf8'))
    : { clock: clock(now()), folder: null, positions: {}, favorites: [], books: [] };
  // Share the existing phone registrations, never the living-room TV key, time or resume history.
  const testStore = path.join(dir, 'c2-' + host + '.json');
  const data = c2 ? {
    clock: clock(now()), positions: {}, favorites: [], books: [],
    folder: household.folder, root: household.root, parents: household.parents, phones: household.phones,
    tvKey: fs.existsSync(testStore) ? JSON.parse(fs.readFileSync(testStore, 'utf8')).tvKey : null,
  } : household;
  if (c2) {
    Object.assign(data.clock.policy, household.clock.policy, { grant: 1, pinAuto: false });
    data.clock.blocked = household.clock.date === data.clock.date && !!household.clock.blocked;
  }
  if (phoneLogin) check(!demo && (phoneBind || origin), '부모폰을 등록하려면 집 Wi-Fi 주소가 필요합니다.');
  if (phoneBind) check(phoneLogin && !contact && privateIp(phoneBind),
    '부모폰 전용 주소에 집 안의 사설 IPv4를 지정하세요.');
  const auth = permissions(data, demo, contact, phoneLogin),
    tickets = new Map();
  const packages = catalog([path.join(project, 'dist'), path.join(project, 'catalog')]);
  const sourceRoot = demo ? demoFiles(dir) : root;
  const base = library(sourceRoot, mounts);
  if (saved && sourceRoot !== data.root) {
    data.folder = null;
    data.positions = {};
  }
  data.root = sourceRoot;
  if (mounts && data.folder === null) data.folder = '';
  // For the living room, preserve the family's saved limits without enforcing them.
  // An explicit opt-in from Settings survives every subsequent restart.
  const firstApprovalOnly = !demo && !c2 && data.clock.policy.rulesEnabled === undefined;
  if (firstApprovalOnly) {
    data.clock.policy.rulesEnabled = false;
    data.clock.restTo = data.clock.streak = 0;
  }
  if (!demo) {
    data.clock.parentMode = false;
    data.clock.app = 'offline';
    data.clock.pending = false;
    data.clock.pendingAt = 0;
    data.clock.at = Math.max(data.clock.at, now());
    act(data.clock, 'tick', {}, data.clock.at);
  } else {
    data.folder = '가족 영상';
    data.clock = example();
  }
  const NAS_PLAY_TTL = 8000;
  const events = parentEvents();
  let timer, due = Infinity, stopped = false;
  let demoCurrent = '',
    lastSave = 0,
    nasPlay = null,
    pausedNas = null,
    device;
  function expireNasPlay(t) {
    if (data.clock.app !== 'nas-play' || !nasPlay) return;
    if (Date.now() - nasPlay.realAt < NAS_PLAY_TTL) return;
    const expireAt = Math.min(t, Math.max(data.clock.at, nasPlay.clockAt + NAS_PLAY_TTL));
    nasPlay = null;
    act(data.clock, 'source', { app: 'nas', appId: launcherId }, expireAt);
    note(data.clock, expireAt, 'My Video 재생 신호 만료 · 차감 중지');
    save();
  }
  function writeState(file, value) {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flush: true });
    fs.renameSync(tmp, file);
  }
  function save(op) {
    if (op === 'join' || op === 'unpair' || op === 'login' || op === 'logout') events.changed();
    if (demo) return;
    if (!c2) writeState(store, { ...data, clock: { ...data.clock, parentMode: false } });
    else if (op === 'join' || op === 'unpair') writeState(testStore, { tvKey: data.tvKey });
    else if (['setup', 'login', 'logout'].includes(op)) {
      household.parents = data.parents;
      household.phones = data.phones;
      writeState(store, household);
    }
    lastSave = Date.now();
  }
  function revokeTicket(key) {
    const entry = tickets.get(key);
    tickets.delete(key);
    // A browser may be buffering an open-ended range when approval ends.
    if (entry) for (const response of entry.readers) response.destroy();
  }
  function purgeTvTickets() {
    for (const [k, entry] of tickets) if (entry.tv) revokeTicket(k);
  }
  function resolveTarget(rawTarget) {
    const target = rawTarget || 'youtube';
    check(typeof target === 'string' && target.length > 0 && target.length <= 1060, '요청 대상을 확인하세요.');
    if (['youtube', 'netflix', 'coupang', 'plex', 'nas'].includes(target)) {
      if (target === 'nas') return { target: 'nas', name: 'My Video' };
      if (c2) check(info().apps.some((x) => Services.c2Kind(x.id) === target), '48C2 설치 목록을 확인하세요.');
      return { target, name: Services.labelOf(target) };
    }
    check(!c2, '48C2 테스트 대상이 아닙니다.');
    if (target.startsWith('app:')) {
      const id = target.slice(4);
      check(!Services.isProtectedId(id), '보호 대상 앱은 요청할 수 없습니다.');
      const installed = info().apps.find((x) => x.id === id);
      const fav = data.favorites.find((x) => x.id === id);
      check(fav || installed, '등록되지 않은 앱입니다.');
      const kind = Services.kind(installed || fav, youtubeId);
      if (kind) return { target: kind, name: Services.labelOf(kind) };
      return { target: 'app:' + id, name: (installed || fav).name || id };
    }
    if (target.startsWith('web:')) {
      const url = target.slice(4);
      const book = data.books.find((x) => x.url === url);
      check(book, '등록되지 않은 웹 바로가기입니다.');
      return { target: 'web:' + book.url, name: book.name };
    }
    check(false, '허용되지 않은 승인 대상입니다.');
  }
  function activeTargetId() {
    if (data.clock.app === 'nas-play') return launcherId;
    if (data.clock.app === 'browser') return 'com.webos.app.browser';
    if (data.clock.appId) return data.clock.appId;
    if (device?.info.current) return device.info.current;
    if (demo && demoCurrent) return demoCurrent;
    return '';
  }
  let shutdownJob = 0;
  function apply(op, a = {}, who) {
    const t = Math.max(now(), data.clock.at);
    expireNasPlay(t);
    const prevApp = data.clock.app;
    const prevTarget = watchTarget(data.clock);
    const prevTargetId = activeTargetId();
    const priorRev = data.clock.rev;
    const result = act(data.clock, op, a, t, who);
    // My Video draws its own banner over the player. Use LG toasts only outside it.
    if (prevApp === 'nas-play') result.effects = result.effects.filter((e) => !e.startsWith('warn:'));
    if (arm === true && !demo && result.effects.includes('close') &&
        !result.effects.includes('off') && !result.effects.includes('return')) {
      // Unauthorized direct launches get the same recovery as a timed expiry.
      result.effects.push('return');
    }
    if (prevApp === 'nas-play' && op !== 'source' && !c2 && result.effects.includes('return')) {
      // The launcher owns the player. Its next sync exits playback when the ticket is revoked.
      result.effects = result.effects.filter(e => e !== 'close' && e !== 'return');
      act(data.clock, 'source', {app:'nas',appId:launcherId}, t);
      resolveShutdown(data.clock, t, 'acked', 'My Video 시청 권한 해제 · TV 전원 유지');
    }
    if (c2) {
      result.effects = result.effects.filter((e) => e !== 'off' && e !== 'return');
      if (prevApp === 'nas-play' && op !== 'source' && result.effects.includes('close')) {
        // Revoke the stream and let the player return to the launcher, without closing webOS apps.
        result.effects = result.effects.filter((e) => e !== 'close');
        act(data.clock, 'source', { app: 'nas', appId: launcherId }, t);
        resolveShutdown(data.clock, t, 'acked', 'My Video 시청 권한 해제 · 48C2 전원과 입력 유지');
      }
    }
    if (data.clock.app !== 'nas-play' || !hasViewing(data.clock)) {
      nasPlay = null;
    }
    if (!hasViewing(data.clock)) {
      pausedNas = null;
      purgeTvTickets();
    }
    if (op === 'source' && a.app !== 'nas') pausedNas = null;
    if (op !== 'tick' || priorRev !== data.clock.rev || result.effects.length ||
        (Date.now() - lastSave >= 10000 && counting()))
      save();
    if (op !== 'tick' || priorRev !== data.clock.rev || prevApp !== data.clock.app || result.effects.length)
      events.changed();
    scheduleClock();
    if (result.effects.includes('notify'))
      void auth.notify(data.clock.requests.find((item) => item.id === result.id));
    if (result.effects.length) {
      const isSourceTransition = op === 'source';
      const newTargetId =
        a.appId ||
        data.clock.appId ||
        (data.clock.app === 'browser' ? 'com.webos.app.browser' : '') ||
        device?.info.current ||
        '';
      const closeTargetId = isSourceTransition ? newTargetId : prevTargetId || device?.info.current || '';
      const closeLabel = isSourceTransition
        ? targetLabel(watchTarget(data.clock) || 'youtube', a.name)
        : targetLabel(prevTarget || watchTarget(data.clock) || 'youtube');
      if (demo) {
        for (const e of result.effects) {
          if (e === 'close') {
            note(data.clock, t, closeLabel + ' 종료 명령');
            demoCurrent = 'com.webos.app.home';
            act(data.clock, 'source', { app: 'home', appId: 'com.webos.app.home' }, t);
          }
          if (e === 'return') {
            demoCurrent = launcherId;
            act(data.clock, 'source', { app: 'nas', appId: launcherId }, t);
            note(data.clock, t, '시청 시간 만료 · MyTV 복귀');
          }
          if (e === 'off') {
            note(data.clock, t, '전원 끄기 명령');
            demoCurrent = '';
            act(data.clock, 'source', { app: 'off', appId: '' }, t);
          }
        }
        if (result.effects.includes('off') || result.effects.includes('close')) {
          data.clock.pending = false;
          data.clock.pendingAt = 0;
          data.clock.shutdown = result.effects.includes('off')
            ? null
            : { state: 'acked', at: t, note: '가상 TV 종료 명령 처리 완료' };
        }
      } else if (!device || !device.info.online) {
        if (result.effects.includes('off') || result.effects.includes('close')) {
          resolveShutdown(
            data.clock,
            t,
            'offline',
            'TV 연결이 끊겨 종료를 전송하지 못했습니다. TV에서 직접 종료하세요.'
          );
          save();
        }
      } else if (!device.info.armed) {
        if (result.effects.includes('off') || result.effects.includes('close')) {
          resolveShutdown(
            data.clock,
            t,
            'observe',
            '관찰 전용 모드입니다. 필요 시 TV에서 직접 종료하세요.'
          );
          save();
        }
      } else {
        const meta = { targetId: closeTargetId, label: closeLabel, prevApp };
        const ending = result.effects.includes('close') || result.effects.includes('off');
        const job = ending ? ++shutdownJob : 0;
        const currentJob = () => ending && job === shutdownJob && !hasViewing(data.clock);
        if (result.effects.includes('return')) meta.onRecovered = (outcome) => {
          if (!currentJob()) return;
          resolveShutdown(data.clock, Math.max(now(), data.clock.at), outcome.state, outcome.note);
          events.changed();
          save();
        };
        void device
          .effects(result.effects, meta)
          .then((outcome) => {
            if (currentJob()) {
              resolveShutdown(data.clock, Math.max(now(), data.clock.at), outcome?.state || 'unconfirmed', outcome?.note);
              events.changed();
              save();
            }
          })
          .catch(() => {
            if (currentJob()) {
              resolveShutdown(
                data.clock,
                Math.max(now(), data.clock.at),
                'failed',
                '종료 명령 처리에 실패했습니다. TV에서 직접 종료하세요.'
              );
              events.changed();
              save();
            }
          });
      }
    }
    return result;
  }
  if (host && !demo)
    device = connect({
      host,
      dir,
      arm,
      wakeLauncher,
      wakeInterface: arm === true && !legacy ? tvBind : undefined,
      onStatus: events.changed,
      launcherPaired: () => !!data.tvKey,
      stillApproved: () => hasViewing(data.clock),
      onStandby: () => { if (data.clock.parentMode) apply('parentExit'); },
      legacy,
      youtubeId,
      getFavorites: () => data.favorites,
      source: (app, pinVerified, meta) =>
        apply('source', { app, pinVerified, appId: meta?.appId || '', name: meta?.name || '' }),
      message: (text) => {
        note(data.clock, now(), text);
        save();
      },
    });
  function counting() {
    const c = data.clock;
    return c.remaining > 0 && (watchTarget(c) || (c.policy.rulesEnabled !== false && c.policy.mode === 'A'));
  }
  // An unused advance grant needs no per-second timer. Schedule only the
  // upcoming deadlines; a source event immediately resumes live accounting.
  function scheduleClock() {
    if (stopped) return;
    const c = data.clock, t = now(), real = Date.now();
    let wait = counting() ? 1000 : Infinity;
    if (c.pending && c.pendingAt) wait = Math.min(wait, c.pendingAt + 15000 - t);
    for (const r of c.requests) wait = Math.min(wait, r.at + 60000 - t);
    if (nasPlay) wait = Math.min(wait, nasPlay.realAt + NAS_PLAY_TTL - real);
    for (const e of tickets.values()) wait = Math.min(wait, e.expires - real);
    if (c.remaining && c.policy.rulesEnabled !== false) {
      const [h, m] = c.policy.to.split(':').map(Number);
      wait = Math.min(wait, (h * 60 + m) * 60000 - ((t + 32400000) % 86400000));
    }
    if (wait === Infinity) {
      clearTimeout(timer);
      due = Infinity;
      return;
    }
    wait = Math.max(5,wait);
    if (due <= real + wait) return;
    clearTimeout(timer);
    due = real + wait;
    timer = setTimeout(clockTick, wait);
  }
  function clockTick() {
    due = Infinity;
    for (const [key, e] of tickets) if (e.expires <= Date.now()) revokeTicket(key);
    try {
      apply('tick');
    } catch {
      console.error('시청 상태 저장 실패. 저장 폴더를 확인하세요.');
      if (!stopped) timer = setTimeout(clockTick, 1000);
    }
  }
  scheduleClock();
  function info() {
    return demo
      ? {
          online: data.clock.app !== 'off',
          armed: false,
          model: 'SJ8570',
          current:
            demoCurrent ||
            (data.clock.app === 'youtube'
              ? 'youtube.leanback.v4'
              : data.clock.app === 'nas' || data.clock.app === 'nas-play'
                ? 'com.private.onair'
                : data.clock.app),
          status: '가상 TV',
          apps: simulatedApps,
        }
      : device?.info || {
          online: false,
          armed: false,
          model: '',
          current: '',
          status: host ? '연결 대기' : '기기 미연결',
          apps: [],
        };
  }
  function state(user) {
    const v = view(data.clock);
    const live = info();
    const tvInfo = c2 ? {
      ...live, status: Services.c2Label + ' · ' + live.status,
      apps: live.apps.filter((x) => Services.c2Kind(x.id))
        .map(({ id }) => ({ id, name: Services.labelOf(Services.c2Kind(id)) })),
    } : live;
    const common = {
      demo,
      left: v.left,
      credit: v.credit,
      parentMode: v.parentMode,
      unified: v.unified,
      now: v.now,
      maxMinutes: v.maxMinutes,
      asked: !!v.asked,
      requests: v.requests.map(({ target, name, at, kind, minutes }) => ({ target, name, at, kind, minutes })),
      extraMinutes: v.extraMinutes,
      approved: v.approved,
      denied: v.denied,
      pending: v.pending,
      shutdown: v.shutdown,
      reason: v.reason,
      app: v.app,
      watching: v.watching,
      folder: data.folder === null ? null : data.folder.split('/').at(-1) || '미디어',
      favorites: data.favorites,
      books: data.books,
    };
    const installed = tvInfo.apps;
    common.youtubeId =
      youtubeId || installed.find((x) => Services.kind(x) === 'youtube')?.id || youtubeIds[0];
    if (user === 'tv') {
      // Keep the TV response limited to the main apps and explicitly selected shortcuts (no policy or request IDs).
      const rows = Services.rows(installed, data.favorites, common.youtubeId);
      common.favorites = rows.main
        .filter((x) => x.id)
        .map(({ id, name }) => ({ id, name }))
        .concat(rows.more);
      common.tvOnline = tvInfo.online;
      common.tvStatus = tvInfo.status;
      common.tvCanControl = demo
        ? tvInfo.online
        : !!(tvInfo.online && tvInfo.armed && controllable(tvInfo.model, arm) && tvInfo.current &&
          (!c2 || tvInfo.current === launcherId));
      return common;
    }
    return {
      ...common,
      ...v,
      user,
      device: tvInfo,
      tvPaired: !!data.tvKey,
      folder: data.folder,
      root: !!sourceRoot,
      notifications: data.push.filter((x) => x.user === user).length,
      canPush: !!contact && !demo,
      config: {
        hasHost: !!host,
        hasRoot: !!sourceRoot,
        hasOrigin: !!origin,
        homeWifi: !!phoneBind,
        hasTvBind: !!tvBind,
        armConfigured: !!arm,
        wakeLauncher: !!wakeLauncher,
        installConfigured: !!installDevice,
      },
    };
  }
  function media() {
    check(data.folder !== null, '관리 화면에서 영상 폴더를 선택하세요.');
    return base.select(data.folder);
  }
  function watchId(p) {
    return hash([data.folder, p].join('/'));
  }
  function requireNasApproved(fromTv = false, requireForeground = false) {
    const v = view(data.clock);
    check(!v.reason, v.reason || '시청이 제한되어 있습니다.');
    if (fromTv && !demo) {
      const tvInfo = info();
      check(
        host && tvInfo.online && tvInfo.armed && controllable(tvInfo.model, arm) && tvInfo.current,
        (c2 ? '48C2' : 'SJ8570') + ' 제어 가능 및 전경 확인 상태에서만 TV 재생을 시작할 수 있습니다.'
      );
      if (requireForeground) {
        check(
          tvInfo.current === launcherId,
          'MyTV 매니저 화면이 전경일 때만 My Video를 재생할 수 있습니다.'
        );
      }
    }
    check(v.unified && !v.reason, 'TV 시청 승인이 필요합니다.');
  }
  async function operation(op, a, user, req, res, secure) {
    const locked = auth.access(op, a, user, req, res, secure);
    if (locked !== undefined) {
      if (['setup', 'pair', 'join', 'unpair', 'pushKey', 'subscribe', 'unsubscribe'].includes(op)
        || (phoneLogin && ['login', 'logout'].includes(op))) save(op);
      if (op === 'join' && !c2 && !demo) device?.retryConnection?.();
      if (['unpair', 'join'].includes(op)) {
        if (data.clock.parentMode) apply('parentExit');
        for (const key of tickets.keys()) revokeTicket(key);
        pausedNas = null;
        if (data.clock.app === 'nas-play') {
          nasPlay = null;
          apply('source', { app: 'nas', appId: launcherId }, parents[user]);
        }
      }
      return locked;
    }
    apply('tick');
    if (c2) {
      check(!['remote', 'install', 'bookmark', 'removeBookmark', 'favorite'].includes(op),
        '48C2 테스트 중에는 TV의 MyTV 매니저에서 직접 실행하세요.');
      if (op === 'request' && user === 'tv') {
        const tv = info();
        check(tv.online && tv.armed && controllable(tv.model, arm) && tv.current === launcherId,
          '48C2 테스트 런처가 화면에 열려 있을 때만 요청할 수 있습니다.');
      }
    }
    if (op === 'state') {
      if ((user === 'tv' || a.tv === true) && a.playing === false && data.clock.app === 'nas-play') {
        if (nasPlay && nasPlay.id === a.playId) {
          pausedNas = nasPlay;
          nasPlay = null;
          apply('source', { app: 'nas', appId: launcherId }, parents[user]);
        }
      }
      const result = state(user);
      if (weather) result.weather = weather();
      return result;
    }
    if (op === 'catalog')
      return { items: packages.list(), enabled: !!(device?.info.armed && installDevice && !demo) };
    if (op === 'install') {
      check(device?.info.armed && installDevice && !demo && a.confirm === true, '현재 설치 권한이 없습니다.');
      await packages.install(a, installDevice, host);
      note(data.clock, now(), parents[user] + ' · 설치 완료 ' + a.id);
      save();
      return {};
    }
    if (op === 'parentMode') {
      check(typeof a.enabled === 'boolean');
      if (a.enabled) {
        const tv = info();
        check(!demo && user === 'tv' && data.tvKey && tv.online && tv.armed &&
          controllable(tv.model, arm) && tv.current === launcherId && data.clock.app === 'nas' &&
          !data.clock.pending && !tv.standby, 'TV의 MyTV 홈에서만 부모 모드를 시작할 수 있습니다.');
        verifyPin(a.pin);
        apply('parentEnter');
      } else if (data.clock.parentMode) {
        if (user === 'tv') check(info().current === launcherId, 'MyTV에서 종료하세요.');
        if (data.clock.app === 'nas') apply('parentExit');
        else apply('stop', {rev:data.clock.rev}, '부모');
      }
      return state(user);
    }
    if (op === 'request') {
      check(a.kind === undefined || a.kind === 'extend');
      if (a.kind === 'extend') {
        check(!a.target && a.minutes === undefined);
        apply('request', { kind: 'extend' }, parents[user]);
      } else {
        const target = !a.target || a.target === 'tv' ? 'tv' : resolveTarget(a.target).target;
        apply('request', { target, minutes: a.minutes }, parents[user]);
      }
      return state(user);
    }
    if (op === 'grant') {
      const payload = { ...a };
      if (a.target) {
        const resolved = resolveTarget(a.target);
        payload.target = resolved.target;
        payload.name = resolved.name;
      }
      apply('grant', payload, parents[user]);
      return state(user);
    }
    if (op === 'deny') {
      check(typeof a.id === 'string' && !!a.id, 'TV 시청 요청을 선택하세요.');
      apply('deny', { id: a.id }, parents[user]);
      return state(user);
    }
    if (['approve', 'block', 'unblock', 'adjust', 'policy', 'stop'].includes(op)) {
      apply(op, a, parents[user]);
      return state(user);
    }
    if (op === 'sim') {
      check(demo);
      if (a.reset) {
        offset = Date.parse('2026-12-21T12:00:00+09:00') - Date.now();
        demoCurrent = '';
        nasPlay = null;
        data.clock = example();
      } else if (a.minutes) {
        check([1, 5, 10, 20, 30, 60].includes(a.minutes));
        offset += a.minutes * 60000;
        apply('tick');
      } else {
        const appIdMap = {
          youtube: 'youtube.leanback.v4',
          netflix: 'demo.netflix',
          coupang: 'demo.coupang',
          plex: 'demo.plex',
          nas: 'com.private.onair',
          'nas-play': 'com.private.onair',
          browser: 'com.webos.app.browser',
          home: 'com.webos.app.home',
          hdmi: 'com.webos.app.hdmi1',
        };
        demoCurrent = a.appId || appIdMap[a.app] || '';
        apply('source', { app: a.app, appId: demoCurrent, pinVerified: a.pinVerified === true });
      }
      return state(user);
    }
    if (op === 'folders') return { items: base.list(a.path || '', true) };
    if (op === 'select') {
      base.select(a.path);
      data.folder = a.path;
      for (const key of tickets.keys()) revokeTicket(key);
      pausedNas = null;
      if (data.clock.app === 'nas-play') {
        nasPlay = null;
        apply('source', { app: 'nas', appId: launcherId }, parents[user]);
      }
      save();
      return state(user);
    }
    if (op === 'media') {
      if (user === 'tv' || a.tv === true) requireNasApproved(false);
      const selection = data.folder, tvKey = data.tvKey;
      const prefix = selection ? selection + '/' : '';
      const enrich = artwork && user === 'tv' && a.tv === true && (a.details === true || a.artwork);
      function checkViewer() {
        apply('tick');
        check(user === 'tv' && tvKey && tvKey === data.tvKey && selection === data.folder);
        requireNasApproved(true,true);
      }
      if (a.artwork) {
        check(enrich && ['poster','art'].includes(a.artwork) && typeof a.path === 'string');
        checkViewer();
        const image = await artwork.artwork(prefix + a.path,a.artwork);
        checkViewer();
        return {image};
      }
      const list = media()
        .list(a.path || '')
        .map((i) => ({ ...i, position: data.positions[watchId(i.id)] || 0 }));
      if (enrich && info().current === launcherId) {
        checkViewer();
        await artwork.decorate([selection,a.path].filter(Boolean).join('/'),list);
        checkViewer();
      }
      return { items: list };
    }
    if (op === 'play') {
      const fromTv = user === 'tv' || a.tv === true;
      if (fromTv) requireNasApproved(true, true);
      const f = media().file(a.path);
      if (fromTv && data.clock.parentMode) purgeTvTickets();
      const ticket = secret();
      const playId = fromTv ? secret() : '';
      tickets.set(ticket, { path: a.path, expires: fromTv && data.clock.parentMode ? Infinity : Date.now() + 6 * 3600000, tv: fromTv, readers: new Set() });
      scheduleClock();
      if (fromTv) {
        nasPlay = { id: playId, path: a.path, realAt: Date.now(), clockAt: Math.max(now(), data.clock.at) };
        apply('source', { app: 'nas-play', appId: launcherId }, parents[user]);
      }
      return {
        url: '/stream/' + ticket,
        sub: f.caption ? '/stream/' + ticket + '/sub' : null,
        position: data.positions[watchId(a.path)] || 0,
        ...(fromTv ? { playId, app: data.clock.app, speedStream: false, fastStream: false } : {}),
      };
    }
    if (op === 'position') {
      const fromTv = user === 'tv' || a.tv === true;
      // A second launcher or a delayed response must not stop another player's
      // session. Only the last paused player can resume it and rotate its ID.
      const owner = nasPlay || pausedNas;
      const ownsPlayback = !!owner && a.playId === owner.id && a.path === owner.path;
      if (fromTv && !ownsPlayback) {
        check(!a.playing, '이전 재생 요청입니다. 목록에서 다시 시작하세요.');
        return {};
      }
      if (fromTv && a.playing === true) {
        requireNasApproved(true, true);
        check(a.resume === true || (data.clock.app === 'nas-play' && nasPlay), '재생 상태가 종료되었습니다.');
      }
      const hasAt = a.at !== undefined && a.at !== null;
      if (hasAt || (!fromTv && !a.stopped && !a.playing)) {
        check(Number.isFinite(a.at) && a.at >= 0 && a.at <= 604800);
        media().file(a.path, false);
        if (fromTv || nasPlay?.path !== a.path) data.positions[watchId(a.path)] = Math.floor(a.at);
      } else if (a.path) {
        media().file(a.path, false);
      }
      if (fromTv && a.playing === true) {
        if (a.resume === true) {
          check(typeof a.path === 'string' && a.path.length > 0, '재생할 영상을 확인하세요.');
          media().file(a.path, false);
          const nextPlayId = secret();
          nasPlay = {
            id: nextPlayId,
            path: a.path,
            realAt: Date.now(),
            clockAt: Math.max(now(), data.clock.at),
          };
          apply('source', { app: 'nas-play', appId: launcherId }, parents[user]);
          save();
          return { playing: true, playId: nextPlayId, app: data.clock.app, left: view(data.clock).left };
        }
        nasPlay.realAt = Date.now();
        nasPlay.clockAt = Math.max(now(), data.clock.at);
        if (hasAt) save();
        return { playing: true, playId: nasPlay.id, app: data.clock.app, left: view(data.clock).left };
      }
      if (fromTv && (a.stopped || a.ended)) {
        if (a.ended && data.clock.parentMode) purgeTvTickets();
        if (a.ended) pausedNas = null;
        if (data.clock.app === 'nas-play' && nasPlay) {
          pausedNas = a.ended ? null : nasPlay;
          nasPlay = null;
          apply('source', { app: 'nas', appId: launcherId }, parents[user]);
        }
      }
      save();
      return {};
    }
    if (op === 'bookmark') {
      check(
        typeof a.name === 'string' &&
          a.name.trim() &&
          a.name.length <= 32 &&
          typeof a.url === 'string' &&
          a.url.length < 1024
      );
      const dest = new URL(a.url);
      check(
        dest.protocol === 'https:' && !dest.username && !dest.password,
        'HTTPS 주소만 추가할 수 있습니다.'
      );
      check(data.books.length < 12);
      data.books.push({ name: a.name.trim(), url: dest.href });
      save();
    } else if (op === 'removeBookmark') {
      const target = 'web:' + a.url;
      if (data.clock.requests.some((r) => r.target === target)) {
        data.clock.requests = data.clock.requests.filter((r) => r.target !== target);
        data.clock.asked = data.clock.requests[0] || null;
        data.clock.rev++;
      }
      data.books = data.books.filter((x) => x.url !== a.url);
      save();
    } else if (op === 'favorite') {
      const exists = data.favorites.some((x) => x.id === a.id);
      if (exists) data.favorites = data.favorites.filter((x) => x.id !== a.id);
      else {
        const item = info().apps.find((x) => x.id === a.id);
        check(item && data.favorites.length < 12);
        data.favorites.push(item);
      }
      save();
    } else if (op === 'remote') {
      if (a.launch) {
        const targetApp = info().apps.find((item) => item.id === a.launch);
        check(targetApp, '설치된 앱만 실행할 수 있습니다.');
        if (!Services.isProtectedId(a.launch)) {
          const targetKey = Services.targetOf(targetApp, youtubeId);
          const v = view(data.clock);
          check(
            v.unified && !v.reason,
            '시청 관리에서 먼저 ' + Services.labelOf(targetKey, targetApp.name) + ' 승인을 완료하세요.'
          );
        }
      }
      if (demo) {
        if (a.launch) demoCurrent = a.launch;
        if (a.launch || a.button === 'HOME') {
          const nextApp =
            a.button === 'HOME'
              ? 'home'
              : classifyApp(a.launch, info().apps, data.favorites, youtubeId);
          apply('source', {
            app: nextApp,
            appId: a.button === 'HOME' ? 'com.webos.app.home' : a.launch,
          });
        } else if (!/^\d$/.test(a.button)) note(data.clock, now(), '가상 리모컨 · ' + a.button);
      } else {
        check(device, 'TV에 먼저 연결하세요.');
        check(
          device.info.online && device.info.armed && device.info.current,
          '현재 관찰 전용이거나 연결·전경 확인이 끊겼습니다.'
        );
        await device.remote(a);
      }
    } else check(false);
    return state(user);
  }
  async function handle(req, res, kiosk, phone = false) {
    function reply(v, status = 200) {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(v));
    }
    try {
      const url = new URL(req.url, 'http://localhost');
      const route = url.pathname;
      const secure = origin && req.headers.host === new URL(origin).host;
      const local = ['127.0.0.1:' + server.address().port, 'localhost:' + server.address().port].includes(
        req.headers.host
      );
      if (phone) {
        check(sameHomeNetwork(req.socket.remoteAddress, phoneBind) && req.headers.host === phoneBind + ':4382',
          '집 Wi-Fi에서만 사용할 수 있습니다.');
        check(!req.headers['x-forwarded-for'] && !req.headers['x-tv']);
        if (route === '/api/setup' || route === '/api/join') return reply({ error: '허용하지 않은 경로입니다.' }, 403);
        if (route.startsWith('/api/')) check(req.headers.origin === 'http://' + req.headers.host);
      }
      else if (kiosk) check(req.socket.remoteAddress === host && req.headers.host === tvBind + ':' + port);
      else if (secure && phoneBind) {
        // Only the local HTTPS reverse proxy may assert this LAN client address.
        check(parentProxyAllowed(req.socket.remoteAddress,req.headers,phoneBind),
          '집 Wi-Fi에서만 사용할 수 있습니다.');
        if (route === '/api/setup' || route === '/api/join') return reply({error:'허용하지 않은 경로입니다.'},403);
        if (route.startsWith('/api/')) check(req.headers.origin === origin);
      }
      else check(secure || local, '허용하지 않은 호스트입니다.');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Frame-Options', 'DENY');
      const api = route.match(/^\/api\/([A-Za-z]+)$/);
      const file = route.match(/^\/stream\/([\w-]+)(\/sub)?$/);
      const tvOrigin = launcherOrigin(req.headers.origin, kiosk, arm);
      if (kiosk || tvOrigin) {
        check(file || ['join', 'state', 'request', 'media', 'play', 'position', 'parentMode'].includes(api?.[1]));
        check(!req.headers.origin || tvOrigin);
        res.setHeader('Access-Control-Allow-Origin', req.headers.origin || 'null');
        res.setHeader('Access-Control-Allow-Headers', 'X-OnAir, X-TV, Content-Type, Range');
        res.setHeader('Access-Control-Allow-Methods', 'POST,GET,HEAD,OPTIONS');
        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          return res.end();
        }
        check(file || api[1] === 'join' || !!req.headers['x-tv']);
      } else if (req.headers.origin)
        check(req.headers.origin === (secure ? origin : 'http://' + req.headers.host));
      if (api) {
        check(
          req.method === 'POST' &&
            req.headers['x-onair'] === '1' &&
            req.headers['content-type']?.startsWith('application/json')
        );
        let body = '';
        req.setEncoding('utf8');
        for await (const part of req) {
          body += part;
          check(body.length <= 24576);
        }
        const obj = JSON.parse(body);
        check(obj && typeof obj === 'object' && !Array.isArray(obj));
        const user = auth.authorize(req, phone ? 'home' : secure);
        if (user === 'tv' && kiosk && !device?.info.online) device?.wakeHint?.();
        if ((tvOrigin || kiosk) && api[1] !== 'join' && user !== 'tv')
          return reply({ error: 'TV를 다시 연결하세요.' }, 401);
        if (api[1] === 'events') {
          if (kiosk || tvOrigin || !['mom', 'dad'].includes(user)) return reply({error:'로그인이 필요합니다.'},401);
          return events.open(res, () => auth.authorize(req, phone ? 'home' : secure) === user);
        }
        const result = await operation(api[1], obj, user, req, res, phone ? 'home' : secure);
        if (['sim','favorite','bookmark','removeBookmark','select','subscribe','unsubscribe'].includes(api[1]))
          events.changed();
        return reply(result);
      }
      check(['GET', 'HEAD'].includes(req.method));
      if (file) {
        const ticket = tickets.get(file[1]);
        check(ticket && ticket.expires > Date.now(), '재생 링크가 만료되었습니다.');
        if (ticket.tv) {
          apply('tick');
          const v = view(data.clock);
          if (!v.unified || v.reason) {
            revokeTicket(file[1]);
            return reply({ error: 'My Video 시청 승인이 만료되었습니다.' }, 403);
          }
        }
        const source = media().file(ticket.path, !!file[2]);
        res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges');
        ticket.readers.add(res);
        res.once('close', () => ticket.readers.delete(res));
        return stream(req, res, source, !!file[2]);
      }
      if (route === '/tv') {
        res.writeHead(302, { Location: '/tv/' });
        return res.end();
      }
      if (route === '/tv/tv-icons.js') {
        res.setHeader('Content-Type', 'text/javascript');
        return res.end(tvIcons);
      }
      if (!Object.hasOwn(staticFiles, route)) return reply({ error: '찾을 수 없습니다.' }, 404);
      const f = path.join(project, staticFiles[route]);
      if (!fs.existsSync(f)) return reply({ error: '준비 중입니다.' }, 404);
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'"
      );
      res.setHeader('Content-Type', mime[path.extname(f)]);
      if (/woff2|icons.js|\/tv\/(art|scenes)\//.test(route)) res.setHeader('Cache-Control', 'private,max-age=86400');
      fs.createReadStream(f)
        .on('error', () => res.destroy())
        .pipe(res);
    } catch (e) {
      if (res.headersSent) return res.destroy();
      reply(
        { error: e.status ? e.message : '요청을 처리할 수 없습니다. 연결과 경로를 확인하세요.' },
        e.status || 400
      );
    }
  }
  const server = http.createServer((req, res) => handle(req, res, false));
  const phoneServer = phoneBind ? http.createServer((req, res) => handle(req, res, false, true)) : null;
  const tvServer = tvBind ? http.createServer((req, res) => handle(req, res, true)) : null;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  try {
    for (const [listener, addr, servicePort] of [[phoneServer, phoneBind, 4382], [tvServer, tvBind, port]]) {
      if (listener) await new Promise((resolve, reject) => {
        listener.once('error', reject);
        listener.listen(servicePort, addr, resolve);
      });
    }
  } catch (err) {
    stopped = true;
    clearTimeout(timer);
    events.stop();
    for (const svc of [server, phoneServer, tvServer]) if (svc?.listening) svc.close();
    await device?.stop();
    throw err;
  }
  if (firstApprovalOnly) save();
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    async stop() {
      stopped = true;
      clearTimeout(timer);
      events.stop();
      await device?.stop();
      save();
      for (const svc of [server, phoneServer, tvServer].filter(Boolean)) {
        svc.closeAllConnections();
        await new Promise((r) => svc.close(r));
      }
    },
  };
}
