// app/worker/plan.js in Node: a plan must give exactly the bytes chdman reads (chd_cd_compressor and
// chd_rawfile_compressor in engine/mame/src/tools/chdman.cpp). `chdmanReads` below is those two written
// out frame by frame, the slow and obvious way, over the same random discs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = fs.readFileSync(fileURLToPath(new URL('../../app/worker/plan.js', import.meta.url)), 'utf8');
const { planSource, planHunks, planStretch } = new Function(source + '\nreturn { planSource, planHunks, planStretch };')();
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
