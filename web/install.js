// The Chrome event may arrive before the account check. Keep it out of the
// one-second state renderer and invoke it only from a real tap.
(() => {
  if (!document.querySelector('#installBar')) {
    let retry;
    const reload = () => { if (!document.hidden) location.reload(); };
    const cancel = () => clearTimeout(retry);
    function schedule() {
      cancel();
      if (!document.hidden) retry = setTimeout(reload, 6000);
    }
    document.addEventListener('visibilitychange', schedule);
    window.addEventListener('pagehide', cancel);
    window.addEventListener('pageshow', schedule);
    window.addEventListener('online', reload);
    schedule();
    return;
  }
  const standalone = matchMedia('(display-mode: standalone)');
  let promptEvent, installed = false, dismissed = false, started = false;
  const banner = document.querySelector('#installBar');
  const connection = document.querySelector('#connection');
  const supported = isSecureContext && location.protocol === 'https:' && 'serviceWorker' in navigator;
  function draw() {
    const inApp = standalone.matches || installed;
    banner.hidden = !supported || inApp || !started || !promptEvent || dismissed;
    for (const item of document.querySelectorAll('[data-pwa-install]')) {
      item.hidden = inApp || !supported || !promptEvent;
    }
    const notice = document.querySelector('#installHelp');
    if (notice) notice.textContent = inApp ? '이 휴대폰에서 설치한 앱을 사용 중이에요.' :
      !supported ? '앱 설치는 PC에서 새로 발급한 부모폰 QR로 HTTPS 주소를 열어 주세요.' :
      promptEvent ? '앱으로 설치하면 홈 화면에서 바로 열 수 있어요.' :
      'Chrome 메뉴에서 앱 설치를 선택하세요. 설치 항목이 없다면 잠시 후 다시 확인하세요.';
  }
  window.addEventListener('beforeinstallprompt', event => {
    if (!supported) return;
    event.preventDefault();
    promptEvent = event;
    draw();
  });
  window.addEventListener('appinstalled', () => {
    installed = true;
    promptEvent = null;
    draw();
  });
  standalone.addEventListener('change', draw);
  document.addEventListener('click', async event => {
    if (event.target.closest('#installLater')) {
      dismissed = true;
      draw();
    }
    if (!event.target.closest('[data-pwa-install]') || !promptEvent) return;
    const pending = promptEvent;
    promptEvent = null;
    try {
      await pending.prompt();
      await pending.userChoice;
    } catch {
      // Chrome may already have consumed the prompt from its own menu.
    } finally { draw(); }
  });
  window.myTVInstall = {
    draw,
    start() {
      if (!supported || started) return;
      started = true;
      navigator.serviceWorker.register('/sw.js', {scope:'/', updateViaCache:'none'}).catch(() => {});
      draw();
    },
    connected(online) {
      if (!online) document.querySelector('dialog[open]')?.close();
      connection.hidden = online;
    }
  };
})();
