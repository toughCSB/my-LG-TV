import { randomUUID } from 'node:crypto';
const minute = 60000,
  day = 1440 * minute,
  zone = 540 * minute;
const local = (t) => new Date(t + zone);
const today = (t) => local(t).toISOString().slice(0, 10);
const builtInNames = {
  youtube: 'YouTube',
  netflix: '넷플릭스',
  coupang: '쿠팡플레이',
  plex: 'Plex',
  nas: 'My Video',
};
const protectedApps = new Set(['home', 'nas', 'hdmi', 'system', 'other', 'off', 'offline']);
export const defaults = {
  mode: 'B',
  grant: 30,
  weekday: 60,
  weekend: 120,
  from: '07:00',
  to: '21:00',
  continuous: 0,
  rest: 10,
  pinAuto: false,
};
const hm = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(-2));
export function check(ok, reason = '요청을 확인해 주세요.') {
  if (!ok) throw Object.assign(new Error(reason), { status: 400 });
}
function integer(n, min, max) {
  check(Number.isInteger(n) && n >= min && n <= max, '시간 설정 범위를 확인하세요.');
  return n;
}
export function validTarget(target) {
  if (typeof target !== 'string' || !target || target.length > 1060) return false;
  if (Object.hasOwn(builtInNames, target)) return true;
  if (target.startsWith('app:')) return target.length > 4 && !/[\x00-\x1f]/.test(target);
  if (target.startsWith('web:')) return /^web:https:\/\/\S+$/.test(target);
  return false;
}
export function targetLabel(target, name) {
  if (Object.hasOwn(builtInNames, target)) return builtInNames[target];
  if (typeof name === 'string' && name.trim()) return name.trim().slice(0, 48);
  if (target === 'app:com.webos.app.browser') return '웹 브라우저';
  if (typeof target === 'string' && target.startsWith('app:')) return target.slice(4);
  if (typeof target === 'string' && target.startsWith('web:')) return '웹 바로가기';
  return '앱';
}
export function watchTarget(s) {
  if (s.app === 'nas-play') return 'nas';
  if (s.app === 'browser') {
    if (s.approved.includes('app:com.webos.app.browser')) return 'app:com.webos.app.browser';
    return s.approved.find((x) => x.startsWith('web:')) || 'app:com.webos.app.browser';
  }
  if (['youtube', 'netflix', 'coupang', 'plex'].includes(s.app)) return s.app;
  if (typeof s.app === 'string' && (s.app.startsWith('app:') || s.app.startsWith('web:'))) return s.app;
  return '';
}
export function isWatching(s) {
  const target = watchTarget(s);
  return !!target && hasViewing(s);
}
export function hasViewing(s) {
  return !s.pending && (s.parentMode === true || (s.remaining > 0 && s.approved.length > 0));
}
// Old rule sets keep their values while the household is in approval-only mode.
const scheduled = (s) => s.policy.rulesEnabled !== false;
const mode = (s) => scheduled(s) ? s.policy.mode : 'B';
export function policy(input, rulesEnabled = true) {
  const p = Object.fromEntries(Object.keys(defaults).map((k) => [k, input[k]]));
  p.rulesEnabled = input.rulesEnabled === undefined ? rulesEnabled : input.rulesEnabled;
  check(typeof p.rulesEnabled === 'boolean');
  check(['A', 'B', 'C'].includes(p.mode) && typeof p.pinAuto === 'boolean');
  for (const k of ['weekday', 'weekend', 'grant', 'continuous', 'rest'])
    integer(p[k], k === 'continuous' ? 0 : 1, 1440);
  check(
    [p.from, p.to].every((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)) && p.from < p.to,
    '시작과 종료 시각을 같은 날 안에서 정해 주세요.'
  );
  return p;
}
export function clock(t) {
  return {
    policy: { ...defaults },
    at: t,
    date: today(t),
    app: 'home',
    appId: '',
    used: 0,
    remaining: 0,
    until: 0,
    streak: 0,
    restTo: 0,
    blocked: false,
    parentMode: false,
    asked: null,
    requests: [],
    approved: [],
    denied: [],
    rev: 0,
    days: {},
    usage: {},
    events: [],
    notices: [],
    pending: false,
    pendingAt: 0,
    shutdown: null,
  };
}
function ensure(s) {
  s.usage ??= {};
  if (!Array.isArray(s.approved)) s.approved = s.remaining > 0 ? ['youtube'] : [];
  if (!Array.isArray(s.denied)) s.denied = [];
  if (!Array.isArray(s.requests)) {
    s.requests = s.asked
      ? [
          {
            id: s.asked.id,
            target: s.asked.target || 'youtube',
            name: s.asked.name || targetLabel(s.asked.target || 'youtube'),
            at: s.asked.at,
          },
        ]
      : [];
  }
  s.asked = s.requests[0] || null;
  if (typeof s.appId !== 'string') s.appId = '';
  if (typeof s.pendingAt !== 'number') s.pendingAt = 0;
  if (s.shutdown === undefined) s.shutdown = null;
}
function syncAsked(s) {
  s.asked = s.requests[0] || null;
}
function limit(s, t) {
  return s.policy[[0, 6].includes(local(t).getUTCDay()) ? 'weekend' : 'weekday'] * minute;
}
function end(s, t) {
  return Math.floor((t + zone) / day) * day - zone + hm(s.policy.to) * minute;
}
function reason(s, t) {
  if (s.parentMode) return '';
  if (s.blocked) return '오늘 시청 금지';
  if (!scheduled(s)) return '';
  if (s.used >= limit(s, t)) return '오늘 한도 소진';
  if (t < s.restTo) return '휴식 중';
  if (t >= end(s, t) || t < end(s, t) - (hm(s.policy.to) - hm(s.policy.from)) * minute)
    return '허용 시간 외';
  return '';
}
function available(s, t) {
  if (!scheduled(s)) return s.remaining;
  const left = s.policy.mode === 'A' ? s.until - t : s.remaining;
  return Math.max(
    0,
    Math.min(
      left,
      limit(s, t) - s.used,
      end(s, t) - t,
      s.policy.continuous ? s.policy.continuous * minute - s.streak : Infinity
    )
  );
}
function allowance(s, t) {
  if (!scheduled(s)) return day; // Outstanding balance, independent of today's usage.
  return Math.min(limit(s, t) - s.used, end(s, t) - t,
    s.policy.continuous ? s.policy.continuous * minute - s.streak : Infinity);
}
function extraMinutes(s, t) {
  if (!s.remaining || !s.approved.length || s.pending || reason(s, t)) return 0;
  return Math.max(0, Math.min(10, Math.floor((allowance(s,t) - s.remaining) / minute)));
}
function dropExtension(s) {
  s.requests = s.requests.filter((item) => item.kind !== 'extend');
  syncAsked(s);
}
export function note(s, t, text) {
  s.events.unshift({ t, text });
  s.events.length = Math.min(60, s.events.length);
}
export function resolveShutdown(s, t, status, text) {
  ensure(s);
  s.pending = false;
  s.pendingAt = 0;
  s.shutdown = status ? { state: status, at: t, note: text || '' } : null;
  s.rev++;
  if (text) note(s, t, text);
}
function revoke(s, t, label, effects, action) {
  s.parentMode = false;
  s.remaining = s.until = s.streak = 0;
  s.approved = [];
  s.denied = [];
  s.requests = [];
  syncAsked(s);
  s.rev++;
  s.notices = [];
  note(s, t, label);
  if (action && !s.pending) {
    s.pending = true;
    s.pendingAt = t;
    s.shutdown = { state: 'requested', at: t, note: '종료 명령을 준비 중입니다.' };
    effects.push('close', action);
  }
}
function grant(s, t, minutes, who) {
  check(!s.parentMode && !s.remaining && !s.pending, '이미 시청 중이거나 종료 확인 중입니다.');
  check(!reason(s, t), reason(s, t));
  s.remaining = integer(minutes, 1, 1440) * minute;
  if (scheduled(s)) s.remaining = Math.min(s.remaining, limit(s, t) - s.used, end(s, t) - t);
  s.until = t + s.remaining;
  // Older launchers still read the list. All managed targets share one authorization.
  s.approved = Object.keys(builtInNames);
  s.denied = [];
  s.requests = [];
  syncAsked(s);
  s.notices = [];
  s.shutdown = null;
  s.rev++;
  note(s, t, who + ' · TV 시청 ' + Math.ceil(s.remaining / minute) + '분 승인');
}
// Attribute watched milliseconds to the previous foreground app, splitting at KST midnight.
// Keep app totals only, never media names, app IDs, URLs or parent-mode time.
function recordUsage(s, delta) {
  const target = watchTarget(s);
  const key = Object.hasOwn(builtInNames, target) ? target : 'other';
  const stop = s.at + delta;
  for (let at = s.at; at < stop;) {
    const date = today(at);
    const next = Math.min(stop, (Math.floor((at + zone) / day) + 1) * day - zone);
    const usage = s.usage[date] ??= {};
    usage[key] = (usage[key] || 0) + next - at;
    s.days[date] = (date === s.date ? s.used : (s.days[date] || 0)) + next - at;
    at = next;
  }
}
function advance(s, t, effects, allowEnd = true) {
  ensure(s);
  check(t >= s.at, '시계가 이전 시각으로 변경됐습니다.');
  const watching = isWatching(s);
  if (s.remaining > 0) {
    const delta = watching ? Math.min(t - s.at, available(s, s.at)) : 0;
    if (watching) {
      recordUsage(s, delta);
      s.used += delta;
      if (scheduled(s)) s.streak += delta;
      s.remaining -= delta;
    }
    if (mode(s) === 'A') s.remaining = Math.max(0, s.until - t);
    const left = available(s, t);
    if (!left || (scheduled(s) && today(t) !== s.date) || reason(s, t)) {
      const rest = scheduled(s) && s.policy.continuous && s.streak >= s.policy.continuous * minute;
      if (rest) s.restTo = s.at + delta + s.policy.rest * minute;
      revoke(s, t, rest ? '연속 시청 한도 · 휴식 시작' : '시청 시간 만료', effects, allowEnd && watching && 'return');
    } else if (watching && allowEnd) {
      const n = [1, 5, 10].find((x) => left <= x * minute);
      if (n && !s.notices.includes(n) && (n <= 5 || left + delta >= n * minute)) {
        s.notices.push(n);
        effects.push('warn:' + n);
        note(s, t, '종료 ' + n + '분 전 알림');
      }
    }
  }
  if (s.pending && s.pendingAt && t - s.pendingAt >= 15000) {
    s.pending = false;
    s.pendingAt = 0;
    s.shutdown = {
      state: 'unconfirmed',
      at: t,
      note: '종료 응답이 확인되지 않았습니다. 필요 시 TV에서 직접 종료하세요.',
    };
    s.rev++;
    note(s, t, '종료 응답 대기 만료 · TV에서 직접 확인 필요');
  }
  if (s.date !== today(t)) {
    s.date = today(t);
    s.used = s.days[s.date] || 0;
    s.blocked = false;
    if (scheduled(s)) {
      s.approved = [];
      s.denied = [];
      s.requests = [];
      syncAsked(s);
      s.shutdown = null;
    }
    s.restTo = 0;
    s.rev++;
    for (const k of Object.keys(s.usage)) if (k < today(t - day * 29)) delete s.usage[k];
    for (const k of Object.keys(s.days)) if (k < today(t - day * 365)) delete s.days[k];
  }
  const expired = s.requests.filter((r) =>
    r.at + minute <= t || (r.kind === 'extend' && r.minutes > extraMinutes(s, t)));
  if (expired.length) {
    s.requests = s.requests.filter((r) => !expired.includes(r));
    syncAsked(s);
    s.rev++;
    for (const r of expired) note(s, t, r.name + ' 요청 유효 시간 종료');
  }
  s.at = t;
}
export function act(s, op, a = {}, t = Date.now(), who = '부모') {
  ensure(s);
  const effects = [];
  const switchingSource = op === 'source' && typeof a.app === 'string' && a.app !== s.app;
  advance(s, t, effects, !switchingSource);
  const res = { effects };
  switch (op) {
    case 'tick':
      break;
    case 'request': {
      if (a.kind === 'extend') {
        const existing = s.requests.find((item) => item.kind === 'extend');
        if (existing) {
          res.id = existing.id;
          break;
        }
        const minutes = extraMinutes(s, t);
        check(minutes > 0, '현재 추가할 수 있는 시청 시간이 없습니다.');
        const item = { id: randomUUID(), kind: 'extend', target: 'time', name: '시간 추가', minutes, at: t };
        s.requests.push(item);
        syncAsked(s);
        note(s, t, '통합 시청 시간 ' + minutes + '분 추가 요청');
        s.rev++;
        effects.push('notify');
        res.id = item.id;
        break;
      }
      const target = a.target || 'tv';
      check(target === 'tv' || validTarget(target), '요청할 수 없는 대상입니다.');
      check(!s.pending && !hasViewing(s), '이미 시청 중이거나 종료 확인 중입니다.');
      check(!reason(s, t), reason(s, t));
      const minutes = integer(a.minutes ?? s.policy.grant, 1, 1440);
      const existing = s.requests[0];
      if (existing) {
        res.id = existing.id;
        break;
      }
      const item = { id: randomUUID(), target, name: 'TV 시청', kind: 'watch', minutes, at: t };
      s.requests.push(item);
      syncAsked(s);
      note(s, t, 'TV 시청 ' + minutes + '분 요청');
      s.rev++;
      effects.push('notify');
      res.id = item.id;
      break;
    }
    case 'approve': {
      const idx = s.requests.findIndex((r) => r.id === a.id);
      check(idx >= 0, '이미 처리되었거나 만료된 요청입니다.');
      check(!s.pending, '종료 확인 중입니다.');
      const req = s.requests[idx];
      if (req.kind === 'extend') {
        check(req.minutes > 0 && req.minutes <= extraMinutes(s, t), '시간 추가 한도를 확인하세요.');
        s.remaining += req.minutes * minute;
        s.until += req.minutes * minute;
        s.notices = [];
        dropExtension(s);
        s.rev++;
        note(s, t, who + ' · 통합 시청 시간 ' + req.minutes + '분 추가 승인');
        break;
      }
      grant(s, t, a.minutes ?? req.minutes ?? s.policy.grant, who);
      break;
    }
    case 'deny': {
      const idx = s.requests.findIndex((r) => r.id === a.id);
      check(idx >= 0, '이미 처리되었거나 만료된 요청입니다.');
      const req = s.requests.splice(idx, 1)[0];
      syncAsked(s);
      s.rev++;
      note(s, t, who + ' · ' + req.name + ' 요청 거절');
      break;
    }
    case 'grant': {
      check(!a.target || validTarget(a.target));
      check(s.rev === a.rev && !s.asked, '화면을 새로 확인하세요.');
      grant(s, t, a.minutes, who);
      break;
    }
    case 'parentEnter': {
      check(!s.pending && !s.parentMode && s.app === 'nas', 'MyTV 홈에서 다시 시도하세요.');
      revoke(s, t, '부모 모드 시작 · 시간 제한 없음', effects, false);
      s.parentMode = true;
      s.shutdown = null;
      break;
    }
    case 'parentExit': {
      if (s.parentMode) revoke(s, t, '부모 모드 종료', effects, false);
      break;
    }
    case 'adjust': {
      check(s.rev === a.rev && s.remaining > 0, '승인 상태가 바뀌었습니다.');
      const before = available(s, t);
      const next = before + integer(a.minutes, -1440, 1440) * minute;
      check(next <= allowance(s, t), scheduled(s) ? '오늘 한도와 시청 종료 시각을 확인하세요.' : '남은 시간은 최대 24시간까지 지급할 수 있어요.');
      check(next !== before, '오늘 허용 한도를 넘길 수 없습니다.');
      if (next <= 0) revoke(s, t, who + ' · 잔여 시간 모두 차감', effects, isWatching(s) && 'return');
      else {
        s.remaining = next;
        s.until = t + next;
        dropExtension(s);
        s.rev++;
        s.notices = s.notices.filter(n => next <= n * minute);
        note(s, t, who + ' · ' + Math.abs(a.minutes) + (a.minutes > 0 ? '분 추가' : '분 차감'));
      }
      break;
    }
    case 'block':
    case 'stop': {
      check(s.rev === a.rev, '상태가 바뀌었습니다.');
      if (op === 'block') s.blocked = true;
      const activeTarget = watchTarget(s);
      const watchingNow = isWatching(s);
      revoke(s, t, who + (s.blocked ? ' · 오늘 금지' : ' · 즉시 종료'), effects, watchingNow && 'off');
      if (!watchingNow && activeTarget) effects.push('close');
      break;
    }
    case 'unblock':
      s.rev++;
      s.blocked = false;
      s.denied = [];
      s.shutdown = null;
      note(s, t, who + ' · 오늘 금지 해제');
      break;
    case 'policy': {
      const next = policy(a, scheduled(s));
      check(!s.remaining || !next.rulesEnabled || next.mode === mode(s), '현재 승인이 끝나면 차감 방식을 변경하세요.');
      const wasWatching = isWatching(s);
      s.policy = next;
      if (!scheduled(s)) s.restTo = s.streak = 0;
      dropExtension(s);
      s.rev++;
      note(s, t, who + ' · 규칙 저장');
      if (scheduled(s) && s.remaining) {
        s.remaining = Math.max(0, Math.min(s.remaining, limit(s, t) - s.used));
        s.until = Math.min(s.until, t + s.remaining);
        if (reason(s, t) || !available(s, t)) revoke(s, t, '새 한도 도달', effects, wasWatching && 'return');
      }
      break;
    }
    case 'source': {
      const app = a.app;
      const validApp =
        protectedApps.has(app) ||
        ['youtube', 'netflix', 'coupang', 'plex', 'nas-play', 'browser'].includes(app) ||
        (typeof app === 'string' && (app.startsWith('app:') || app.startsWith('web:')));
      check(validApp);
      if (s.parentMode && ['hdmi', 'offline', 'off'].includes(app))
        revoke(s, t, '부모 모드 자동 종료', effects, false);
      const nextAppId = typeof a.appId === 'string' ? a.appId : '';
      if (s.app === app && (!nextAppId || s.appId === nextAppId)) break;
      const wasWatching = isWatching(s);
      if (wasWatching && mode(s) === 'C' && ['home', 'hdmi', 'off', 'other'].includes(app) && s.remaining) {
        revoke(s, t, '앱 이탈 · 잔여 시간 소멸', effects, false);
      }
      if (app !== 'offline' && !isWatching({ app, remaining: s.remaining, approved: s.approved })) s.streak = 0;
      s.app = app;
      if (nextAppId || protectedApps.has(app)) s.appId = nextAppId;
      s.pending = false;
      s.pendingAt = 0;
      if (app === 'off') s.shutdown = null;
      const target = watchTarget(s);
      if (target) {
        // Legacy YouTube LG PIN auto-grant: strictly only YouTube when no session is active.
        // Never auto-approves other apps or any new app during an active session.
        if (
          target === 'youtube' &&
          !s.remaining && !s.parentMode &&
          scheduled(s) && s.policy.pinAuto &&
          a.pinVerified &&
          !reason(s, t)
        ) {
          grant(s, t, s.policy.grant, 'TV 잠금 해제');
        }
        const label = targetLabel(target, a.name);
        if (!hasViewing(s) || reason(s, t)) {
          note(s, t, label + ' 승인 없는 진입 · 종료 요청');
          effects.push('close');
        } else {
          note(s, t, label + (app === 'nas-play' ? ' 재생 시작' : ' 시청 시작'));
        }
      } else {
        note(
          s,
          t,
          {
            home: '홈 화면',
            nas: 'My Video · 폴더 탐색',
            hdmi: 'HDMI 입력',
            system: 'TV 설정',
            other: '다른 앱',
            off: 'TV 꺼짐',
            offline: '연결 끊김 · 집계 보류',
          }[app] || '화면 전환'
        );
      }
      break;
    }
    default:
      check(false);
  }
  return res;
}
export function view(s, t = s.at) {
  ensure(s);
  if (t > s.at) {
    const copy = structuredClone(s);
    advance(copy, t, []);
    return view(copy);
  }
  const left = Math.ceil(available(s, t) / 1000);
  return {
    app: s.app,
    appId: s.appId,
    watching: isWatching(s),
    parentMode: !!s.parentMode,
    unified: hasViewing(s),
    rev: s.rev,
    date: s.date,
    used: Math.floor(s.used / 1000),
    left,
    extraMinutes: extraMinutes(s, t),
    maxMinutes: reason(s, t) ? 0 : Math.max(0, Math.floor(allowance(s, t) / minute)),
    credit: Math.ceil(s.remaining / 1000),
    cap: scheduled(s) ? limit(s, t) / 1000 : null,
    reason: reason(s, t),
    policy: s.policy,
    asked: s.asked,
    requests: s.requests,
    approved: s.approved,
    denied: s.denied,
    blocked: s.blocked,
    until: s.restTo,
    events: s.events,
    pending: s.pending,
    shutdown: s.shutdown,
    days: s.days,
    usage: s.usage,
    now: t,
  };
}
