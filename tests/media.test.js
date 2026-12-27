import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { library, range } from '../server/media.js';
test('My Video는 지정한 네 공유만 표시하며 선택 이후에도 다른 경로와 숨김 폴더를 거부', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'onair-folders-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mounts = ['21.MOVIE', '22.한국 드라마', '23.해외 드라마', '24.TV'];
  for (const name of [...mounts, '25.Other', '24.TV.backup']) {
    mkdirSync(join(root, name, '#recycle'), { recursive: true });
    writeFileSync(join(root, name, 'sample.mp4'), 'video');
    writeFileSync(join(root, name, '#recycle', 'sample.mp4'), 'blocked');
  }
  const selected = library(root, mounts).select('');
  assert.deepEqual(selected.list('').map((e) => e.name), mounts);
  assert.equal(selected.file('22.한국 드라마/sample.mp4').size, 5);
  assert.equal(selected.select('24.TV').file('sample.mp4').size, 5);
  assert.throws(() => selected.select('25.Other'));
  assert.throws(() => selected.file('24.TV.backup/sample.mp4'));
  assert.throws(() => selected.file('21.MOVIE/#recycle/sample.mp4'));
  assert.throws(() => selected.file('21.MOVIE/../25.Other/sample.mp4'));
  assert.throws(() => library(root, []));
  assert.throws(() => library(root, ['../25.Other']));
});
test('폴더만 노출하고 영상 경로 이탈 차단, 구간 탐색', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'media-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '공개'));
  mkdirSync(join(root, '다른 폴더'));
  writeFileSync(join(root, '공개', '영상.mp4'), 'abc');
  const media = library(root);
  assert.deepEqual(
    media.list('', true).map((v) => v.name),
    ['공개', '다른 폴더']
  );
  assert.throws(() => media.file('공개/../다른 폴더/x.mp4'));
  assert.throws(() => media.file('C:/secrets'));
  assert.equal(media.list('공개')[0].name, '영상.mp4');
  assert.deepEqual(range('bytes=0-1', 3), [0, 1]);
  assert.deepEqual(range('bytes=-2', 3), [1, 2]);
  assert.equal(range('bytes=3-', 3), null);
});

test('My Video 한글 SMI·언어 접미사·Subs/작품명·ASS 및 파일 경계', async t => {
  const {captionText}=await import('../server/media.js');
  const root=mkdtempSync(join(tmpdir(),'mytv-sub-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const media=library(root);
  writeFileSync(join(root,'film.mkv'),'video');
  writeFileSync(join(root,'film.en.srt'),'en');
  writeFileSync(join(root,'film.kor.SMI'),'kor');
  assert.equal(media.file('film.mkv').caption,join(root,'film.kor.SMI'));
  writeFileSync(join(root,'film 2.mkv'),'video');
  mkdirSync(join(root,'Subs','film 2'),{recursive:true});
  writeFileSync(join(root,'Subs','film 2','1_English.srt'),'en');
  writeFileSync(join(root,'Subs','film 2','5_Korean.srt'),'kr');
  assert.equal(media.file('film 2.mkv').caption,join(root,'Subs','film 2','5_Korean.srt'));
  writeFileSync(join(root,'other.mp4'),'video');
  assert.equal(media.file('other.mp4').caption,undefined);
  const smi=Buffer.concat([Buffer.from('<SYNC Start=1500><P Class=ENCC>English<P Class=KRCC>'),
    Buffer.from([0xc7,0xd1,0xb1,0xdb]),Buffer.from('<br>second<SYNC Start=4050><P>&nbsp;')]);
  assert.match(captionText(smi,'.smi'),/00:00:01\.500 --> 00:00:04\.050\n한글\nsecond/);
  assert.match(captionText(Buffer.from('Dialogue: 0,0:00:05.32,0:00:07.12,Default,,0,0,0,,{\\i1}말\\N둘'),'.ass'),/05\.320 --> 00:00:07\.120\n말\n둘/);
  assert.match(captionText(Buffer.from('1\r\n00:00:00,000 --> 00:00:02,500\r\n안녕'),'.srt'),/02\.500\n안녕/);
  assert.match(captionText(Buffer.from('1\n00:00:00,100 --> 00:00:03,000\n반가워요'),'.smi'),/00:00:00\.100 --> 00:00:03\.000\n반가워요/);
  assert.equal(captionText(Buffer.from('WEBVTT\n\n00:01.000 --> 00:02.000\nHi'),'.vtt'),'WEBVTT\n\n00:01.000 --> 00:02.000\nHi');
});
