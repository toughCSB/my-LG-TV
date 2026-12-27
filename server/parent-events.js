// The stream contains only invalidations. All private data still comes from
// the normal authenticated state request, including after device replacement.
export function parentEvents() {
  const clients = new Set();
  let heartbeat, pending;
  function write(client, data) {
    const {res, valid} = client;
    if (res.destroyed || res.writableEnded || !valid() || res.writableNeedDrain) {
      clients.delete(client);
      res.end();
    } else res.write(data);
  }
  function broadcast(data) {
    for (const client of clients) write(client, data);
    if (!clients.size) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
  }
  return {
    open(res, valid) {
      if (clients.size >= 12) {
        res.writeHead(429);
        return res.end();
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store, no-transform',
        'X-Accel-Buffering': 'no',
      });
      const client = {res, valid};
      clients.add(client);
      res.once('close', () => {
        clients.delete(client);
        if (!clients.size) {
          clearInterval(heartbeat);
          heartbeat = null;
        }
      });
      res.write('data: ready\n\n');
      heartbeat ??= setInterval(() => broadcast(': alive\n\n'), 25000);
    },
    changed() {
      if (!clients.size || pending) return;
      pending = setTimeout(() => {
        pending = null;
        broadcast('data: refresh\n\n');
      }, 70);
    },
    stop() {
      clearInterval(heartbeat);
      clearTimeout(pending);
      for (const {res} of clients) res.end();
      clients.clear();
    },
  };
}
