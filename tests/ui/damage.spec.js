// Damaged, incomplete and unusual sources: each must end as an error or a warning that names the problem, never as
// a finished CHD that quietly holds less, or other, data than the disc (review of 2.3.0, 2026-12-26).
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '../support/app.js';
import { FIXTURES, TESTS } from '../support/paths.js';
import { chdman, nativeChdman, sha1File } from '../support/native.js';
import { makeZip } from '../support/zip.js';
import { makeAiffFromPcm, makeExtensibleWav24, makeFlacFromPcm, makeMdsV1, makeMinimalMp3, makePcm } from '../support/images.js';

// (a folder per worker: tests run side by side)
const rel = `gen/damage/${process.env.TEST_PARALLEL_INDEX || 0}/`, dir = path.join(FIXTURES, rel);
const write = (name, data) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), data); return rel + name; };
const read = name => fs.readFileSync(path.join(FIXTURES, name));
const cut = (buf, part) => buf.subarray(0, Math.floor(buf.length * part));
const msf = f => [Math.floor(f / 4500), Math.floor(f / 75) % 60, f % 75].map(n => String(n).padStart(2, '0')).join(':');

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

/* ---- one BIN with tracks of different sector sizes ---- */

// the 2,048-byte user data of raw MODE1 sectors
const cooked = raw => Buffer.concat(Array.from({ length: raw.length / 2352 }, (_, s) => raw.subarray(s * 2352 + 16, s * 2352 + 2064)));
// a PC Engine disc: 2,048-byte data, then two audio tracks after PREGAP lines, as one BIN and as a file per track
function mixedDisc() {
  const data = cooked(read('pce iso.bin')), a = makePcm(80), b = makePcm(60);
  a.fill(0x11, 0, 64); b.fill(0x22, 0, 64);
  const n1 = data.length / 2048, two = f => `    PREGAP 00:02:00\n    INDEX 01 ${msf(f)}\n`;
  write('mix.bin', Buffer.concat([data, a, b]));
  write('mix.cue', `FILE "mix.bin" BINARY\n  TRACK 01 MODE1/2048\n    INDEX 01 00:00:00\n  TRACK 02 AUDIO\n${two(n1)}  TRACK 03 AUDIO\n${two(n1 + 80)}`);
  write('mix1.bin', data); write('mix2.bin', a); write('mix3.bin', b);
  write('mixsplit.cue', `FILE "mix1.bin" BINARY\n  TRACK 01 MODE1/2048\n    INDEX 01 00:00:00\nFILE "mix2.bin" BINARY\n  TRACK 02 AUDIO\n${two(0)}FILE "mix3.bin" BINARY\n  TRACK 03 AUDIO\n${two(0)}`);
  return { data, a, b, one: ['mix.cue', 'mix.bin'].map(n => rel + n), split: ['mixsplit.cue', 'mix1.bin', 'mix2.bin', 'mix3.bin'].map(n => rel + n) };
}

for (const target of ['universal', 'esde-modern', 'handheld-linux', 'mister', 'legacy']) {
  test(`one BIN of 2,048-byte data and audio converts as its separate tracks do (${target})`, async ({ app }) => {
    const disc = mixedDisc(), made = [];
    for (const [name, files] of [['mix', disc.one], ['mixsplit', disc.split]]) {
      await app.open({ settings: { target, keepCue: false } });
      await app.add(files);
      const card = app.job(name);
      await app.settled(card);
      await expect(card.locator('.sysbadge')).toHaveText('PCE');
      await app.run(card);
      made.push((await app.downloads(card)).find(o => o.name.endsWith('.chd')));
    }
    // the CHD's SHA-1 of its data and track list (the files differ: they can keep their own cue sheets)
    const [one, split] = made.map(o => fs.readFileSync(o.path).toString('hex', 84, 104));
    expect(one).toBe(split);
    if (!nativeChdman()) return;
    // and the audio is the disc's, not only the same in both
    const out = path.join(dir, 'x-' + target);
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out);
    chdman(['extractcd', '-i', made[0].path, '-o', path.join(out, 'o.cue'), '-ob', path.join(out, 'o.bin')]);
    const all = fs.readFileSync(path.join(out, 'o.bin'));
    expect(all.subarray(0, disc.data.length).equals(disc.data)).toBe(true);
    expect(all.indexOf(disc.a)).toBeGreaterThanOrEqual(disc.data.length);
    expect(all.indexOf(disc.b)).toBeGreaterThan(all.indexOf(disc.a));
  });
}

test('one BIN with 2,048-byte data after audio is recognized, and its tracks match a DAT', async ({ app }) => {
  const { data } = mixedDisc(), audio = makePcm(90);
  const crc = b => (b32(b) >>> 0).toString(16).padStart(8, '0');
  write('second.bin', Buffer.concat([audio, data]));
  write('second.cue', `FILE "second.bin" BINARY\n  TRACK 01 AUDIO\n    INDEX 01 00:00:00\n  TRACK 02 MODE1/2048\n    INDEX 01 ${msf(90)}\n`);
  write('second.dat', '<?xml version="1.0"?>\n<datafile><header><name>PC Engine (Test)</name></header><game name="Second Track (Test)">' +
    [audio, data].map((b, i) => `<rom name="t${i + 1}.bin" size="${b.length}" crc="${crc(b)}"/>`).join('') + '</game></datafile>');
  await app.open();
  await app.add([rel + 'second.dat']);
  await app.add([rel + 'second.cue', rel + 'second.bin']);
  const card = app.jobs().first();
  await app.settled(card);
  await expect(card.locator('.sysbadge')).toHaveText('PCE');
  await expect(card.locator('.dat-note')).toContainText('All 2 tracks match “Second Track (Test)”');
});
function b32(buf) {
  let c = 0xffffffff;
  for (const x of buf) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; }
  return ~c;
}

/* ---- incomplete images ---- */

test('an .mdf without all the sectors of its .mds is refused, on CD and DVD', async ({ app }) => {
  const cd = read('twine.bin'), dvd = read('frwl.iso'), sectors = cd.length / 2352;
  const cdMds = makeMdsV1({ isDvd: false, tracks: [{ modeByte: 0xAB, hasSub: false, adrCtl: 0x41, stride: 2352, length: sectors, offset: 0 }] });
  write('cutcd.mds', cdMds);
  write('cutcd.mdf', cd.subarray(0, Math.floor(sectors / 2) * 2352));
  write('cutdvd.mds', makeMdsV1({ isDvd: true, tracks: [{ modeByte: 0xAA, hasSub: false, adrCtl: 0x14, stride: 2048, length: dvd.length / 2048, offset: 0 }] }));
  write('cutdvd.mdf', dvd.subarray(0, Math.floor(dvd.length / 4096) * 2048));
  // the run-out after the last track can be missing: converted, with a note
  write('runout.mds', cdMds);
  write('runout.mdf', cd.subarray(0, (sectors - 100) * 2352));
  await app.open();
  await app.add(['cutcd.mds', 'cutcd.mdf', 'cutdvd.mds', 'cutdvd.mdf', 'runout.mds', 'runout.mdf'].map(n => rel + n));
  for (const name of ['cutcd', 'cutdvd']) {
    await expect(app.job(name)).toHaveAttribute('data-state', 'error');
    await expect(app.job(name).locator('.note.err')).toContainText('The .mdf file is incomplete: ');
  }
  const card = app.job('runout');
  await app.settled(card);
  await expect(card).toContainText('ends 100 sectors before the end its .mds file gives');
  await app.run(card);
});

test('an ISO shorter than its volume says so, and still converts', async ({ app }) => {
  const iso = read('homebrew.iso'), sectors = iso.readUInt32LE(16 * 2048 + 80);
  expect(sectors).toBeGreaterThan(700);
  write('short.iso', iso.subarray(0, Math.floor(sectors / 2) * 2048));
  await app.open();
  await app.add([rel + 'short.iso', 'homebrew.iso']);
  const card = app.job('short');
  await app.settled(card);
  await app.settled(app.job('homebrew'));
  await expect(app.job('homebrew').locator('.cut-note')).toHaveCount(0);
  await expect(card.locator('.cut-note')).toContainText(`This image may be incomplete. Its disc header lists ${sectors.toLocaleString('en-US')} sectors, but the file holds ${Math.floor(sectors / 2).toLocaleString('en-US')}.`);
  await app.run(card);
});

test('a damaged file stored without compression in a zip isn’t converted; a good one next to it is', async ({ app }) => {
  const iso = Buffer.from(read('homebrew.iso')), good = Buffer.from(iso);
  iso[iso.length >> 1] ^= 1;
  const zip = write('stored.zip', makeZip([
    { name: 'damaged.iso', data: iso, method: 0, crc: b32(good) >>> 0 },
    { name: 'good.iso', data: good, method: 0 },
  ]));
  await app.open();
  await app.add([zip]);
  await expect(app.jobs()).toHaveCount(2);
  await app.run(app.job('good'));
  await app.settled(app.job('damaged'));
  await app.job('damaged').locator('.job-foot button.primary').click();
  await app.waitState(app.job('damaged'), 'error');
  await expect(app.job('damaged').locator('.note.err')).toContainText('damaged.iso is damaged in the zip: its checksum doesn’t match');
});
