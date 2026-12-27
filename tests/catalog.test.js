import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { catalog } from '../server/catalog.js';
test('승인 목록, SHA-256, 프로필 및 기기 주소를 확인한 후에만 설치 요청', async (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'catalog-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const blob = '!<arch>\nfixture';
  const record = {
    id: 'com.test.sample',
    name: 'Test',
    version: '1.0.0',
    source: 'local',
    file: 'sample.ipk',
    sha256: createHash('sha256').update(blob).digest('hex'),
  };
  fs.writeFileSync(join(dir, 'test.json'), JSON.stringify(record));
  fs.writeFileSync(join(dir, record.file), blob);
  const calls = [];
  const register = async (cmd, args) => {
    if (cmd === 'ares-setup-device')
      return JSON.stringify([
        {
          name: 'living',
          profile: 'tv',
          deviceinfo: { ip: '192.168.0.30', user: 'prisoner', port: '9922' },
        },
      ]);
    calls.push([cmd, ...args]);
  };
  const store = catalog([dir], register);
  assert.equal(store.list().length, 1);
  await assert.rejects(store.install(record, 'living', '192.168.0.31'));
  assert.equal(calls.length, 0);
  await store.install(record, 'living', '192.168.0.30');
  assert.equal(calls[0][0], 'ares-install');
  fs.appendFileSync(join(dir, record.file), 'tampered');
  await assert.rejects(store.install(record, 'living', '192.168.0.30'));
  assert.equal(calls.length, 1);
});
