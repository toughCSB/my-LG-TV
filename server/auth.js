import { randomBytes, randomInt, createHash, scryptSync, timingSafeEqual } from 'node:crypto';
import { generateVAPIDKeys, sendNotification } from 'web-push';
import { check } from './time.js';
export const secret = () => randomBytes(32).toString('base64url');
export const hash = (text) => createHash('sha256').update(text).digest('hex');
export function permissions(data, demo, contact, phoneLogin = false) {
  const sessions = new Map(),
    tries = new Map();
  let code,
    deadline = 0;
  data.parents ??= {};
  data.push ??= [];
  const invitations = new Map();
  const roles = ['mom', 'dad'];
  const deviceLife = 365 * 86400;
  if (phoneLogin) data.phones ??= {};
  function authorize(req, secure) {
    const key = req.headers['x-tv'];
    if (key && data.tvKey === hash(key)) return 'tv';
    if (phoneLogin) {
      // A LAN device token is scoped to this origin. Cookies would spill to other NAS ports.
      const token = secure === 'home' ? req.headers['x-onair-device']
        : (req.headers.cookie || '').match(/(?:^|;\s*)__Host-onair=([\w-]{43})(?:;|$)/)?.[1];
      if (!secure || !token || !/^[\w-]{43}$/.test(token)) return null;
      return roles.find((name) => {
        const device = data.phones[name];
        return device && device.until > Date.now() && device.digest === hash(token);
      }) || null;
    }
    const sid = (req.headers.cookie || '').match(/(?:^|; )onair=([\w-]+)/)?.[1];
    const user = sessions.get(sid);
    return user && user.until > Date.now() ? user.name : null;
  }
  function removePhone(name) {
    delete data.phones[name];
    data.push = data.push.filter((item) => item.user !== name);
    invitations.delete(name);
  }
  function phoneAccess(op, a, user, req, res, secure, local) {
    if (op === 'account') return { demo: false, phoneLogin: true, setup: false, local: local && !secure, user };
    const cookie = (value, age) => res.setHeader('Set-Cookie',
      '__Host-onair=' + value + '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=' + age);
    if (op === 'setup') {
      // Only the NAS helper may issue an invitation. Never expose this path on the LAN.
      check(local && !secure && !req.headers['x-forwarded-for'] && !req.headers.origin && roles.includes(a.user));
      if (a.revoke === true) {
        removePhone(a.user);
        return {};
      }
      check(a.issue === true);
      let pin;
      do {
        pin = String(randomInt(10000)).padStart(4, '0');
      } while ([...invitations.values()].some((item) => item.pin === pin));
      const qr = secret(), until = Date.now() + 10 * 60000;
      invitations.set(a.user, { pin, qr, until, tries: 5 });
      return { qr, pin, until };
    }
    const home = secure === 'home';
    check(secure && req.headers.origin && (home || req.headers['x-forwarded-for']) && user !== 'tv');
    if (op === 'logout') {
      if (user) removePhone(user);
      if (!home) cookie('', 0);
      return {};
    }
    check(!user && roles.includes(a.user), '이미 등록한 기기입니다.');
    const invite = invitations.get(a.user);
    const invalid = '등록 번호가 다르거나 만료됐습니다. PC에서 새 QR을 열어 주세요.';
    check(invite && invite.until > Date.now(), invalid);
    if (a.qr !== undefined) {
      check(typeof a.qr === 'string' && a.qr === invite.qr, invalid);
    } else {
      check(invite.tries > 0 && typeof a.pin === 'string' && /^\d{4}$/.test(a.pin), invalid);
      invite.tries--;
      check(a.pin === invite.pin, invalid);
    }
    removePhone(a.user);
    const token = secret();
    data.phones[a.user] = { digest: hash(token), until: Date.now() + deviceLife * 1000 };
    if (home) return { deviceToken: token };
    cookie(token, deviceLife);
    return {};
  }
  function attempt(ip) {
    const now = Date.now(),
      bad = (tries.get(ip) || []).filter((t) => t > now - 60000);
    check(bad.length < 8, '시도 횟수가 많습니다. 잠시 뒤 다시 시도하세요.');
    tries.set(ip, [...bad, now]);
  }
  function login(name, req, res, secure) {
    const sid = secret();
    for (const [id, s] of sessions) if (s.until < Date.now()) sessions.delete(id);
    sessions.set(sid, { name, until: Date.now() + 86400000 * 14 });
    res.setHeader(
      'Set-Cookie',
      'onair=' + sid + '; HttpOnly; SameSite=Strict; Max-Age=1209600; Path=/' + (secure ? '; Secure' : '')
    );
  }
  function access(op, a, user, req, res, secure) {
    const ip = req.socket.remoteAddress;
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip);
    if (phoneLogin && ['account', 'setup', 'login', 'logout'].includes(op))
      return phoneAccess(op, a, user, req, res, secure, local);
    if (op === 'account') return { demo, setup: !data.parents.mom, local, user };
    if (op === 'demo') {
      check(demo && local);
      login(a.user === 'mom' ? 'mom' : 'dad', req, res, secure);
      return {};
    }
    if (op === 'logout') {
      const sid = (req.headers.cookie || '').match(/(?:^|; )onair=([\w-]+)/)?.[1];
      sessions.delete(sid);
      res.setHeader('Set-Cookie', 'onair=; Path=/; HttpOnly; Max-Age=0; SameSite=Strict');
      return {};
    }
    if (op === 'join') {
      attempt(ip);
      check(!!code && deadline > Date.now() && code === a.pin, '연결 번호가 틀렸거나 만료되었습니다.');
      code = null;
      const key = secret();
      data.tvKey = hash(key);
      return { key };
    }
    if (op === 'setup' || op === 'login') {
      check(!demo && ['mom', 'dad'].includes(a.user));
      attempt(ip);
      if (op === 'setup') {
        check(
          local && !req.headers['x-forwarded-for'] && !data.parents.mom,
          '서버에서 직접 최초 등록을 진행하세요.'
        );
        check(a.mom !== a.dad, '서로 다른 비밀번호를 사용하세요.');
        const records = {};
        for (const name of ['mom', 'dad']) {
          check(
            typeof a[name] === 'string' && a[name].length >= 10 && a[name].length <= 128,
            '비밀번호는 10~128자로 지정하세요.'
          );
          const salt = secret();
          records[name] = { salt, value: scryptSync(a[name], salt, 64).toString('hex') };
        }
        data.parents = records;
      } else {
        const p = data.parents[a.user];
        check(
          p &&
            typeof a.password === 'string' &&
            a.password.length <= 128 &&
            timingSafeEqual(scryptSync(a.password, p.salt, 64), Buffer.from(p.value, 'hex')),
          '비밀번호를 확인해 주세요.'
        );
      }
      tries.delete(ip);
      login(a.user, req, res, secure);
      return {};
    }
    if (!user) throw Object.assign(new Error('로그인이 필요합니다.'), { status: 401 });
    if (user === 'tv') {
      check(['state', 'request', 'media', 'play', 'position', 'parentMode'].includes(op), '보호자 전용입니다.');
      return;
    }
    if (op === 'pair') {
      code = String(randomInt(10000000, 100000000));
      deadline = Date.now() + 180000;
      return { pin: code };
    }
    if (op === 'unpair') {
      data.tvKey = null;
      code = null;
      return {};
    }
    if (op === 'pushKey') {
      check(!demo && contact, '실사용 서버에서 푸시 연락처를 설정한 뒤 이용하세요.');
      data.vapid ??= generateVAPIDKeys();
      return { key: data.vapid.publicKey };
    }
    if (op === 'subscribe' || op === 'unsubscribe') {
      check(!demo && contact && data.vapid && typeof a.endpoint === 'string');
      const url = new URL(a.endpoint);
      check(
        url.protocol === 'https:' &&
          !url.port &&
          !url.username &&
          !url.password &&
          [
            'fcm.googleapis.com',
            'updates.push.services.mozilla.com',
            'web.push.apple.com',
            'push-api.cloud.huawei.com',
            'push.samsungosp.com',
          ].includes(url.hostname),
        '지원하지 않는 푸시 제공자입니다. Galaxy Chrome을 이용하세요.'
      );
      data.push = data.push.filter((x) => x.endpoint !== a.endpoint);
      if (op === 'subscribe') {
        check(a.keys?.p256dh && a.keys.auth);
        data.push.push({ endpoint: a.endpoint, keys: a.keys, user });
        data.push = data.push.slice(-8);
      }
      return {};
    }
  }
  async function notify(request) {
    if (!request || !contact || !data.vapid || demo) return;
    const body = request.kind === 'extend'
      ? '시청 시간 ' + request.minutes + '분 추가 요청'
      : 'TV 시청 ' + request.minutes + '분 승인 요청';
    await Promise.all(
      data.push.map(async (sub) => {
        try {
          await sendNotification(sub, JSON.stringify({ id: request.id, body }), {
            vapidDetails: { ...data.vapid, subject: contact },
            TTL: 60,
            timeout: 8000,
          });
        } catch (e) {
          if ([404, 410].includes(e.statusCode)) data.push = data.push.filter((x) => x !== sub);
        }
      })
    );
  }
  return { authorize, access, notify };
}

// The TV never receives the verifier. Failed attempts are shared across this TV's sessions.
export function parentPin(read) {
  let failures = [];
  return (value) => {
    const now = Date.now();
    failures = failures.filter((t) => t > now - 60000);
    check(failures.length < 5, '입력 횟수를 초과했습니다. 1분 뒤 다시 시도하세요.');
    check(typeof value === 'string' && /^[0-9]{4}$/.test(value), '숫자 네 자리를 입력하세요.');
    const record = read();
    check(record && /^[a-f0-9]{32}$/.test(record.salt) && /^[a-f0-9]{64}$/.test(record.digest),
      '부모 모드가 설정되지 않았습니다.');
    if (!timingSafeEqual(scryptSync(value, record.salt, 32), Buffer.from(record.digest, 'hex'))) {
      failures.push(now);
      check(false, 'PIN이 맞지 않습니다.');
    }
    failures = [];
  };
}
