import fs from 'node:fs';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { check } from './time.js';
import { hash } from './auth.js';

async function cli(command, args) {
  const bin = resolve('node_modules/@webos-tools/cli/bin', command + '.js');
  // Device records include private fields. Never print CLI output to logs or send it to a browser.
  const result = await promisify(execFile)(process.execPath, [bin, ...args], {
    timeout: 90000,
    windowsHide: true,
  });
  return result.stdout;
}
export function catalog(roots, run = cli) {
  let installing = false;
  function entries() {
    const rows = [];
    for (const dir of roots) {
      if (!fs.existsSync(dir)) continue;
      for (const file of fs.readdirSync(dir)) {
        if (!file.endsWith('.json')) continue;
        try {
          const pathname = join(dir, file);
          const info = fs.lstatSync(pathname);
          if (!info.isFile() || info.size > 16384) continue;
          const {
            name,
            id,
            version,
            source,
            sha256,
            file: packageName,
          } = JSON.parse(fs.readFileSync(pathname, 'utf8'));
          if (
            !/^[a-z0-9][a-z0-9.-]+$/.test(id) ||
            !name ||
            !version ||
            !source ||
            !/^\w[\w.-]*\.ipk$/.test(packageName) ||
            !/^[a-f0-9]{64}$/.test(sha256)
          )
            continue;
          const path = join(dir, packageName);
          const stat = fs.lstatSync(path);
          if (stat.isFile() && stat.size <= 150 * 1024 * 1024)
            rows.push({ name, id, version, source, sha256, path });
        } catch {
          continue;
        }
      }
    }
    return rows;
  }
  async function install(item, device, host) {
    check(!installing, '다른 설치가 진행 중입니다.');
    check(device && /^[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(device) && host);
    installing = true;
    try {
      const d = JSON.parse(await run('ares-setup-device', ['--listfull'])).find((x) => x.name === device);
      check(
        d?.profile === 'tv' &&
          d.deviceinfo?.ip === host &&
          d.deviceinfo.user === 'prisoner' &&
          String(d.deviceinfo.port) === '9922',
        '기기 이름, 주소와 개발자 모드를 확인하세요.'
      );
      const file = entries().find((f) => f.id === item.id && f.sha256 === item.sha256);
      check(file, '등록한 패키지가 없습니다.');
      const buf = fs.readFileSync(file.path);
      check(
        buf.subarray(0, 8).toString() === '!<arch>\n' && hash(buf) === file.sha256,
        '패키지 검증에 실패했습니다.'
      );
      await run('ares-install', ['--device', device, file.path]);
    } finally {
      installing = false;
    }
  }
  return { list: () => entries().map(({ path, ...row }) => row), install };
}
