// app/worker/plan.js in Node: a plan must give exactly the bytes chdman reads (chd_cd_compressor and
// chd_rawfile_compressor in engine/mame/src/tools/chdman.cpp). `chdmanReads` below is those two written
// out frame by frame, the slow and obvious way, over the same random discs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const source = fs.readFileSync(fileURLToPath(new URL('../../app/worker/plan.js', import.meta.url)), 'utf8');
const { planSource, planHunks, planStretch, planSums, sumStretches, crcCombine } = new Function(source + '\nreturn { planSource, planHunks, planStretch, planSums, sumStretches, crcCombine };')();
const FRAME = 2448;

function random(seed) { // mulberry32
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const int = (rnd, lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
const noise = (rnd, n) => Uint8Array.from({ length: n }, () => int(rnd, 1, 255));

// a disc of random tracks, as chdman would describe it, and the same disc read frame by frame
function randomDisc(rnd) {
  const files = {}, parts = {}, runs = [], frames = [];
  let start = 0;
  const tracks = int(rnd, 1, 6);
  for (let t = 0; t < tracks; t++) {
    const unit = [2048, 2336, 2352, 2448][int(rnd, 0, 3)], count = int(rnd, 1, 40), extra = int(rnd, 0, 3);
    const swap = unit >= 2352 && rnd() < 0.4, offset = int(rnd, 0, 2) * 16, name = '/in/' + t + '.bin';
    const data = noise(rnd, offset + unit * count + int(rnd, 0, 100));
    files[name] = data;
    // the file itself in pieces, zeros among them, cut anywhere
    const list = [];
    for (let at = 0; at < data.length;) {
      const len = Math.min(data.length - at, int(rnd, 1, data.length)), zero = rnd() < 0.2;
      if (zero) data.fill(0, at, at + len);
      const before = int(rnd, 0, 9);
      list.push({ blob: zero ? null : { bytes: Uint8Array.of(...noise(rnd, before), ...data.subarray(at, at + len)) }, at: zero ? 0 : before, len });
      at += len;
    }
    parts[name] = list;
    // some frames no file holds (padframes), somewhere in the track
    const padAt = int(rnd, 0, count), pad = rnd() < 0.3 ? int(rnd, 0, count - padAt) : 0;
    for (const [from, to] of [[0, padAt], [padAt + pad, count]]) {
      if (to > from) runs.push({ file: name, dst: (start + from) * FRAME, src: offset + from * unit, units: to - from, srcUnit: unit, dstUnit: FRAME, swap });
    }
    for (let f = 0; f < count + extra; f++) {
      const out = new Uint8Array(FRAME);
      if (f < count && !(f >= padAt && f < padAt + pad)) {
        out.set(data.subarray(offset + f * unit, offset + (f + 1) * unit));
        if (swap) for (let k = 0; k < 2352; k += 2) [out[k], out[k + 1]] = [out[k + 1], out[k]];
      }
      frames.push(out);
    }
    start += count + extra;
  }
  return { parts, runs, image: Uint8Array.from(Buffer.concat(frames)) };
}
// the image in hunks, with chdman's tail: the bytes the hunk 256 before has in the same place
function hunksOf(image, hb) {
  const count = Math.ceil(image.length / hb), out = new Uint8Array(count * hb);
  out.set(image);
  const used = image.length % hb;
  if (used && count > 256) out.copyWithin((count - 1) * hb + used, (count - 257) * hb + used, (count - 256) * hb);
  return out;
}
const reader = plan => (blob, at, len) => {
  const bytes = plan.blobs[blob].bytes.slice(at, at + len);
  assert.equal(bytes.length, len, 'a read past the end of a file');
  return bytes;
};
function check(plan, want, rnd, note) {
  const hb = plan.hunkBytes, count = want.length / hb;
  for (let first = 0; first < count;) {
    const n = Math.min(count - first, int(rnd, 1, 40)), out = noise(rnd, (n + 1) * hb);
    planHunks(plan, first, n, out, reader(plan));
    assert.ok(Buffer.from(out.buffer, 0, n * hb).equals(Buffer.from(want.buffer, first * hb, n * hb)), `${note}: hunks ${first} to ${first + n - 1}`);
    first += n;
  }
}

test('random CDs come out as chdman reads them', () => {
  for (let seed = 1; seed <= 400; seed++) {
    const rnd = random(seed), disc = randomDisc(rnd), perHunk = [1, 2, 8][seed % 3];
    const plan = planSource(disc.runs, disc.image.length, perHunk * FRAME, name => disc.parts[name]);
    assert.ok(plan, `seed ${seed} has a plan`);
    // (posted to a worker, a plan is a copy)
    const copy = structuredClone(plan);
    copy.blobs = plan.blobs;
    check(copy, hunksOf(disc.image, perHunk * FRAME), rnd, 'seed ' + seed);
  }
});

test('a plain image, whole or from an offset, with a last hunk it does not fill', () => {
  const rnd = random(7), blob = { bytes: noise(rnd, 700000) };
  for (const [offset, length, hb] of [[0, 700000, 4096], [512, 300 * 2048 + 1024, 2048], [16, 100, 4096], [0, 257 * 512, 512], [0, 257 * 512 + 1, 512], [0, 4096, 4096]]) {
    const runs = [{ file: 'a.iso', dst: 0, src: offset, units: length, srcUnit: 1, dstUnit: 1, swap: false }];
    const plan = planSource(runs, length, hb, () => [{ blob, at: 0, len: 700000 }]);
    check(plan, hunksOf(blob.bytes.slice(offset, offset + length), hb), rnd, [offset, length, hb].join());
  }
});

test('one stretch of one blob needs no copy, and only then', () => {
  const blob = { bytes: noise(random(3), 40960) }, other = { bytes: noise(random(4), 8192) };
  const run = (units, file = 'a') => ({ file, dst: 0, src: 100, units, srcUnit: 1, dstUnit: 1, swap: false });
  const plan = planSource([run(40000)], 40000, 4096, () => [{ blob, at: 10, len: 40950 }]);
  assert.deepEqual(planStretch(plan, 2, 3), { blob: 0, at: 110 + 8192, len: 12288 });
  assert.equal(planStretch(plan, 8, 2), null, 'the last hunk has a tail');
  const split = planSource([run(40000)], 40000, 4096, () => [{ blob, at: 0, len: 8292 }, { blob: null, at: 0, len: 8192 }, { blob: other, at: 0, len: 8192 }, { blob, at: 0, len: 20000 }]);
  assert.deepEqual(planStretch(split, 0, 2), { blob: 0, at: 100, len: 8192 });
  assert.equal(planStretch(split, 1, 2), null, 'over a border');
  assert.equal(planStretch(split, 2, 1), null, 'zeros');
  assert.deepEqual(planStretch(split, 4, 2), { blob: 1, at: 0, len: 8192 });
  const frames = planSource([{ file: 'a', dst: 0, src: 0, units: 16, srcUnit: 2352, dstUnit: FRAME, swap: false }], 16 * FRAME, FRAME, () => [{ blob, at: 0, len: 40950 }]);
  assert.equal(planStretch(frames, 0, 1), null, 'frames are spread out');
});

test('a compressed image among plain ones is read as what it holds', () => {
  const rnd = random(11), iso = { bytes: noise(rnd, 40 * 2048) }, raw = { bytes: noise(rnd, 20 * 2352) };
  const parts = { a: [{ blob: iso, at: 0, len: 40 * 2048, ciso: true }], b: [{ blob: raw, at: 0, len: 20 * 2352 }] };
  const run = (file, dst, units, srcUnit) => ({ file, dst: dst * FRAME, src: 0, units, srcUnit, dstUnit: FRAME, swap: false });
  const plan = planSource([run('a', 0, 40, 2048), run('b', 40, 20, 2352)], 64 * FRAME, 8 * FRAME, name => parts[name]);
  assert.deepEqual(plan.packed, [true, false]);
  const asked = [], out = new Uint8Array(64 * FRAME), want = new Uint8Array(64 * FRAME);
  planHunks(plan, 0, 8, out, (blob, at, len) => { asked.push([blob, at, len]); return reader(plan)(blob, at, len); });
  for (let f = 0; f < 60; f++) want.set(f < 40 ? iso.bytes.subarray(f * 2048, (f + 1) * 2048) : raw.bytes.subarray((f - 40) * 2352, (f - 39) * 2352), f * FRAME);
  assert.ok(Buffer.from(out).equals(Buffer.from(want)));
  assert.deepEqual(asked, [[0, 0, 40 * 2048], [1, 0, 20 * 2352]], 'one read each: unpacking a block twice costs time');
  const dvd = planSource([{ file: 'a', dst: 0, src: 0, units: 40 * 2048, srcUnit: 1, dstUnit: 1, swap: false }], 40 * 2048, 4096, name => parts[name]);
  assert.deepEqual(planStretch(dvd, 3, 5), { blob: 0, at: 3 * 4096, len: 5 * 4096 });
});

test('what chdman would read wrong or not at all has no plan', () => {
  const blob = { bytes: new Uint8Array(100 * 2352) }, parts = () => [{ blob, at: 0, len: 100 * 2352 }];
  const run = more => ({ file: 'a', dst: 0, src: 0, units: 100, srcUnit: 2352, dstUnit: FRAME, swap: false, ...more });
  const plan = (runs, logical = 200 * FRAME, hb = 8 * FRAME, p = parts) => planSource(runs, logical, hb, p);
  assert.ok(plan([run()]));
  assert.equal(plan([]), null, 'no runs');
  assert.equal(plan([run()], 200 * FRAME, 8 * FRAME, () => null), null, 'a store only the job worker reads');
  assert.equal(plan([run({ units: 101 })]), null, 'past the end of the file');
  assert.equal(plan([run({ src: 1 })]), null, 'past the end of the file by a byte');
  assert.equal(plan([run()], 99 * FRAME), null, 'past the end of the image');
  assert.equal(plan([run(), run({ dst: 99 * FRAME })]), null, 'overlapping runs');
  assert.equal(plan([run()], 200 * FRAME, 1000), null, 'frames that straddle hunks');
  assert.equal(plan([run({ dst: 1 })]), null, 'between frames');
  assert.equal(plan([run({ srcUnit: 2449, units: 1 })]), null, 'units that overlap');
  assert.equal(plan([run({ units: 0 })]), null, 'an empty run');
});

/* ---------- checksums of the source, from the image (planSums) ---------- */

// what wasm_hash_append (wasm/wasm_helper.cpp) makes of an image
function hashImage(plan, image) {
  if (plan.whole) return [[zlib.crc32(image), image.length]];
  const sums = Array.from({ length: plan.count }, () => [0, 0]);
  for (let i = 0; i < plan.segs.length; i += 5) {
    const [start, end, track, bytes, swap] = plan.segs.slice(i, i + 5);
    for (let f = start; f < end; f++) {
      const data = Buffer.from(image.subarray(f * FRAME, f * FRAME + bytes));
      if (swap) for (let k = 0; k + 1 < bytes; k += 2) [data[k], data[k + 1]] = [data[k + 1], data[k]];
      sums[track] = [zlib.crc32(data, sums[track][0]), sums[track][1] + bytes];
    }
  }
  return sums;
}

test('two CRC-32s make the one of both pieces', () => {
  const rnd = random(5);
  for (const [a, b] of [[10, 0], [0, 10], [1, 1], [100, 4095], [70000, 65536], [3, 1000003]]) {
    const first = noise(rnd, a), second = noise(rnd, b);
    assert.equal(crcCombine(zlib.crc32(first), zlib.crc32(second), b), zlib.crc32(Buffer.concat([first, second])), `${a} + ${b}`);
  }
});

test('files and their tracks get the checksums they have, or none', () => {
  let had = 0, none = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const rnd = random(1000 + seed), disc = randomDisc(rnd), wanted = [], want = [];
    for (const [file, list] of Object.entries(disc.parts)) {
      const bytes = Buffer.concat(list.map(p => p.blob ? p.blob.bytes.subarray(p.at, p.at + p.len) : new Uint8Array(p.len)));
      const run = disc.runs.find(r => r.file === file), last = disc.runs.filter(r => r.file === file).at(-1);
      if (!run) continue;
      // what chdman reads of the file, in one piece, in two, and a stretch that ends between sectors or past it
      const start = run.src, end = last.src + last.units * last.srcUnit, middle = start + int(rnd, 0, (end - start) / run.srcUnit) * run.srcUnit;
      for (const [from, to] of [[start, end], [start, middle], [middle, end], [start, end - 1], [start, bytes.length + 1], [start + 1, end]]) {
        if (from >= to || !rnd || rnd() < 0.2) continue;
        wanted.push({ file, start: from, end: to });
        want.push((to - from) % run.srcUnit || (from - start) % run.srcUnit || to > bytes.length ? null : zlib.crc32(bytes.subarray(from, to)));
      }
    }
    wanted.push({ file: '/in/other.bin', start: 0, end: 10 });
    want.push(null);
    const plan = planSums(disc.runs, disc.image.length, wanted);
    if (!plan) continue;
    const got = sumStretches(plan, hashImage(plan, disc.image));
    got.forEach((v, i) => {
      if (v === null) none++; else had++;
      // (a stretch with unread frames in the middle can't be had, which is no error)
      if (v !== null || want[i] === null) assert.equal(v, want[i], `seed ${seed}: ${JSON.stringify(wanted[i])}`);
    });
  }
  assert.ok(had > 1000 && none > 300, `${had} had, ${none} not`);
});

test('a plain image has one checksum, of all of it', () => {
  const blob = noise(random(8), 8192), run = { file: 'a', dst: 0, src: 0, units: 8192, srcUnit: 1, dstUnit: 1, swap: false };
  const plan = planSums([run], 8192, [{ file: 'a', start: 0, end: 8192 }, { file: 'a', start: 0, end: 4096 }]);
  assert.deepEqual(plan, { segs: null, count: 0, whole: true, parts: [[[0, 8192]], null] });
  assert.deepEqual(sumStretches(plan, hashImage(plan, blob)), [zlib.crc32(blob), null]);
  assert.deepEqual(sumStretches(plan, [[1, 8000]]), [null, null], 'of another size: not that file');
  assert.equal(planSums([{ ...run, src: 512, units: 7680 }], 7680, [{ file: 'a', start: 0, end: 8192 }]), null, 'only part of the file is in the image');
  assert.equal(planSums([run], 8192, [{ file: 'b', start: 0, end: 8192 }]), null);
});
