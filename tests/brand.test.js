import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

test('홈과 부모폰이 출처를 확인한 동일한 앱 로고와 DS923+ 사진을 쓴다', () => {
  const assets = JSON.parse(readFileSync('tv/art/sources.json', 'utf8'));
  assert.deepEqual(assets.map(a => a.file), [
    'tv/art/youtube.png', 'tv/art/netflix.png', 'tv/art/coupang.webp',
    'tv/art/plex.png', 'tv/art/nas.png',
  ]);
  const tv = readFileSync('tv/screen.js', 'utf8');
  const phone = readFileSync('web/app.js', 'utf8');
  for (const { file, source, sha256 } of assets) {
    assert.equal(new URL(source).protocol, 'https:');
    assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'), sha256, file);
    assert.ok(tv.includes('src="' + file.slice(3) + '"'), file);
    assert.ok(phone.includes('src="/' + file + '"'), file);
  }
});
