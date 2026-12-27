const $ = (q) => document.querySelector(q);
const root = $('#root'),
  modal = $('#modal');
const icons = () => lucide.createIcons();
const I = (name) => `<i data-lucide="${name}"></i>`;
const esc = (x) => String(x ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
const tag = (name, cls = '') => `<span class="tag ${cls}">${esc(name)}</span>`;
const B = (op, text, cls = '', val = '', extra = '') =>
  `<button type="button" class="${cls}" data-act="${op}" data-v="${esc(val)}" ${extra}>${text}</button>`;
const muted = (text) => `<p class="muted">${text}</p>`;
const brand = `<div class="brand"><i>${I('tv-minimal-play')}</i><span>MyTV 매니저</span></div>`;
const pages = {
  home: ['시청 관리', 'layout-dashboard'],
  media: ['동영상', 'folder-open'],
  apps: ['앱 관리', 'blocks'],
  history: ['통계', 'chart-no-axes-column'],
  settings: ['설정', 'settings-2'],
};
const label = {
  home: 'LG 홈',
  youtube: 'YouTube',
  netflix: '넷플릭스',
  coupang: '쿠팡플레이',
  plex: 'Plex',
  nas: 'My Video (폴더 탐색)',
  'nas-play': 'My Video (재생 중)',
  hdmi: 'HDMI 입력',
  system: 'TV 설정',
  browser: '웹 브라우저',
  other: '다른 앱',
  off: 'TV 꺼짐',
  offline: 'TV 연결 대기',
};
const viewPage = () => (Object.hasOwn(pages, location.hash.slice(1)) ? location.hash.slice(1) : 'home');
let s,
  toastId,
  busy = false,
  renderKey = '',
  mediaPath = '',
  picker = '',
  user,
  phoneLogin = false,
  previewPath,
  period = 7,
  serverOffline = false;
function toast(msg) {
  const el = $('#toast');
  clearTimeout(toastId);
  el.textContent = msg;
  el.className = 'show';
  toastId = setTimeout(() => (el.className = ''), 3300);
}
function phoneHeaders() {
  const headers = { 'X-OnAir': '1', 'Content-Type': 'application/json' };
  if (location.protocol === 'http:' && location.port === '4382') {
    const token = localStorage.getItem('onairDevice');
    if (token) headers['X-OnAir-Device'] = token;
  }
  return headers;
}
async function api(op, data = {}, version) {
  const read = ['account','state','media','folders','catalog','play'].includes(op);
  const screen = visible.signal;
  if (read && !foreground()) throw new DOMException('Hidden', 'AbortError');
  let r;
  try {
    const signal = read && ['account','state'].includes(op) && AbortSignal.any && AbortSignal.timeout
      ? AbortSignal.any([screen,AbortSignal.timeout(6000)]) : screen;
    r = await fetch('/api/' + op, {
      method: 'POST',
      headers: phoneHeaders(),
      redirect: 'error',
      signal: read ? signal : undefined,
      body: JSON.stringify(data),
    });
  } catch (e) {
    if (read && screen.aborted) throw e;
    if (version !== undefined && version !== pollVersion) return;
    serverOffline = true;
    if (op === 'account' || op === 'state') myTVInstall.connected(false);
    throw e;
  }
  if (version !== undefined && version !== pollVersion) return;
  let body;
  try {
    body = await r.json();
  } catch {
    if (read && screen.aborted) throw new DOMException('Hidden','AbortError');
    // A failed LAN request can arrive without a JSON body. Check registration
    // with a read-only call, never replay a grant, deduction or power action.
    if (op === 'state' && phoneLogin && !r.ok) {
      const account = await api('account');
      if (!account.user) {
        pollVersion++;
        stopStream();
        user = s = null;
        incoming();
        registerPhone();
        throw Error('이 휴대폰은 등록이 필요해요.');
      }
    }
    serverOffline = true;
    throw Error('서버 응답을 확인하지 못했어요. 잔여시간을 다시 확인해 주세요.');
  }
  if (read && screen.aborted) throw new DOMException('Hidden','AbortError');
  if (version !== undefined && version !== pollVersion) return;
  if (r.ok && (op === 'account' || op === 'state')) {
    serverOffline = false;
    myTVInstall.connected(true);
  }
  if (r.ok && op === 'login' && body.deviceToken) {
    localStorage.setItem('onairDevice', body.deviceToken);
    delete body.deviceToken;
  }
  if (r.ok && op === 'logout' && phoneLogin) localStorage.removeItem('onairDevice');
  if (r.status === 401) {
    s = null;
    boot();
  }
  if (!r.ok) throw new Error(body.error);
  return body;
}
function dialog(title, html) {
  delete modal.dataset.requests;
  modal.innerHTML = `<div class="section"><h2>${title}</h2>${B('cancel', I('x'), 'plain', '', 'aria-label="닫기"')}</div><div class="stack">${html}<p class="error"></p></div>`;
  if (!modal.open) modal.showModal();
  icons();
}
function confirmAction(title, body, action) {
  dialog(
    title,
    muted(body) +
      `<div class="flex">${B('cancel', '취소', 'fill')}${B('confirm', '확인', 'primary fill')}</div>`
  );
  confirmAction.callback = action;
}
function error(e) {
  if (e.name === 'AbortError' || !foreground()) return;
  const msg = e.message === 'Failed to fetch'
    ? '집 Wi-Fi와 관리 서버 연결을 확인한 뒤 다시 시도하세요.'
    : e.message;
  if (modal.open) modal.querySelector('.error').textContent = msg;
  else if ($('.signin .error')) $('.signin .error').textContent = msg;
  else toast(msg);
}
const fmt = (t, opts) => new Date(t).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', ...opts });
const time = (t) => fmt(t, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const mm = (n) => Math.floor(n / 60);
const clock = (n) => String(mm(n)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
const who = (n) => (n === 'dad' ? '아빠' : '엄마');
const c2Test = () => !!s?.device?.status?.startsWith(Services.c2Label + ' · ');
const tvName = () => c2Test() ? Services.c2Label : '거실 TV';
const tvWaiting = () => !s.device.online || s.device.standby || s.app === 'off';
const canControl = () => !!(s && !c2Test() && !tvWaiting() && (s.demo || (s.device.armed && s.device.current)));
function connectionStatus() {
  const d = s.device;
  if (serverOffline) return '서버 끊김';
  if (s.demo || c2Test() || d.status === 'TV 연결 승인 대기') return d.status;
  if (d.standby || s.app === 'off') return 'TV 대기';
  if (!d.online && s.tvPaired) return 'TV 연결 대기';
  return d.armed && d.online && !d.current ? '전경 미확인 · 실행 불가' : d.status;
}
function targetName(t) {
  if (Services.labelOf(t, '') !== t && !t.startsWith('app:') && !t.startsWith('web:'))
    return Services.labelOf(t);
  if (t.startsWith('app:')) {
    const id = t.slice(4);
    return s.device.apps.find((x) => x.id === id)?.name || s.favorites.find((x) => x.id === id)?.name || id;
  }
  if (t.startsWith('web:')) {
    const url = t.slice(4);
    return s.books.find((x) => x.url === url)?.name || '웹 바로가기';
  }
  return Services.labelOf(t);
}
function dCurrent() {
  if (label[s.app]) return label[s.app];
  if (s.app?.startsWith('app:')) return targetName(s.app);
  return s.device.apps.find((x) => x.id === s.device.current)?.name || label.other;
}
function shutdownBanner() {
  const sh = s.shutdown;
  if (!sh || !sh.state || sh.state === 'idle' || sh.state === 'acked') return '';
  const warn = ['unconfirmed', 'failed', 'offline'].includes(sh.state);
  return `<div class="notice-banner ${warn ? 'warn' : ''}">${I(warn ? 'triangle-alert' : 'info')}<div><strong>${warn ? '시청 종료 확인 필요' : '제어 안내'}</strong><p>${esc(sh.note || '필요 시 TV에서 직접 종료해 주세요.')}</p></div></div>`;
}
function connectionHeader() {
  const d = s.device;
  const reqCount = (s.requests || []).length;
  const ctrlOk = canControl();
  const statusTag = connectionStatus();
  const statusOk = !serverOffline && !tvWaiting() && (s.demo || !d.armed || !!d.current);
  return `<header class="top"><div class="flex"><b class="mobile-brand">MyTV 매니저</b>${tag(statusTag, statusOk ? '' : 'gray')}<span class="muted">${c2Test() ? '전원 및 HDMI 보호' : '거실 TV'}</span>${s.demo ? tag('체험 모드', 'amber') : ''}</div>
 <div class="flex">${c2Test() ? '' : B('remote', I('gamepad-2'), 'square', '', 'aria-label="' + (ctrlOk ? '리모컨' : '리모컨 실행 불가') + '" title="' + (ctrlOk ? '리모컨' : '전경 미확인 · 실행 불가') + '"' + (ctrlOk ? '' : ' disabled'))}${B('bell', I(reqCount ? 'bell-ring' : 'bell'), 'square', '', 'aria-label="알림"')}${B('profile', `<span class="avatar ${s.user}">${who(s.user)[0]}</span><b>${who(s.user)}</b>${I('chevron-down')}`, 'who')}</div></header>`;
}
function layout() {
  const page = viewPage(),
    { device: d } = s;
  const inbox = $('#incoming');
  document.body.append(inbox);
  root.innerHTML = `<aside>${brand}<nav class="nav">${Object.entries(pages)
    .map(
      ([key, [title, icon]]) =>
        `<a href="#${key}" title="${title}" class="${page === key ? 'on' : ''}">${I(icon)}<span>${title}</span></a>`
    )
    .join('')}</nav>
 <div class="foot"><div class="devices">${I('tv-minimal')}<div><strong>${tvName()}</strong><br><small>${esc(d.model || 'LG webOS')}</small></div></div><a href="/tv/" class="flex plain" target="_blank" rel="noopener">${I('external-link')} TV 런처 열기</a></div></aside>
 <main>${connectionHeader()}
 ${page==='home'?`<div class="between clockline"><h1>${fmt(s.now,{month:'long',day:'numeric',weekday:'short'})}</h1><time id="localTime" aria-label="서울 현재 시간"></time></div>`:
   `<div class="between heading"><div><h1>${pages[page][0]}</h1><p>${{
      apps: c2Test() ? '모든 앱이 시청 시간을 함께 씁니다.' : '앱 순서와 바로가기를 관리하세요.',
      media:'선택한 폴더의 영상만 My Video에 표시됩니다.',
      history:'서울 시간 기준 · 자녀의 영상 앱과 My Video 시청 기록',
      settings:'부모 승인과 기기 연결을 관리하세요.'
    }[page]}</p></div></div>`}
 <div id="body" class="gridgap"></div></main>`;
  const body = $('#body');
  if (page === 'home') {
    body.innerHTML = dashboard();
    $('#homeRequest').append(inbox);
  }
  inbox.classList.toggle('inline',page === 'home');
  if (page === 'settings') {
    body.innerHTML = settings();
    if (openRules) $('.rules-fold').open = true;
    openRules = false;
  }
  if (page === 'history') body.innerHTML = chart(period) + activityHistory(60);
  if (page === 'media') drawMedia().catch(error);
  if (page === 'apps') {
    body.innerHTML = c2Test() ? appRail() : apps();
    if (!c2Test()) drawCatalog().catch(error);
  }
  icons();
  incoming();
  myTVInstall.draw();
}
let pollVersion = 0, stateAt = 0, openRules = false;
const rulesOn = () => s.policy.rulesEnabled !== false;
const running = () => s.watching || (rulesOn() && s.policy.mode === 'A');
const staleState = () => serverOffline || performance.now() - stateAt > (running() ? 16000 : 37000);
function liveLeft() {
  const elapsed = Math.floor((performance.now() - stateAt) / 1000);
  return s.credit ? Math.max(0, s.left - (running() ? elapsed : 0)) : 0;
}
function duration(ms) {
  const seconds = Math.floor(ms / 1000);
  if (ms && !seconds) return '1초 미만';
  if (seconds < 60) return seconds + (ms ? '초' : '분');
  const mins = mm(seconds);
  return (mins >= 60 ? Math.floor(mins / 60) + '시간 ' : '') +
    (mins % 60 ? mins % 60 + '분' : '') + (mins < 60 && seconds % 60 ? ' ' + seconds % 60 + '초' : '');
}
function controls() {
  if (s.parentMode) return B('parentExit',s.watching && !c2Test() ? '부모 모드 종료 · TV 끄기' : '부모 모드 종료','wide primary');
  if (s.pending) return '';
  if (s.blocked) return B('unblock','오늘 금지 해제','wide primary');
  if (s.reason) return B('rules','시청 규칙 확인','wide');
  if (!s.credit) {
    if (s.asked) return '';
    const preset = c2Test() ? [1,10,30,60] : [10,30,60];
    // Keep a one-tap grant even if the optional schedule has only a few minutes left.
    if (s.maxMinutes > 0 && s.maxMinutes < 30 && !preset.includes(s.maxMinutes)) {
      preset[preset.findIndex(n => n > s.maxMinutes)] = s.maxMinutes;
    }
    return `<div class="control-title">${tvWaiting() ? '시청 시간 미리 승인' : '시간 바로 지급'}</div>
      <div class="minute-actions grant-row">${preset.map(n=>B('give', n+'분',n===Math.min(30,s.maxMinutes)?'primary':'',n)).join('')}${B('custom','직접 입력') } </div>`;
  }
  return `<div class="session-buttons">
    ${[1,-1].map(sign => '<div class="minute-actions ' + (sign>0?'plus':'minus')+'"><b>'+(sign>0?'추가':'차감')+'</b>'+
      [5,10,30].map(n=>B('adjust',(sign>0?'+':'−')+n+'분','',n*sign)).join('')+'</div>').join('')}
    ${B('stop',I(s.watching?'power':'circle-x')+(s.watching?(c2Test()?'지금 시청 종료':'즉시 종료 · TV 끄기'):'잔여시간 회수'),'end-session wide')}</div>`;
}
function hero() {
  const status = s.parentMode ? '부모 모드' : s.pending ? '종료 확인 중' : s.reason ||
    (s.watching && s.credit ? '시청 중' : s.credit ? running() ? '차감 중' : tvWaiting() ? '승인 완료' : '일시 정지' : s.asked ? '승인 대기' : '승인 필요');
  const live = s.watching && s.credit && !s.parentMode;
  const app = s.app === 'nas' ? 'MyTV 홈 · 보관함' : dCurrent();
  const cost = s.app === 'nas-play' ? 'My Video 재생 시간만 차감해요.' : '영상 앱이 열려 있는 동안 차감해요.';
  const online = !tvWaiting() && (s.demo || (s.device.armed && s.device.current));
  const hint = tvWaiting() && !s.reason && !s.pending && !s.parentMode ?
    (rulesOn() && s.policy.mode === 'A' ? '연속 경과 설정으로 승인한 순간부터 시간이 줄어들어요.' :
      s.credit ? '시청을 시작하면 남은 시간이 줄어들어요.' : 'TV가 꺼져 있어도 미리 승인할 수 있어요.') :
    !online ? s.reason || 'TV 연결 전에는 앱을 제어할 수 없어요.' :
    s.parentMode ? '부모가 보는 시간은 자녀 기록에서 제외돼요.' :
    s.pending ? 'TV 화면을 확인하고 있어요.' : s.reason ? s.reason :
    !s.credit ? '부모가 시간을 지급해야 시청할 수 있어요.' :
    s.watching ? cost : running() ? '승인한 시각부터 계속 차감해요.' : '영상 앱을 열면 차감이 시작돼요.';
  return `<section class="hero${live?' playing':''}">
    <div class="session-top"><span class="current-app">${I(online?'tv-minimal-play':'tv-minimal')}<b>${esc(app)}</b></span>${tag(status,live?'live':'gray')}</div>
    <div class="readouts">
      <div><span>${s.parentMode?'부모 시청':'자녀 잔여시간'}</span><strong id="counter"></strong></div>
      <div><span>오늘 시청</span><b id="used"></b></div>
    </div>
    <div id="liveStatus" class="live-status${online?'':' disconnected'}" data-hint="${esc(hint)}">${esc(hint)}</div>
    ${rulesOn() ? `<div class="rule-state">${B('rules',s.policy.from+' – '+s.policy.to+' · 하루 '+mm(s.cap)+'분 '+I('chevron-right'),'plain')}</div>`:''}
    ${controls()}
  </section>`;
}
function tick() {
  if (!s) return;
  const elapsed = performance.now() - stateAt;
  const left = liveLeft(), stale = staleState();
  const now = s.now + elapsed;
  if ($('#localTime')) $('#localTime').textContent = stale ? '--:--:--' : new Date(now + 9*3600000).toISOString().slice(11,19);
  for (const item of document.querySelectorAll('[data-live-left]')) item.textContent = stale ? '동기화 중' : clock(left);
  for (const el of document.querySelectorAll('[data-until]')) {
    const seconds = Math.max(0, Math.ceil((+el.dataset.until - now) / 1000));
    el.textContent = stale ? '연결 확인 중' : seconds ? seconds+'초 남음' : '요청 만료';
    for (const b of el.closest('.decision').querySelectorAll('button:not(.plain)'))
      b.disabled = stale || !seconds || b.hasAttribute('data-locked');
  }
  if (!$('#counter')) return;
  $('#counter').textContent = stale ? '--:--' : s.parentMode ? '∞' : clock(left);
  $('#counter').classList.toggle('ending', !stale && !!s.credit && left <= 300);
  $('#liveStatus').textContent = stale ? '서버와 연결을 확인하고 있어요.' : $('#liveStatus').dataset.hint;
  const used = (s.days?.[s.date] ?? s.used * 1000) + (s.watching && !s.parentMode ? Math.min(elapsed,s.left*1000) : 0);
  $('#used').textContent = stale ? '—' : duration(used);
  for (const b of document.querySelectorAll('.minute-actions button,.end-session')) {
    const n = +b.dataset.v;
    b.disabled = stale || (!!s.credit && !left) || (n > 0 && n + Math.ceil(left/60) > s.maxMinutes);
  }
}
function dashboard() {
  return `${c2Test() ? '<div class="notice-banner"><strong>48C2 테스트 · 전원 및 HDMI 보호</strong></div>' : ''}
    ${shutdownBanner()}
    <div class="overview">
      <div class="watch-column"><div id="homeRequest"></div>${hero()}</div>
      ${chart(7)}
    </div>
    ${s.demo ? sim() : ''}
    ${appRail()}
    ${activityHistory(4)}`;
}
function sim() {
  return `<div class="sim"><b class="flex">${I('flask-conical')} 가상 TV</b>${!s.credit && !s.asked ? B('request', '시청 요청') : ''}${B('sim', I('play') + 'YouTube', '', 'youtube')}${B('sim', I('tv') + '넷플릭스', '', 'netflix')}${B('sim', I('folder') + 'NAS', '', 'nas')}${B('sim', I('monitor') + 'HDMI', '', 'hdmi')}${B('skip', I('fast-forward') + '10분 경과', '', 10)}<a href="/tv/" target="_blank" rel="noopener">런처 ${I('arrow-up-right')}</a>${B('reset', I('rotate-ccw'), '', '', 'aria-label="체험 초기화" title="체험 초기화"')}</div>`;
}
function chart(days) {
  const home = viewPage() === 'home';
  const rows = Array.from({length:days}, (_,i) => {
    const d = new Date(s.now + 9*3600000 - (days-1-i)*86400000);
    const key = d.toISOString().slice(0,10);
    return {key, ms:s.days?.[key] || 0, date:(d.getUTCMonth()+1)+'월 '+d.getUTCDate()+'일',
      day:days === 7 ? '일월화수목금토'[d.getUTCDay()] : d.getUTCDate()};
  });
  const total = rows.reduce((a,b)=>a+b.ms,0);
  const high = rows.reduce((a,b)=>a.ms>b.ms?a:b);
  const usage = {};
  const names = {youtube:'YouTube',netflix:'넷플릭스',coupang:'쿠팡플레이',plex:'Plex',nas:'My Video',other:'기타 앱',past:'이전 기록'};
  const colors = {youtube:'#ff676d',netflix:'#d896ff',coupang:'#6ebaff',plex:'#ffcc66',nas:'#52e2bc',other:'#b7caed',past:'#98a1b8'};
  for(const row of rows) {
    let historical = row.ms;
    for(const [key,ms] of Object.entries(s.usage?.[row.key] || {})) {
      if (!Object.hasOwn(names,key) || !ms) continue;
      usage[key] = (usage[key] || 0) + ms;
      historical -= ms;
    }
    if(historical>0) usage.past=(usage.past||0)+historical;
  }
  const items = Object.entries(usage).sort((a,b)=>b[1]-a[1]);
  const bars = days === 1 ? '' : `<div class="chart days-${days}" role="img" aria-label="${rows.map(r=>r.date+' '+duration(r.ms)).join(', ')}">
    ${rows.map((r,i)=>`<div title="${r.date} · ${duration(r.ms)}" class="bar ${i===days-1?'last':''}" style="height:${r.ms/(high.ms||1)*80}%">
    ${days===7&&r.ms?'<em>'+(r.ms<60000?'&lt;1':Math.floor(r.ms/60000))+(r.ms<6000000?'분':'')+'</em>':''}
    ${days===7||i%5===0||i===days-1?'<label>'+(i===days-1?'오늘':r.day)+'</label>':''}</div>`).join('')}
  </div>`;
  const summary = `<section class="panel trends"><div class="section"><h2>${home?'최근 7일':'자녀 시청 시간'}</h2>
    ${home?B('history','통계 보기'+I('chevron-right'),'plain'):'<small>'+rows[0].date+(days>1?' – '+rows.at(-1).date:'')+'</small>'}</div>
    <div class="trend-total"><strong>${duration(total)}</strong>${days>1?'<small>하루 평균 '+duration(total/days)+'</small>':''}</div>${bars}
    ${!total?muted('이 기간에 시청한 영상이 없어요.') : days===1?'':`<div class="peak"><span>가장 많이 본 날</span><b>${high.date} · ${duration(high.ms)}</b></div>`}
  </section>`;
  if (home) return summary;
  const breakdown = `<section class="panel breakdown"><div class="section"><h2>앱별 시청 시간</h2><small>부모 모드 제외</small></div>
    ${items.map(([key,ms])=>`<div class="usage-item" style="--app-color:${colors[key]}">
      <div class="usage-line">${['youtube','netflix','coupang','plex'].includes(key)
      ? `<span class="usage-icon logo-${key}" aria-hidden="true">${stationArt(key)}</span>`
      : `<span class="usage-icon" aria-hidden="true">${I(key==='nas'?'hard-drive':'clock-3')}</span>`}<strong>${names[key]}</strong><b>${duration(ms)}</b><small>${Math.round(ms/total*100)}%</small></div>
      <div class="usage-track"><i style="width:${100*ms/total}%"></i></div></div>`).join('')||muted('자녀가 시청하면 앱별 시간이 여기에 표시돼요.')}
      ${usage.past?muted('이전 기록은 앱별 집계를 시작하기 전의 시청 시간입니다.'):''}
    </section>`;
  return `<div class="periods" role="group" aria-label="통계 기간">${[1,7,30].map(n=>B('period',n===1?'오늘':'최근 '+n+'일',n===days?'active':'',n,'aria-pressed="'+(n===days)+'"')).join('')}</div>
    <div class="overview">${summary}${breakdown}</div>`;
}
function activityHistory(n) {
  return `<section class="panel"><div class="section"><h2>최근 활동</h2>${n === 4 ? B('history', '더 보기' + I('chevron-right'), 'plain') : '<small>최근 60건</small>'}</div>
 ${
   s.events
     .slice(0, n)
     .map(
       (e) =>
         `<div class="event"><span class="dot"></span><span>${esc(e.text)}</span><time>${n === 4 ? '' : fmt(e.t, { month: 'numeric', day: 'numeric' }) + ' '}${time(e.t)}</time></div>`
     )
     .join('') || muted('아직 기록된 활동이 없습니다.')
 }</section>`;
}
function parentAddress() {
  const home = s.config?.homeWifi && location.protocol === 'http:' && location.port === '4382';
  return !s.demo && (home || (s.config?.hasOrigin && location.protocol === 'https:')) ? location.origin + '/' : '';
}
function familyWifi() {
  const address = parentAddress();
  if (!address) {
    const message = s.demo
      ? '체험 화면은 이 PC에서만 열립니다. 휴대폰에서는 집 Wi-Fi에 연결한 뒤 NAS의 MyTV 매니저 주소를 사용하세요.'
      : s.config?.hasOrigin
        ? '집 Wi-Fi에서 MyTV 매니저 HTTPS 주소를 열면 다른 보호자에게 전달할 주소를 복사할 수 있어요.'
        : '집 Wi-Fi에서 사용할 MyTV 매니저 HTTPS 주소를 관리 서버에 설정하세요.';
    return muted(message);
  }
  return `<p class="note">${esc(address)}</p>
    ${muted(phoneLogin ? '이 휴대폰은 등록됐어요. 다른 휴대폰은 PC에 표시되는 전용 QR로 등록하세요.' : '두 휴대폰 모두 집 Wi-Fi에서 이 주소를 열어 주세요.')}
    <p id="installHelp" class="note"></p><button type="button" class="primary" data-pwa-install hidden>MyTV 매니저 앱 설치</button>
    ${B('copyWifi', I('copy') + ' 접속 주소 복사')}`;
}
function readinessChecks() {
  const d = s.device;
  const cfg = s.config || {};
  const sjOk = /^(?:\d{2,3})?SJ8570(?:[-.][\w.-]+)?$/i.test(d.model || '');
  const rows = [
    [
      'TV 모델 확인',
      d.model ? esc(d.model) : cfg.hasHost ? '연결 후 확인 대기' : 'TV_HOST 미설정',
      c2Test() && d.armed ? tag('48C2 확인', '') : !c2Test() && sjOk ? tag('SJ8570 확인', '') : tag(d.model ? '제어 차단 모델' : '미확인', 'amber'),
    ],
    [
      '제어 모드',
      s.demo
        ? '가상 TV (실기기 명령 없음)'
        : tvWaiting() && cfg.armConfigured
          ? 'TV가 연결되면 제어를 시작해요. 미리 승인할 수 있어요.'
        : d.armed && d.online && !d.current
          ? '전경 앱 미확인 · 실행 및 리모컨 차단됨'
          : d.armed
            ? (c2Test() ? '48C2 테스트 · 전원 및 HDMI 보호' : 'SJ8570 제어 활성')
            : cfg.armConfigured
              ? '설정됨 · 기기 확인 대기'
              : '관찰 전용 (안전 기본값)',
      tvWaiting() && cfg.armConfigured
        ? tag('대기 중', 'gray')
      : d.armed && d.online && !d.current
        ? tag('실행 불가', 'amber')
        : d.armed
          ? tag('제어 가능', '')
          : tag('관찰 전용', 'gray'),
    ],
    [
      'TV 런처 등록',
      s.tvPaired ? 'TV 전용 키 등록 완료' : '일회용 번호로 TV 연결 필요',
      s.tvPaired ? tag('등록됨', '') : tag('미등록', 'amber'),
    ],
    ...(c2Test() ? [[
      '대기 복귀 시 MyTV 열기',
      cfg.wakeLauncher ? 'TV가 깨어나 LG 홈이 보일 때 한 번 엽니다. HDMI와 다른 앱은 유지합니다.' :
        '리모컨으로 MyTV 매니저를 여세요.',
      !cfg.wakeLauncher ? tag('꺼짐', 'gray') :
        s.tvPaired && d.online && d.armed ? tag('설정됨', '') : tag('연결 대기', 'amber'),
    ]] : []),
    [
      '영상 폴더 (My Video)',
      s.folder !== null
        ? esc(s.folder || '미디어 루트') + ' (읽기 전용)'
        : s.root
          ? '관리 화면에서 폴더를 선택하세요'
          : 'MEDIA_ROOT 미설정',
      s.folder !== null ? tag('준비됨', '') : tag('미선택', 'amber'),
    ],
    [
      '시청 요청 알림',
      s.canPush
        ? s.notifications > 0
          ? '현재 계정 ' + s.notifications + '대 구독 중'
          : '이 기기에서 알림을 켜세요'
        : cfg.homeWifi ? '앱을 열어 두면 요청이 바로 표시됩니다.' : 'HTTPS(PUBLIC_ORIGIN)와 PUSH_CONTACT 설정 필요',
      cfg.homeWifi ? tag('화면에서 확인', 'gray') : s.canPush && s.notifications > 0 ? tag('활성', '') : tag('미등록', 'gray'),
    ],
  ];
  return `<section class="panel"><h2>운영 준비 점검</h2>${rows
    .map(([k, desc, badge]) => `<div class="row"><div><b>${k}</b><p>${desc}</p></div>${badge}</div>`)
    .join('')}</section>`;
}
function devicePanels() {
  const detail = tvWaiting() ? connectionStatus() : connectionStatus() + (s.device.current ? ' · ' + dCurrent() : '');
  return `${readinessChecks()}<section class="panel"><h2>기기 연결</h2>
 <div class="row"><div><b>${esc(s.device.model || tvName())}</b><p role="status">${esc(detail)}</p></div>${c2Test() ? '' : B('remote', canControl() ? '리모컨' : '실행 불가', '', '', canControl() ? '' : 'disabled')}</div>
 <div class="row"><div><b>TV 런처</b><p>${s.tvPaired ? '등록 완료' : '일회용 번호로 연결'}</p></div>${B(s.tvPaired ? 'unpair' : 'pair', s.tvPaired ? '해제' : '번호 발급')}</div>
 <div class="row"><div><b>시청 요청 알림</b><p>${s.config?.homeWifi ? '앱을 열어 확인하세요' : s.notifications + '대 등록'}</p></div>${B('bell', s.config?.homeWifi ? '요청 확인' : '알림 설정')}</div></section>`;
}
function settings() {
  const p = s.policy;
  const input = (key, title, type = 'number') =>
    `<label>${title}<input required name="${key}" type="${type}" value="${p[key]}" ${type === 'number' ? 'max="1440" min="' + (key === 'continuous' ? 0 : 1) + '"' : ''}></label>`;
  return `<div class="cols"><div class="stack options">
 <section class="panel stack"><h2>시청 승인</h2>
 <p>${rulesOn()?'부모 승인과 저장한 시청 규칙을 함께 적용해요.':'부모가 지급한 시간만 사용해요. 요일이나 시간대에 관계없이 승인할 수 있어요.'}</p>
 <details class="rules-fold"><summary>시청 규칙<span>${rulesOn()?'사용 중':'꺼짐'} ${I('chevron-down')}</span></summary>
 <form id="rules" class="stack">
 <label class="flag"><input type="checkbox" name="rulesEnabled" ${rulesOn()?'checked':''}>저장한 시청 규칙 사용</label>
 <p class="note">꺼 두면 앱을 나간 동안에는 시간이 줄지 않아요. 규칙을 켜도 시청 전에는 부모 승인이 필요해요.</p><label>시간 계산 방식<select name="mode">${[
    ['B', '누적 차감 · 앱을 나가면 멈춤'],
    ['A', '연속 경과 · 승인 시점부터 계산'],
    ['C', '종료 시 소멸 · 다시 승인 필요'],
  ]
    .map(([v, n]) => `<option value="${v}" ${p.mode === v ? 'selected' : ''}>${n}</option>`)
    .join('')}</select></label>
 <div class="grid2">${input('weekday', '평일 한도 (분)')}${input('weekend', '주말 한도 (분)')}${input('from', '시작 시각', 'time')}${input('to', '종료 시각', 'time')}${input('continuous', '연속 한도 (0은 끄기)')}${input('rest', '휴식 시간 (분)')}</div>
 ${input('grant', '기본 승인 시간 (분)')}
 <button class="primary" type="submit">저장하기</button></form></details>
 </section>
 <section class="panel"><div class="row"><div><b>오늘 시청 금지</b><p>자정에 자동 해제됩니다.</p></div>${s.blocked?B('unblock','금지 해제'):B('block','오늘 금지','danger-soft')}</div></section>
 </div>
 <div class="stack" style="align-content:start"><section class="panel stack"><h2>부모 휴대폰 연결</h2>${familyWifi()}</section><div id="deviceStatus" class="stack">${devicePanels()}</div>
 <section class="panel stack"><h2>영상 폴더</h2>${muted(esc(s.folder ?? '연결 안 됨') || '미디어 루트')}${B('folders', '폴더 선택')}</section>
 <section class="panel stack"><h2>전원 종료 보호</h2>${muted(c2Test() ? '48C2 전원 종료, HDMI 전환과 원격 키 입력은 차단됩니다. 테스트 시청 기록과 규칙은 서버 재시작 시 초기화됩니다.' : '시간이 끝나면 MyTV로 돌아옵니다. 시청 중 부모가 즉시 종료하면 거실 TV 전원도 끕니다. HDMI와 작업용 TV는 보호합니다.')}${s.demo ? B('reset', '체험 초기화') : ''}</section></div></div>`;
}
function stationArt(key) {
  if (key === 'youtube')
    return '<img class="station-art art-youtube" src="/tv/art/youtube.png" alt="YouTube" />';
  if (key === 'netflix')
    return '<img class="station-art art-netflix" src="/tv/art/netflix.png" alt="넷플릭스" />';
  if (key === 'coupang')
    return '<img class="station-art art-coupang" src="/tv/art/coupang.webp" alt="쿠팡플레이" />';
  if (key === 'plex') return '<img class="station-art art-plex" src="/tv/art/plex.png" alt="Plex" />';
  return '<span class="station-myvideo"><img class="station-nas-photo" src="/tv/art/nas.png" alt="DS923+" /><span class="station-mv-copy"><b>My Video</b><em>DS923+</em></span></span>';
}
function targetControls(name, id, isNas, canLaunch) {
  if (isNas) return '<div class="tile-actions">' + B('goMedia','영상 관리','compact') + '</div>';
  if (!s.unified || !id || c2Test()) return '';
  const label = canLaunch ? '실행' : '실행 불가';
  return '<div class="tile-actions">' + B('launch',label,'compact',id,'aria-label="' + esc(name) + ' ' + label + '" ' + (canLaunch ? '' : 'disabled')) + '</div>';
}
function appRail(edit = false) {
  const list = Services.rows(s.device.apps, s.favorites, s.youtubeId).main.concat([
    { key: 'nas', name: 'My Video', id: 'nas' },
  ]);
  const canLaunch = canControl();
  return `<section class="app-rail"><div class="section"><h2>내 앱 · My Video</h2>${edit ? tag(s.device.status, 'gray') : '<a class="plain flex" href="#apps">앱 관리' + I('chevron-right') + '</a>'}</div>
  <div class="stations">${list
    .map(({ key, id, name }) => {
      const isNas = key === 'nas';
      const pin = !isNas && id && s.favorites.some((f) => f.id === id);
      const approved = s.unified;
      const req = s.asked;
      const current = isNas
        ? s.app === 'nas-play'
        : !!(id && (s.device.current === id || s.app === key));
      const unavailable = isNas ? s.folder === null : !id;
      const status = unavailable
        ? isNas
          ? '폴더 필요'
          : '설치 확인'
        : current
          ? '실행 중'
          : s.reason
            ? '제한됨'
            : approved
              ? '승인됨'
              : req
                ? '승인 요청'
                : '시청 승인 필요';
      const statusCls = current || approved ? 'ok' : req ? 'amber' : '';
      const tileAct = isNas ? 'goMedia' : 'launch';
      const tileVal = isNas ? '' : id;
      const tileDisabled = !isNas && (!approved || !canLaunch || !id || c2Test());
      const title = name + (isNas ? ' 영상 관리' : ' · ' + status);
      const approvalControls = targetControls(name, id, isNas, canLaunch);
      const editControls = edit
        ? isNas
          ? `<div class="tile-actions">${B('folders', '폴더 변경', 'plain')}</div>`
          : id
            ? `<div class="tile-actions">${B(
                'favorite',
                I(pin ? 'star-off' : 'star') + (pin ? '우선 해제' : '앞에 두기'),
                'plain',
                id,
                'aria-label="' + name + ' ' + (pin ? '우선 해제' : '앞에 두기') + '"'
              )}</div>`
            : ''
        : '';
      const controls = approvalControls + editControls;
      const tile = B(
        tileAct,
        stationArt(key) + (status ? `<small class="st ${statusCls}">${status}</small>` : ''),
        'station logo-' + key,
        tileVal,
        'aria-label="' + esc(title) + '" ' + (tileDisabled ? 'disabled' : '')
      );
      return '<div class="station-wrap' + (isNas ? ' is-nas' : '') + '">' + tile + controls + '</div>';
    })
    .join('')}</div>
  ${edit ? muted('앞에 두기를 누른 순서대로 네 앱의 위치가 바뀝니다. 시청 시간은 모든 앱과 즐겨찾기가 공유합니다.') : ''}</section>`;
}
function targetBadge() {
  if (s.unified) return tag('이용 가능', '');
  return tag(s.reason || (s.asked ? '승인 대기' : 'TV 시청 승인 필요'), 'gray');
}
function apps() {
  const extras = s.device.apps.filter(
    (x) => !Services.kind(x, s.youtubeId) && !Services.isProtectedId(x.id)
  );
  const canLaunch = canControl();
  return `${appRail(true)}
  <section class="panel"><div class="section"><h2>다른 설치 앱</h2></div>
  ${
    extras
      .map((x) => {
        return `<div class="row"><div class="flex wrap"><b>${esc(x.name)}</b>${targetBadge()}</div><div class="flex wrap">${B('favorite', I('star') + (s.favorites.some((f) => f.id === x.id) ? '해제' : '추가'), 'plain', x.id)}${s.unified ? B('launch', '실행', 'compact', x.id, canLaunch ? '' : 'disabled') : ''}</div></div>`;
      })
      .join('') || muted('표시할 다른 앱이 없습니다.')
  }</section>
 <section class="panel"><div class="section"><h2>웹 바로가기</h2>${B('bookmark', '추가하기', 'primary')}</div>${
   s.books
     .map((x) => {
       return `<div class="row"><div class="flex wrap"><b>${esc(x.name)}</b>${targetBadge()}</div><div class="flex wrap">${B('removeBookmark', '삭제', 'plain', x.url)}</div></div>`;
     })
     .join('') || muted('자주 여는 HTTPS 주소를 TV 런처에 등록하세요.')
 }</section>
 <section class="panel" id="catalog"></section>
 <section class="panel stack"><h2>앱 설치 도구</h2>${muted('PC에서 호환성과 출처를 확인한 뒤 설치하세요. Developer Mode가 해제되면 개발용 앱은 제거됩니다.')}<div class="actions"><a target="_blank" rel="noopener" class="tag" href="https://github.com/webosbrew/dev-manager-desktop">Dev Manager ↗</a><a target="_blank" rel="noopener" class="tag" href="https://www.lgappstv.com/">LG Content Store ↗</a></div></section>`;
}

async function drawCatalog() {
  const target = $('#catalog');
  const result = await api('catalog');
  if (!target?.isConnected) return;
  target.innerHTML = `<h2>개인 앱 보관함</h2>${result.items.map((x) => `<div class="row"><div><b>${esc(x.name)} · ${esc(x.version)}</b><p>${esc(x.source)} · ${esc(x.id)}</p></div>${B('package', '설치 정보', '', x.sha256)}</div>`).join('') || muted('등록된 패키지가 없습니다.')}<p class="note">${result.enabled ? '기존 앱과 ID가 같으면 설치 시 교체됩니다.' : '설치 잠김 · 승인된 거실 TV와 개발자 모드가 필요합니다.'}</p>`;
}
async function packageInfo(sha) {
  const result = await api('catalog');
  const f = result.items.find((x) => x.sha256 === sha);
  if (!f) throw Error('목록이 변경되었습니다. 다시 열어 주세요.');
  dialog(
    esc(f.name) + ' · ' + esc(f.version),
    `<p>${esc(f.id)}<br>${esc(f.source)}</p><div class="note">SHA-256<br>${esc(sha)}</div><p>TV 호환성은 별도로 확인하세요. 같은 앱을 교체할 수 있습니다.</p>${result.enabled ? B('install', '거실 TV에 설치', 'primary') : B('cancel', '확인', 'primary')}`
  );
  packageInfo.selected = f;
}
function up(p) {
  return p.split('/').slice(0, -1).join('/');
}
async function folders(path = '') {
  const { items } = await api('folders', { path });
  picker = path;
  dialog(
    '영상 폴더 선택',
    `<div class="note folder-path">미디어 / ${esc(path)}</div><div>${path ? B('folders', I('corner-left-up') + '상위 폴더', 'row', up(path)) : ''}${items.map((x) => B('folders', I('folder') + esc(x.name), 'row', x.id)).join('') || muted('하위 폴더가 없습니다.')}</div>${B('select', '이 폴더 사용', 'primary')}`
  );
}
async function drawMedia(path = mediaPath) {
  const body = $('#body');
  const head = `<div class="between wrap"><div class="flex"><span class="mark">${I('hard-drive')}</span><div><h2>${esc(s.folder === null ? '폴더 미선택' : s.folder || '미디어')}</h2><small>${s.demo ? 'SDK 예제 영상' : 'DS923+ My Video'} · 읽기 전용</small></div></div>${B('folders', '폴더 선택', 'primary')}</div>`;
  body.innerHTML = `<section class="panel stack">${head}<div id="media"></div></section>`;
  icons();
  if (s.folder === null) return;
  const { items } = await api('media', { path });
  if (!body.querySelector('#media')) return;
  mediaPath = path;
  $('#media').innerHTML =
    `<div class="stack">${path ? B('media', I('corner-left-up') + '상위 폴더', '', up(path)) : ''}<div class="grid3">${items.map((x) => B(x.folder ? 'media' : 'play', I(x.folder ? 'folder' : 'file-video') + `<span>${esc(x.name)}<small>${x.folder ? '폴더' : (x.size / 1048576).toFixed(1) + ' MB' + (x.position ? ' · ' + clock(x.position) + '부터' : '')}</small></span>`, 'media-card', x.id)).join('') || muted('이 위치에 표시할 영상이 없습니다.')}</div></div>`;
  icons();
}
async function play(path) {
  const f = await api('play', { path });
  previewPath = path;
  dialog(
    esc(path.split('/').pop()),
    `<video controls autoplay preload="metadata" playsinline src="${f.url}">${f.sub ? '<track kind="subtitles" label="자막" default src="' + f.sub + '">' : ''}</video><small>TV My Video와 이어보기 위치를 공유합니다.</small>`
  );
  const video = $('video');
  video.onloadedmetadata = () => {
    if (f.position < video.duration - 2) video.currentTime = f.position;
  };
  video.onerror = () => error(new Error('이 브라우저가 재생할 수 없는 파일이거나 연결이 만료되었습니다.'));
}
modal.onclose = () => {
  delete modal.dataset.requests;
  const video = modal.querySelector('video');
  if (video) {
    video.pause();
    if (foreground() && (video.currentTime || video.ended))
      api('position', { path: previewPath, at: video.ended ? 0 : video.currentTime })
        .then(() => {
          if (foreground() && viewPage() === 'media') return drawMedia();
        })
        .catch(error);
    video.removeAttribute('src');
    video.load();
  }
  modal.innerHTML = '';
  incoming();
};
const hiddenRequests = new Set();
function decisionCard(r, alert = false) {
  const more = r.kind === 'extend';
  const minutes = r.minutes || s.policy.grant;
  const over = !more && minutes > s.maxMinutes;
  const label = more ? r.minutes + '분 추가 승인' : minutes + '분 승인';
  const detail = more ? '현재 잔여 <span data-live-left>' + clock(s.left) + '</span>' :
    over ? '현재 최대 ' + s.maxMinutes + '분' : tvName() + ' · 모든 앱 공통';
  const title = more ? '시청 시간 ' + minutes + '분 추가 요청' : 'TV 시청 ' + minutes + '분 요청';
  const inline = viewPage()==='home' && alert;
  return `<div class="decision" data-request="${r.id}">
    <div class="section"><strong>${I('bell-ring')}${title}</strong>${alert && !inline ? B('hideRequest', I('x'), 'plain', r.id, 'aria-label="알림 닫기"') : ''}</div>
    <p>${detail} · <span data-until="${r.at+60000}"></span></p>
    <div class="buttons">${B('quickDeny', '거절', '', r.id)}${!more && inline && s.maxMinutes>=5?B('custom','시간 변경','',r.id):''}${B('quickApprove', I('check') + label, 'primary fill', r.id,
      s.reason || s.pending || over ? 'disabled data-locked' : '')}</div></div>`;
}
function showRequests() {
  dialog('승인 요청', s.requests.map((r) => decisionCard(r)).join('') || muted('대기 중인 요청이 없습니다.'));
  modal.dataset.requests = s.requests.map((r) => r.id).join(',');
}
function incoming() {
  const box = $('#incoming');
  if (!s || !user) {
    document.body.append(box);
    box.replaceChildren();
    delete box.dataset.key;
    return;
  }
  const requests = s.requests || [];
  const ids = requests.map((r) => r.id);
  for (const id of hiddenRequests) if (!ids.includes(id)) hiddenRequests.delete(id);
  if (modal.open && modal.hasAttribute('data-requests') && modal.dataset.requests !== ids.join(',')) {
    if (requests.length) showRequests();
    else modal.close();
  }
  const home = viewPage()==='home';
  const r = requests.find((item) => home || !hiddenRequests.has(item.id));
  box.classList.toggle('has-request',!!r && home);
  box.classList.toggle('request',home);
  const key = r && (!modal.open || home) ? [home,r.id, !!s.credit, s.policy.grant, s.reason, s.pending, s.cap, s.maxMinutes].join('/') : '';
  if (box.dataset.key !== key) {
    box.dataset.key = key;
    box.innerHTML = key ? decisionCard(r, true) : '';
    if (key) { icons(); tick(); }
  }
  const bell = $('[data-act=bell].square');
  if (bell) {
    bell.classList.toggle('ringing', !!requests.length);
    bell.setAttribute('aria-label', requests.length ? '승인 요청 ' + requests.length + '건' : '알림');
  }
}
function deviceKey(data) {
  if (!data) return '';
  const d = data.device;
  return JSON.stringify([d.status,d.online,d.standby,d.armed,d.model,d.current,data.tvPaired,data.app]);
}
async function refresh(force = false) {
  if (!user || !foreground()) return;
  const id = ++pollVersion;
  const n = await api('state', {}, id);
  if (id !== pollVersion || !user) return;
  const deviceChanged = deviceKey(s) !== deviceKey(n);
  stateAt = performance.now();
  s = n;
  const key = JSON.stringify([
    viewPage(),
    serverOffline,
    s.rev,
    s.date,
    s.maxMinutes,
    s.parentMode,
    !!s.credit,
    s.app,
    s.watching,
    s.pending,
    s.reason,
    s.asked?.id,
    s.requests,
    s.approved,
    s.denied,
    s.shutdown,
    deviceKey(s),
    s.device.apps,
    s.favorites,
    s.books,
    s.events[0]?.t,
    !!s.used,
    viewPage()==='history' ? Math.floor(s.used / 5) : mm(s.used),
    s.user,
  ]);
  if (force || (key !== renderKey && ['home', 'history', 'apps'].includes(viewPage()))) {
    renderKey = key;
    layout();
  } else if (deviceChanged) {
    // Leave in-progress edits, navigation and the current media folder intact.
    const top = $('header.top');
    if (top) top.outerHTML = connectionHeader();
    if ($('.devices small')) $('.devices small').textContent = s.device.model || 'LG webOS';
    if ($('#deviceStatus')) $('#deviceStatus').innerHTML = devicePanels();
    icons();
  }
  if (deviceChanged && !canControl() && modal.open && modal.querySelector('.remote')) modal.close();
  tick();
  incoming();
  scheduleSync();
}
async function push() {
  if (!s.canPush)
    return dialog(
      '알림 설정',
      muted(
        '실사용 서버에 HTTPS와 웹 푸시 연락처가 설정되면 이 기기를 등록할 수 있습니다. 지금은 시청 관리 화면에서 요청을 확인하세요.'
      )
    );
  if (!('PushManager' in window) || !navigator.serviceWorker)
    throw Error('HTTPS 연결과 Chrome 알림 권한을 확인하세요.');
  if ((await Notification.requestPermission()) !== 'granted')
    throw Error('브라우저 설정에서 알림을 허용하세요.');
  const key = await api('pushKey');
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub) {
    await api('unsubscribe', sub.toJSON());
    await sub.unsubscribe();
    toast('이 기기의 알림을 해제했습니다.');
  } else {
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key.key });
    await api('subscribe', sub.toJSON());
    toast('시청 요청 알림을 켰습니다.');
  }
  await refresh(true);
}
async function send(op, a = {}, msg) {
  pollVersion++;
  const updated = await api(op, a);
  if ((op === 'approve' || op === 'grant') && updated.credit && !s.credit)
    msg = 'TV 시청 ' + clock(updated.left) + (tvWaiting() ? ' 미리 승인 완료' : ' 승인 완료');
  if (modal.open) modal.close();
  await refresh(true);
  if (msg) toast(msg);
}
function remote() {
  const dis = canControl() ? '' : 'disabled';
  const key = (b, icon) => B('key', I(icon), '', b, 'aria-label="' + b + '" ' + dis);
  dialog(
    '거실 TV 리모컨',
    `<div class="grid3 remote">${key('HOME', 'home')}${key('UP', 'chevron-up')}${key('BACK', 'undo-2')}${key('LEFT', 'chevron-left')}${B('key', '확인', 'primary', 'ENTER', dis)}${key('RIGHT', 'chevron-right')}${key('PLAY', 'play')}${key('DOWN', 'chevron-down')}${key('PAUSE', 'pause')}${key('VOLUMEDOWN', 'volume-1')}${key('MUTE', 'volume-x')}${key('VOLUMEUP', 'volume-2')}</div>${muted(s.demo ? '가상 TV에서만 동작합니다.' : !canControl() ? 'TV 연결·제어 활성·전경 확인이 되지 않아 실행 불가 상태입니다.' : '기본 앱 잠금은 TV에서 해제하세요.')}`
  );
  modal.querySelector('.stack').prepend(
    Object.assign(document.createElement('button'), {
      textContent: '숫자 키패드',
      type: 'button',
      disabled: !canControl(),
      onclick: keypad,
    })
  );
}
function keypad() {
  const dis = canControl() ? '' : 'disabled';
  const keys = [1, 2, 3, 4, 5, 6, 7, 8, 9, 'BACK', 0, 'ENTER']
    .map((k) => B('key', k === 'BACK' ? '뒤로' : k === 'ENTER' ? '확인' : String(k), '', String(k), dis))
    .join('');
  dialog(
    '숫자 키패드',
    '<p>TV 화면을 보면서 직접 누르세요. 누른 숫자는 저장하지 않습니다. 구형 TV의 잠금 화면에서는 입력이 제한될 수 있습니다.</p><div class="grid3 remote">' +
      keys +
      '</div>' +
      B('remote', '일반 리모컨')
  );
}
async function action(btn) {
  const op = btn.dataset.act,
    v = btn.dataset.v;
  if (op === 'cancel') return modal.close();
  if (op === 'hideRequest') {
    hiddenRequests.add(v);
    return incoming();
  }
  if (op === 'quickApprove' || op === 'quickDeny') {
    const item = s.requests.find((r) => r.id === v);
    if (!item) return toast('이미 처리되었거나 만료된 요청입니다.');
    const minutes = item.minutes || s.policy.grant;
    if (op === 'quickApprove' && item.kind !== 'extend' && minutes > s.maxMinutes)
      return toast('승인 가능한 시간을 확인하세요.');
    const yes = op === 'quickApprove';
    try {
      await send(yes ? 'approve' : 'deny', { id: v, minutes },
        !yes ? '요청을 거절했습니다.' : item.kind === 'extend' ? item.minutes + '분을 추가했습니다.' : 'TV 시청 ' + minutes + '분을 승인했습니다.');
    } catch (e) {
      await refresh(true);
      throw e;
    }
    return;
  }
  if (op === 'copyWifi' && parentAddress()) {
    try {
      await navigator.clipboard.writeText(parentAddress());
      toast('MyTV 매니저 접속 주소를 복사했습니다.');
    } catch {
      toast('위 주소를 길게 눌러 복사하세요.');
    }
    return;
  }
  if (op === 'confirm') return confirmAction.callback();
  if (op === 'rules' || op === 'history' || op === 'goMedia') {
    if (op === 'rules') openRules = true;
    location.hash = op === 'rules' ? 'settings' : op === 'history' ? 'history' : 'media';
    return;
  }
  if (op === 'period') {
    period = +v;
    layout();
    return;
  }
  if (op === 'profile')
    return dialog(
      '보호자 계정',
      `<b>${who(s.user)} · ${s.demo ? '체험 모드' : phoneLogin ? '이 휴대폰 등록됨' : '로그인됨'}</b>${s.demo ? B('switch', '다른 보호자로 전환') : B('logout', phoneLogin ? '이 휴대폰 등록 해제' : '로그아웃')}<a class="plain" href="/tv/" target="_blank">TV 런처 열기 ↗</a>`
    );
  if (op === 'logout' && phoneLogin)
    return confirmAction('이 휴대폰 등록을 해제할까요?', '다시 이용하려면 PC에서 새 QR을 열어야 합니다.', async () => {
      await api('logout');
      location.reload();
    });
  if (op === 'switch' || op === 'logout') {
    await api(op === 'switch' ? 'demo' : 'logout', { user: s.user === 'dad' ? 'mom' : 'dad' });
    location.reload();
    return;
  }
  if (op === 'stepMinutes') {
    const input = $('#custom [name=minutes]');
    const value = Math.round(Number(input.value) / 5) * 5;
    input.value = Math.min(+input.max, Math.max(5,value + Number(v)));
    return;
  }
  if (op === 'custom') {
    const max = Math.floor((s.maxMinutes ?? Math.ceil((s.cap - s.used) / 60)) / 5) * 5;
    if (max < 5) return dialog('시청 시간 지정',muted('지금은 남은 한도가 5분 미만이에요.'));
    const start = Math.min(max,Math.max(5,Math.floor((s.asked?.minutes || s.policy.grant) / 5) * 5));
    return dialog(
      '시청 시간 지정',
      `<form id="custom" class="stack" data-rev="${s.rev}" data-request="${esc(v)}"><label>허용할 시간 (5분 단위)<input name="minutes" required type="number" inputmode="numeric" min="5" step="5" max="${max}" value="${start}"></label>
        <div class="grid2">${B('stepMinutes','−5분','choice',-5)}${B('stepMinutes','+5분','choice',5)}</div>
        <button class="primary">${v?'변경한 시간으로 승인':'시간 지급'}</button></form>`
    );
  }
  if (op === 'parentExit') {
    const exit = () => send('parentMode', {enabled:false}, '부모 모드를 종료했습니다.');
    return s.watching && !c2Test() && s.app !== 'nas'
      ? confirmAction('부모 모드를 종료할까요?', '시청 중인 앱을 종료하고 거실 TV 전원을 끕니다.', exit) : exit();
  }
  if (op === 'block' || op === 'stop') {
    const rev = s.rev;
    return confirmAction(
      op === 'block' ? '오늘 시청 금지' : '전체 승인 종료',
      s.watching
        ? (c2Test() ? '시청을 중지하고 테스트 승인을 모두 해제합니다. TV 전원과 입력은 그대로 둡니다.' : '실행 중인 영상 앱을 종료하고 거실 TV 전원을 끄며 모든 앱 승인을 해제합니다.')
        : '남아 있는 통합 시간과 모든 앱 승인을 해제합니다.',
      () => send(op, { rev })
    );
  }
  if (op === 'unblock' || op === 'request') return send(op);
  if (op === 'give') return send('grant', {rev:s.rev,minutes:+v});
  if (op === 'adjust') {
    const rev = s.rev, minutes = +v;
    if (minutes < 0 && liveLeft() <= -minutes * 60)
      return confirmAction('남은 시간을 모두 차감할까요?', s.watching ?
        '시청을 마치고 MyTV로 돌아갑니다. TV 전원은 켜 둡니다.' : '남은 시청 시간을 0으로 만듭니다.', () => send('adjust', {rev,minutes:-1440}));
    return send(op, {rev,minutes}, Math.abs(minutes) + '분 ' + (minutes > 0 ? '추가' : '차감') + ' 완료');
  }
  if (op === 'skip' || op === 'sim' || op === 'reset')
    return send(
      'sim',
      op === 'skip' ? { minutes: +v } : op === 'reset' ? { reset: true } : { app: v, pinVerified: false }
    );
  if (op === 'folders') return folders(v);
  if (op === 'select') {
    mediaPath = '';
    return send('select', { path: picker }, '선택한 폴더를 My Video에 연결했습니다.');
  }
  if (op === 'media') return drawMedia(v);
  if (op === 'play') return play(v);
  if (op === 'remote') return remote();
  if (op === 'key') {
    await api('remote', { button: v });
    return;
  }
  if (op === 'launch') return send('remote', { launch: v }, '실행을 요청했습니다.');
  if (op === 'favorite') return send('favorite', { id: v });
  if (op === 'package') return packageInfo(v);
  if (op === 'install') {
    const f = packageInfo.selected;
    return confirmAction(
      '거실 TV에 설치할까요?',
      esc(f.name) + ' 패키지를 설치합니다. 같은 ID가 있으면 교체됩니다.',
      () => send('install', { id: f.id, sha256: f.sha256, confirm: true }, '설치 명령이 완료되었습니다.')
    );
  }
  if (op === 'bookmark')
    return dialog(
      '바로가기 추가',
      '<form class="stack" id="bookmark"><label>표시 이름<input required name="name" maxlength="32"></label><label>HTTPS 주소<input type="url" name="url" required placeholder="https://"></label><button class="primary">저장하기</button></form>'
    );
  if (op === 'removeBookmark') return send(op, { url: v });
  if (op === 'pair') {
    const { pin } = await api('pair');
    return dialog(
      'TV 연결 번호',
      `<h1>${pin}</h1>${muted('3분 안에 TV 런처에서 이 번호를 입력하세요. 기존 TV 연결은 새로 연결하면 해제됩니다.')}`
    );
  }
  if (op === 'unpair')
    return confirmAction('TV 연결 해제', 'TV 런처에서 다시 연결해야 영상을 열 수 있습니다.', () =>
      send('unpair')
    );
  if (op === 'bell') {
    if (s.requests?.length) return showRequests();
    const subscribed = !!(
      s.canPush &&
      navigator.serviceWorker &&
      (await (await navigator.serviceWorker.ready).pushManager.getSubscription())
    );
    return dialog(
      '시청 요청 알림',
      muted(
        (s.requests || []).length
          ? tvName() + '에서 요청이 왔습니다. 시청 관리에서 승인할 수 있습니다.'
          : '현재 대기 중인 요청이 없습니다.'
      ) + (s.config?.homeWifi ? muted('집 Wi-Fi 모드에서는 앱을 열어 요청을 확인하세요.') : B('push', subscribed ? '이 기기 알림 끄기' : '이 기기 알림 켜기', 'primary'))
    );
  }
  if (op === 'push') {
    modal.close();
    return push();
  }
}
document.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn || busy) return;
  busy = true;
  try {
    await action(btn);
  } catch (e) {
    error(e);
  } finally {
    busy = false;
    if (dirty) scheduleSync(50);
  }
});
document.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target,
    a = Object.fromEntries(new FormData(f));
  try {
    if (f.id === 'login' || f.id === 'setup') {
      await api(f.id, a);
      return await boot(true);
    }
    if (f.id === 'custom') {
      const id = f.dataset.request;
      if (staleState()) throw Error('연결을 확인한 뒤 다시 시도하세요.');
      return await send(id ? 'approve' : 'grant', {rev:+f.dataset.rev,id,minutes:+a.minutes});
    }
    if (f.id === 'bookmark') return await send('bookmark', a);
    for (const k of ['weekday', 'weekend', 'grant', 'continuous', 'rest']) a[k] = +a[k];
    a.pinAuto = false;
    a.rulesEnabled = f.elements.rulesEnabled.checked;
    await send('policy', a, '시청 규칙을 저장했습니다.');
  } catch (e) {
    error(e);
  }
});
window.addEventListener('hashchange', () => {
  modal.close();
  if (location.hash.startsWith('#register=')) return boot().catch(error);
  if (s) {
    layout();
    tick();
    if (viewPage() === 'home' && performance.now() - stateAt > 1000) invalidate();
    scrollTo(0, 0);
  }
});
function registerPhone() {
  modal.close();
  root.innerHTML = `<div class="signin"><form class="panel stack phone-signin" id="login">
    ${brand}<h2>부모 휴대폰 등록</h2>
    ${muted('PC에서 내 이름 아래의 QR을 스캔하세요. 한 번 등록하면 다음부터 바로 열립니다.')}
    <fieldset class="phone-roles"><legend>번호로 등록하기</legend>
      <label><input type="radio" name="user" value="mom" required><span>엄마</span></label>
      <label><input type="radio" name="user" value="dad" required><span>아빠</span></label>
    </fieldset>
    <label>일회용 등록 번호<input required type="password" name="pin" inputmode="numeric" pattern="[0-9]{4}" minlength="4" maxlength="4" autocomplete="one-time-code" placeholder="4자리"></label>
    <button class="primary">${I('smartphone')}이 휴대폰 등록</button><p role="alert" class="error"></p>
    </form></div>`;
  icons();
}
async function boot(justRegistered = false) {
  if (!foreground()) return;
  stopStream();
  user = null;
  incoming();
  const invite = /^#register=(mom|dad)\.([\w-]{43})$/.exec(location.hash);
  if (location.hash.startsWith('#register=')) window.history.replaceState(null, '', '/');
  const account = await api('account');
  phoneLogin = !!account.phoneLogin;
  if (!account.demo) myTVInstall.start();
  if (account.demo && !account.user) {
    await api('demo');
    return boot();
  }
  if (account.user) {
    user = account.user;
    startStream();
    await refresh(true);
    if (invite && invite[1] !== user) toast('이미 ' + who(user) + ' 휴대폰으로 등록되어 있습니다.');
    return;
  }
  if (phoneLogin) {
    registerPhone();
    if (justRegistered) return error(new Error('브라우저의 사이트 데이터 저장을 허용한 뒤 다시 등록하세요.'));
    if (invite) {
      try {
        await api('login', { user: invite[1], qr: invite[2] });
        await boot(true);
      } catch (e) {
        error(e);
      }
    }
    return;
  }
  const setup = account.setup;
  if (setup && (location.protocol === 'https:' || !account.local)) {
    root.innerHTML = `<div class="signin"><section class="panel stack">${brand}<h2>보호자 등록 대기 중</h2>
      ${muted('서버에서 엄마와 아빠 계정을 먼저 등록한 뒤 이 화면을 새로고침하세요.')}</section></div>`;
    icons();
    return;
  }
  const field = (name, title) =>
    `<label>${title}<input required type="password" name="${name}" minlength="10" maxlength="128" autocomplete="${setup ? 'new-password' : 'current-password'}"></label>`;
  root.innerHTML = `<div class="signin"><form class="panel stack" id="${setup ? 'setup' : 'login'}">${brand}<h2>${setup ? '보호자 계정 만들기' : '보호자 로그인'}</h2>
 ${setup ? muted('서버에서 처음 한 번만 등록합니다. TV PIN과 다른 비밀번호를 각각 10자 이상 입력하세요.') : muted('집 Wi-Fi에서 본인의 보호자 계정으로 로그인하세요.')}
 <label>사용자<select name="user"><option value="mom">엄마</option><option value="dad">아빠</option></select></label>${setup ? field('mom', '엄마 비밀번호') + field('dad', '아빠 비밀번호') : field('password', '비밀번호')}
 <button class="primary">${setup ? '등록 후 시작' : '로그인'}</button><p class="error"></p></form></div>`;
  icons();
}
// Keep a single, parent-authenticated change stream only while this page is
// visible. A change invalidates the view, it never replays a parent command.
let visible = new AbortController(), stream, syncTimer, uiTimer, retryTimer;
let polling = false, dirty = false, started = false, needsBoot = true;
const foreground = () => !document.hidden && !visible.signal.aborted;
function stopStream() {
  clearTimeout(retryTimer);
  retryTimer = null;
  stream?.abort();
  stream = null;
}
function scheduleSync(ms = !stream ? 4000 : running() ? 10000 : 30000) {
  clearTimeout(syncTimer);
  if (foreground()) syncTimer = setTimeout(syncPhone, ms);
}
function invalidate() {
  if (!foreground() || !user) return;
  if (polling || busy) dirty = true;
  else scheduleSync(50);
}
async function startStream() {
  if (stream || retryTimer || !foreground() || !user || !window.ReadableStream) return;
  const controller = stream = new AbortController();
  let watchdog;
  const guard = ms => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => controller.abort(), ms);
  };
  try {
    guard(7000);
    const r = await fetch('/api/events', {
      method:'POST', headers:{...phoneHeaders(), Accept:'text/event-stream'},
      body:'{}', cache:'no-store', redirect:'error', signal:controller.signal
    });
    if (!r.ok || !r.headers.get('content-type')?.startsWith('text/event-stream')) return;
    const reader = r.body.getReader(), decoder = new TextDecoder();
    let tail = '';
    while (stream === controller) {
      const {value,done} = await reader.read();
      if (done || stream !== controller) break;
      guard(35000);
      const lines = (tail + decoder.decode(value,{stream:true})).split('\n');
      tail = lines.pop();
      if (lines.some(line => line.startsWith('data:'))) invalidate();
    }
  } catch { /* Recheck the session via /state. Never reissue a write. */ }
  finally {
    clearTimeout(watchdog);
    if (stream === controller) {
      stream = null;
      if (foreground() && user) {
        invalidate();
        retryTimer = setTimeout(() => {
          retryTimer = null;
          startStream();
        }, 10000);
      }
    }
  }
}
async function syncPhone() {
  if (!foreground()) return;
  if (polling || busy) {
    dirty = true;
    if (!polling) scheduleSync(200);
    return;
  }
  polling = true;
  dirty = false;
  const active = visible;
  try {
    if (needsBoot || !user && serverOffline) {
      await boot();
      if (active === visible && foreground()) needsBoot = false;
    } else if (user) {
      startStream();
      await refresh(!s);
    }
  } catch (e) {
    if (active === visible && foreground()) {
      if (!serverOffline || $('#connection').hidden) error(e);
      scheduleSync(4000);
    }
  } finally {
    polling = false;
    if (foreground() && dirty) scheduleSync(50);
  }
}
function suspend() {
  started = false;
  pollVersion++;
  visible.abort();
  const preview = modal.querySelector('video');
  if (preview) {
    preview.pause();
    preview.removeAttribute('src');
    preview.querySelector('track')?.removeAttribute('src');
    preview.load();
    modal.close();
  }
  stopStream();
  clearTimeout(syncTimer);
  clearInterval(uiTimer);
}
function resume() {
  if (document.hidden || started) return;
  if (visible.signal.aborted) visible = new AbortController();
  started = true;
  if (user) {
    stateAt = -Infinity;
    startStream();
  }
  syncPhone();
  uiTimer = setInterval(() => { if (foreground() && user && s && Number.isFinite(stateAt)) tick(); }, 500);
}
document.addEventListener('visibilitychange', () => document.hidden ? suspend() : resume());
window.addEventListener('pagehide', suspend);
window.addEventListener('pageshow', resume);
window.addEventListener('offline', () => {
  if (!foreground()) return;
  serverOffline = true;
  stopStream();
  myTVInstall.connected(false);
  scheduleSync(4000);
});
window.addEventListener('online', syncPhone);
resume();
