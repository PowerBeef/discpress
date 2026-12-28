// Dreamcast GD-ROMs of any track layout, and CHDs of them as MAME 0.290's chdman writes them.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const F = 2352;
const zeros = n => Buffer.alloc(n * F);
const two = n => String(n).padStart(2, '0');

/** Bytes that look random and are the same in every run. */
function noise(seed, bytes) {
  const blocks = [];
  for (let i = 0; i * 32 < bytes; i++) blocks.push(crypto.createHash('sha256').update(`${seed}:${i}`).digest());
  return Buffer.concat(blocks).subarray(0, bytes);
}

/**
 * A Dreamcast disc of each GD-ROM layout (`hd`, the tracks of the high-density area: true = data, false = audio), as
 * Redump lays it out (a cue sheet, each track's pregap at the start of its own file) and as TOSEC does (a GDI: track
 * 2's pregap in no file, the others at the end of the previous file, but for a last data track after audio, whose 3 s
 * are 75 frames there and 150 in no file). `gaps: 'out'` leaves all of them out of the GDI's files, as many GDIs do.
 * The pregaps are zeros, so all hold the same disc.
 */
export function gdDisc(dir, name, hd, { gaps = 'tosec', ip = null } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const write = (file, data) => { fs.writeFileSync(path.join(dir, file), data); return path.join(dir, file); };
  const tracks = [{ data: true, frames: 300, pregap: 0 }, { data: false, frames: 200, pregap: 150 },
    ...hd.map((data, i) => ({ data, frames: 100 + 37 * i, pregap: i === 0 ? 0 : (data && i === hd.length - 1) ? 225 : 150 }))];
  tracks.forEach((t, i) => { t.body = noise(90 + i, t.frames * F); });
  if (ip) ip.copy(tracks[2].body, 0); // (a system area, for a disc that the page is to identify)
  let cue = '';
  tracks.forEach((t, i) => {
    const file = `${name} (Track ${i + 1}).bin`;
    write(file, Buffer.concat([zeros(t.pregap), t.body]));
    if (i === 0) cue += 'REM SINGLE-DENSITY AREA\r\n';
    if (i === 2) cue += 'REM HIGH-DENSITY AREA\r\n';
    cue += `FILE "${file}" BINARY\r\n  TRACK ${two(i + 1)} ${t.data ? 'MODE1/2352' : 'AUDIO'}\r\n` +
      (t.pregap ? `    INDEX 00 00:00:00\r\n    INDEX 01 00:0${t.pregap / 75}:00\r\n` : '    INDEX 01 00:00:00\r\n');
  });
  let gdi = `${tracks.length}\n`, lba = 0;
  tracks.forEach((t, i) => {
    const next = tracks[i + 1], file = `${name}${two(i + 1)}.${t.data ? 'bin' : 'raw'}`;
    // what of the next track's pregap is at the end of this file (the rest is in no file)
    t.tail = i >= 2 && next && gaps !== 'out' ? (next.data && !t.data && i + 2 === tracks.length ? 75 : next.pregap) : 0;
    if (i === 1) lba = 450;
    if (i === 2) lba = 45000;
    t.start = lba;
    gdi += `${i + 1} ${lba} ${t.data ? 4 : 0} 2352 ${file} 0\n`;
    write(file, Buffer.concat([t.body, zeros(t.tail)]));
    lba += t.frames + (next ? next.pregap : 0);
  });
  return { dir, tracks, cue: write(`${name}.cue`, cue), gdi: write(`${name}.gdi`, gdi) };
}

/** Replaces the track list of a CHD (its CHGD entries), and the SHA-1 that covers it. */
export function relist(chd, list) {
  const file = fs.readFileSync(chd), sha1 = data => crypto.createHash('sha1').update(data).digest();
  const texts = list.map(text => Buffer.from(text + '\0')), hashes = [];
  let at = file.length;
  file.writeBigUInt64BE(BigInt(at), 48); // where the entries start
  const entries = texts.map((text, i) => {
    const head = Buffer.alloc(16);
    head.write('CHGD', 0);
    head.writeUInt32BE(0x01000000 + text.length, 4); // (covered by the SHA-1)
    at += 16 + text.length;
    if (i + 1 < texts.length) head.writeBigUInt64BE(BigInt(at), 8);
    hashes.push(Buffer.concat([Buffer.from('CHGD'), sha1(text)]));
    return Buffer.concat([head, text]);
  });
  sha1(Buffer.concat([file.subarray(64, 84), ...hashes.sort(Buffer.compare)])).copy(file, 84);
  fs.writeFileSync(chd, Buffer.concat([file, ...entries]));
}

/**
 * The CHD MAME 0.290's chdman makes of `disc` (gdDisc), made with 0.289's: the same frames in the same order, then the
 * track list MAME 0.290 writes. From a GDI, a gap that no file holds is only a number there, counted on top of those
 * before it from track 4 on (`counted`: as they would be without that mistake); from a cue sheet each pregap stays at
 * the start of its track. engine.spec.js
 * compares them with MAME's own where build/chdman-0.290 is there (scripts/build-upstream.sh 0.290), as in CI.
 */
export function newerChd(bin, disc, source, out, { counted = false } = {}) {
  const work = fs.mkdtempSync(`${out}-`);
  const list = [];
  let gdi = `${disc.tracks.length}\n`, lba = 0, sum = 0;
  disc.tracks.forEach((t, i) => {
    const kept = source === 'cue';
    const before = disc.tracks[i - 1];
    // the gap before this track, that no file of the GDI holds
    const gap = i ? t.start - before.start - before.frames - before.tail : 0;
    const left = i === 2 ? 0 : kept ? t.pregap : gap; // (what is before track 3 is track 2's padding)
    let frames = t.frames + (kept ? t.pregap : t.tail), pad = 0;
    if (i > 2 && !kept) sum += gap;
    if (i === 1) {
      const all = 45000 - disc.tracks[0].frames - (!kept && counted ? gap : 0);
      pad = all - frames;
      frames = all;
    }
    const type = t.data ? 'MODE1_RAW' : 'AUDIO';
    list.push(`TRACK:${i + 1} TYPE:${type} SUBTYPE:NONE FRAMES:${frames} PAD:${pad} PREGAP:${i > 2 && !kept && !counted ? sum : left} ` +
      `PGTYPE:${kept && left ? 'V' + type : 'MODE1'} PGSUB:NONE POSTGAP:0`);
    const file = `t${i + 1}.bin`;
    fs.writeFileSync(path.join(work, file), Buffer.concat([zeros(kept ? t.pregap : 0), t.body, zeros(kept ? 0 : t.tail), zeros(pad)]));
    gdi += `${i + 1} ${lba} ${t.data ? 4 : 0} 2352 ${file} 0\n`;
    lba += frames;
  });
  fs.writeFileSync(path.join(work, 'x.gdi'), gdi);
  execFileSync(bin, ['createcd', '-i', path.join(work, 'x.gdi'), '-o', out, '-f'], { stdio: ['ignore', 'pipe', 'pipe'] });
  relist(out, list);
  fs.rmSync(work, { recursive: true });
  return out;
}
