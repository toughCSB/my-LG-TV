(function () {
  'use strict';
  var el = function (id) {
    return document.getElementById(id);
  };
  var nativeApp = location.protocol === 'file:',
    c2 = document.documentElement.getAttribute('data-c2') === 'test',
    model = c2 ? '48C2 테스트' : 'SJ8570',
    server = nativeApp ? localStorage.getItem('server') || '' : '';
  var key = localStorage.getItem('tv-key') || '',
    state = null,
    offline = false,
    lastError = '',
    page = el('page'),
    video = el('video'),
    hud = el('watchHud'),
    screen = '',
    folder = '',
    files = [],
    playing = '',
    activePlayId = '',
    playLoaded = false,
    playConfirmed = false,
    playStarting = false,
    startingPath = '',
    resuming = false,
    playReqSeq = 0,
    pendingStop = null,
    heartbeatTimer = null,
    pendingItem = null,
    writing = 0,
    timer,
    hudTimer,
    focusMem = {};
  var chosen,
    restoring = false,
    firstRow = [],
    icon = tvIcons;
  function safe(s) {
    return String(s || '').replace(/[&<>"']/g, function (c) {
      return '&#' + c.charCodeAt(0) + ';';
    });
  }
  function pad(n) {
    return (n < 10 ? '0' : '') + n;
  }
  function time(n) {
    var sec = Math.max(0, Math.floor(n || 0));
    return pad(Math.floor(sec / 60)) + ':' + pad(sec % 60);
  }
  function inList(list, value) {
    if (!list || !list.length) return false;
    for (var i = 0; i < list.length; i++) if (list[i] === value) return true;
    return false;
  }
  function hasRequest(d, target) {
    if (!d) return false;
    if (d.requests && d.requests.length) {
      for (var i = 0; i < d.requests.length; i++) if (d.requests[i].target === target) return true;
      return false;
    }
    return target === 'youtube' && !!d.asked;
  }
  function targetApproved(d, target) {
    if (!d || d.reason || d.pending) return false;
    if (d.parentMode) return true;
    if (!d.credit || !d.left) return false;
    if (d.unified) return true;
    if (d.approved && d.approved.length) return inList(d.approved, target);
    return target === 'youtube' && !d.approved;
  }
  function canControlTv(d) {
    if (!nativeApp) return true;
    var testServer = !!(d && String(d.tvStatus || '').indexOf(Services.c2Label + ' · ') === 0);
    return !!(d && d.tvCanControl === true && testServer === c2 &&
      (!c2 || (!document.hidden && (d.app === 'nas' || d.app === 'nas-play'))));
  }
  function targetStatus(d, target) {
    if (offline) return 'offline';
    if (!d) return 'offline';
    if (d.reason) return 'restricted';
    if (d.pending) return 'pending';
    if (targetApproved(d, target)) return canControlTv(d) ? 'approved' : 'control-blocked';
    if (inList(d.denied, target)) return 'denied';
    if ((d.requests && d.requests[0] && d.requests[0].kind === 'watch') || hasRequest(d, target)) return 'requested';
    return 'unapproved';
  }
  function flash(msg) {
    clearTimeout(timer);
    el('flash').textContent = msg;
    el('flash').style.display = 'block';
    timer = setTimeout(function () {
      el('flash').style.display = 'none';
    }, 3700);
  }
  function updateOfflineBanner() {
    var banner = el('offlineBanner');
    if (!banner) return;
    if (offline && screen !== 'offline' && screen !== 'setup' && screen !== 'connecting') {
      banner.innerHTML = icon.WifiOff + '관리 서버 연결 끊김 · 자동 재연결 중';
      banner.hidden = false;
    } else {
      banner.hidden = true;
    }
  }
  function abortPlaybackOnError(recordPending) {
    cancelLaunch();
    if (playStarting) {
      playReqSeq++;
      playStarting = false;
      startingPath = '';
    }
    resuming = false;
    if (playing) {
      if (recordPending) pendingStop = { path: playing, playId: activePlayId };
      stop(false, true);
    }
  }
  // Only passive reads can be superseded. Never abort a play, stop, PIN or request.
  var statusRead = null, connectTimer, connectUntil = 0, retryMs = 200, offlinePreview = false;
  function cancelStatusRead() {
    clearTimeout(connectTimer);
    var old = statusRead;
    statusRead = null;
    if (old) old.abort();
  }
  function api(op, data, cb, fail, passive) {
    var x = new XMLHttpRequest();
    if (passive) statusRead = x;
    function current() {
      if (!passive) return true;
      if (statusRead !== x) return false;
      statusRead = null;
      return true;
    }
    x.open('POST', server + '/api/' + op, true);
    x.timeout = passive && screen === 'connecting' ? 1200 : 8000;
    x.setRequestHeader('Content-Type', 'application/json');
    x.setRequestHeader('X-OnAir', '1');
    if (key) x.setRequestHeader('X-TV', key);
    x.onload = function () {
      if (!current()) return;
      var obj;
      try {
        obj = JSON.parse(x.responseText);
      } catch (ignore) {
        offline = true;
        lastError = '서버 응답을 읽을 수 없습니다.';
        abortPlaybackOnError(true);
        updateOfflineBanner();
        if (fail) fail(lastError, true);
        else flash(lastError);
        return;
      }
      if (x.status === 401 && op !== 'join') {
        offline = false;
        pendingStop = null;
        abortPlaybackOnError(false);
        updateOfflineBanner();
        setup();
        return;
      }
      if (x.status >= 500) {
        offline = true;
        lastError = obj.error || '관리 서버가 응답하지 않습니다.';
        abortPlaybackOnError(true);
        updateOfflineBanner();
        if (fail) fail(lastError, true);
        else flash(lastError);
        return;
      }
      offline = false;
      lastError = '';
      updateOfflineBanner();
      if (obj.error) {
        if (fail) fail(obj.error, false);
        else flash(obj.error);
        return;
      }
      if (cb) cb(obj);
    };
    x.onerror = x.ontimeout = function () {
      if (!current()) return;
      offline = true;
      lastError = '관리 서버에 연결할 수 없습니다.';
      abortPlaybackOnError(true);
      updateOfflineBanner();
      if (fail) fail(lastError, true);
      else flash(lastError);
    };
    x.send(JSON.stringify(data || {}));
  }
  function btn(name, op, v, cl) {
    return (
      '<button class="' + (cl || '') + '" data-op="' + op + '" data-v="' + safe(v) + '">' + name + '</button>'
    );
  }
  function tile(name, sub, op, v, cl) {
    return btn(safe(name) + '<small>' + safe(sub) + '</small>', op, v, 'tile ' + (cl || ''));
  }
  function rememberFocus() {
    var active = document.activeElement;
    if (!screen || !active || !page.contains(active)) return;
    focusMem[screen + ':' + folder] = {
      op: active.getAttribute('data-op') || '',
      v: active.getAttribute('data-v') || '',
    };
  }
  function findFocusable(target) {
    var items = page.querySelectorAll('button,input');
    if (target && target.op) {
      for (var i = 0; i < items.length; i++) {
        if (
          items[i].getAttribute('data-op') === target.op &&
          (items[i].getAttribute('data-v') || '') === (target.v || '')
        )
          return items[i];
      }
    }
    return null;
  }
  function restoreFocus(prefer) {
    var next = findFocusable(prefer);
    if (!next && screen === 'home' && chosen) next = page.querySelector('.channel[data-v="' + chosen + '"]');
    if (!next) next = findFocusable(focusMem[screen + ':' + folder]);
    if (!next) next = page.querySelector('button,input');
    if (next) next.focus();
  }
  function show(name, html, preferFocus) {
    var active = document.activeElement,
      op = active && page.contains(active) ? active.getAttribute('data-op') : '',
      v = active && page.contains(active) ? active.getAttribute('data-v') : '',
      same = screen === name;
    if (!same) {
      cancelLaunch();
      rememberFocus();
    }
    screen = name;
    var onHome = name === 'home' || name === 'connecting';
    document.body.className = onHome ? 'home' : name === 'folder' || name === 'resume' || name === 'sort' ? 'library' : '';
    if (!same && onHome) Horizon.select('');
    updateOfflineBanner();
    page.innerHTML = html;
    var target = preferFocus || (same && op ? { op: op, v: v || '' } : focusMem[name + ':' + folder]);
    restoring = true;
    restoreFocus(target);
    restoring = false;
    if (!same) window.scrollTo(0, 0);
  }
  function setup() {
    cancelStatusRead();
    clearPin();
    pinBusy = false;
    if (c2) el('context').textContent = '48C2 테스트  ·  전원 및 HDMI 보호';
    show(
      'setup',
      '<h1>관리 화면과 연결</h1><p>부모님 휴대폰에서 설정 → TV 런처 → 번호 발급을 선택하세요.<br>연결 번호는 한 번만 사용할 수 있습니다.</p>' +
        (nativeApp
          ? '<input id="address" placeholder="관리 서버 주소 (예: http://192.168.0.10:4381)" value="' +
            safe(server || 'http://192.168.50.10:4381') +
            '"><br>'
          : '') +
        '<input id="pin" maxlength="8" type="tel" placeholder="연결 번호 8자리"><br>' +
        btn('연결하기', 'join', '', 'primary') +
        (state ? btn('돌아가기', 'home') : btn('다시 연결', 'retry'))
    );
  }
  function reconnectView(msg) {
    show(
      'offline',
      '<h1>관리 서버 재연결 중</h1><div class="card-box"><p>' +
        safe(msg || lastError || '관리 서버에 연결하는 중입니다. 잠시 후 자동으로 복구됩니다.') +
        '</p>' +
        btn(icon.RefreshCw + ' 지금 다시 연결', 'retry', '', 'primary') +
        btn(icon.Settings + ' 연결 설정', 'setup') +
        '</div>'
    );
  }
  function statusKey(d) {
    return (
      d &&
      JSON.stringify([
        offline,
        d.asked,
        d.unified,
        d.parentMode,
        d.requests,
        d.extraMinutes,
        d.approved,
        d.denied,
        d.reason,
        d.pending,
        !!d.credit,
        d.folder,
        d.books,
        d.favorites,
        d.device && d.device.apps,
        d.youtubeId,
        d.app,
        d.tvCanControl,
        d.tvOnline,
        d.shutdown && d.shutdown.state,
      ])
    );
  }
  var warned = 0, warningTimer;
  function showTimeWarning(d) {
    var banner = el('timeWarning');
    if (!d.credit || d.parentMode || !d.left || !d.unified || d.left > 300) {
      warned = 0;
      banner.hidden = true;
      return;
    }
    var threshold = d.left <= 60 ? 1 : 5;
    if (threshold === 5 && warned === 1) warned = 0;
    if (!playing || d.app !== 'nas-play' || document.hidden || video.paused) {
      banner.hidden = true;
      return;
    }
    if (warned === threshold) return;
    warned = threshold;
    clearTimeout(warningTimer);
    banner.textContent = '시청 종료까지 ' + (d.left < 60 ? d.left + '초' : Math.ceil(d.left/60) + '분') + ' 남았어요';
    banner.hidden = false;
    warningTimer = setTimeout(function () { banner.hidden = true; }, 8500);
  }
  function connectHome() {
    cancelStatusRead();
    // Local art and clock only. Neither a previous grant nor a saved app ID is live.
    state = null;
    retryMs = 200;
    connectUntil = Date.now() + 7000;
    var tiles = Services.rows([], []).main.concat([{ key: 'nas', name: 'My Video' }]);
    show('connecting', '<section class="spot"><h1>MyTV</h1><p role="status">거실 TV 연결 확인 중</p></section>' +
      '<section class="shelf"><h2>내 앱</h2><div class="dock">' +
      tiles.map(function (item) {
        return '<button class="channel ' + item.key + '" disabled>' + artMarkup(item.key) + '</button>';
      }).join('') + '</div></section>');
    sync();
  }
  function sync(manual) {
    var waiting = launchIntent && launchIntent.at ? launchIntent : null;
    var syncSeq = playReqSeq;
    var syncPlayId = activePlayId;
    var reqBody = {};
    var sentPending = null;
    if (!playing && !playStarting && !resuming && pendingStop) {
      sentPending = pendingStop;
      reqBody = { tv: true, playing: false };
      if (pendingStop.playId) reqBody.playId = pendingStop.playId;
    } else if (playing && video.paused && !loadingFile() && !resuming && state && state.app === 'nas-play') {
      reqBody = { tv: true, playing: false };
      if (activePlayId) reqBody.playId = activePlayId;
    }
    var passive = nativeApp && !c2 && !reqBody.tv && !waiting && !playing && !playStarting && !resuming;
    if (statusRead) {
      if (passive && !manual) return;
      cancelStatusRead();
    }
    api(
      'state',
      reqBody,
      function (d) {
        if (sentPending && pendingStop === sentPending) pendingStop = null;
        var changed = statusKey(d) !== statusKey(state);
        var prior = state && state.requests && state.requests[0];
        if (prior && !(d.requests && d.requests.length) && d.now >= prior.at + 60000 && !d.parentMode)
          flash('1분이 지나 요청이 취소됐어요. 다시 요청할 수 있어요.');
        state = d;
        countdown();
        Horizon.update(d.weather);
        showTimeWarning(d);
        el('context').textContent = c2 ? '48C2 테스트  ·  전원 및 HDMI 보호' :
          d.demo ? '거실 TV  ·  체험 모드' : '거실 TV';
        if (playing) {
          if (el('watchRemain')) el('watchRemain').textContent = remainingText(d);
          if (!targetApproved(d, 'nas') || !canControlTv(d)) {
            stop(false, true);
            home();
            flash(
              !canControlTv(d)
                ? 'TV 제어 확인이 해제되어 재생을 중지했습니다.'
                : d.reason || '시청 시간이 만료되었거나 승인이 해제되었습니다.'
            );
            return;
          }
          if (syncSeq === playReqSeq && syncPlayId === activePlayId && !video.paused && playConfirmed && d.app !== 'nas-play') {
            stop(false, true);
            home();
            flash('서버 재생 상태가 종료되어 재생을 중지했습니다.');
            return;
          }
        } else if (syncSeq === playReqSeq && !playStarting && !resuming && d.app === 'nas-play') {
          api('position', { stopped: true, tv: true }, function () {}, function () {});
        }
        if (screen === '' || screen === 'offline' || screen === 'connecting') home();
        else if (screen === 'home' && (changed || offlinePreview)) home();
        else if (screen === 'apps' && changed) moreApps();
        else if (screen === 'folder' || screen === 'resume' || screen === 'sort' || screen === 'details') {
          if (!targetApproved(d, 'nas')) {
            home();
            flash(d.reason || 'My Video 승인이 만료되었습니다.');
            return;
          }
          if (el('folderRemain')) el('folderRemain').textContent = remainingText(d);
        }
        if (el('remain')) el('remain').textContent = time(d.left);
        if (waiting && waiting === launchIntent) checkLaunch(waiting, d);
      },
      function (msg, isNetwork) {
        if (waiting && waiting === launchIntent) cancelLaunch();
        if (screen === 'connecting' && isNetwork && Date.now() < connectUntil) {
          connectTimer = setTimeout(function () {
            if (!document.hidden && screen === 'connecting') sync();
          }, retryMs);
          retryMs = Math.min(650, retryMs * 2);
          return;
        }
        if (!state) {
          reconnectView(msg);
          if (manual) flash(msg);
          return;
        }
        if (isNetwork && screen === 'home') preview(chosen);
        if (manual) flash(msg);
      },
      passive
    );
  }
  function artMarkup(k) {
    if (k === 'youtube') return '<img class="brand-art art-youtube" src="art/youtube.png" alt="YouTube">';
    if (k === 'netflix') return '<img class="brand-art art-netflix" src="art/netflix.png" alt="넷플릭스">';
    if (k === 'coupang') return '<img class="brand-art art-coupang" src="art/coupang.webp" alt="쿠팡플레이">';
    if (k === 'plex') return '<img class="brand-art art-plex" src="art/plex.png" alt="Plex">';
    return (
      '<span class="myvideo-art">' +
      '<img class="nas-photo" src="art/nas.png" alt="DS923+">' +
      '<span class="mv-copy"><strong class="mv-title">My Video</strong><em class="mv-sub">DS923+</em></span>' +
      '</span>'
    );
  }
  function badgeMarkup(k, unavailable) {
    if (unavailable) return '<small class="missing-note">설치 확인</small>';
    var st = targetStatus(state, k);
    if (st === 'offline') return '<span class="badge offline">' + icon.WifiOff + '</span>';
    if (st === 'approved') return '<span class="badge approved">' + icon.CircleCheck + '</span>';
    if (st === 'control-blocked') return '<span class="badge offline">' + icon.CircleAlert + '</span>';
    if (st === 'requested') return '<span class="badge waiting">' + icon.Hourglass + '</span>';
    if (st === 'denied') return '<span class="badge denied">' + icon.Ban + '</span>';
    return '<span class="badge locked">' + icon.LockKeyhole + '</span>';
  }
  function getChannel(k) {
    for (var i = 0; i < firstRow.length; i++) if (firstRow[i].key === k) return firstRow[i];
    return null;
  }
  function preview(k) {
    var item = getChannel(k);
    if (!item || !el('highlight')) return;
    chosen = k;
    var d = state,
      title = item.name,
      note = '',
      action = '시청 요청하기',
      sym = 'LockKeyhole',
      cls = 'enter';
    var st = targetStatus(d, k);
    offlinePreview = offline;
    if (offline) {
      note = '관리 서버 연결이 끊겨 실행할 수 없어요. 자동 재연결을 기다리는 중입니다.';
      action = '다시 연결 확인';
      sym = 'WifiOff';
      cls = 'enter blocked';
    } else if (!item.id) {
      note = 'TV에서 앱 설치와 연결 상태를 확인하세요.';
      action = '다시 확인';
      sym = 'CircleAlert';
    } else if (k === 'nas' && !d.folder) {
      note = '관리 화면에서 영상 폴더를 먼저 선택하세요.';
      action = '폴더 설정 필요';
      sym = 'FolderClosed';
      cls = 'enter blocked';
    } else if (st === 'restricted') {
      note = '지금은 영상을 시청할 수 없어요.';
      action = d.reason;
      sym = 'LockKeyhole';
      cls = 'enter blocked';
    } else if (st === 'pending') {
      note = '이전 시청 종료를 확인하고 있어요.';
      action = '종료 확인 중';
      sym = 'Hourglass';
      cls = 'enter waiting';
    } else if (st === 'control-blocked') {
      note = model + ' 제어 가능 및 전경 확인 상태에서만 앱 실행과 재생을 허용합니다.';
      action = '제어 확인 필요';
      sym = 'CircleAlert';
      cls = 'enter blocked';
    } else if (st === 'approved') {
      note =
        (k === 'nas' ? 'NAS  ·  ' + safe(d.folder) + '  ·  ' : '') +
        '남은 통합 시간  <strong id="remain">' +
        time(d.left) +
        '</strong>';
      if (d.parentMode) note = '부모 모드  ·  시간 제한 없음';
      action = k === 'nas' ? 'My Video 보기' : title + ' 열기';
      sym = k === 'nas' ? 'FolderClosed' : 'Play';
    } else if (st === 'denied') {
      note = '부모님이 이번 ' + safe(title) + ' 시청 요청을 거절했어요.';
      action = '승인 거절됨';
      sym = 'Ban';
      cls = 'enter blocked';
    } else if (st === 'requested') {
      note = launchIntent && launchIntent.target === k
        ? '부모님이 승인하면 ' + safe(title) + ' 화면이 자동으로 열려요.'
        : 'TV 시청 승인 대기 중입니다. 보고 싶은 앱을 선택하세요.';
      action = '승인 대기 중';
      sym = 'Hourglass';
      cls = 'enter waiting';
    } else {
      note = '한 번 승인받으면 모든 앱을 같은 시간 안에서 볼 수 있어요.';
      action = '시청 요청하기';
      sym = 'LockKeyhole';
    }
    el('selectedName').textContent = title;
    el('selectedNote').innerHTML = note;
    var cta = el('highlight');
    cta.innerHTML = icon[sym] + safe(action);
    cta.className = cls;
    var options = page.querySelectorAll('.channel');
    for (var i = 0; i < options.length; i++)
      options[i].setAttribute('aria-pressed', options[i].getAttribute('data-v') === k ? 'true' : 'false');
  }
  function home(preferFocus) {
    if (screen !== 'home') listSeq++;
    if (!state) return reconnectView(lastError);
    var channels = Services.rows(
      state.device ? state.device.apps : state.favorites,
      state.favorites,
      state.youtubeId
    );
    firstRow = channels.main.concat([{ key: 'nas', name: 'My Video', id: 'nas' }]);
    if (!chosen || !getChannel(chosen)) chosen = firstRow[0].key;
    var html =
      '<section class="spot"><h1 id="selectedName"></h1><p id="selectedNote"></p>' +
      '<button id="highlight" data-op="enter" data-v=""></button></section>' +
      '<section class="shelf"><h2>내 앱</h2><div class="dock">';
    firstRow.forEach(function (item) {
      var k = item.key,
        unavailable = !item.id;
      html +=
        '<button class="channel ' +
        k +
        (unavailable ? ' missing' : '') +
        '" data-op="channel" data-v="' +
        k +
        '" aria-label="' +
        safe(item.name) +
        (unavailable ? ' 설치 확인 필요' : '') +
        '">' +
        artMarkup(k) +
        badgeMarkup(k, unavailable) +
        '</button>';
    });
    html +=
      '</div></section><section class="shortcuts"><h2>바로가기<span class="hold-note">' +
      (state.parentMode ? '부모 모드  ·  시간 제한 없음' : 'OK 2초 길게  ·  부모 모드') +
      '</span></h2><div class="quick">' + requestButtons() +
      (c2 ? '' : quick('LayoutGrid', '즐겨찾기', 'apps')) +
      quick('Settings', '연결 설정', 'setup') +
      btn('<i>' + icon.House + '</i>LG 홈', 'lg', '', 'shortcut home-link') +
      '</div></section>';
    show('home', html, preferFocus);
    preview(chosen);
    countdown();
  }
  var holdTimer, held, keyboardHold, ignoreClickUntil = 0, pinValue = '', pinBusy = false, pinTimeout;
  var pickMinutes = 30, requestedAt = 0, deadline = 0;
  function remainingText(d) {
    return d.parentMode ? '부모 모드 · 무제한' : '남은 시간 ' + time(d.left);
  }
  function countdown() {
    var req = state && state.requests && state.requests[0];
    if (!req) { requestedAt = 0; return; }
    if (requestedAt !== req.at) {
      requestedAt = req.at;
      deadline = Date.now() + Math.max(0, 60000 - ((state.now || req.at) - req.at));
    }
    var seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    if (el('expiryText')) el('expiryText').textContent = seconds + '초';
    if (!seconds && !document.hidden && screen !== 'setup' && !offline && !expiryCheck) {
      expiryCheck = true;
      sync();
      setTimeout(function () { expiryCheck = false; }, 1500);
    }
  }
  var expiryCheck = false;
  setInterval(countdown, 500);
  function requestButtons() {
    if (state.parentMode) return quick('LockKeyhole', '부모 모드 종료', 'exitParent');
    var req = state.requests && state.requests[0];
    if (req) return btn(icon.Hourglass + (req.kind === 'extend' ? '추가 요청' : 'TV 시청') +
      (req.minutes ? ' ' + req.minutes + '분' : '') + ' 승인 대기 · <span id="expiryText"></span>', 'waiting', '', 'shortcut waiting-time');
    if (state.credit) return quick('Clock3', state.extraMinutes ?
      '시간 추가 요청  +' + state.extraMinutes + '분' : '남은 시간 ' + time(state.left), 'time');
    return btn('<i>' + icon.Clock3 + '</i>1시간 요청','duration','60','shortcut duration') +
      btn('<i>' + icon.Clock3 + '</i>30분 요청','duration','30','shortcut duration') +
      btn('<i>' + icon.SlidersHorizontal + '</i>기타','otherTime','','shortcut custom-time');
  }
  var requestChoice = null, sendingTime = false;
  function requestDuration(minutes) {
    if (sendingTime) return;
    if (offline || !canControlTv(state)) return flash('TV 연결 및 현재 화면을 확인하세요.');
    if (state.reason || state.pending || state.asked || state.parentMode || state.credit) {
      requestChoice = null;
      home();
      return flash(state.reason || '이미 요청했거나 시청 중입니다.');
    }
    if (state.maxMinutes != null && minutes > state.maxMinutes)
      return flash('지금 요청할 수 있는 시간은 최대 ' + state.maxMinutes + '분이에요.');
    cancelLaunch();
    var choice = requestChoice, selected = getChannel(chosen), seq = durationSeq;
    var target = choice ? choice.target : 'tv';
    sendingTime = true;
    api('request', {target:target, minutes:minutes}, function (d) {
      sendingTime = false;
      if (document.hidden || seq !== durationSeq ||
          (screen !== 'chooseTime' && screen !== 'duration' && screen !== 'home')) return;
      var request = d.requests && d.requests[0];
      state = d;
      requestChoice = null;
      if (choice && choice.origin === 'apps') moreApps();
      else home({op:'waiting',v:''});
      if (!request || request.kind === 'extend' || request.target !== target ||
          (request.minutes != null && request.minutes !== minutes))
        return flash('먼저 보낸 요청을 확인해 주세요.');
      if (nativeApp && (choice || (selected && selected.id && (selected.key !== 'nas' || d.folder)))) {
        launchIntent = {target:choice ? choice.target : selected.key,screen:screen,
          run:choice ? choice.run : function (fresh) { runChannel(selected,fresh); }};
        checkLaunch(launchIntent,d);
        if (screen === 'home') preview(chosen);
      }
      flash('TV 시청 ' + minutes + '분을 요청했어요.');
    }, function (msg) {
      sendingTime = false;
      if (seq === durationSeq) flash(msg);
    });
  }
  function durationPicker() {
    if (state.maxMinutes != null && state.maxMinutes < 5) return flash('오늘 요청할 수 있는 시간이 5분 미만이에요.');
    pickMinutes = 30;
    show('duration', '<section class="picker-panel"><div class="overline">TV 시청 요청</div>' +
      '<h1>얼마나 볼까요?</h1><div class="picker-wheel">' +
      btn('−5분','stepTime','-5') + '<div><strong id="chosenTime"></strong><div class="time-rail"><i></i></div></div>' +
      btn('+5분','stepTime','5') + '</div><p>◀ ▼  5분 빼기　 ·　 ▲ ▶  5분 더하기　 ·　 OK  요청</p>' +
      btn('요청 보내기','sendTime','','primary') + '</section>', {op:'sendTime',v:''});
    adjustDuration(0);
  }
  function adjustDuration(delta) {
    var max = Math.floor((state.maxMinutes == null ? 1440 : state.maxMinutes) / 5) * 5;
    if (max < 5) { home(); return flash('남은 한도가 5분 미만이에요.'); }
    pickMinutes = Math.max(5, Math.min(max, pickMinutes + delta));
    el('chosenTime').textContent = (pickMinutes >= 60 ? Math.floor(pickMinutes / 60) + '시간 ' : '') +
      (pickMinutes % 60 ? pickMinutes % 60 + '분' : '');
    page.querySelector('.time-rail i').style.width = (100 * pickMinutes / max) + '%';
    page.querySelector('[data-op=sendTime]').focus();
  }
  function clearHold() {
    clearTimeout(holdTimer);
    if (held) held.classList.remove('holding');
    held = null;
  }
  function clearPin() {
    pinSeq++;
    pinTarget = null;
    pinBusy = false;
    pinValue = '';
    clearTimeout(pinTimeout);
    if (el('dots')) el('dots').textContent = '';
  }
  function beginHold(button, keyboard) {
    if (held || screen !== 'home' || playing || !button) return;
    held = button;
    keyboardHold = keyboard;
    held.classList.add('holding');
    holdTimer = setTimeout(function () {
      if (screen !== 'home' || !held || !page.contains(held) || document.hidden || (keyboardHold && held !== document.activeElement)) return clearHold();
      var action = held.getAttribute('data-op');
      var target = action === 'channel' ? held.getAttribute('data-v') : action === 'enter' ? chosen : '';
      clearHold();
      ignoreClickUntil = Date.now() + 350;
      if (state.parentMode) return flash('이미 부모 모드입니다.');
      if (!nativeApp || offline || !canControlTv(state) || state.app !== 'nas')
        return flash('연결된 TV의 MyTV 홈에서만 사용할 수 있습니다.');
      clearPin();
      pinTarget = target && getChannel(target);
      show('pin', '<section class="picker-panel pin-panel">' + icon.LockKeyhole +
        '<h1>부모 모드</h1><p>리모컨 숫자 버튼으로 PIN 네 자리를 입력하세요.</p>' +
        '<div id="dots" aria-label="PIN 입력"></div><p id="pinError">뒤로  ·  취소</p></section>');
      pinTimeout = setTimeout(function () { if (screen === 'pin') back(); }, 30000);
    }, 2000);
  }
  document.addEventListener('keyup', function (e) {
    if (e.keyCode !== 13 || !held || !keyboardHold) return;
    var old = held;
    clearHold();
    if (screen === 'home' && !document.hidden && old === document.activeElement) old.click();
  });
  page.addEventListener('mousedown', function (e) {
    var b = e.target;
    while (b && b !== page && b.tagName !== 'BUTTON') b = b.parentNode;
    if (b && b !== page && e.button === 0) beginHold(b, false);
  });
  document.addEventListener('mouseup', function () { if (!keyboardHold) clearHold(); });
  window.addEventListener('blur', clearHold);
  function inputDigit(n) {
    if (pinBusy) return;
    pinValue += String(n);
    el('dots').textContent = '****'.slice(0, pinValue.length);
    if (pinValue.length !== 4) return;
    pinBusy = true;
    var seq = pinSeq, selected = pinTarget;
    api('parentMode', {enabled:true, pin:pinValue}, function (d) {
      if (seq !== pinSeq || document.hidden || screen !== 'pin') return;
      pinBusy = false;
      clearPin();
      state = d;
      home();
      flash('부모 모드 · 시간 제한 없음');
      if (selected && selected.id && d.parentMode) runChannel(selected,d);
    }, function (msg) {
      if (seq !== pinSeq) return;
      pinBusy = false;
      if (screen !== 'pin') return;
      el('dots').textContent = '';
      el('pinError').textContent = msg;
    });
    pinValue = '';
  }
  function endParent() {
    api('parentMode', {enabled:false}, function (d) {
      state = d;
      home();
      flash('부모 모드를 종료했습니다.');
    });
  }
  function quick(sym, title, op) {
    return btn('<i>' + icon[sym] + '</i>' + title + icon.ChevronRight, op, '', 'shortcut');
  }
  function statusSubtitle(target, kindLabel) {
    var st = targetStatus(state, target);
    if (st === 'offline') return '연결 끊김 · 실행 불가';
    if (st === 'approved' && state.parentMode) return kindLabel + ' · 부모 모드';
    if (st === 'approved') return kindLabel + ' · 승인됨 (' + time(state.left) + ')';
    if (st === 'control-blocked') return kindLabel + ' · ' + model + ' 제어 확인 필요';
    if (st === 'requested') return kindLabel + ' · 승인 대기 중';
    if (st === 'denied') return kindLabel + ' · 승인 거절됨';
    if (st === 'restricted') return kindLabel + ' · ' + state.reason;
    if (st === 'pending') return kindLabel + ' · 종료 확인 중';
    return kindLabel + ' · 눌러서 승인 요청';
  }
  function moreApps() {
    var d = state,
      rows = Services.rows(d.device ? d.device.apps : d.favorites, d.favorites, d.youtubeId);
    var h =
      '<h1>즐겨찾기</h1><div class="subbar">' +
      btn(icon.ArrowLeft + ' 돌아가기', 'home') +
      (d.credit && d.left ? '<span class="pill">남은 시간 ' + time(d.left) + '</span>' : '') +
      '</div><div class="tiles">';
    rows.more.forEach(function (item) {
      var target = 'app:' + item.id;
      var st = targetStatus(d, target);
      h += tile(item.name, statusSubtitle(target, 'TV 앱'), 'app', item.id, st);
    });
    d.books.forEach(function (b) {
      var target = 'web:' + b.url;
      var st = targetStatus(d, target);
      h += tile(b.name, statusSubtitle(target, '웹 바로가기'), 'web', b.url, 'blue ' + st);
    });
    show('apps', h + '</div><p>즐겨찾기 앱과 웹 바로가기도 최초 실행 전 부모님 승인이 필요합니다.</p>');
  }
  // A one-shot intent belongs to this visible launcher and this particular TV request.
  var launchIntent = null, launchTimer, pinTarget = null, pinSeq = 0, durationSeq = 0;
  function cancelLaunch() {
    clearTimeout(launchTimer);
    durationSeq++;
    launchIntent = null;
  }
  function checkLaunch(intent, d) {
    if (document.hidden || offline || screen !== intent.screen || !canControlTv(d) || d.app !== 'nas' ||
        d.reason || d.pending || inList(d.denied, intent.target)) return cancelLaunch();
    var rows = d.requests || [];
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].kind === 'extend' || (rows[i].kind !== 'watch' && rows[i].target !== intent.target)) continue;
      if (!rows[i].at || (intent.at && intent.at !== rows[i].at)) return cancelLaunch();
      intent.at = rows[i].at;
      clearTimeout(launchTimer);
      launchTimer = setTimeout(function () {
        if (intent === launchIntent && !document.hidden) sync();
      }, 300);
      return;
    }
    cancelLaunch();
    if (intent.at && (!d.now || d.now < intent.at + 60000) &&
        !d.parentMode && targetApproved(d, intent.target)) intent.run(d);
  }
  function openTarget(target, name, onApproved) {
    if (launchIntent && launchIntent.target === target && !targetApproved(state, target))
      return flash('부모님의 ' + name + ' 승인을 기다리고 있어요.');
    cancelLaunch();
    if (c2 && !canControlTv(state)) return flash('48C2 테스트 서버 연결과 현재 화면을 확인하세요.');
    if (offline) {
      sync(true);
      return flash('관리 서버에 연결한 뒤 다시 시도하세요.');
    }
    var st = targetStatus(state, target);
    if (st === 'restricted') return flash(state.reason);
    if (st === 'pending') return flash('종료 확인 중입니다. 잠시 후 다시 시도하세요.');
    if (st === 'control-blocked')
      return flash(model + ' 제어 가능 및 전경 확인 상태에서만 실행할 수 있습니다.');
    if (st === 'denied') return flash('부모님이 ' + name + ' 요청을 거절했어요.');
    if (st === 'requested') {
      if (nativeApp) {
        launchIntent = { target: target, screen: screen, run: onApproved };
        checkLaunch(launchIntent, state);
        if (screen === 'home') preview(chosen);
      }
      return flash('TV 시청 승인 대기 중 · ' + name);
    }
    if (st === 'unapproved') {
      var origin = screen;
      show('chooseTime', '<section class="picker-panel request-choice"><div class="overline">' +
        safe(name) + ' · TV 시청 요청</div><h1>얼마나 볼까요?</h1>' +
        '<p>승인받은 시간은 모든 앱에서 함께 사용해요.</p><div class="time-options">' +
        btn('<b>1시간</b>60분 요청','duration','60') +
        btn('<b>30분</b>30분 요청','duration','30') +
        btn('<b>기타</b>5분 단위로 선택','otherTime') +
        (c2 ? btn('<b>1분</b>시험용','duration','1') : '') +
        '</div><p>' + (state.maxMinutes != null ? '지금 최대 ' + state.maxMinutes + '분까지 요청 가능　·　' : '') +
        '↩ 취소</p></section>', {op:'duration',v:'30'});
      requestChoice = {target:target,origin:origin,run:onApproved};
      return;
    }
    api(
      'state',
      {},
      function (d) {
        state = d;
        if (!targetApproved(d, target) || !canControlTv(d)) {
          if (screen === 'apps') moreApps();
          else home();
          return flash(
            !canControlTv(d)
              ? model + ' 제어 가능 및 전경 확인 상태에서만 실행할 수 있습니다.'
              : d.reason || '승인 상태 또는 남은 시간이 변경됐습니다.'
          );
        }
        onApproved(d);
      },
      function (msg) {
        flash(msg);
      }
    );
  }
  function openChannel(k) {
    if (launchIntent && launchIntent.target !== k) cancelLaunch();
    var selected = getChannel(k);
    if (!selected) return;
    Horizon.select(k);
    if (offline) {
      sync(true);
      return flash('관리 서버에 연결할 수 없어 실행을 차단했습니다.');
    }
    if (!selected.id) {
      sync(true);
      return flash('TV 연결과 설치 목록을 다시 확인합니다.');
    }
    if (k === 'nas' && !state.folder) {
      return flash('관리 화면에서 영상 폴더를 먼저 선택하세요.');
    }
    openTarget(k, selected.name, function (d) { runChannel(selected,d); });
  }
  function runChannel(selected,d) {
      var k = selected.key;
      if (screen !== 'home' || document.hidden || offline || !targetApproved(d,k) || !canControlTv(d)) return;
      if (k === 'nas') {
        if (!d.folder) return flash('관리 화면에서 영상 폴더를 먼저 선택하세요.');
        if (d.demo) api('sim', { app: 'nas' });
        browse('');
        return;
      }
      var list = d.device ? d.device.apps : d.favorites;
      var item = list.filter(function (x) {
        return x.id === selected.id && Services.kind(x, d.youtubeId) === k;
      })[0];
      if (!item) {
        home();
        return flash('TV 설치 목록에서 앱을 찾을 수 없습니다.');
      }
      startApp(item.id, selected.name);
  }
  function startApp(id, name) {
    if (offline) return flash('관리 서버 연결이 끊겨 실행할 수 없습니다.');
    if (state.demo) {
      return api('remote', { launch: id }, function (d) {
        state = d;
        flash('가상 TV · ' + name + ' 실행');
        if (screen === 'home') home();
        else if (screen === 'apps') moreApps();
      });
    }
    launch(id);
  }
  page.addEventListener(
    'focus',
    function (e) {
      if (screen === 'home' && e.target.getAttribute('data-op') === 'channel') {
        var key = e.target.getAttribute('data-v');
        preview(key);
        if (!restoring) Horizon.select(key);
      }
    },
    true
  );
  // A rerender under a stationary Magic Remote pointer can fire mouseover and steal D-pad focus.
  var lastX, lastY;
  page.addEventListener('mousemove', function (e) {
    if (e.clientX === lastX && e.clientY === lastY) return;
    lastX = e.clientX;
    lastY = e.clientY;
    if (screen !== 'home' && screen !== 'folder') return;
    var b = e.target;
    while (b && b !== page && b.tagName !== 'BUTTON') b = b.parentNode;
    if (screen === 'folder') {
      if (b && (b.classList.contains('collection') || b.classList.contains('title-item')) && b !== document.activeElement) b.focus();
      return;
    }
    if (b && b !== page && b.getAttribute('data-op') === 'channel') {
      if (b !== document.activeElement) b.focus();
      else if (document.body.getAttribute('data-theme') === 'ambient') Horizon.select(chosen);
    }
  });
  function launch(id, params) {
    if (c2 && id !== 'com.webos.app.home') {
      var kind = Services.c2Kind(id);
      if (!kind || params || !canControlTv(state) || !targetApproved(state, kind) ||
          !state.favorites.some(function (item) { return item.id === id; })) {
        return flash('48C2에서 확인한 승인 앱만 열 수 있습니다.');
      }
    }
    if (!nativeApp || !window.webOS || !webOS.service) {
      flash('설치된 TV에서 실행할 수 있습니다.');
      return;
    }
    if (offline || !canControlTv(state) || (c2 && id === 'com.webos.app.home' && (params || screen !== 'home'))) {
      flash(
        id === 'com.webos.app.home'
          ? '관찰 전용 또는 연결 끊김 상태입니다. 리모컨의 홈 버튼으로 LG 홈으로 이동하세요.'
          : model + ' 제어 가능 및 전경 확인 상태에서만 실행할 수 있습니다.'
      );
      return;
    }
    webOS.service.request('luna://com.webos.applicationManager', {
      method: 'launch',
      parameters: { id: id, params: params || {} },
      onFailure: function () {
        flash(id === 'com.webos.app.home' ? '리모컨의 홈 버튼을 눌러 LG 홈을 여세요.' :
          '이 TV에서 실행할 수 없습니다. 홈 버튼으로 돌아가세요.');
      },
    });
  }
  var sortTypes = ['이름순', '이름 역순', '최신순', '오래된순', '용량순', '이어보기순', '최근 추가순'];
  var sortIndex = Math.max(0, sortTypes.indexOf(localStorage.getItem('video-sort')));
  var libraryPage = 0, listSeq = 0, pageSize = 24;
  // Keep stable NAS IDs for navigation and playback. Only listed directories get a cover.
  var movieRoot = '21.MOVIE', collectorRoot = movieRoot + '/Collection (소장용)';
  var movieShelves = Object.create(null);
  function addShelf(parent, entries) {
    movieShelves[parent] = entries.map(function (entry) {
      return {id:parent + '/' + entry[0], art:entry.slice(1)};
    });
  }
  addShelf(movieRoot, [
    ['New Movie','cinematic releases nw','최신영화','NEW RELEASES'],
    ['Old Movie','cinematic releases ne','올드무비','RETRO MOVIES'],
    ['KOR Movie','cinematic releases sw','한국영화','KOREAN CINEMA'],
    ['Eastern Movie','cinematic releases se','동양영화','ASIAN CINEMA'],
    ['Collection (소장용)','cinematic collector nw','소장용영화','COLLECTION']
  ]);
  addShelf(collectorRoot, [
    ['Western','cinematic collector ne','서양','WESTERN CINEMA'],
    ['Korean','cinematic collector sw','한국','KOREAN CINEMA'],
    ['Eastern','cinematic collector se','동양','ASIAN CINEMA'],
    ['Classic','cinematic cinema nw','고전','CLASSICS'],
    ['Series','cinematic cinema ne','시리즈','FILM SERIES'],
    ['Animation','cinematic cinema sw','애니메이션','ANIMATION']
  ]);
  function shelfRank(shelf, id) {
    for (var i = 0; i < shelf.length; i++) if (shelf[i].id === id) return i;
    return shelf.length;
  }
  function shelfArt(id) {
    var parent = id.slice(0,id.lastIndexOf('/')), shelf = movieShelves[parent];
    if (!shelf) return null;
    var item = shelf[shelfRank(shelf,id)];
    return item ? item.art : null;
  }
  // Only the artwork folders participate. Never persist file names or stream URLs.
  var recentCovers = [];
  try {
    var savedCovers = JSON.parse(localStorage.getItem('video-recent-covers') || '[]');
    if (Array.isArray(savedCovers)) recentCovers = savedCovers.filter(function (id) {
      return typeof id === 'string' && id && (id.indexOf('/') < 0 || shelfArt(id));
    }).slice(0,32);
  } catch (_) {}
  function rememberCovers() {
    if (!playing || !playConfirmed || video.paused || video.readyState < 2 || document.hidden) return;
    var parts = playing.split('/'), ids = [], path = '';
    for (var i = 0; i < parts.length - 1 && i < 3; i++) {
      path += (i ? '/' : '') + parts[i];
      if (i && !shelfArt(path)) break;
      ids.push(path);
    }
    var next = ids.concat(recentCovers.filter(function (id) {return ids.indexOf(id) < 0;})).slice(0,32);
    if (JSON.stringify(next) === JSON.stringify(recentCovers)) return;
    recentCovers = next;
    try { localStorage.setItem('video-recent-covers',JSON.stringify(next)); } catch (_) {}
  }
  function recentRank(id) {
    var i = recentCovers.indexOf(id);
    return i < 0 ? recentCovers.length : i;
  }
  function movieCrumb(path) {
    var parts = path.split('/'), id = parts[0], labels = ['영화'];
    for (var i = 1; i < parts.length; i++) {
      id += '/' + parts[i];
      var art = shelfArt(id);
      labels.push(art ? art[1] : parts[i]);
    }
    return labels.join('　/　');
  }
  function collection(x) {
    var parts = x.id.split('/'), key = parts[0];
    if (key === movieRoot && parts.length > 1) {
      var selected = shelfArt(parts.slice(0,3).join('/')) || shelfArt(parts.slice(0,2).join('/'));
      if (selected) return selected;
    }
    if (/한국\s*드라마|k[-_. ]?drama/i.test(key)) return ['korea', '국내 드라마', 'K-DRAMA'];
    if (/해외\s*드라마|drama|series/i.test(key)) return ['world', '해외 드라마', 'GLOBAL TV'];
    if (/movie|영화/i.test(key)) return ['film', '영화', 'MOVIES'];
    if (/tv|예능|방송/i.test(key)) return ['television', 'TV 예능', 'ENTERTAINMENT'];
    return ['other', x.name, 'FOLDER'];
  }
  function fileBytes(size) {
    return size >= 1073741824 ? (size / 1073741824).toFixed(1) + ' GB' : Math.max(1, Math.round(size / 1048576)) + ' MB';
  }
  // The NAS path is the identity for both views. Display names never enter the playback API.
  var titleView = localStorage.getItem('video-view') === 'list' ? 'list' : 'poster';
  var titleIndex = 0, titleSize = 6, drawerOrigin = null, heroTimer = 0;
  function titleDetails(item) {
    var m = item.movie || {}, name = item.name, raw = item.folder ? name : name.replace(/\.[^./]+$/, '');
    var year = raw.match(/(?:^|[\s._[(])((?:19|20)\d\d)(?=[\s._\])]|$)/);
    var resolution = raw.match(/(?:^|[\s._\[(])(2160p|1080p|720p|4k|uhd)(?:[\s._\])]|$)/i);
    var label = raw.replace(/[\s._\[(]+(?:2160p|1080[pi]|720p|4k|uhd|blu[- ]?ray|bdrip|web[ .-]?dl|webrip|x26[45]|hevc|hdtv|hdr10|remux|dvdrip)(?:$|[.\s_\])+-]).*$/i,'');
    if (year && year.index > 0) label = label.replace(/[\s._-]*[([]?(?:19|20)\d\d[)\]]?\s*$/,'');
    if (!item.folder) label = label.replace(/_/g,' ').replace(/([^0-9])\.(?=\S)/g,'$1 ');
    label = label.replace(/^\s+|\s+$/g,'').replace(/\s+/g,' ') || raw;
    var seconds = Math.floor(Number(m.duration || item.lengthHint) || 0);
    var minutes = Math.round(seconds / 60), tags = [];
    if (m.year || (year && year.index > 0)) tags.push(m.year || year[1]);
    if (m.genre) tags.push(m.genre);
    if (!item.folder && minutes) tags.push((minutes >= 60 ? Math.floor(minutes / 60) + '시간 ' : '') + (minutes%60 ? minutes%60+'분' : ''));
    if (!item.folder && resolution) tags.push(/2160|4k|uhd/i.test(resolution[1]) ? '4K' : resolution[1]);
    if (!item.folder) tags.push(name.split('.').pop().toUpperCase(), fileBytes(item.size));
    if (item.folder) tags.push('폴더');
    return {
      addedAt:Number(m.addedAt || item.addedAt || item.modified) || 0,
      title:m.title || label, tags:tags.join('   ·   '), seconds:seconds,
      year:m.year || (year && year.index > 0 ? year[1] : ''),
      description:m.overview || '', date:item.modified ? new Date(item.modified+32400000).toISOString().slice(0,10) : ''
    };
  }
  function progressBar(x) {
    var seconds = x.display.seconds;
    if (!seconds || !(x.position >= 5)) return '';
    var pct = Math.min(100,Math.max(0,100*x.position/seconds));
    return '<span class="seen-bar"><i style="width:'+pct.toFixed(1)+'%"></i></span>';
  }
  function titleFocus(index) {
    var item = files[index];
    return item ? {op:item.folder ? 'folder' : 'pickVideo',v:item.id} : null;
  }
  function currentTitle() {
    return el('titles') ? titleFocus(titleIndex) : null;
  }
  function titlePath() {
    if (!folder) return 'My Video';
    if (folder.split('/')[0] === movieRoot) return movieCrumb(folder);
    var parts = folder.split('/');
    parts[0] = collection({id:parts[0],name:parts[0]})[1];
    return parts.join('　/　');
  }
  // Optional artwork and refreshes must not interrupt playback or mark the TV offline.
  function canLoadArtwork() {
    return nativeApp && key && !offline && !document.hidden && !playing && !playStarting &&
      canControlTv(state) && targetApproved(state,'nas');
  }
  function backgroundMedia(payload, done) {
    if (!canLoadArtwork()) return;
    var x = new XMLHttpRequest(), seq = listSeq;
    x.open('POST',server+'/api/media',true);
    x.timeout = 6500;
    x.setRequestHeader('Content-Type','application/json');
    x.setRequestHeader('X-OnAir','1');
    x.setRequestHeader('X-TV',key);
    x.onload = function () {
      if (x.status !== 200 || seq !== listSeq || !canLoadArtwork()) return;
      var response;
      try { response = JSON.parse(x.responseText); } catch (ignore) { return; }
      done(response);
    };
    x.send(JSON.stringify(payload));
  }
  function requestImage(node,item,kind) {
    if (!node || !item || !item.movie || !item.movie[kind]) return;
    var id = item.id, seq = listSeq;
    backgroundMedia({tv:true,path:id,artwork:kind}, function (res) {
      if (!page.contains(node) || node.getAttribute('data-path') !== id) return;
      var src = res.image;
      if (typeof src === 'string' && src.indexOf('data:image/jpeg;base64,') === 0) {
        var img = new Image();
        img.alt = '';
        img.onload = function () {
          if (seq !== listSeq || !canLoadArtwork() || !page.contains(node) || node.getAttribute('data-path') !== id) return;
          node.classList.add('has-picture');
          node.appendChild(img);
        };
        img.src = src;
      }
    });
  }
  function refreshTitles() {
    var dir = folder;
    function ready() {
      return dir && dir === folder && screen === 'folder' && !pendingItem && !playing &&
        !playStarting && !resuming && !el('sortLayer') && (!files.length ||
          (el('titles') && document.activeElement && document.activeElement.hasAttribute('data-index')));
    }
    if (!ready()) return;
    backgroundMedia({tv:true,path:dir,details:true},function (res) {
      if (!ready() || !Array.isArray(res.items)) return;
      var previous = Object.create(null), changed = files.length !== res.items.length;
      files.forEach(function (item) { previous[item.id] = item; });
      res.items.forEach(function (item) {
        var old = previous[item.id];
        if (old) item.lengthHint = old.lengthHint;
        if (!old || old.addedAt !== item.addedAt || old.modified !== item.modified || old.size !== item.size || old.folder !== item.folder ||
            old.position !== item.position || JSON.stringify(old.movie) !== JSON.stringify(item.movie)) changed = true;
      });
      if (!changed) return;
      var focus = currentTitle();
      files = res.items;
      renderLibrary(focus);
    });
  }
  if (nativeApp) setInterval(refreshTitles,60000);
  function titlePreview(index) {
    var x = files[index], head = el('titleInfo');
    if (!head || !x || head.getAttribute('data-path') === x.id) return;
    titleIndex = index;
    var d = x.display, resume = x.position >= 5, hint = x.folder ? '폴더 열기' : resume ? '이어보기  '+time(x.position) : '재생';
    var kind = collection({id:x.id,name:x.name})[0];
    if (kind === 'world' || kind === 'korea' || kind === 'other') kind = 'cinematic cinema se';
    head.setAttribute('data-path', x.id);
    head.innerHTML = '<div class="title-back" data-path="'+safe(x.id)+'">' + artwork(kind) + '</div>' +
      '<div class="title-copy"><small>' + safe(titlePath()) + '</small><h2>' + safe(d.title) +
      '</h2><div class="title-meta">' + safe(d.tags) + '</div>' +
      '<p>' + safe(d.description || (d.date ? '수정일  '+d.date : '')) + '</p></div>';
    el('activeHint').textContent = hint;
    el('titleCount').textContent = (index+1)+' / '+files.length;
    clearTimeout(heroTimer);
    var back = head.querySelector('.title-back');
    heroTimer = setTimeout(function () {
      if (page.contains(back) && !playing) requestImage(back,x,'art');
    },120);
  }
  function titleCard(x, index) {
    var d = x.display, playingMark = x.position >= 5;
    var kind = 'print'+ (index%6);
    var badge = x.folder ? icon.FolderClosed : playingMark ? icon.RotateCcw : icon.Play;
    var status = playingMark ? '이어보기 ' + time(x.position) : '';
    var badgeText = x.folder ? '폴더' : status;
    var cover = '<span class="title-image" data-path="'+safe(x.id)+'">' + artwork(kind) +
      '<span class="cover-copy">' + safe(d.title) + '</span></span>';
    var sub = x.folder ? '폴더' : x.name.split('.').pop().toUpperCase()+'　·　'+fileBytes(x.size);
    var html = '<button class="title-item episode' + (x.folder ? ' directory' : '') + '" data-index="' + index +
      '" data-op="' + (x.folder ? 'folder' : 'pickVideo') + '" data-v="' + safe(x.id) +
      '" aria-label="' + safe(d.title+' '+x.name+' '+status) + '">';
    if (titleView === 'poster') {
      html += '<span class="cover-frame">'+cover + (badgeText ? '<span class="title-status">'+badge+safe(badgeText)+'</span>' : '') +
        progressBar(x)+'</span><b>'+safe(d.title)+'</b>';
    } else {
      html += cover+'<span class="line-title"><b>'+safe(d.title)+'</b><small>'+safe(sub)+(d.date?'　·　'+safe(d.date):'')+'</small></span>' +
        '<span class="line-watch">'+safe(status)+progressBar(x)+'</span>'+badge;
    }
    return html+'</button>';
  }
  function renderTitles(focus, resumes) {
    titleSize = titleView === 'poster' ? 6 : 5;
    var i, begin, end;
    titleIndex = 0;
    for (i=0; focus && i<files.length; i++) if (files[i].id === focus.v) { titleIndex=i; break; }
    begin = Math.floor(titleIndex/titleSize)*titleSize;
    end = Math.min(begin+titleSize,files.length);
    var h = '<section id="titles" class="view-'+titleView+'"><div class="cinema-nav title-nav">' +
      btn(icon.ArrowLeft+(folder ? ' 상위 폴더':' 홈'),'back','','nav-back')+
      '<h1 class="my-video"><i>'+icon.Play+'</i>My Video</h1>' +
      (folder ? btn('보관함','videoRoot') : '') +
      (resumes ? btn(icon.RotateCcw+' 이어보기 '+resumes,'jumpResume') : '') +
      '<div id="folderRemain">'+remainingText(state)+'</div>'+
      '<div class="view-switch">'+btn(icon.ListVideo+' 목록','viewVideo','list',titleView==='list'?'chosen':'')+
      btn(icon.LayoutGrid+' 포스터','viewVideo','poster',titleView==='poster'?'chosen':'')+'</div>'+
      btn(icon.ArrowDownWideNarrow+' '+sortTypes[sortIndex],'sortVideo')+'</div>'+
      '<div id="titleInfo" class="shelf-title"></div><div class="title-items">';
    for (i=begin;i<end;i++) h += titleCard(files[i],i);
    h += '</div><div class="title-actions"><span><strong>OK</strong> <span id="activeHint"></span></span>' +
      '<span><strong>1</strong> 보기 전환</span><span><strong>2</strong> 정렬</span>' +
      btn('<strong>0</strong> 상세 정보','detailsVideo','','details-button') +
      '<div class="title-pages">' + (begin ? btn('‹ 이전','titlePage','-1') : '') +
      '<span id="titleCount"></span>'+(end<files.length ? btn('다음 ›','titlePage','1') : '')+'</div></div></section>';
    show('folder',h,titleFocus(titleIndex));
    window.scrollTo(0,0);
    titlePreview(titleIndex);
    var images = page.querySelectorAll('.title-image');
    for (i=0;i<images.length;i++) requestImage(images[i],files[begin+i],'poster');
  }
  function switchView(mode) {
    if (!el('titles')) return;
    var prefer = currentTitle();
    titleView = mode || (titleView === 'poster' ? 'list' : 'poster');
    localStorage.setItem('video-view',titleView);
    renderLibrary(prefer);
  }
  function selectTitle(index) {
    if (index < 0 || index >= files.length) return;
    var next = findFocusable(titleFocus(index));
    if (next) next.focus();
    else renderLibrary(titleFocus(index));
  }
  function shiftPage(delta) {
    var page = Math.floor(titleIndex / titleSize);
    if (page + delta < 0 || (page+delta)*titleSize >= files.length) return;
    selectTitle(Math.min(files.length - 1,titleIndex+delta*titleSize));
  }
  function showDetails(){
    if(playing || playStarting || screen!=='folder' || !el('titles') || !targetApproved(state,'nas'))return;
    var x=files[titleIndex];
    if(!x)return;
    var d=titleDetails(x),m=x.movie||{}, layer=document.createElement('div');
    var added=d.addedAt?new Date(d.addedAt+32400000).toISOString().slice(0,10):'';
    var tags=[d.year,m.genre,d.seconds?Math.round(d.seconds/60)+'분':''].filter(Boolean);
    var facts=[];
    if(x.position>=5)facts.push('이어보기 '+time(x.position));
    if(!x.folder)facts.push(x.name.split('.').pop().toUpperCase(),fileBytes(x.size));
    if(added)facts.push('추가 '+added);
    if(d.date && d.date!==added)facts.push('수정 '+d.date);
    var title=safe(d.title), path=safe(x.id);
    layer.id='detailsLayer';
    layer.innerHTML='<div class="details-art" data-path="'+path+'"></div>'+
      '<section role="dialog" aria-modal="true" aria-labelledby="detailsTitle">'+
      '<div class="details-poster" data-path="'+path+'">'+artwork('print'+(titleIndex%6))+
      '<span>'+title+'</span></div><div class="details-copy">'+
      '<div class="details-path">MY VIDEO　 /　'+safe(titlePath())+'</div>'+
      '<h1 id="detailsTitle">'+title+'</h1>'+
      '<div class="details-tags">'+safe(tags.join('　·　'))+'</div>'+
      '<div class="details-scroll" tabindex="-1"><p>'+safe(d.description||'등록된 줄거리가 없습니다.')+'</p>'+
      '<div class="details-facts">'+safe(facts.join('　·　'))+'</div>'+
      '<div class="details-file">'+safe((x.folder?'폴더　':'파일　')+x.name)+'</div></div>'+
      '<div class="details-actions">'+btn((x.folder?icon.FolderClosed:icon.Play)+(x.folder?' 폴더 열기':x.position>=5?' 이어보기':' 재생'),'detailsPlay')+
      btn('닫기','detailsClose')+'<small>▲ ▼ 스크롤　　0 또는 ↩ 닫기</small></div></div></section>';
    page.appendChild(layer);
    screen='details';
    layer.querySelector('button').focus();
    requestImage(layer.querySelector('.details-poster'),x,'poster');
    requestImage(layer.querySelector('.details-art'),x,'art');
  }
  function closeDetails(start){
    var layer=el('detailsLayer'),x=files[titleIndex];
    if(!layer || screen!=='details')return;
    layer.parentNode.removeChild(layer);
    screen='folder';restoreFocus(currentTitle());
    if(!start || !x || !targetApproved(state,'nas') || !canControlTv(state))return;
    if(x.folder)browse(x.id,null,true);
    else play(x.id,false);
  }
  function detailsKey(e,k){
    e.preventDefault();
    if(k===38 || k===40){
      var box=el('detailsLayer').querySelector('.details-scroll');
      box.scrollTop+=(k===38?-1:1)*Math.max(48,box.clientHeight*.72);
    }else if(k===37 || k===39){
      el('detailsLayer').querySelectorAll('button')[k===37?0:1].focus();
    }else if(!e.repeat && (k===461 || k===27 || k===8 || k===48 || k===96))closeDetails(false);
    else if(!e.repeat && k===13)closeDetails(document.activeElement.getAttribute('data-op')==='detailsPlay');
  }
  function titleKey(k,active) {
    if(k===48 || k===96){showDetails();return true;}
    if (k === 49 || k === 97) { switchView(); return true; }
    if (k === 50 || k === 98) { sortMenu(); return true; }
    if (k === 33 || k === 34) { shiftPage(k === 33 ? -1 : 1); return true; }
    if (k < 37 || k > 40) return false;
    var toolbar = page.querySelectorAll('.title-nav button'), i;
    for (i=0;i<toolbar.length;i++) if (toolbar[i] === active) {
      if (k===40) selectTitle(titleIndex);
      else if (k===37 && i) toolbar[i-1].focus();
      else if (k===39 && i+1<toolbar.length) toolbar[i+1].focus();
      return true;
    }
    if (active && active.getAttribute('data-op') === 'titlePage') {
      selectTitle(titleIndex);
      return true;
    }
    var grid = titleView === 'poster';
    if (k === 38 && (grid || titleIndex%titleSize === 0)) {
      page.querySelector('[data-op="viewVideo"].chosen').focus();
    } else if (grid && k === 40) shiftPage(1);
    else if (!grid && (k===37 || k===39)) shiftPage(k===37 ? -1 : 1);
    else selectTitle(titleIndex + (k===37 || k===38 ? -1 : 1));
    return true;
  }
  function sortMenu() {
    if (screen !== 'folder') return;
    drawerOrigin = currentTitle() || {op:'sortVideo',v:''};
    var layer = document.createElement('div');
    layer.id = 'sortLayer';
    var h = '<aside class="sort-menu" role="dialog" aria-modal="true" aria-label="정렬 기준">' +
      '<div class="overline">MY VIDEO</div><h1>정렬 기준</h1>';
    for (var i=0; i<sortTypes.length; i++)
      h += btn((i === sortIndex ? icon.Check : '') + sortTypes[i], 'setSort',String(i),i===sortIndex?'selected':'');
    layer.innerHTML = h + '<p>OK　적용　　 ←　취소</p></aside>';
    screen = 'sort';
    page.appendChild(layer);
    layer.onclick = function(e) { if (e.target === layer) back(); };
    layer.querySelector('.selected').focus();
  }
  function closeSort(index) {
    var prefer = drawerOrigin;
    drawerOrigin = null;
    var layer = el('sortLayer');
    if (layer) layer.parentNode.removeChild(layer);
    screen = 'folder';
    if (index == null) { restoreFocus(prefer); return; }
    sortIndex = index;
    localStorage.setItem('video-sort', sortTypes[sortIndex]);
    libraryPage = 0;
    renderLibrary(index === 6 ? null : prefer);
  }
  var posters = {
    korea: ['day','nas','twilight','rain','night'],
    world: ['plex','coupang','netflix','youtube','snow']
  };
  function artwork(kind) {
    var images = posters[kind], h = '<span aria-hidden="true" class="cover ' + kind + '">';
    if (images) {
      h += '<span class="fan">';
      for (var p = 0; p < images.length; p++) h += '<img alt="" src="scenes/' + images[p] + '.png">';
      h += '</span>';
    } else if (kind === 'other') h += icon.FolderClosed;
    return h + '</span>';
  }
  function feature(path) {
    var box = el('videoFeature');
    if (!box || box.getAttribute('data-folder') === path) return;
    var art = collection({id:path, name:path});
    box.setAttribute('data-folder',path);
    el('featureArt').innerHTML = artwork(art[0]);
    el('featureType').textContent = art[2];
    el('featureTitle').textContent = art[1];
    box.querySelector('button').setAttribute('data-v',path);
  }
  function renderLibrary(focus) {
    var folders = 0, resumes = 0, i, prefer = focus, x, art, h = '';
    var shelf = movieShelves[folder], featured = 0;
    for (i = 0; i < files.length; i++) {
      if (!files[i].display) files[i].display = titleDetails(files[i]);
    }
    files.sort(function (a, b) {
      if ((sortIndex !== 6 || !folder || shelf) && !!a.folder !== !!b.folder) return a.folder ? -1 : 1;
      if (a.folder && (!folder || shelf)) {
        var ar = shelf ? shelfRank(shelf,a.id) : 0, br = shelf ? shelfRank(shelf,b.id) : 0;
        if (!shelf || (ar < shelf.length && br < shelf.length)) {
          var recent = recentRank(a.id) - recentRank(b.id);
          if (recent) return recent;
        }
        if (ar !== br) return ar - br;
      }
      var diff = [0, 0, (b.modified || 0) - (a.modified || 0), (a.modified || 0) - (b.modified || 0),
        b.size - a.size, Number(b.position >= 5) - Number(a.position >= 5), b.display.addedAt - a.display.addedAt][sortIndex];
      return diff || (sortIndex === 1 ? -1 : 1) * a.display.title.localeCompare(b.display.title, 'ko', {numeric:true});
    });
    for (i = 0; i < files.length; i++) {
      if (files[i].folder) {
        folders++;
        if (!folder || (shelf && shelfRank(shelf,files[i].id) < shelf.length)) featured++;
      }
      else if (files[i].position >= 5) resumes++;
      if (prefer && prefer.v === files[i].id) libraryPage = Math.floor(i / pageSize);
    }
    if (!featured && files.length) return renderTitles(focus,resumes);
    var pages = Math.ceil(files.length / pageSize);
    libraryPage = Math.max(0, Math.min(libraryPage, pages - 1));
    var begin = libraryPage * pageSize, end = Math.min(files.length, begin + pageSize);
    var showcase = featured > begin;
    h += '<div class="cinema-nav">' + btn((folder ? icon.ArrowLeft : icon.House) +
      (folder ? ' 상위 폴더' : ' 홈'), 'back','','nav-back') +
      '<h1 class="my-video"><i>' + icon.Play + '</i>My Video</h1>' +
      (folder ? btn('보관함', 'videoRoot') : '') +
      (resumes ? btn(icon.RotateCcw + ' 이어보기 ' + resumes, 'jumpResume') : '') +
      '<div id="folderRemain">' + remainingText(state) + '</div>' +
      (shelf && featured === files.length ? '' :
        btn(icon.ArrowDownWideNarrow + ' ' + sortTypes[sortIndex], 'sortVideo')) + '</div>';
    if (showcase) {
      h += '<section id="videoFeature"><div id="featureArt"></div><div class="feature-copy">' +
        '<div id="featureType"></div><h1 id="featureTitle"></h1>' +
        btn(icon.FolderOpen + ' 폴더 열기','feature','','open-feature') +
        '</div></section>';
    }
    if (folder && !showcase) {
      art = collection({id:folder,name:folder});
      var parent = folder.split('/').slice(0,-1).join('/');
      var crumb = parent.split('/')[0] === movieRoot ? movieCrumb(parent) : parent;
      var heading = folder.indexOf('/') < 0 || shelfArt(folder) ? art[1] : folder.split('/').pop();
      h += '<div class="shelf-title">' + artwork(art[0]) + '<div><small>' + safe(crumb || 'MY VIDEO') +
        '</small><h1>' + safe(heading) + '</h1>' +
        '<span>폴더 ' + folders + '　·　영상 ' + (files.length-folders) + '</span></div></div>';
    }
    if (showcase) {
      h += '<div class="shelf-label">' + (shelf ? safe(movieCrumb(folder)) : '내 보관함') +
        (recentCovers.indexOf(files[begin].id) >= 0 ? '<small>최근 재생순</small>' : '') +
        '<span>' + icon.HardDrive + ' Synology DS923+</span></div>' +
        '<div class="collections' + (shelf ? ' movie-row count-' + featured : '') + '">';
      for (i = begin; i < Math.min(end,featured); i++) {
        x = files[i];
        art = collection(x);
        h += btn(artwork(art[0]) + '<span class="collection-label">' + safe(art[1]) + icon.ChevronRight + '</span>',
          'folder', x.id, 'collection');
      }
      h += '</div>';
    }
    h += '<div class="episodes">';
    for (i = showcase ? featured : begin; i < end; i++) {
      x = files[i];
      if (x.folder) {
        h += btn('<i>' + icon.FolderClosed + '</i><span><b>' + safe(x.name) + '</b></span>' +
          icon.ChevronRight,'folder',x.id,'episode directory');
        continue;
      }
      h += btn('<i>' + (x.position >= 5 ? icon.RotateCcw : icon.Play) + '</i><span><b>' + safe(x.name) +
        '</b><small>' + safe(x.name.split('.').pop().toUpperCase()) + '　·　' + fileBytes(x.size) +
        (x.modified ? '　·　' + new Date(x.modified + 32400000).toISOString().slice(0, 10) : '') +
        '</small></span>' + (x.position >= 5 ? '<em>이어보기　' + time(x.position) + '</em>' : '') + icon.ChevronRight,
        'pickVideo', x.id, 'episode');
    }
    h += '</div>';
    if (!files.length) h += '<div class="empty-library">' + icon.FolderOpen + '<h2>이 폴더에 재생할 영상이 없어요.</h2></div>';
    if (pages > 1) h += '<div class="library-pages">' +
      (libraryPage ? btn('이전', 'videoPage', '-1') : '') + (libraryPage + 1) + ' / ' + pages +
      (libraryPage + 1 < pages ? btn('다음', 'videoPage', '1') : '') + '</div>';
    h += '<div id="libraryFocus"></div>';
    if (!prefer && files[begin]) prefer = {op:files[begin].folder ? 'folder' : 'pickVideo',v:files[begin].id};
    show('folder', h, prefer);
    if (showcase && !el('videoFeature').getAttribute('data-folder')) feature(files[begin].id);
    if (prefer && prefer.op !== 'sortVideo' && document.activeElement &&
        document.activeElement.getBoundingClientRect().bottom > window.innerHeight * 0.94)
      document.activeElement.scrollIntoView(false);
    if (!libraryPage && (!focus || focus.op === 'sortVideo' || prefer.op === 'folder' && showcase && shelfArt(prefer.v))) window.scrollTo(0,0);
  }
  function folderFocus(path) {
    var parent = path.slice(0, path.lastIndexOf('/'));
    return parent === folder ? {op:'pickVideo',v:path} : {op:'folder',v:parent};
  }
  function browse(dir, preferFocus, clicked) {
    var seq = ++listSeq;
    api('media', {path:dir,tv:true,details:nativeApp}, function (res) {
      if (seq !== listSeq || !targetApproved(state,'nas') || document.hidden) return;
      if (clicked && dir.indexOf('/') >= 0 && !shelfArt(dir) && !movieShelves[dir]) {
        var videos = res.items.filter(function (x) { return !x.folder; });
        var candidates = videos.length === 1 ? videos : videos.filter(function (x) {
          return !x.folder && !/(^|[ ._-])(sample|trailer|teaser|예고편|샘플)([ ._-]|$)/i.test(x.name);
        });
        var nested = res.items.some(function (x) {
          return x.folder && !/^(subs?|subtitles?|자막|한글자막|extras?|bonus|samples?|trailers?|featurettes?|부가영상)$/i.test(x.name);
        });
        if (!nested && candidates.length === 1 && screen === 'folder' && !playing) {
          play(candidates[0].id, false);
          return;
        }
      }
      var previous = files;
      files = res.items;
      if (folder === dir) {
        var lengths = Object.create(null);
        previous.forEach(function (item) { if (item.lengthHint) lengths[item.id] = item.lengthHint; });
        files.forEach(function (item) { item.lengthHint = lengths[item.id]; });
      }
      folder = dir;
      libraryPage = 0;
      renderLibrary(preferFocus);
    }, function (msg) { flash(msg); });
  }
  page.addEventListener('focus', function (e) {
    if (screen === 'folder' && e.target.hasAttribute('data-index') && el('titles'))
      return titlePreview(Number(e.target.getAttribute('data-index')));
    if (screen !== 'folder' || !el('libraryFocus')) return;
    var b = e.target, path = b.getAttribute('data-v') || '';
    if (b.classList.contains('collection')) feature(path);
    el('libraryFocus').textContent = b.classList.contains('episode') ?
      (path.indexOf(movieRoot + '/') === 0 ? movieCrumb(path) : path) : '';
  }, true);
  function openResumeChoice(item) {
    pendingItem = item;
    show(
      'resume',
      '<h1>' +
        safe(item.display.title) +
        '</h1><div class="card-box"><p>이전 재생 위치 ' +
        time(item.position) +
        ' 기록이 있습니다. 어디서부터 재생할까요?</p>' +
        btn(icon.Play + ' 이어보기 (' + time(item.position) + '부터)', 'playResume', item.id, 'primary') +
        btn(icon.RotateCcw + ' 처음부터 보기', 'playFresh', item.id) +
        btn(icon.ArrowLeft + ' 목록으로', 'back') +
        '</div>'
    );
  }
  // Paint text over the video. Native webOS players may ignore a <track src>.
  var subtitleSession;
  function closeCaptions() {
    var a = subtitleSession;
    subtitleSession = null;
    if (a) {
      clearInterval(a.tick);
      if (a.xhr) a.xhr.abort();
      if (a.internal) a.internal.close();
    }
    el('subtitle').textContent = '';
    el('subtitle').hidden = true;
  }
  function parseCaptions(text) {
    function secs(t) {
      var parts = t.replace(',','.').split(':');
      return Number(parts.pop()) + Number(parts.pop())*60 + Number(parts.pop() || 0)*3600;
    }
    var cues = [], lines = text.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').split('\n');
    for (var i=0; i<lines.length; i++) {
      var m = lines[i].match(/^\s*((?:\d+:)?\d+:\d+[.,]\d+)\s*-->\s*((?:\d+:)?\d+:\d+[.,]\d+)/);
      if (!m) continue;
      var content = [];
      while (i+1<lines.length && lines[i+1].trim() && lines[i+1].indexOf('-->')<0) content.push(lines[++i]);
      if (content.length) cues.push({start:secs(m[1]),end:secs(m[2]),text:content.join('\n')});
    }
    return cues.sort(function (a,b) {return a.start-b.start;});
  }
  function showCaptions() {
    var a = subtitleSession;
    if (!a || !playing) return;
    var list = video.textTracks || [], best = -1, j, ts = originalPosition(), label, line = '';
    for (j=0; j<list.length; j++) {
      if (list[j].kind !== 'subtitles' && list[j].kind !== 'captions') continue;
      if (best<0) best = j;
      if (/^(kor|kr|ko)(-|$)/i.test(list[j].language) || /한국|한글|korean/i.test(list[j].label)) {best=j;break;}
    }
    var native = !a.cues.length && !a.internal && best>=0 && a.on;
    for (j=0; j<list.length; j++) {
      if (list[j].kind !== 'subtitles' && list[j].kind !== 'captions') continue;
      var mode = native && j===best ? 'showing' : 'disabled';
      if (list[j].mode !== mode) try { list[j].mode = mode; } catch (ignore) {}
    }
    var cues = a.cues;
    if (a.on && a.internal) cues = a.internal.at(ts);
    if (a.on && cues.length) {
      var lo=0, hi=cues.length;
      while (lo<hi) {
        var mid = (lo+hi)>>1;
        if (cues[mid].start<=ts) lo=mid+1;
        else hi=mid;
      }
      for (j=Math.max(0,lo-5);j<lo;j++) if (cues[j].end>ts) line += (line?'\n':'') + cues[j].text;
    }
    line = line.replace(/<br\s*\/?>/gi,'\n').replace(/<[^>]*>/g,'').replace(/\{\\[^}]*\}/g,'')
      .replace(/\\[Nn]/g,'\n').replace(/&nbsp;/gi,' ').replace(/&lt;/gi,'<').replace(/&gt;/gi,'>')
      .replace(/&quot;/gi,'"').replace(/&amp;/gi,'&').trim().slice(0,520);
    var sub=el('subtitle'), btn=el('subSwitch');
    if (sub.textContent!==line) sub.textContent=line;
    if(sub.hidden!==!line)sub.hidden=!line;
    var placement=hud.className?'':'raised';
    if(sub.className!==placement)sub.className=placement;
    label=!a.on?'자막 끔':a.cues.length?'외부 자막':a.internal||native?'내장 자막':a.pending?'자막 확인 중':'자막 없음';
    if (btn.textContent!==label) btn.textContent=label;
  }
  function startCaptions(item,path) {
    closeCaptions();
    var a=subtitleSession={cues:[],on:true,pending:true};
    function embedded() {
      if (a!==subtitleSession) return;
      a.pending=false;
      var readSubs = /\.mkv$/i.test(path) ? window.MyTvMkv : /\.(mp4|mov|m4v)$/i.test(path) ? window.MyTvMp4 : null;
      if (c2 && readSubs && isLgPlayer()) {
        a.pending=true;
        readSubs(server+item.url,function (reader) {
          if (a!==subtitleSession) {if(reader) reader.close();return;}
          a.internal=reader;
          a.pending=false;
          showCaptions();
        },function () {return a===subtitleSession;});
      }
    }
    if (item.sub) {
      var r=a.xhr=new XMLHttpRequest();
      r.open('GET',server+item.sub,true);
      r.timeout=7500;
      r.onload=function () {
        if (a!==subtitleSession) return;
        a.cues=r.status===200?parseCaptions(r.responseText):[];
        a.pending=false;
        if (!a.cues.length) embedded();
        showCaptions();
      };
      r.onerror=r.ontimeout=embedded;
      r.send();
    } else embedded();
    // The older native player paints its own embedded tracks. When
    // there are no custom cues, avoid rescanning every track six times/s.
    a.tick=setInterval(function(){
      if(c2 || a.cues.length || a.pending || !a.scanned || Date.now()-a.scanned>=900){
        a.scanned=Date.now();showCaptions();
      }
    },c2?110:180);
    showCaptions();
  }
  el('subSwitch').onclick=function () {
    if (!playing || !subtitleSession) return;
    subtitleSession.on=!subtitleSession.on;
    showCaptions();
    showHud(true);
  };
  // Size the video plane itself. Some LG players ignore CSS object-fit:cover.
  var pictureMode = 0, pictureNames = ['화면 맞춤','꽉 채우기','늘이기','확대 135%'];
  function fitPicture() {
    if (!playing) return;
    var box = el('watch'), w = box.clientWidth, h = box.clientHeight;
    var vw = video.videoWidth, vh = video.videoHeight, dw = w, dh = h;
    if (!w || !h) return;
    if (vw && vh && pictureMode !== 2) {
      var scale = pictureMode === 0 ? Math.min(w/vw,h/vh) : Math.max(w/vw,h/vh);
      if (pictureMode === 3) scale *= 1.35;
      dw = Math.round(vw * scale);
      dh = Math.round(vh * scale);
    }
    video.style.width = dw + 'px';
    video.style.height = dh + 'px';
    video.style.left = Math.round((w-dw)/2) + 'px';
    video.style.top = Math.round((h-dh)/2) + 'px';
    video.style.objectFit = pictureMode === 2 ? 'fill' : 'contain';
    el('pictureSwitch').textContent = pictureNames[pictureMode];
  }
  video.addEventListener('loadedmetadata',fitPicture);
  video.addEventListener('resize',fitPicture);
  window.addEventListener('resize',fitPicture);
  el('pictureSwitch').onclick = function () {
    if (!playing) return;
    pictureMode = (pictureMode + 1) % pictureNames.length;
    savePreference();
    fitPicture();
    showHud(true);
  };
  var speed = 10, originalDuration = 0, rates = [10, 11, 12, 13, 14, 15, 20];
  // Preferences are local to this TV. Never persist a token, stream URL or file name.
  var prefName='mytv-video-options-v1', session=null;
  function videoKey(path) {
    var a=5381,b=7,s=server+'\n'+path;
    for(var i=0;i<s.length;i++){
      a=(a*33 ^ s.charCodeAt(i))>>>0;
      b=(b*65599+s.charCodeAt(i))>>>0;
    }
    return a.toString(36)+'-'+b.toString(36);
  }
  function preferences(){
    try {
      var rows=JSON.parse(localStorage.getItem(prefName));
      if(Array.isArray(rows))return rows.slice(0,400).filter(function(r){
        return Array.isArray(r) && r.length===3 && /^[a-z0-9]+-[a-z0-9]+$/.test(r[0]) &&
          rates.indexOf(r[1])>=0 && [0,1,2,3].indexOf(r[2])>=0;
      });
    }catch(ignore){}
    return [];
  }
  function savePreference(rate) {
    if(!playing || !session)return;
    var key=session.key,rows=preferences().filter(function(r){return r[0]!==key;});
    if(rate)session.preferred=rate;
    rows.unshift([key,session.preferred,pictureMode]);
    try{localStorage.setItem(prefName,JSON.stringify(rows.slice(0,400)));}catch(ignore){}
  }
  function endProfile(){
    if(!session)return;
    var previous=session;
    session=null;
    clearInterval(previous.monitor);
    if(previous.cancel)previous.cancel();
    el('watchProfile').textContent='';
    ['limit','drop','ahead','policy'].forEach(function(k){video.removeAttribute('data-'+k);});
  }
  function beginProfile(path) {
    endProfile();
    var key=videoKey(path), saved=preferences().filter(function(r){return r[0]===key;})[0];
    pictureMode=saved?saved[2]:0;
    session={key:key,preferred:saved?saved[1]:10,pending:saved?saved[1]:10,manual:0,
      ready:false,profile:{},limit:20,sample:null,strikes:0,retries:0};
    el('rates').removeAttribute('data-failure');
    el('watchProfile').textContent='원본 분석 중';
  }
  function rateCeiling(info) {
    if(info.reason)return 10;
    var fps=Number(info.fps);
    if(info.variable && !info.jitter && info.average>fps)fps=info.average;
    if(!isFinite(fps)||fps<1 || fps>300)return 20;
    for(var i=rates.length-1;i>0;i--)if(rates[i]*fps<=601)return rates[i];
    return 10;
  }
  function showProfile(){
    if(!session || !session.ready)return;
    var info=session.profile,w=video.videoWidth||info.width,h=video.videoHeight||info.height;
    var line=[], codec=info.codec, label={avc:'H.264',hevc:'HEVC',eac3:'E-AC-3',ac3:'AC-3'};
    if(w && h)line.push(w+'×'+h);
    if(codec)line.push(label[codec]||String(codec).toUpperCase().slice(0,10));
    if(info.hdr)line.push('HDR');
    if(info.fps>0 && info.fps<=300)line.push(+info.fps.toFixed(3)+' fps'+(info.variable?' VFR':''));
    if(info.audio)line.push(label[info.audio]||String(info.audio).toUpperCase().slice(0,10));
    if(info.bytes && originalDuration)info.bitrate=8*info.bytes/originalDuration;
    if(info.bitrate>0 && isFinite(info.bitrate))line.push((info.bitrate/1e6).toFixed(1)+' Mbps');
    if(session.limit<20)line.push('최대 '+session.limit/10+'×');
    el('watchProfile').textContent=line.join('  ·  ')||'원본 재생';
  }
  function inspectFile(url){
    var owner=session;
    function finish(info){
      if(session!==owner || owner.ready || !playing)return;
      owner.ready=true;
      owner.profile=info||{};
      owner.limit=rateCeiling(owner.profile);
      video.setAttribute('data-limit',owner.limit);
      showProfile();
      refreshRates();
      restoreSpeed();
    }
    owner.monitor=setInterval(monitorFrames,c2?1000:2000);
    if(!window.MyTvProbe)return finish();
    try{owner.cancel=window.MyTvProbe(url,finish);}catch(ignore){finish();}
  }
  function frameSample(){
    var q=video.getVideoPlaybackQuality?video.getVideoPlaybackQuality():null, ahead=null;
    for(var i=0;i<video.buffered.length;i++){
      if(video.buffered.start(i)<=video.currentTime && video.buffered.end(i)>=video.currentTime){
        ahead=video.buffered.end(i)-video.currentTime;break;
      }
    }
    return {at:Date.now(),frames:q?q.totalVideoFrames:video.webkitDecodedFrameCount,
      dropped:q?q.droppedVideoFrames:video.webkitDroppedFrameCount,ahead:ahead};
  }
  // webOS publishes counters in bursts. Require two sustained bad windows,
  // clear samples across seeks / rate changes and never save an automatic step.
  function monitorFrames(){
    var s=session,now;
    if(!s)return;
    if(!playing || !playLoaded || !playConfirmed || document.hidden || video.paused ||
        video.seeking || loadingFile() || rateStatus==='checking'){
      s.sample=null;s.strikes=0;return;
    }
    try{now=frameSample();}catch(ignore){return;}
    var last=s.sample;
    if(now.ahead!==null)video.setAttribute('data-ahead',now.ahead.toFixed(2));
    if(!last || now.at-last.at>8000 || now.frames<last.frames || now.dropped<last.dropped){
      s.sample=now;s.strikes=0;return;
    }
    if(now.at-last.at<3500)return;
    s.sample=now;
    var frames=now.frames-last.frames,dropped=now.dropped-last.dropped;
    if(!(frames>=30) || !(dropped>=0))return;
    video.setAttribute('data-drop',(100*dropped/frames).toFixed(1));
    var starving=direct && now.ahead!==null && now.ahead<.16 && video.readyState<4;
    if(starving || dropped/frames>.08){
      if(direct && direct.cushion)direct.cushion();
      if(++s.strikes>=2 && speed>10){
        s.strikes=0;
        var next=rates[rates.indexOf(speed)-1];
        video.setAttribute('data-policy',starving?'buffer':'frames');
        if(next>10){
          changeSpeed(next,true);
          flash('끊김이 계속되어 이번 재생만 '+next/10+'배로 조절했습니다.');
        } else {
          pausePlay();
          changeSpeed(10,true);
          flash('끊김이 계속되어 멈췄습니다. 확인을 누르면 원본으로 재생합니다.');
        }
      }
    }else s.strikes=0;
  }
  function adjacentVideo(step) {
    var i=0;
    while(i<files.length && files[i].id!==playing)i++;
    if(i===files.length)return null;
    for(i+=step;i>=0 && i<files.length;i+=step)if(!files[i].folder)return files[i];
    return null;
  }
  function jumpVideo(step) {
    if(!playing || playStarting || resuming || document.hidden || offline)return;
    var target=adjacentVideo(step);
    if(!target){
      showHud(true);
      return flash(step<0?'이전 영상이 없습니다.':'다음 영상이 없습니다.');
    }
    if(!targetApproved(state,'nas') || !canControlTv(state))return;
    // End the old playId before requesting a new authorised playback.
    stop(false,false);
    play(target.id,false);
  }
  el('previousVideo').onclick=function(){jumpVideo(-1);};
  el('nextVideo').onclick=function(){jumpVideo(1);};
  function originalPosition() {
    return restoringFile ? restoreAt : direct ? direct.position() : video.currentTime || 0;
  }
  function refreshRates() {
    var h = '<span>' + icon.Gauge + '재생 속도</span>';
    for (var i = 0; i < rates.length; i++) {
      var n = rates[i];
      h += '<button tabindex="-1" data-rate="' + n + '" aria-disabled="' + !!(session && n>session.limit) + '" aria-pressed="' + (n === speed) + '">' +
        (n / 10) + '×</button>';
    }
    el('rates').innerHTML = h;
  }
  // Native rate control is verified against elapsed media time on older TVs.
  var rateSeq = 0, rateTimer, rateStatus = 'normal', lastPress = 0, appliedId, appliedRate;
  function isLgPlayer() {
    return nativeApp && (window.PalmServiceBridge || video.mediaId ||
      /Web0S|webOS|WebAppManager/i.test(navigator.userAgent));
  }
  function cancelRate() {
    rateSeq++;
    clearTimeout(rateTimer);
  }
  function displayRate(status, actual) {
    rateStatus = status;
    if(session && session.manual===speed && (status==='verified' || status==='local' || status==='browser')){
      savePreference(speed);
      session.manual=0;
    }
    el('rates').setAttribute('data-status', status);
    el('rates').setAttribute('data-actual', actual ? actual.toFixed(3) : '');
    refreshRates();
    updateHud();
  }
  function resetSpeed() {
    cancelRate();
    speed = 10;
    appliedId = appliedRate = null;
    lastPress = 0;
    displayRate('normal');
  }
  function requestRate(id, rate, success, failure) {
    try {
      webOS.service.request('luna://com.webos.media', {
        method: 'setPlayRate',
        parameters: { mediaId: id, playRate: rate, audioOutput: true },
        onSuccess: function (result) {
          if (result && result.returnValue === false) failure();
          else success();
        },
        onFailure: failure
      });
    } catch (err) { failure(); }
  }
  function applyRate(repeated) {
    cancelRate();
    var seq = rateSeq, target = speed / 10, started = Date.now(), id, accepted = false;
    function current() {
      return seq === rateSeq && playing && !document.hidden && playLoaded;
    }
    function failed() {
      if (!current()) return;
      cancelRate();
      speed = 10;
      appliedId = appliedRate = null;
      if (id && video.mediaId === id && target !== 1 && accepted)
        requestRate(id, 1, function () {}, function () {});
      displayRate('unsupported');
      showHud(true);
      flash('TV에서 배속을 확인할 수 없습니다. 원본 재생을 유지합니다.');
    }
    function measure() {
      // The TV may flush to a preceding keyframe even though src is unchanged.
      // Start a fresh window only after the media clock is moving forward.
      var at, wall, last = video.currentTime, lastWall = Date.now(), misses = 0;
      function sample() {
        if (!current() || video.paused || video.seeking || !playConfirmed) return;
        if (id !== video.mediaId) return applyRate();
        var now = Date.now(), pos = video.currentTime, elapsed, actual;
        if (video.readyState < 3 || pos < last || now - lastWall > 850 ||
            now - lastWall < 0 || pos - last > 2.1 * (now - lastWall) / 1000 + .45) {
          wall = 0;
        } else if (pos > last) {
          if (!wall) {
            wall = now;
            at = pos;
          } else if (now - wall >= 4300) {
            elapsed = (now - wall) / 1000;
            actual = (pos - at) / elapsed;
            if (Math.abs(actual - target) < (target === 2 ? .11 : .055)) {
              displayRate(target === 1 ? 'normal' : 'verified', actual);
              return;
            }
            if (++misses >= 2) return failed();
            wall = 0;
          }
        } else if (now - lastWall > 550) wall = 0;
        if (pos !== last) {
          last = pos;
          lastWall = now;
        }
        rateTimer = setTimeout(sample, 180);
      }
      rateTimer = setTimeout(sample, 180);
    }
    function issue() {
      if (!current() || video.paused || video.seeking || !playConfirmed) return;
      id = video.mediaId;
      if (!id) {
        if (Date.now() - started >= 4800) return failed();
        rateTimer = setTimeout(issue, 100);
        return;
      }
      if (appliedId === id && appliedRate === target) {
        accepted = true;
        return measure();
      }
      rateTimer = setTimeout(failed, 2200);
      requestRate(id, target, function () {
        if (!current()) return;
        if (id !== video.mediaId) return applyRate();
        accepted = true;
        clearTimeout(rateTimer);
        appliedId = id;
        appliedRate = target;
        measure();
      }, failed);
    }
    if (!isLgPlayer()) {
      try {
        video.playbackRate = target;
        if (Math.abs(video.playbackRate - target) > .01) return failed();
        displayRate(target === 1 ? 'normal' : 'browser');
      } catch (err) { failed(); }
      return;
    }
    displayRate('checking');
    // A single press is sent now. Coalesce only a burst of repeated keys.
    if (repeated) rateTimer = setTimeout(issue, 220);
    else issue();
  }
  var sourceGeneration = 0, direct, originalUrl, restoringFile = false, restoreAt = 0, restoreTimer;
  function detachDirect() {
    sourceGeneration++;
    clearTimeout(restoreTimer);
    restoringFile = false;
    if (direct) direct.close();
    direct = null;
  }
  function loadingFile() {
    return restoringFile || (direct && direct.loading);
  }
  function openOriginal(at, lost) {
    var wasPlaying = playConfirmed && !document.hidden;
    detachDirect();
    resetSpeed();
    if (session)session.sample=null;
    if (lost) {
      el('rates').setAttribute('data-failure', lost);
      flash('배속 재생을 멈췄습니다. 확인을 누르면 이 위치에서 원본으로 재생합니다.');
    }
    if (!playing || document.hidden) return;
    restoringFile = true;
    restoreAt = Math.max(0,Math.min(at, originalDuration - .1));
    video.onloadedmetadata = function () {
      video.onloadedmetadata = null;
      if (!restoringFile || !playing) return;
      restoringFile = false;
      clearTimeout(restoreTimer);
      video.currentTime = restoreAt;
      if(session && session.resumeAfterLoad && !playConfirmed && !document.hidden){
        session.resumeAfterLoad=false;
        resumePlay();
        return;
      }
      if (wasPlaying && playConfirmed && !document.hidden) {
        var generation=sourceGeneration, p=video.play();
        if (p&&p.catch) p.catch(function () { if (generation===sourceGeneration && playing && video.paused && playConfirmed) pausePlay(); });
      }
    };
    restoreTimer = setTimeout(function () {
      if (restoringFile) video.onerror();
    }, 9000);
    video.src=originalUrl;
  }
  function openDirect(at) {
    var engine;
    detachDirect();
    video.onloadedmetadata=null;
    el('rates').removeAttribute('data-failure');
    displayRate('checking');
    function fail(pos,switched,phase) {
      if (direct!==engine || !playing || !session) return;
      if (switched && playConfirmed && !document.hidden && /^play/.test(phase) &&
          session.retries++===0 && originalDuration-pos>4){
        video.setAttribute('data-policy','retry');
        flash('재생이 지연돼 같은 배속으로 다시 연결합니다.');
        return openDirect(pos);
      }
      if (switched) {
        pausePlay();
        openOriginal(pos,phase);
      } else {
        detachDirect();
        resetSpeed();
        displayRate('unsupported');
        el('rates').setAttribute('data-failure',phase);
        flash('TV에서 이 파일의 배속을 지원하지 않아 원본을 유지합니다.');
      }
    }
    try {
      engine=direct=window.MyTvDirect(video,originalUrl,at,speed/10,function (actual) {
        if (engine===direct && Math.abs(speed/10-actual)<.001 && rateStatus!=='local')
          displayRate('local',actual);
      },fail,session.profile);
    } catch (err) {
      detachDirect();
      resetSpeed();
      displayRate('unsupported');
      flash('이 TV에서는 원본 1배로 재생합니다.');
    }
  }
  function localRate(next) {
    if (restoringFile) {
      session.pending=next;
      speed=next;
      displayRate('checking');
      return;
    }
    speed=next;
    if (next===10) {
      if (direct && direct.switched) openOriginal(originalPosition());
      else {detachDirect();resetSpeed();}
    } else if (direct) {
      direct.rate(next/10);
      displayRate('checking');
    } else if (playConfirmed && !video.paused) openDirect(originalPosition());
    else displayRate('checking');
    showHud(true);
  }
  function changeSpeed(next,automatic) {
    var s=session;
    if (!playing || !playLoaded || !s || rates.indexOf(next)<0) return;
    if (!automatic) {
      s.pending=0;
      s.retries=0;
      if(!s.ready && next>10){
        s.pending=next;
        s.manual=next;
        speed=next;
        displayRate('checking');
        return;
      }
      if(next>s.limit){
        showHud(true);
        return flash((s.profile.reason||'원본 프레임 속도')+'에 맞춰 최대 '+s.limit/10+'배로 재생합니다.');
      }
      s.manual=next;
      if(next===10){savePreference(10);s.manual=0;}
    }else s.manual=0;
    if(next===speed && rateStatus!=='checking'){
      if(!automatic && next>10 && (rateStatus==='local'||rateStatus==='verified'||rateStatus==='browser')){
        savePreference(next);s.manual=0;
      }
      return;
    }
    s.sample=null;s.strikes=0;
    if (c2 && isLgPlayer()) return localRate(next);
    var now = Date.now();
    speed = next;
    appliedId = appliedRate = null;
    applyRate(now - lastPress < 650);
    lastPress = now;
    showHud(true);
  }
  function restoreSpeed() {
    if (!session || !session.ready || !playing || !playLoaded || !playConfirmed ||
        document.hidden || video.paused || video.seeking || restoringFile)return;
    if(session.pending){
      var requested=session.pending;
      session.pending=0;
      speed=Math.min(requested,session.limit);
      if(speed!==requested){
        session.manual=0;
        flash('이 영상은 최대 '+speed/10+'배까지 재생합니다.');
      }
      if(speed===10){displayRate('normal');return;}
      displayRate('checking');
    }
    if (c2 && isLgPlayer()) {
      if (!direct && speed!==10) openDirect(originalPosition());
      return;
    }
    if (speed!==10 || rateStatus==='checking')applyRate();
  }
  video.onseeking = function () {
    if(session){session.sample=null;session.strikes=0;}
    cancelRate();
  };
  video.onwaiting = cancelRate;
  video.addEventListener('playing',rememberCovers);
  video.onplaying = video.onseeked = restoreSpeed;
  el('rates').onclick = function (e) {
    var n = e.target.getAttribute('data-rate');
    if (n) changeSpeed(+n);
  };
  el('watch').onmousemove = function () { if (hud.className) showHud(true); };
  video.onclick = function () { showHud(true); };
  function showHud(autoHide) {
    if (!hud) return;
    if (!c2 && hud.className)updateHud();
    hud.className = '';
    clearTimeout(hudTimer);
    if (autoHide && !video.paused) {
      hudTimer = setTimeout(function () {
        if (!video.paused) hud.className = 'hidden-hud';
      }, 3400);
    }
  }
  function updateHud() {
    if (!playing) return;
    var cur = originalPosition(),
      dur = originalDuration || video.duration || 0;
    var status=rateStatus==='checking' && !video.paused ? (speed/10)+'× 확인 중…' :
      rateStatus==='unsupported' ? '배속 미확인' :
      video.paused ? icon.Pause+'일시정지' : icon.Play+'재생 중';
    if(session && session.hudStatus!==status){
      session.hudStatus=status;
      el('watchState').innerHTML=status;
    }
    var counter=time(cur)+' / '+(dur?time(dur):'--:--');
    if(el('watchTime').textContent!==counter)el('watchTime').textContent=counter;
    if (el('watchFill'))
      el('watchFill').style.width = (dur > 0 ? Math.min(100, (cur / dur) * 100) : 0) + '%';
    if (el('watchRemain') && state) el('watchRemain').textContent = remainingText(state);
  }
  function stopHeartbeat() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }
  function sendHeartbeat() {
    if (!playing || (video.paused && !loadingFile()) || !playConfirmed || document.hidden || offline) return;
    var hbPlayId = activePlayId;
    var payload = {
      path: playing,
      playing: true,
      tv: true,
    };
    if (hbPlayId) payload.playId = hbPlayId;
    if (playLoaded && originalPosition() > 0) payload.at = originalPosition();
    writing = Date.now();
    api(
      'position',
      payload,
      function (res) {
        if (!playing || activePlayId !== hbPlayId) return;
        if (!res || res.playing !== true || res.app !== 'nas-play') {
          stop(false, true);
          home();
          flash('서버 재생 상태가 해제되어 재생을 중지했습니다.');
          return;
        }
        if (res.playId) activePlayId = res.playId;
        if (state) {
          state.app = res.app;
          if (typeof res.left === 'number') state.left = res.left;
          if (el('watchRemain')) el('watchRemain').textContent = remainingText(state);
        }
      },
      function (msg, isNetwork) {
        if (isNetwork) {
          flash(msg || '관리 서버 연결이 끊겨 재생을 중지했습니다.');
          return;
        }
        if (playing && activePlayId === hbPlayId) {
          stop(false, true);
          home();
          flash(msg || '재생 상태가 만료되어 중지했습니다.');
        }
      }
    );
  }
  function startHeartbeat() {
    stopHeartbeat();
    heartbeatTimer = setInterval(sendHeartbeat, 3000);
  }
  function save(done, stopped) {
    if (!playing) return;
    var hasValidPos = playLoaded && originalPosition() > 0;
    if (!done && !stopped && !hasValidPos) return;
    var targetPath = playing;
    var targetPlayId = activePlayId;
    writing = Date.now();
    var payload = {
      path: targetPath,
      ended: !!done,
      stopped: !!stopped,
      tv: true,
    };
    if (targetPlayId) payload.playId = targetPlayId;
    if (done) payload.at = 0;
    else if (hasValidPos) payload.at = originalPosition();
    api(
      'position',
      payload,
      function () {},
      function (msg, isNetwork) {
        if (isNetwork && stopped) {
          pendingStop = { path: targetPath, playId: targetPlayId };
        }
      }
    );
  }
  function stop(done, silent) {
    stopHeartbeat();
    clearTimeout(hudTimer);
    resuming = false;
    playReqSeq++;
    if (!silent && playing) save(done, true);
    playing = '';
    activePlayId = '';
    playLoaded = false;
    playConfirmed = false;
    closeCaptions();
    detachDirect();
    endProfile();
    originalUrl = '';
    resetSpeed();
    video.onloadedmetadata = null;
    video.pause();
    video.removeAttribute('src');
    video.innerHTML = '';
    video.load();
    el('watch').hidden = true;
  }
  function pausePlay() {
    if (!playing) return;
    if (direct) direct.mute();
    resuming = false;
    playConfirmed = false;
    stopHeartbeat();
    video.pause();
    save(false, true);
    updateHud();
    showHud(false);
  }
  function resumePlay() {
    if (!playing || resuming) return;
    if (offline) return flash('관리 서버에 연결할 수 없습니다.');
    resuming = true;
    var resumePath = playing;
    var reqId = ++playReqSeq;
    var payload = {
      path: resumePath,
      playing: true,
      resume: true,
      tv: true,
    };
    if (activePlayId) payload.playId = activePlayId;
    if (playLoaded && originalPosition() > 0) payload.at = originalPosition();
    api(
      'position',
      payload,
      function (res) {
        if (reqId !== playReqSeq || playing !== resumePath) {
          if (reqId === playReqSeq) resuming = false;
          if (res && res.playId) {
            api(
              'position',
              { path: resumePath, stopped: true, playId: res.playId, tv: true },
              function () {},
              function () {}
            );
          }
          return;
        }
        resuming = false;
        if (!res || res.playing !== true || res.app !== 'nas-play') {
          stop(false, true);
          home();
          return flash('My Video 재생 승인을 확인하지 못했습니다.');
        }
        var confirmedPlayId = res.playId || activePlayId;
        activePlayId = confirmedPlayId;
        playConfirmed = true;
        if (state) {
          state.app = res.app;
          if (typeof res.left === 'number') state.left = res.left;
        }
        startHeartbeat();
        var generation = sourceGeneration, p = video.play();
        if (p && typeof p.catch === 'function') {
          p.catch(function () {
            if (generation === sourceGeneration && playing === resumePath && activePlayId === confirmedPlayId) {
              playConfirmed = false;
              stopHeartbeat();
              save(false, true);
              updateHud();
              showHud(false);
            }
          });
        }
        updateHud();
        showHud(true);
      },
      function (msg, isNetwork) {
        if (reqId === playReqSeq) resuming = false;
        if (playing === resumePath) {
          stop(false, true);
          if (!isNetwork) home();
        }
        flash(msg || '재생 승인을 확인하지 못해 중지했습니다.');
      }
    );
  }
  function play(path, fromStart) {
    if (offline) return flash('관리 서버에 연결할 수 없습니다.');
    if (playStarting && startingPath === path) return;
    var reqId = ++playReqSeq;
    playStarting = true;
    startingPath = path;
    pendingStop = null;
    api(
      'state',
      {},
      function (d) {
        if (reqId !== playReqSeq) return;
        state = d;
        if (!targetApproved(d, 'nas') || !canControlTv(d)) {
          playStarting = false;
          startingPath = '';
          home();
          return flash(
            !canControlTv(d)
              ? model + ' 제어 가능 및 전경 확인 상태에서만 재생할 수 있습니다.'
              : d.reason || 'My Video 시청 승인이 필요합니다.'
          );
        }
        api(
          'play',
          { path: path, tv: true },
          function (item) {
            if (reqId !== playReqSeq) {
              if (item && item.playId) {
                api(
                  'position',
                  { path: path, stopped: true, playId: item.playId, tv: true },
                  function () {},
                  function () {}
                );
              }
              return;
            }
            playStarting = false;
            startingPath = '';
            if (playing) stop(false, true);
            playing = path;
            activePlayId = item.playId || '';
            playLoaded = false;
            playConfirmed = true;
            if (state) state.app = item.app || 'nas-play';
            el('watch').hidden = false;
            el('previousVideo').disabled=!adjacentVideo(-1);
            el('nextVideo').disabled=!adjacentVideo(1);
            beginProfile(path);
            fitPicture();
            originalDuration = 0;
            resetSpeed();
            video.defaultPlaybackRate = 1;
            video.playbackRate = 1;
            video.crossOrigin = 'anonymous';
            video.innerHTML = '';
            var startedPlayId = activePlayId;
            video.onloadedmetadata = function () {
              if (!playing || activePlayId !== startedPlayId) return;
              if (isFinite(video.duration) && video.duration > 0) {
                originalDuration = video.duration;
                for (var i=0; i<files.length; i++) if (files[i].id === path) files[i].lengthHint = originalDuration;
                if (!fromStart && item.position && item.position < video.duration - 2) {
                  video.currentTime = item.position;
                }
                playLoaded = true;
                showProfile();
              }
              updateHud();
            };
            originalUrl = server + item.url;
            video.src = originalUrl;
            inspectFile(originalUrl);
            startCaptions(item,path);
            var title = path.split('/').pop();
            for (var j=0;j<files.length;j++) if (files[j].id===path && files[j].display) title=files[j].display.title;
            el('caption').textContent = title;
            startHeartbeat();
            var generation = sourceGeneration, p = video.play();
            if (p && typeof p.catch === 'function') {
              p.catch(function () {
                if (generation === sourceGeneration && playing === path && activePlayId === startedPlayId) {
                  playConfirmed = false;
                  stopHeartbeat();
                  save(false, true);
                  updateHud();
                  showHud(false);
                }
              });
            }
            updateHud();
            showHud(true);
          },
          function (msg) {
            if (reqId === playReqSeq) {
              playStarting = false;
              startingPath = '';
            }
            flash(msg);
          }
        );
      },
      function (msg) {
        if (reqId === playReqSeq) {
          playStarting = false;
          startingPath = '';
        }
        flash(msg);
      }
    );
  }
  video.ontimeupdate = function () {
    if(c2 || !hud.className)updateHud();
    if (playing && !video.paused && playConfirmed && playLoaded && Date.now() - writing > 3000) {
      sendHeartbeat();
    }
  };
  video.onplay = function () {
    if (!playing || !playConfirmed) {
      video.pause();
      return;
    }
    updateHud();
    showHud(true);
  };
  video.onpause = function () {
    if (loadingFile() || !video.paused) return;
    if (direct) direct.mute();
    cancelRate();
    if (playing && playConfirmed && !video.ended) {
      playConfirmed = false;
      stopHeartbeat();
      save(false, true);
    }
    updateHud();
    showHud(false);
  };
  video.onended = function () {
    if(!playing || !playLoaded || !video.ended)return;
    var next=adjacentVideo(1), focus=folderFocus(playing);
    stop(true, false);
    if (next && targetApproved(state, 'nas') && canControlTv(state))
      play(next.id, true);
    else if (targetApproved(state, 'nas')) browse(folder, focus.op === 'folder' ? focus : null);
    else home();
  };
  video.onerror = function () {
    if (direct && direct.switched) return direct.failure();
    if (playing) {
      var prev = playing;
      stop(false, false);
      if (targetApproved(state, 'nas')) browse(folder, folderFocus(prev));
      else home();
      flash('재생할 수 없는 형식이거나 연결·승인이 만료되었습니다.');
    }
  };
  function leaveScreen() {
    cancelStatusRead();
    if (screen === 'chooseTime' || screen === 'duration') { requestChoice = null; home(); }
    clearHold();
    clearPin();
    listSeq++;
    if (screen === 'pin') home();
    pinBusy = false;
    cancelLaunch();
    if (playStarting || resuming) {
      playReqSeq++;
      playStarting = false;
      startingPath = '';
      resuming = false;
    }
    if (playing) {
      var prev = playing;
      stop(false, false);
      if (state && targetApproved(state, 'nas') && screen === 'folder') {
        restoreFocus(folderFocus(prev));
      }
    }
  }
  function resumeScreen() {
    if (document.hidden || screen === 'setup') return;
    Horizon.update();
    if (nativeApp && !c2 && server && key && !pendingStop &&
        (screen === 'home' || screen === 'connecting' || screen === 'offline')) return connectHome();
    if (screen === 'home') Horizon.select('');
    sync();
  }
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      leaveScreen();
    } else resumeScreen();
  });
  window.addEventListener('pagehide', leaveScreen);
  window.addEventListener('pageshow', function (e) { if (e.persisted) resumeScreen(); });
  window.addEventListener('online', function () {
    if (document.hidden || !nativeApp || c2 || screen === 'setup') return;
    if (screen === 'connecting' || screen === 'offline' || (offline && screen === 'home')) {
      cancelStatusRead();
      sync();
    }
  });
  function back() {
    listSeq++;
    clearHold();
    if (screen === 'pin') clearPin();
    cancelLaunch();
    if (playStarting || resuming) {
      playReqSeq++;
      playStarting = false;
      startingPath = '';
      resuming = false;
    }
    if (playing) {
      var prev = playing;
      stop(false, false);
      if (targetApproved(state, 'nas')) browse(folder, folderFocus(prev));
      else home();
      return;
    }
    if (screen === 'chooseTime' || screen === 'duration') {
      var apps = requestChoice && requestChoice.origin === 'apps';
      requestChoice = null;
      if (apps) moreApps(); else home();
      return;
    }
    if (screen === 'details') return closeDetails(false);
    if (screen === 'sort') return closeSort();
    if (screen === 'resume') {
      var itemId = pendingItem ? pendingItem.id : '';
      pendingItem = null;
      browse(folder, { op: 'pickVideo', v: itemId });
      return;
    }
    if (screen === 'folder' && folder) {
      var prevFolder = folder;
      browse(folder.split('/').slice(0, -1).join('/'), { op: 'folder', v: prevFolder });
      return;
    }
    if (screen === 'home' && Horizon.back()) return;
    if (screen === 'home' || screen === 'offline' || !state) {
      if (nativeApp) window.close();
      else location.href = '/';
      return;
    }
    home();
  }
  page.onclick = function (e) {
    var b = e.target;
    while (b && b !== page && b.tagName !== 'BUTTON') b = b.parentNode;
    if (!b || b === page || screen === 'pin' || Date.now() < ignoreClickUntil) return;
    var op = b.getAttribute('data-op'),
      v = b.getAttribute('data-v') || '';
    if (screen==='details'){
      if(op==='detailsClose'||op==='detailsPlay')closeDetails(op==='detailsPlay');
      return;
    }
    if(op==='detailsVideo')return showDetails();
    if (screen === 'sort' && op !== 'setSort') return;
    if (c2 && inList(['apps', 'web', 'app'], op)) return;
    if (op === 'join') {
      if (nativeApp) {
        server = el('address').value.replace(/\/+$/, '');
        if (!/^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(server)) return flash('서버 주소를 확인하세요.');
      }
      var pin = el('pin').value;
      if (!/^\d{8}$/.test(pin)) return flash('연결 번호 8자리를 입력하세요.');
      key = '';
      api('join', { pin: pin }, function (x) {
        key = x.key;
        localStorage.setItem('server', server);
        localStorage.setItem('tv-key', key);
        screen = '';
        sync(true);
      });
    }
    if (op === 'retry') sync(true);
    if (op === 'back') back();
    if (op === 'home') home();
    if (op === 'setup') setup();
    if (op === 'channel') openChannel(v);
    if (op === 'enter') openChannel(chosen);
    if (op === 'apps') moreApps();
    if (op === 'waiting') return flash('승인을 기다리는 중이에요. 1분이 지나면 자동으로 취소돼요.');
    if (op === 'duration') return requestDuration(+v);
    if (op === 'otherTime') return durationPicker();
    if (op === 'stepTime') return adjustDuration(+v);
    if (op === 'sendTime') return requestDuration(pickMinutes);
    if (op === 'exitParent') return endParent();
    if (op === 'time') {
      if (!state.extraMinutes) return flash(remainingText(state));
      if (offline || !state.extraMinutes || hasRequest(state, 'time')) return flash('현재 추가 요청을 할 수 없어요.');
      return api('request', {kind:'extend'}, function (d) {
        state = d;
        home();
        flash('시청 시간 추가를 요청했어요.');
      });
    }
    if (op === 'sortVideo') return sortMenu();
    if (op === 'setSort') return closeSort(Number(v));
    if (op === 'viewVideo') return switchView(v);
    if (op === 'titlePage') return shiftPage(Number(v));
    if (op === 'videoPage') {
      libraryPage += Number(v);
      renderLibrary();
      window.scrollTo(0,0);
      return;
    }
    if (op === 'videoRoot') return browse('');
    if (op === 'jumpResume') {
      sortIndex = sortTypes.indexOf('이어보기순');
      localStorage.setItem('video-sort', sortTypes[sortIndex]);
      for (var j = 0; j < files.length; j++) {
        if (!files[j].folder && files[j].position >= 5) return renderLibrary({op:'pickVideo',v:files[j].id});
      }
      return;
    }
    if (op === 'folder' || op === 'feature') {
      if (state.demo) api('sim', { app: 'nas' });
      browse(v, null, true);
    }
    if (op === 'pickVideo') {
      var found = null;
      for (var i = 0; i < files.length; i++) if (files[i].id === v) found = files[i];
      if (found && found.position && found.position >= 5) openResumeChoice(found);
      else play(v, false);
    }
    if (op === 'playResume') {
      pendingItem = null;
      play(v, false);
    }
    if (op === 'playFresh') {
      pendingItem = null;
      play(v, true);
    }
    if (op === 'lg') {
      cancelLaunch();
      if (nativeApp) {
        if (offline || !canControlTv(state)) {
          flash('관찰 전용 또는 연결 끊김 상태입니다. 리모컨의 홈 버튼으로 LG 홈으로 이동하세요.');
          return;
        }
        api('state', {}, function (d) {
          state = d;
          if (!canControlTv(d)) {
            flash('관찰 전용 또는 제어 미확인 상태입니다. 리모컨의 홈 버튼으로 이동하세요.');
            return;
          }
          launch('com.webos.app.home');
        });
      } else location.href = '/';
    }
    if (op === 'app') {
      var appLabel = b.firstChild ? b.firstChild.textContent : v;
      openTarget('app:' + v, appLabel, function () {
        startApp(v, appLabel);
      });
    }
    if (op === 'web' && /^https:\/\//.test(v)) {
      var webLabel = b.firstChild ? b.firstChild.textContent : '웹 바로가기';
      openTarget('web:' + v, webLabel, function () {
        launch('com.webos.app.browser', { target: v });
      });
    }
  };
  document.addEventListener('keydown', function (e) {
    var k = e.keyCode,
      active = document.activeElement;
    if (screen === 'pin') {
      e.preventDefault();
      if (k === 461 || k === 27 || k === 8) return back();
      if (!e.repeat && ((k >= 48 && k <= 57) || (k >= 96 && k <= 105))) inputDigit(k >= 96 ? k - 96 : k - 48);
      return;
    }
    if(!playing && screen==='details')return detailsKey(e,k);
    if(!playing && e.repeat && (k===48||k===96) && screen==='folder'){e.preventDefault();return;}
    if (!playing && screen === 'sort') {
      if (k === 13) return;
      e.preventDefault();
      if (k === 461 || k === 27 || k === 8 || k === 37) return closeSort();
      if (k === 38 || k === 40) {
        var idx = Number(active.getAttribute('data-v'));
        var opts = el('sortLayer').querySelectorAll('button');
        opts[(idx + opts.length + (k === 38 ? -1 : 1)) % opts.length].focus();
      }
      return;
    }
    if (!playing && screen === 'folder' && el('titles') && titleKey(k,active)) {
      e.preventDefault();
      return;
    }
    if (!playing && screen === 'home' && k === 13 && active && page.contains(active)) {
      e.preventDefault();
      if (!e.repeat) beginHold(active, true);
      return;
    }
    if (screen === 'duration' && (k === 37 || k === 39 || k === 38 || k === 40)) {
      e.preventDefault();
      return adjustDuration(k === 37 || k === 40 ? -5 : 5);
    }
    if (k === 461 || k === 27 || (k === 8 && (!active || active.tagName !== 'INPUT'))) {
      e.preventDefault();
      back();
      return;
    }
    if (playing) {
      if (k===405 || k===65) {
        e.preventDefault();
        if (!e.repeat) el('pictureSwitch').onclick();
        return;
      }
      if (k===404 || k===83) {
        e.preventDefault();
        if (!e.repeat) el('subSwitch').onclick();
        return;
      }
      if (k===38 || k===40){
        e.preventDefault();
        if(k===38)showHud(false);
        else {clearTimeout(hudTimer);hud.className='hidden-hud';}
        return;
      }
      var digit=k>=48 && k<=57?k-48:k>=96 && k<=105?k-96:-1;
      if(digit>=0){
        e.preventDefault();
        if(e.repeat)return;
        if(digit===7 || digit===8)return jumpVideo(digit===7?-1:1);
        showHud(true);
        if(digit===6)return;
        changeSpeed(digit===0?20:digit===9?10:10+digit);
        return;
      }
      if ([13, 415, 19, 37, 39].indexOf(k) < 0) return;
      e.preventDefault();
      if (loadingFile()) {
        if(restoringFile){
          if(k===13 || k===19 || k===415){
            if(playConfirmed && k!==415)pausePlay();
            else if(!playConfirmed)session.resumeAfterLoad=k===415 || (k===13 && !session.resumeAfterLoad);
          }
          return;
        }
        if (k===13 || k===19) {session.pending=speed;pausePlay();openOriginal(originalPosition());}
        return;
      }
      if (k === 37 || k === 39) {
        if (playLoaded && originalDuration > 0) {
          var to = Math.min(originalDuration-.1,Math.max(0,originalPosition()+(k===37?-10:10)));
          if (direct && !video.paused) openDirect(to);
          else if (direct) {session.pending=speed;openOriginal(to);}
          else video.currentTime = to;
        }
        updateHud();
        showHud(true);
      } else if (k === 415 || (k === 13 && video.paused)) {
        if (video.paused) resumePlay();
        else showHud(true);
      } else if (k === 19 || k === 13) {
        pausePlay();
      } else {
        showHud(true);
      }
      return;
    }
    if (k < 37 || k > 40) return;
    if (active && active.tagName === 'INPUT' && (k === 37 || k === 39)) return;
    e.preventDefault();
    if (!active || active === document.body || !page.contains(active)) {
      restoreFocus();
      return;
    }
    if (screen === 'home') {
      var row = active.getAttribute('data-op'),
        index;
      var buttons = page.querySelectorAll(row === 'channel' ? '.channel' : '.shortcut');
      for (index = 0; index < buttons.length; index++) if (buttons[index] === active) break;
      if (row === 'enter') {
        if (k === 40) {
          var targetBtn = page.querySelector('.channel[data-v="' + chosen + '"]');
          if (targetBtn) targetBtn.focus();
        }
      } else if (k === 37 || k === 39) {
        var next = buttons[index + (k === 37 ? -1 : 1)];
        if (next) next.focus();
      } else if (row === 'channel') {
        if (k === 38) el('highlight').focus();
        if (k === 40) {
          var qs = page.querySelectorAll('.shortcut');
          var qi = Math.min(qs.length - 1, Math.round((index * (qs.length - 1)) / Math.max(1, buttons.length - 1)));
          if (qs[qi]) qs[qi].focus();
        }
      } else if (k === 38) {
        var chans = page.querySelectorAll('.channel');
        var prev = page.querySelector('.channel[data-v="' + chosen + '"]');
        var offset = Array.prototype.indexOf.call(chans, prev);
        var mapped = Math.round((offset * (buttons.length - 1)) / Math.max(1, chans.length - 1));
        var backIdx =
          mapped === index
            ? offset
            : Math.min(chans.length - 1, Math.round((index * (chans.length - 1)) / Math.max(1, buttons.length - 1)));
        if (chans[backIdx]) chans[backIdx].focus();
      }
      return;
    }
    if (screen === 'folder' && el('videoFeature')) {
      var firstCard = page.querySelector('.collection'), selected = el('videoFeature').getAttribute('data-folder');
      if (active.classList.contains('collection')) {
        var adjacent = k === 37 ? active.previousElementSibling : k === 39 ? active.nextElementSibling : null;
        if (k === 37 || k === 39) { if (adjacent) adjacent.focus(); return; }
        if (k === 38) { page.querySelector('.open-feature').focus(); return; }
        if (k === 40) {
          var nextFile = page.querySelector('.episode');
          if (nextFile) {
            nextFile.focus();
            if (nextFile.getBoundingClientRect().bottom > window.innerHeight * 0.94) nextFile.scrollIntoView(false);
          }
          return;
        }
      } else if ((active.classList.contains('open-feature') && k === 40) ||
          (active === page.querySelector('.episode') && k === 38)) {
        window.scrollTo(0,0);
        (findFocusable({op:'folder',v:selected}) || firstCard).focus();
        return;
      }
    }
    var items = page.querySelectorAll('button,input'),
      p = active.getBoundingClientRect(),
      best = null,
      score = Infinity;
    for (var i = 0; i < items.length; i++) {
      var q = items[i].getBoundingClientRect();
      var dx = q.left + q.width / 2 - p.left - p.width / 2,
        dy = q.top + q.height / 2 - p.top - p.height / 2;
      var axis = k === 37 ? -dx : k === 39 ? dx : k === 38 ? -dy : dy,
        other = k === 37 || k === 39 ? dy : dx;
      if (axis < 5) continue;
      var cost = axis + Math.abs(other) * 2;
      if (cost < score) {
        score = cost;
        best = items[i];
      }
    }
    if (best) {
      best.focus();
      var rect = best.getBoundingClientRect();
      if (best.classList.contains('collection')) window.scrollTo(0,0);
      else if (rect.bottom > window.innerHeight * 0.88) window.scrollBy(0, rect.height + 50);
      else if (rect.top < window.innerHeight * 0.14) window.scrollBy(0, -(rect.height + 50));
    }
  });
  el('logo').innerHTML = icon.TvMinimalPlay;
  if (nativeApp && !server) setup();
  else if (!nativeApp && !key)
    api(
      'account',
      {},
      function (a) {
        if (a.demo && !a.user) api('demo', {}, sync, function (msg) { reconnectView(msg); });
        else if (!a.user) setup();
        else sync();
      },
      function (msg) {
        reconnectView(msg);
      }
    );
  else if (nativeApp && !c2 && key) connectHome();
  else sync();
  setInterval(function () {
    if (!document.hidden && screen !== 'setup' && screen !== 'connecting' && !launchIntent) sync();
  }, 1000);
})();
