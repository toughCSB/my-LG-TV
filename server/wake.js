import { createSocket } from 'node:dgram';

const multicast = '239.255.255.250';

// An advertisement is only a hint to reconnect to the configured, paired
// television. Never follow LOCATION, trust a model or change power from UDP.
export function watchTV({ host, address, connect, socket = createSocket({type:'udp4', reuseAddr:true}) }) {
  let timer, stopped = false, listening = false, connected = false;
  let burst = 0, lastSignal = -Infinity;
  function schedule(ms) {
    clearTimeout(timer);
    if (stopped || connected) return;
    timer = setTimeout(attempt, ms);
  }
  function attempt() {
    if (stopped || connected) return;
    // The LG library suppresses repeated identical connection errors. This
    // deadline must work without an error callback, including silent timeouts.
    schedule(burst > 0 ? [4500, 2200, 1000][--burst] : listening ? 30000 : 8000);
    try { connect(); } catch { /* The next attempt is already scheduled. */ }
  }
  function hint() {
    const now = performance.now();
    if (connected || stopped || now - lastSignal < 10000) return;
    lastSignal = now;
    burst = 3;
    attempt();
  }
  function unavailable() {
    listening = false;
    schedule(8000);
  }
  socket.on('message', (packet, from) => {
    if (from.address !== host || packet.length > 8192 || connected || stopped) return;
    const headers = packet.toString('latin1').split('\r\n\r\n',1)[0];
    if (/^NOTIFY \* HTTP\/1\.1\r?\n/i.test(headers) && /^nts:[ \t]*ssdp:alive[ \t]*\r?$/im.test(headers)) hint();
  });
  socket.on('error', unavailable);
  socket.on('close', unavailable);
  try {
    socket.bind(1900, multicast, () => {
      if (stopped) return;
      try {
        socket.addMembership(multicast, address);
        listening = true;
        if (!burst) schedule(30000);
      } catch { unavailable(); }
    });
  } catch { unavailable(); }
  // lgtv2 makes its own initial connection on construction.
  if (!listening) schedule(8000);
  return {
    hint,
    online() {
      connected = true;
      burst = 0;
      clearTimeout(timer);
    },
    offline() {
      connected = false;
      lastSignal = -Infinity;
      burst = 1;
      schedule(1500);
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      try { socket.close(); } catch { /* Not bound. */ }
    }
  };
}
