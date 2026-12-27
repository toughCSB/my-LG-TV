import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Resolver} from 'node:dns/promises';
import {readFileSync} from 'node:fs';
import {parentDns} from '../server/parent-dns.js';
import {parentProxyAllowed} from '../server/app.js';

test('설치용 DNS · 내부 주소 한 건, 외부 인터페이스와 재귀 조회 없음', async t => {
  const name='mytv.example.familyds.com';
  const dns=await parentDns(name,'192.168.1.10',0);
  t.after(()=>dns.close());
  const {address,port}=dns.address();
  assert.equal(address,'127.0.0.1');
  const resolver=new Resolver({timeout:500,tries:1});
  resolver.setServers([address+':'+port]);
  assert.deepEqual(await resolver.resolve4(name,{ttl:true}),[{address:'192.168.1.10',ttl:60}]);
  assert.deepEqual(await resolver.resolve4(name.toUpperCase()),['192.168.1.10']);
  await assert.rejects(resolver.resolve6(name),{code:'ENODATA'});
  await assert.rejects(resolver.resolve4('other.test'));
  await assert.rejects(parentDns('not-authorized.test','192.168.1.10',0));
});
test('부모 PWA · 정확한 HTTPS 전달 경로 및 집 Wi-Fi만 허용',()=>{
  const good = {'x-forwarded-proto':'https','x-forwarded-for':'192.168.1.20'};
  const allowed = (headers,ip='127.0.0.1')=>parentProxyAllowed(ip,headers,'192.168.1.10');
  assert.ok(allowed(good));
  assert.equal(allowed(good,'192.168.1.33'),false);
  for (const value of ['192.168.2.2','127.0.0.1','192.168.1.20, 192.168.1.30','203.0.113.9',undefined])
    assert.equal(allowed({...good,'x-forwarded-for':value}),false);
  assert.equal(allowed({...good,'x-forwarded-proto':'http'}),false);
  assert.equal(allowed({...good,'x-tv':'invalid'}),false);
});
test('Chrome 설치 · 아이콘 실측, 시작 주소, 독립 창, QR이나 개인정보 없는 바로가기',()=>{
  const m=JSON.parse(readFileSync('web/manifest.webmanifest','utf8'));
  assert.equal(m.id,'/');
  assert.equal(m.scope,'/');
  assert.equal(m.start_url,'/');
  assert.equal(m.display,'standalone');
  for (const n of [192,512]) {
    const icon=m.icons.find(i=>i.sizes===n+'x'+n);
    assert.equal(icon.type,'image/png');
    const raw=readFileSync('web'+icon.src);
    assert.equal(raw.readUInt32BE(16),n);
    assert.equal(raw.readUInt32BE(20),n);
  }
  assert.ok(m.shortcuts.every(item=>/^\/#(home|history)$/.test(item.url)));
});
