// Damaged, incomplete and unusual sources: each must end as an error or a warning that names the problem, never as
// a finished CHD that quietly holds less, or other, data than the disc (review of 2.3.0, 2026-12-26).
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '../support/app.js';
import { FIXTURES, TESTS } from '../support/paths.js';
import { sha1File } from '../support/native.js';
import { makeAiffFromPcm, makeExtensibleWav24, makeFlacFromPcm, makeMinimalMp3, makePcm } from '../support/images.js';

// (a folder per worker: tests run side by side)
const rel = `gen/damage/${process.env.TEST_PARALLEL_INDEX || 0}/`, dir = path.join(FIXTURES, rel);
const write = (name, data) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), data); return rel + name; };
const read = name => fs.readFileSync(path.join(FIXTURES, name));
const cut = (buf, part) => buf.subarray(0, Math.floor(buf.length * part));

/* ---- audio tracks ---- */

// two seconds: more than the 0.26 s an MP3's or Ogg Vorbis file's own length may be off by, even cut in half
const PCM = makePcm(150);
const OGG = fs.readFileSync(path.join(TESTS, 'support', 'tone.ogg')); // 3 s of a sine tone (ffmpeg, libvorbis)

// an MP3 whose Info frame says it has 150 frames of audio, as LAME writes
function mp3WithLength() {
  const mp3 = Buffer.from(makeMinimalMp3(151));
  mp3.write('Info', 36, 'latin1'); mp3.writeUInt32BE(1, 40); mp3.writeUInt32BE(150, 44);
  return mp3;
}
function flip(buf, at, n = 64) {
  const b = Buffer.from(buf);
  for (let i = 0; i < n; i++) b[at + i] ^= 0x5a;
  return b;
}
// a FLAC whose frames are all good but whose MD5 is another track's
function flacWrongMd5() {
  const b = Buffer.from(makeFlacFromPcm(PCM));
  b[8 + 18] ^= 1;
  return b;
}
function wavHeaderSize(wav, size) {
  const b = Buffer.from(wav);
  b.writeUInt32LE(size >>> 0, b.indexOf('data', 0, 'latin1') + 4);
  return b;
}
const wav24 = makeExtensibleWav24(PCM);

const BAD = [
  ['a FLAC cut in half', 'flac', () => cut(makeFlacFromPcm(PCM), 0.5)],
  ['a FLAC without its last frame', 'flac', () => makeFlacFromPcm(PCM).subarray(0, -1000)],
  ['a FLAC with damaged bytes', 'flac', () => flip(makeFlacFromPcm(PCM), 100_000)],
  ['a FLAC whose audio isn\'t what was encoded (MD5)', 'flac', flacWrongMd5],
  ['an MP3 cut in half', 'mp3', () => cut(mp3WithLength(), 0.5)],
  ['an Ogg Vorbis file cut in half', 'ogg', () => cut(OGG, 0.5)],
  ['an Ogg Vorbis file cut near its end', 'ogg', () => OGG.subarray(0, -20)],
  ['an Ogg Vorbis file with damaged bytes', 'ogg', () => flip(OGG, OGG.length - 300, 8)],
  ['a 24-bit WAV cut in half', 'wav', () => cut(wav24, 0.5)],
  ['an AIFF cut in half', 'aiff', () => cut(makeAiffFromPcm(PCM), 0.5)],
];
const GOOD = [
  ['a FLAC', 'flac', () => makeFlacFromPcm(PCM)],
  ['a FLAC with a tag after it', 'flac', () => Buffer.concat([makeFlacFromPcm(PCM), Buffer.from('TAG'), Buffer.alloc(125)])],
  ['an MP3 with its length', 'mp3', mp3WithLength],
  ['an MP3 whose length counts one frame too many', 'mp3', () => { const b = mp3WithLength(); b.writeUInt32BE(151, 44); return b; }],
  ['an Ogg Vorbis file', 'ogg', () => OGG],
  ['an Ogg Vorbis file with a tag after it', 'ogg', () => Buffer.concat([OGG, Buffer.from('TAG'), Buffer.alloc(125)])],
  ['a 24-bit WAV written to a pipe (no size)', 'wav', () => wavHeaderSize(wav24, 0xffffffff)],
  ['a 24-bit WAV whose size counts its header', 'wav', () => wavHeaderSize(wav24, PCM.length / 4 * 6 + 44)],
];
function audioDisc(name, x, data) {
  write('t1.bin', read('lone.bin'));
  write(name + '.' + x, data);
  write(name + '.cue', `FILE "t1.bin" BINARY\n  TRACK 01 MODE1/2352\n    INDEX 01 00:00:00\nFILE "${name}.${x}" WAVE\n  TRACK 02 AUDIO\n    INDEX 01 00:00:00\n`);
  return [name + '.cue', 't1.bin', name + '.' + x].map(n => rel + n);
}

BAD.forEach(([what, x, make], i) => test(`${what} stops the conversion and is named`, async ({ app }) => {
  await app.open({ settings: { target: 'universal' } });
  await app.add(audioDisc('bad' + i, x, make()));
  const card = app.job('bad' + i);
  await app.settled(card);
  await app.run(card, { expectState: 'error' });
  await expect(card.locator('.note.err')).toContainText(`"bad${i}.${x}" is damaged or incomplete`);
  await expect(card.locator('.result .out')).toHaveCount(0); // no CHD to save
}));

test('healthy audio tracks with odd lengths, sizes and tags still convert', async ({ app }) => {
  for (const [i, [what, x, make]] of GOOD.entries()) {
    await app.open({ settings: { target: 'universal' } });
    await app.add(audioDisc('good' + i, x, make()));
    const card = app.job('good' + i);
    await app.settled(card);
    await app.run(card);
    await expect(card.locator('.result'), what).toContainText('Done.');
  }
});

test('a disc of 99 tracks, 98 of them FLAC, makes the CHD of the same disc as BIN files', async ({ app }) => {
  const flac = [], bin = [];
  let cueF = 'FILE "t1.bin" BINARY\n  TRACK 01 MODE1/2352\n    INDEX 01 00:00:00\n', cueB = cueF;
  write('t1.bin', read('lone.bin'));
  for (let t = 2; t <= 99; t++) {
    const pcm = makePcm(4 + t % 3), n = String(t).padStart(2, '0');
    pcm.writeInt16LE(t, 0); // each its own
    flac.push(write(`m${n}.flac`, makeFlacFromPcm(pcm)));
    bin.push(write(`m${n}.bin`, pcm));
    const tail = `  TRACK ${n} AUDIO\n    INDEX 01 00:00:00\n`;
    cueF += `FILE "m${n}.flac" WAVE\n${tail}`;
    cueB += `FILE "m${n}.bin" BINARY\n${tail}`;
  }
  write('many flac.cue', cueF);
  write('many bin.cue', cueB);
  const made = [];
  for (const [name, files] of [['many flac', flac], ['many bin', bin]]) {
    await app.open({ settings: { target: 'universal' } });
    await app.add([rel + name + '.cue', rel + 't1.bin', ...files]);
    const card = app.job(name);
    await app.settled(card);
    await app.run(card);
    made.push(sha1File((await app.downloads(card))[0].path));
  }
  expect(made[0]).toBe(made[1]);
});
