import LGTV from 'lgtv2';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { check } from './time.js';
import Services from '../tv/services.cjs';
import { watchTV } from './wake.js';

const fg = 'ssap://com.webos.applicationManager/getForegroundAppInfo';
const names = { home: 'com.webos.app.home', nas: 'com.private.onair' };
export const youtubeIds = ['youtube.leanback.v4', 'youtube.leanback', 'com.webos.app.youtube'];
export function controllable(model, arm) {
  if (arm === 'C2_TEST') return typeof model === 'string' && /^OLED48C2KNA(?:[.-][\w.-]+)?$/i.test(model);
  return arm === true && /^(?:\d{2,3})?SJ8570(?:[-.][\w.-]+)?$/i.test(model);
}
// Some LG firmware allows foreground subscriptions but denies SSAP listLaunchPoints.
// Only the read-only inventory verified on this specific monitor is eligible as a fallback.
function c2Profile(host, model) {
  try {
    const saved = JSON.parse(readFileSync(new URL('../c2-apps.json', import.meta.url), 'utf8'));
    if (saved.host === host && saved.model === model) return saved;
  } catch {}
  return {};
}
export const c2HomeEnabled = (host) => c2Profile(host, 'OLED48C2KNA').startOnWake === true;
const checkedInventory = (host, model) => c2Profile(host, model).ids || [];
export function classifyApp(appId, apps = [], favorites = [], youtubeId = '', extraYoutubeIds = null) {
  if (!appId || typeof appId !== 'string') return 'other';
  if (appId === names.home) return 'home';
  if (appId === names.nas) return 'nas';
  const low = appId.toLowerCase();
  if (/^(?:com\.webos\.app\.)?(?:hdmi|externalinput)/.test(low)) return 'hdmi';
  if (Services.isProtectedId(appId)) return 'system';
  if (low === 'com.webos.app.browser') return 'browser';
  if (youtubeIds.includes(appId) || appId === youtubeId || extraYoutubeIds?.has(appId)) return 'youtube';
  const found = apps.find((x) => x.id === appId);
  const k = Services.kind(found || { id: appId, name: '' }, youtubeId);
  if (k) return k;
  if (low === 'com.webos.app.livetv') {
    return favorites.some((f) => f.id === appId) ? 'app:' + appId : 'other';
  }
  if (found || favorites.some((f) => f.id === appId)) return 'app:' + appId;
  return 'other';
}
export function connectTv({
  host,
  port,
  arm,
  dir,
  legacy,
  youtubeId,
  wakeLauncher = false,
  wakeInterface,
  onStatus = () => {},
  launcherPaired = () => false,
  stillApproved = () => false,
  onStandby,
  pollMs = 5000,
  inventory = checkedInventory,
  getFavorites = () => [],
  source,
  message,
}) {
  const c2 = arm === 'C2_TEST';
  const passive = arm === true && !legacy && !!wakeInterface;
  let inTest = false;
  let resumeTest = false;
  const tv = new LGTV({
    host,
    port: port || (legacy ? 3000 : 3001),
    secure: !legacy,
    verifyCert: 'tofu',
    keyFile: join(dir, (c2 ? 'pair-c2-' : 'pair-') + host),
    timeout: 3000,
    learnMac: false,
    handshakeTimeout: 5000,
    reconnect: passive ? 0 : 8000,
  });
  const info = { online: false, armed: false, model: '', current: '', status: '연결 시도 중', apps: [] };
  let generation = 0,
    seq = 0,
    app = '',
    socket,
    checking = false;
  const ids = new Set([...youtubeIds, ...(youtubeId ? [youtubeId] : [])]);
  let sleepingModel = '',
    wakeGeneration = -1;
  // Unlike a Home-key remap, this ticket is created only on a real standby -> active edge.
  // Consume it once, including a failed attempt. Returning to LG Home must remain possible.
  let homeWake = null, returnApp = '';
  function cancelHomeWake() {
    if (homeWake) clearTimeout(homeWake.timer);
    homeWake = null;
    returnApp = '';
  }
  function checkHomeWake() {
    const ticket = homeWake;
    if (!ticket || !info.current) return;
    if (info.current !== names.home || Date.now() > ticket.until) return cancelHomeWake();
    if (ticket.timer) return;
    const n = seq;
    ticket.timer = setTimeout(async () => {
      function valid() {
        return ticket === homeWake && ticket.g === generation && Date.now() <= ticket.until &&
          info.online && info.armed && controllable(info.model, 'C2_TEST') && !sleepingModel &&
          n === seq && info.current === names.home && launcherPaired();
      }
      try {
        if (!valid()) return;
        const current = await tv.request(fg);
        if (!valid() || current?.returnValue === false || current?.appId !== names.home) return;
        cancelHomeWake();
        const reply = await tv.request('ssap://system.launcher/launch', {id: Services.c2Id});
        if (ticket.g === generation) message(reply?.returnValue === false
          ? '48C2 · MyTV 자동 실행 요청이 거절됐습니다.'
          : ticket.fromVideo ? '48C2 · 영상 앱 종료 후 MyTV 복귀 요청 수신' : '48C2 · 대기 복귀 후 LG 홈에서 MyTV 실행 응답 수신');
      } catch {
        if (ticket.g === generation) message('48C2 · MyTV 자동 실행 응답 미확인');
      } finally {
        if (homeWake === ticket) cancelHomeWake();
      }
    }, ticket.fromVideo ? 400 : 700);
  }
  // A reconnect alone (or a screen saver) is not evidence of a power cycle.
  function watchWake(g, model) {
    const autoHome = c2 ? wakeLauncher === 'C2_HOME' : wakeLauncher && info.apps.some((x) => x.id === names.nas);
    if (!info.armed || wakeGeneration === g || (!autoHome && !onStandby)) return;
    wakeGeneration = g;
    tv.subscribe('ssap://com.webos.service.tvpower/power/getPowerState', async (err, data) => {
      if (g !== generation || !info.armed || !info.online) return;
      if (err || data?.returnValue === false) {
        cancelHomeWake();
        sleepingModel = '';
        return message('대기 복귀 신호를 확인할 수 없어 자동 실행을 건너뜁니다.');
      }
      if (['Active Standby', 'Suspend', 'Power Off'].includes(data?.state)) {
        cancelHomeWake();
        inTest = resumeTest = false;
        info.standby = true;
        sleepingModel = model;
        // A sleeping SJ can keep SSAP open and report its last video app.
        // Stop the accounting interval before accepting an advance grant.
        if (!c2 && app !== 'off') {
          seq++;
          app = 'off';
          info.current = '';
          info.status = 'TV 대기';
          source('off', false, { appId: '', name: '' });
        }
        if (onStandby) onStandby();
        return;
      }
      if (!c2 && info.standby && data?.state !== 'Active') return;
      info.standby = false;
      const wake = sleepingModel === model && data?.state === 'Active';
      sleepingModel = '';
      if (c2 && data?.state !== 'Active') cancelHomeWake();
      if (!wake || (c2 && !autoHome)) return;
      if (c2) {
        if (!launcherPaired()) return;
        homeWake = {g, until: Date.now() + 10000};
        checkHomeWake();
        return;
      }
      const n = seq;
      try {
        const current = await tv.request(fg);
        if (g !== generation || !info.armed || !info.online || sleepingModel) return;
        if (n === seq && !info.current) update(current, false);
        if (!autoHome) return;
        if (seq !== n && (seq !== n + 1 || info.current !== current?.appId)) return;
        if (![names.home, 'com.webos.app.livetv'].includes(current?.appId)) return;
        await remote({ launch: names.nas });
        message('대기 복귀 · MyTV 매니저 실행 응답 수신');
      } catch {
        if (g === generation && !info.standby && n === seq && !info.current) update(null, false);
        if (g === generation && autoHome) message('대기 복귀 · MyTV 매니저 실행 응답 미확인');
      }
    });
  }
  function update(data, pinVerified) {
    if (!info.online || (!c2 && info.standby)) return;
    if (data?.returnValue === false || typeof data?.appId !== 'string' || !data.appId.trim()) {
      seq++;
      app = '';
      inTest = false;
      cancelHomeWake();
      info.current = '';
      info.status = '전경 미확인';
      source('offline', false, { appId: '', name: '' });
      return;
    }
    const prevId = info.current;
    info.current = data.appId;
    info.status = info.armed ? '연결됨' : '관찰 전용';
    const favs = typeof getFavorites === 'function' ? getFavorites() || [] : [];
    let next = classifyApp(data.appId, info.apps, favs, youtubeId, ids);
    if (c2) {
      // Only a confirmed MyTV -> approved video -> LG Home transition can arm one return.
      // A direct LG Home shortcut, HDMI, standby or lost foreground cancels that chain.
      if (prevId !== data.appId) {
        const fromVideo = returnApp && prevId === returnApp && next === 'home';
        returnApp = '';
        if (fromVideo && info.armed && !sleepingModel && !info.standby && launcherPaired()) {
          cancelHomeWake();
          homeWake = {g:generation,until:Date.now()+3000,fromVideo:true};
        } else if (prevId === Services.c2Id && inTest && info.armed && !sleepingModel && !info.standby &&
                   launcherPaired() && Services.c2Kind(data.appId) && stillApproved(Services.c2Kind(data.appId)) &&
                   info.apps.some(x=>x.id === data.appId)) {
          returnApp = data.appId;
        }
      }
      // No enforcement on startup, or after the user has left the test for HDMI / LG Home.
      const kind = Services.c2Kind(data.appId);
      if (['hdmi', 'home'].includes(next)) resumeTest = false;
      if (data.appId === Services.c2Id && info.armed) {
        inTest = resumeTest = true;
        next = 'nas';
      } else if (kind && (inTest || (resumeTest && launcherPaired() && stillApproved(kind))) &&
                 info.armed && info.apps.some((x) => x.id === data.appId)) {
        inTest = true;
        next = kind;
      } else {
        inTest = false;
        if (!['hdmi', 'system', 'home'].includes(next)) next = 'other';
      }
    }
    const title = info.apps.find((x) => x.id === data.appId)?.name || '';
    if (next !== app || prevId !== data.appId) {
      seq++;
      app = next;
      source(next, pinVerified, { appId: data.appId, name: title });
    }
    if (c2) checkHomeWake();
  }
  let lastPrompt = 0;
  const watcher = passive ? watchTV({
    host, address:wakeInterface,
    connect: () => {
      if (!info.online && !tv.connected && Date.now() - lastPrompt >= 60000) tv.connect();
    }
  }) : null;
  tv.on('error', (err) => {
    if (!info.online) {
      if (info.status !== '연결 대기') {
        info.status = '연결 대기';
        onStatus();
      }
      if (!c2 && arm === true && /^40[13]\b/.test(err?.message || '')) {
        lastPrompt = 0;
        message('LG 기기 연결이 승인되지 않았습니다.');
      }
    }
  });
  tv.on('prompt', () => {
    lastPrompt = Date.now();
    info.status = 'TV 연결 승인 대기';
    onStatus();
    if (!c2 && arm === true) message('LG 기기 연결 요청 · 거실 TV에서 허용해 주세요.');
  });
  tv.on('close', () => {
    watcher?.offline();
    cancelHomeWake();
    inTest = false;
    generation++;
    seq++;
    socket = null;
    app = '';
    Object.assign(info, { online: false, armed: false, current: '', status: '연결 끊김', apps: [] });
    source('offline', false, { appId: '', name: '' });
  });
  tv.on('connect', async () => {
    watcher?.online();
    inTest = false;
    const g = ++generation;
    let model = '';
    try {
      model = (await tv.request('ssap://system/getSystemInfo')).modelName || '';
    } catch {}
    // A waking SJ may accept the socket before its system service is ready.
    // Never arm against an unknown model or reuse a previous identity.
    while (!model && watcher && g === generation && tv.connected) {
      await delay(2000);
      if (g !== generation || !tv.connected) return;
      try { model = (await tv.request('ssap://system/getSystemInfo')).modelName || ''; } catch {}
    }
    if (g !== generation) return;
    const armed = controllable(model, arm);
    if (!armed || sleepingModel !== model) sleepingModel = '';
    Object.assign(info, { model, standby: false, online: true, armed, status: armed ? '연결됨' : '관찰 전용' });
    // Monitoring power alone does not depend on a successful LG app listing.
    if (!c2 && !wakeLauncher) watchWake(g, model);
    tv.subscribe(fg, (err, res) => {
      if (g !== generation) return;
      // SSAP foreground change alone cannot prove LG PIN verification.
      update(err ? null : res, false);
    });
    // The C2 denies the full installed-app list even when the MyTV package is installed.
    if (c2) watchWake(g, model);
    await refreshApps(g);
  });
  async function refreshApps(g) {
    try {
      const list = await tv.request('ssap://com.webos.applicationManager/listLaunchPoints');
      if (g !== generation) return;
      const items = (list.launchPoints || [])
        .filter((x) => typeof x.id === 'string' && x.id)
        .map((x) => ({ id: x.id, name: String(x.title || x.id) }));
      const installed = [...new Map(items.map((x) => [x.id, x])).values()];
      if (JSON.stringify(info.apps) !== JSON.stringify(installed)) onStatus();
      info.apps = installed;
      for (const item of info.apps) if (Services.kind(item, youtubeId) === 'youtube') ids.add(item.id);
      if (info.current) update({ appId: info.current }, false);
      if (!c2) watchWake(g, info.model);
    } catch (err) {
      if (g !== generation) return;
      if (c2 && info.armed && controllable(info.model, arm) && /^(401|403)\b/.test(err?.message)) {
        const verified = inventory(host, info.model);
        const ids = Array.isArray(verified) ? [...new Set(verified.filter(Services.c2Kind))] : [];
        const first = !info.apps.length;
        info.apps = ids.map((id) => ({id, name: Services.labelOf(Services.c2Kind(id))}));
        if (info.current) update({appId: info.current}, false);
        if (info.apps.length) {
          if (first) message('48C2 · TV에서 개별 확인한 영상 앱 ' + info.apps.length + '개 사용');
          return;
        }
      }
      message('앱 목록을 읽지 못했습니다.');
    }
  }
  const appsPoll = setInterval(() => {
    if (info.online && !sleepingModel) void refreshApps(generation);
  }, 60000);
  const poll = setInterval(async () => {
    if (!info.online || checking || (!c2 && info.standby)) return;
    const g = generation,
      n = seq;
    checking = true;
    try {
      const data = await tv.request(fg);
      if (g === generation && n === seq) {
        update(data, false);
        const job = retryReturn;
        retryReturn = null;
        if (job && job.g === g && job.n === seq && job.id === info.current &&
            !stillApproved() && !sleepingModel && !info.standby) {
          void finishViewing(job.id, job.label, g, job.n, job.onRecovered).then(outcome => {
            if (g === generation && outcome.state === 'acked') job.onRecovered?.(outcome);
          }).catch(() => message('MyTV 복귀 기록을 저장할 수 없습니다.'));
        }
      }
    } catch {
      if (g === generation && n === seq) update(null, false);
    } finally {
      checking = false;
    }
  }, pollMs);
  // A C2 may reject close (403), or acknowledge it without changing the foreground.
  // Only send a fallback command while the original managed app is still in front.
  async function finishC2Video(id, label, g, n) {
    const active = () => g === generation && info.armed && info.online && !sleepingModel &&
      controllable(info.model, arm) && !stillApproved(Services.c2Kind(id));
    const same = () => active() && seq === n && info.current === id && inTest &&
      info.apps.some((x) => x.id === id);
    const result = (state, note) => ({state, note: label + ' · ' + note,
      closeOutcome: state === 'acked' ? 'acked' : state, offOutcome: 'skipped'});
    function changed() {
      if (active() && info.current === Services.c2Id)
        return result('acked', 'MyTV 복귀 확인');
      if (active() && info.current === names.home)
        return result('acked', 'LG 홈 복귀 확인');
      if (!active() || !info.current)
        return result('unconfirmed', '전경 또는 승인 상태 변경으로 종료 미확인');
      return result('protected', '다른 화면으로 전환되어 제어를 중단했습니다.');
    }
    async function verify() {
      if (!same()) return false;
      const fresh = await tv.request(fg);
      if (!same()) return false;
      if (fresh?.returnValue !== false && fresh?.appId === id) return true;
      inTest = false;
      update(fresh, false);
      return false;
    }
    try {
      if (!same()) return changed();
      let accepted = false;
      try {
        accepted = (await tv.request('ssap://system.launcher/close', {id}))?.returnValue === true;
      } catch { /* A rejected close is recoverable while the same app is visible. */ }
      if (accepted && same()) await delay(350);
      if (!(await verify()) || !same()) return changed();
      message(label + (accepted ? ' 종료 후에도 화면 유지' : ' 종료 응답 미확인 또는 거절') + ' · MyTV 복귀 시도');
      try {
        await tv.request('ssap://media.controls/pause');
      } catch { /* Some streaming apps do not expose transport controls. */ }
      if (!(await verify()) || !same()) return changed();
      try {
        await tv.request('ssap://system.launcher/launch', {id: Services.c2Id});
      } catch { /* The actual foreground, not the command response, determines success. */ }
      for (const ms of [200, 400, 800, 1200]) {
        if (!same()) return changed();
        await delay(ms);
        if (!(await verify())) return changed();
      }
      return result('failed', '시청 앱이 화면에 남아 있습니다. TV에서 직접 종료하세요.');
    } catch {
      return result('unconfirmed', '종료 전후 화면을 확인할 수 없습니다. TV에서 직접 확인하세요.');
    }
  }
  // On the living-room TV, direct entry and expiry must never send power or input commands.
  // An SSAP close acknowledgement alone does not establish that playback stopped.
  let retryReturn = null;
  async function finishViewing(id, label, g, n, onRecovered) {
    const result = (state, note) => ({ state, note: label + ' · ' + note, offOutcome: 'skipped' });
    const active = () => g === generation && info.armed && info.online && !info.standby &&
      !sleepingModel && arm === true && controllable(info.model, arm) && !stillApproved();
    let sentClose = false;
    function position() {
      if (!active() || !info.current) return 'cancelled';
      if (info.current === names.nas) return 'returned';
      if (seq === n && info.current === id) return 'video';
      // A single transition to Home after close can be the launcher restoring its previous screen.
      if (sentClose && seq === n + 1 && info.current === names.home) return 'home';
      return 'cancelled';
    }
    async function inspect() {
      const before = position();
      if (before === 'cancelled' || before === 'returned') return before;
      const expected = seq;
      const fresh = await tv.request(fg);
      if (!active()) return 'cancelled';
      if (seq !== expected) {
        // A newer event wins over an in-flight query. Only a confirmed return is final.
        if (position() === 'home') return inspect();
        return position();
      }
      if (fresh?.returnValue === false || typeof fresh?.appId !== 'string' || !fresh.appId.trim())
        throw Error('foreground unavailable');
      if (fresh.appId !== info.current) update(fresh, false);
      return position();
    }
    const changed = p => p === 'returned'
      ? result('acked', 'MyTV 복귀 확인 · 전원 유지')
      : result('protected', '시청 승인 또는 화면이 바뀌어 복귀 중단');
    try {
      if (await inspect() !== 'video' || position() !== 'video') return changed(position());
      sentClose = true;
      try { await tv.request('ssap://system.launcher/close', {id}); }
      catch { /* Some apps reject close. Verify before fallback. */ }
      await delay(150);
      let at = await inspect();
      if (at === 'video' && position() === 'video') {
        try { await tv.request('ssap://media.controls/pause'); } catch { /* Not all apps expose pause. */ }
        at = await inspect();
      }
      if ((at !== 'home' && at !== 'video') || position() !== at) return changed(position());
      if (!launcherPaired()) return result('unconfirmed', 'MyTV 연결이 필요합니다. TV 화면을 확인하세요.');
      try { await tv.request('ssap://system.launcher/launch', {id:names.nas}); }
      catch { /* A timeout may still be followed by a foreground change. */ }
      for (const ms of [150, 350, 700, 1300]) {
        await delay(ms);
        at = await inspect();
        if (at !== 'home' && at !== 'video') return changed(at);
      }
      return result('failed', at === 'home' ? 'LG 홈에 머물러 있습니다. MyTV를 열어 주세요.' :
        '시청 앱이 남아 있습니다. 재확인 중이니 TV 화면을 확인하세요.');
    } catch {
      return result('unconfirmed', '시청 종료 후 화면을 확인하지 못했습니다. TV 화면을 확인하세요.');
    } finally {
      // A missed transition or refused close must not leave an unapproved app running indefinitely.
      // The regular foreground poll can retry only that exact app, generation and sequence.
      if (position() === 'video') retryReturn = { id, label, g, n, onRecovered };
    }
  }
  async function effects(list, meta = {}) {
    if (!info.online) {
      return { state: 'offline', note: 'TV 연결이 끊겨 종료를 전송하지 못했습니다. TV에서 직접 종료하세요.' };
    }
    if (!info.armed) {
      return { state: 'observe', note: '관찰 전용 모드입니다. 필요 시 TV에서 직접 종료하세요.' };
    }
    if (!info.current) {
      return {
        state: 'unconfirmed',
        note: '현재 전경 앱을 확인하지 못해 제어 명령을 중단했습니다. TV에서 직접 확인하세요.',
      };
    }
    if (c2) {
      // C2 accepts only video stop and warnings. No power, input, or remote navigation.
      list = list.filter((x) => x === 'close' || /^warn:\d+$/.test(x));
      if (!list.length || sleepingModel || !inTest || !controllable(info.model, arm) ||
          !Services.c2Kind(info.current) || !info.apps.some((x) => x.id === info.current)) {
        return { state: 'protected', note: '48C2 보호 · 테스트 영상 앱만 종료할 수 있습니다.' };
      }
    }
    const targetAllowed =
      ['youtube', 'netflix', 'coupang', 'plex', 'browser'].includes(app) ||
      app.startsWith('app:') ||
      (app === 'nas' && meta.targetId === names.nas);
    if (!targetAllowed) {
      return { state: 'protected', note: '보호 대상 화면이 전경이어서 제어 명령을 건너뛰었습니다.' };
    }
    const g = generation,
      n = seq,
      id = meta.targetId || info.current,
      label = meta.label || '시청 앱';
    if (!id || (Services.isProtectedId(id) && id !== names.nas)) {
      return { state: 'protected', protected: true, note: '보호 대상 앱이어서 종료하지 않았습니다.' };
    }
    if (meta.targetId && info.current && meta.targetId !== info.current) {
      return {
        state: 'protected',
        protected: true,
        note: '현재 전경 앱 ID가 달라 종료 명령을 건너뛰었습니다.',
      };
    }
    if (!c2 && list.includes('return')) {
      if (id === names.nas || !list.includes('close') || list.includes('off'))
        return {state:'protected',note:'복귀 대상이 아니어서 제어를 중단했습니다.'};
      retryReturn = null;
      return finishViewing(id, label, g, n, meta.onRecovered);
    }
    let closed = false,
      closeOutcome = 'skipped',
      offOutcome = 'skipped',
      protectedStop = false;
    for (const x of list) {
      if (!info.armed || !info.online || g !== generation) {
        return {
          state: 'unconfirmed',
          closeOutcome,
          offOutcome,
          note: '종료 처리 중 연결 상태가 바뀌었습니다. TV 상태를 직접 확인하세요.',
        };
      }
      const restored = closed && x === 'off' && seq === n + 1 && ['home', 'nas'].includes(app);
      if (x === 'off' && (['hdmi', 'system'].includes(app) || (n !== seq && !restored))) {
        protectedStop = true;
        message('다른 화면으로 전환되어 전원 끄기를 중단했습니다.');
        break;
      }
      if (x !== 'off' && (n !== seq || (info.current && id !== info.current))) {
        protectedStop = true;
        break;
      }
      try {
        if (c2) {
          const fresh = await tv.request(fg);
          if (g !== generation || n !== seq || sleepingModel || !inTest || !info.online || !info.armed ||
              !controllable(info.model, arm) || fresh?.returnValue === false || fresh?.appId !== id ||
              info.current !== id || !Services.c2Kind(id)) {
            if (g === generation && n === seq) {
              inTest = false;
              update(fresh, false);
            }
            return { state: 'protected', note: '48C2 전경이 바뀌어 명령을 중단했습니다.' };
          }
        }
        if (x === 'close') {
          if (c2) return finishC2Video(id, label, g, n);
          const res = await tv.request('ssap://system.launcher/close', { id });
          if (res && res.returnValue === false) {
            closeOutcome = 'failed';
            message(label + ' 종료 요청 거절 응답');
          } else {
            closed = true;
            closeOutcome = 'acked';
            message(label + ' 종료 응답 수신');
          }
        } else if (!c2 && x === 'off') {
          const fgSeq = seq;
          let freshId = '';
          try {
            const fresh = await tv.request(fg);
            freshId = fresh?.returnValue === false ? '' : fresh?.appId || '';
            if (!freshId && g === generation && fgSeq === seq) update(null, false);
          } catch (fgErr) {
            if (g === generation && fgSeq === seq) update(null, false);
            offOutcome = fgErr?.message === 'timeout' ? 'unconfirmed' : 'failed';
            message('전원 끄기 전 전경 조회 실패 · 전원 끄기를 중단했습니다.');
            break;
          }
          if (!info.armed || !info.online || g !== generation || !freshId || !info.current) {
            offOutcome = 'unconfirmed';
            message('전원 끄기 전 TV 상태가 변경되어 중단했습니다.');
            break;
          }
          // The close acknowledgement can precede the normal return event.
          // Require a single transition and corroboration from the live query.
          const normalReturn = closed && seq === n + 1 && info.current === freshId &&
            (freshId === names.home || freshId === names.nas);
          if ((seq !== fgSeq && !normalReturn) || ['hdmi', 'system'].includes(app)) {
            protectedStop = true;
            message('전경 재조회 중 최신 화면 전환이 감지되어 전원 끄기를 중단했습니다.');
            break;
          }
          const stillSame = freshId === id;
          const freshRestored = closed && (freshId === names.home || freshId === names.nas);
          if (!stillSame && !freshRestored) {
            protectedStop = true;
            message('전경 재조회 결과 다른 화면(' + freshId + ')이어서 전원 끄기를 중단했습니다.');
            break;
          }
          const res = await tv.request('ssap://system/turnOff');
          if (res && res.returnValue === false) {
            offOutcome = 'failed';
            message('전원 끄기 요청 거절 · 필요 시 TV에서 직접 종료하세요.');
          } else {
            offOutcome = 'acked';
            message('전원 끄기 응답 수신 · 실제 상태 확인 필요');
          }
        } else if (x.startsWith('warn:')) {
          const warning = await tv.request('ssap://system.notifications/createToast', {
            message: 'MyTV 매니저 · 시청 종료까지 ' + x.split(':')[1] + '분 남았어요.',
          });
          if (warning?.returnValue === false) message('종료 알림을 TV가 거절했습니다.');
        }
      } catch (err) {
        const timeout = err?.message === 'timeout';
        if (x === 'close') closeOutcome = timeout ? 'unconfirmed' : 'failed';
        else if (x === 'off') offOutcome = timeout ? 'unconfirmed' : 'failed';
        message(
          (x === 'close' ? '앱 종료' : x === 'off' ? '전원 끄기' : '종료 알림') +
            (timeout ? ' 응답 미확인' : ' 전송 실패')
        );
      }
    }
    if (protectedStop) {
      return {
        state: 'protected',
        closeOutcome,
        offOutcome,
        protected: true,
        note: '다른 앱 또는 HDMI로 전환되어 전원 끄기를 보호 중단했습니다.',
      };
    }
    if (list.includes('off')) {
      if (offOutcome === 'acked') {
        return {
          state: 'acked',
          closeOutcome,
          offOutcome,
          note: '종료 명령 응답을 받았습니다. 실제 전원 상태를 확인하세요.',
        };
      }
      if (offOutcome === 'unconfirmed' || closeOutcome === 'unconfirmed') {
        return {
          state: 'unconfirmed',
          closeOutcome,
          offOutcome,
          note: 'TV 종료 응답을 확인하지 못했습니다. 필요 시 TV에서 직접 종료하세요.',
        };
      }
      return {
        state: 'failed',
        closeOutcome,
        offOutcome,
        note: 'TV 종료 명령이 거절되거나 실패했습니다. TV에서 직접 종료하세요.',
      };
    }
    return {
      state: closeOutcome === 'acked' ? 'acked' : closeOutcome === 'unconfirmed' ? 'unconfirmed' : 'failed',
      closeOutcome,
      offOutcome,
      note:
        closeOutcome === 'acked'
          ? label + ' 종료 응답을 받았습니다.'
          : '앱 종료 응답을 확인하지 못했습니다. TV에서 직접 확인하세요.',
    };
  }
  async function remote(a) {
    check(!c2, '48C2 테스트는 TV에서 직접 조작하세요.');
    check(
      info.online && info.armed && controllable(info.model, arm) && info.current,
      '현재 관찰 전용이거나 연결·전경 확인이 끊겼습니다.'
    );
    if (a.launch) {
      check(
        info.apps.some((x) => x.id === a.launch),
        '설치된 앱만 실행할 수 있습니다.'
      );
      return tv.request('ssap://system.launcher/launch', { id: a.launch });
    }
    check(
      typeof a.button === 'string' &&
        (/^\d$/.test(a.button) ||
          [
            'UP',
            'DOWN',
            'LEFT',
            'RIGHT',
            'ENTER',
            'BACK',
            'HOME',
            'MUTE',
            'VOLUMEUP',
            'VOLUMEDOWN',
            'PLAY',
            'PAUSE',
          ].includes(a.button))
    );
    socket ??= await tv.getSocket('ssap://com.webos.service.networkinput/getPointerInputSocket');
    socket.send('button', { name: a.button });
  }
  return {
    info,
    effects,
    remote,
    wakeHint: watcher?.hint,
    // If the first LG prompt expired while the phone was being set up, a
    // successful one-time TV join is a single occasion to ask again.
    retryConnection() {
      if (arm !== true || info.online || tv.connected || Date.now() - lastPrompt < 60000) return;
      try { tv.connect(); } catch { info.status = '연결 대기'; }
    },
    async stop() {
      watcher?.stop();
      cancelHomeWake();
      clearInterval(poll);
      clearInterval(appsPoll);
      generation++;
      await tv.disconnect();
    },
  };
}
