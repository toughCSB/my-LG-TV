import { createSocket } from 'node:dgram';
import { isIPv4 } from 'node:net';
import { once } from 'node:events';

// AdGuard sends just the single home PWA name here on loopback. No recursion,
// logging, external interface or forwarding. Empty AAAA/HTTPS answers keep
// phones from following the unrelated public wildcard to the internet.
export async function parentDns(hostname, address, port = 4393) {
  if (!/^mytv\.[a-z0-9-]+\.familyds\.com$/.test(hostname) || !isIPv4(address))
    throw Error('부모폰 전용 주소를 확인하세요.');
  const name = Buffer.concat(hostname.split('.').map(label =>
    Buffer.concat([Buffer.from([label.length]), Buffer.from(label)])));
  const end = 12 + name.length + 1;
  const ip = Buffer.from(address.split('.').map(Number));
  const server = createSocket('udp4');
  server.on('message', (msg, client) => {
    if (client.address !== '127.0.0.1' || msg.length < 17 || msg.length > 4096 ||
        (msg[2] & 0xf8) !== 0 || msg.readUInt16BE(4) !== 1) return;
    const flags = 0x8080 | (msg.readUInt16BE(2) & 0x0100);
    const header = Buffer.alloc(12);
    msg.copy(header, 0, 0, 2);
    const matches = msg.length >= end + 4 && msg[end] === 0 && msg.readUInt16BE(end + 2) === 1 &&
      msg.toString('latin1',12,end - 1).toLowerCase() === name.toString('latin1');
    if (!matches) {
      header.writeUInt16BE(flags | 5, 2);
      server.send(header,client.port,client.address);
      return;
    }
    header.writeUInt16BE(flags | 0x0400, 2);
    header.writeUInt16BE(1, 4);
    const response = [header, msg.subarray(12,end+4)];
    if (msg.readUInt16BE(end) === 1) {
      header.writeUInt16BE(1,6);
      // Pointer to the question name, A record, IN class, TTL 60, 4 bytes.
      response.push(Buffer.from([0xc0,12, 0,1, 0,1, 0,0,0,60, 0,4]),ip);
    }
    server.send(response,client.port,client.address);
  });
  server.bind(port,'127.0.0.1');
  await once(server,'listening');
  server.on('error', () => console.error('부모폰 내부 주소 응답 오류'));
  return server;
}
