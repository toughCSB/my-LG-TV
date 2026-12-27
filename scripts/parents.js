// Run interactively on the NAS inside the manager container. Never print a QR token.
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { randomBytes, scryptSync } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

const role = process.argv[2];
if (!process.stdin.isTTY || !process.stdout.isTTY || !['mom', 'dad', 'init-pin'].includes(role)) {
  console.error('NAS 대화형 터미널에서 node scripts/parents.js mom | dad | init-pin 중 하나를 실행하세요.');
  process.exit(1);
}
if (role === 'init-pin') {
  const rl = createInterface({
    terminal: true, input: process.stdin,
    output: new Writable({ write(_chunk, _encoding, done) { done(); } }),
    historySize: 0,
  });
  try {
    process.stdout.write('TV 부모 모드 PIN 네 자리 (입력 숨김) > ');
    const first = await rl.question('');
    process.stdout.write('\n한 번 더 입력 > ');
    const second = await rl.question('');
    console.log();
    if (!/^\d{4}$/.test(first) || first !== second) throw Error('네 자리 숫자 두 번이 일치해야 합니다.');
    const salt = randomBytes(16).toString('hex');
    const digest = scryptSync(first, salt, 32).toString('hex');
    await writeFile('.local/home/parent-pin.json', JSON.stringify({salt, digest}), {flag:'wx', mode:0o600});
    console.log('부모 모드 PIN을 설정했습니다.');
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    console.error('기존 PIN 파일을 유지했습니다.');
    process.exitCode = 1;
  } finally { rl.close(); }
} else {
  const response = await fetch('http://127.0.0.1:4381/api/setup', {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(5000),
    headers:{'X-OnAir':'1', 'Content-Type':'application/json'},
    body: JSON.stringify({user:role, issue:true}),
  });
  if (!response.ok) throw Error('부모폰 등록 설정과 서버 상태를 확인하세요.');
  const {pin} = await response.json();
  if (!/^\d{4}$/.test(pin)) throw Error('일회용 번호 발급 실패');
  console.log((role==='mom'?'엄마':'아빠') + ' 폰 등록용 일회용 번호 ' + pin + '  ·  10분 안에 사용하세요.');
}
