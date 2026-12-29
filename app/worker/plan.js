/* ---------------- source plan ---------------- */

// Where each byte of the image comes from, so that a helper can read its own hunks. chdman describes
// its input as runs of files (chd_file_compressor::source_run): units of srcUnit bytes that go dstUnit
// bytes apart into the image from dst on, their audio swapped if swap says so; the rest is zeros.
// planSource joins that with the parts each file is made of. A plan is plain data and Blobs, so it can be
// posted to a worker, and nothing here needs a browser: tests/plan/plan.test.js runs it in Node.
//   parts: [{ blob: an index into blobs, or -1 for zeros, at: where in that blob, len: bytes }]
// A blob can be a CSO or ZSO (packed[index]): then at and len count bytes of the ISO in it, and read unpacks them.
var SWAP_BYTES = 2352;

// runs: chdman's; parts(name): what a file is made of, as [{ blob: Blob or null, at, len, ciso }], or null when
// only the job worker can read it. Returns the plan, or null: then chdman reads the source itself, and
// reports what is wrong with it.
function planSource(runs, logical, hunkBytes, parts) {
  if (!runs.length || !(logical > 0) || !(hunkBytes > 0)) return null;
  var plan = { hunkBytes: hunkBytes, logical: logical, blobs: [], packed: [], files: [], runs: [] }, fileOf = Object.create(null), end = 0;
  for (var i = 0; i < runs.length; i++) {
    var r = runs[i], packed = r.srcUnit === 1 && r.dstUnit === 1;
    if (!(r.file in fileOf)) {
      var list = parts(r.file);
      if (!list) return null;
      var size = 0;
      fileOf[r.file] = plan.files.length;
      plan.files.push(list.map(function (p) {
        var b = -1;
        if (p.blob) { b = plan.blobs.indexOf(p.blob); if (b < 0) { b = plan.blobs.push(p.blob) - 1; plan.packed.push(!!p.ciso); } }
        var part = { blob: b, at: p.at, len: p.len, from: size };
        size += p.len;
        return part;
      }));
      plan.files[fileOf[r.file]].size = size;
    }
    var file = fileOf[r.file];
    // in order, whole units that fit, inside the file and the image, and frames that don't straddle hunks
    if (!(r.units > 0) || !(r.srcUnit > 0) || r.srcUnit > r.dstUnit || r.dst < end || (r.swap && r.dstUnit < SWAP_BYTES)) return null;
    end = r.dst + r.units * r.dstUnit;
    if (end > logical || r.src + r.units * r.srcUnit > plan.files[file].size) return null;
    if (!packed && (hunkBytes % r.dstUnit || r.dst % r.dstUnit)) return null;
    plan.runs.push({ file: file, dst: r.dst, end: end, src: r.src, srcUnit: r.srcUnit, dstUnit: r.dstUnit, swap: !!r.swap });
  }
  // (posting a plan copies its arrays, not a property added to one)
  plan.files = plan.files.map(function (f) { return { size: f.size, parts: f.slice() }; });
  return plan;
}

// The bytes [from, from + len) of a file: a view of what read gives when they lie in one blob
function planBytes(plan, file, from, len, read) {
  var parts = plan.files[file].parts, lo = 0, hi = parts.length - 1;
  while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (parts[mid].from <= from) lo = mid; else hi = mid - 1; }
  var p = parts[lo], out = null, done = 0;
  if (p.blob >= 0 && from + len <= p.from + p.len) return read(p.blob, p.at + from - p.from, len);
  out = new Uint8Array(len);
  for (; done < len; lo++) {
    p = parts[lo];
    var at = from + done - p.from, n = Math.min(len - done, p.len - at);
    if (p.blob >= 0 && n > 0) out.set(read(p.blob, p.at + at, n), done);
    done += n;
  }
  return out;
}

// The place of count hunks from hunk first on when they are one stretch of a single blob, else null:
// what a read of it returns is then the hunks themselves, with nothing to fill in or to copy
function planStretch(plan, first, count) {
  var from = first * plan.hunkBytes, len = count * plan.hunkBytes;
  for (var i = 0; i < plan.runs.length; i++) {
    var r = plan.runs[i];
    if (r.dst > from || r.end < from + len) continue;
    if (r.dstUnit !== 1) return null;
    var at = r.src + from - r.dst, parts = plan.files[r.file].parts;
    for (var k = 0; k < parts.length; k++) {
      var p = parts[k];
      if (p.from <= at && at + len <= p.from + p.len) return p.blob < 0 ? null : { blob: p.blob, at: p.at + at - p.from, len: len };
    }
    return null;
  }
  return null;
}

// Fills out with count hunks from hunk first on. read(blob index, position, length) returns those bytes, or
// throws. Like chdman 0.289, a last hunk that the data doesn't fill ends with what the hunk 256 before it
// has there, or zeros.
function planHunks(plan, first, count, out, read) {
  var hb = plan.hunkBytes, start = first * hb, stop = Math.min((first + count) * hb, plan.logical);
  var runs = plan.runs, lo = 0, hi = runs.length;
  out.fill(0, 0, count * hb);
  while (lo < hi) { var mid = (lo + hi) >> 1; if (runs[mid].end <= start) lo = mid + 1; else hi = mid; }
  for (; lo < runs.length && runs[lo].dst < stop; lo++) {
    var r = runs[lo], a = Math.max(start, r.dst), b = Math.min(stop, r.end);
    if (r.dstUnit === 1) {
      out.set(planBytes(plan, r.file, r.src + a - r.dst, b - a, read), a - start);
      continue;
    }
    var unit = (a - r.dst) / r.dstUnit, units = Math.ceil((b - a) / r.dstUnit);
    var data = planBytes(plan, r.file, r.src + unit * r.srcUnit, units * r.srcUnit, read);
    for (var u = 0, from = 0, to = a - start; u < units; u++, from += r.srcUnit, to += r.dstUnit) {
      out.set(data.subarray(from, from + r.srcUnit), to);
      if (r.swap) swapPairs(out, to, SWAP_BYTES);
    }
  }
  var last = Math.ceil(plan.logical / hb) - 1, used = plan.logical % hb;
  if (used && last >= first && last < first + count && last >= 256) {
    var before = new Uint8Array(hb);
    planHunks(plan, last - 256, 1, before, read);
    out.set(before.subarray(used), (last - first) * hb + used);
  }
}

// The CRC-32s of stretches of the source's files, made of the image as it is hashed: the page needs them to find
// the disc in its database and DAT files, and would read all of it again. wanted: [{ file, start, end }]. chdman's
// runs say where in the image each stretch is, if all of it is there and in order. Returns what wasm_hash_begin
// takes (segs, count, whole) and, per stretch, the sums it is made of: [[number, bytes], ...], or null when it
// can't be had. Null when none can.
var CD_FRAME = 2448;
function planSums(runs, logical, wanted) {
  var numbers = Object.create(null), segs = [], count = 0, whole = false;
  // the pieces of a stretch: [first byte, end, first frame, chdman's run], cut at the runs' borders and at cuts
  function pieces(w, cuts) {
    var list = [], at = w.start, frame = 0;
    for (var i = 0; i < runs.length && at < w.end; i++) {
      var r = runs[i], size = r.units * r.srcUnit;
      if (r.file !== w.file || r.src + size <= at) continue;
      // (audio with subcode next to it isn't swapped as a whole)
      if (r.src > at || r.dstUnit !== CD_FRAME || r.dst % CD_FRAME || r.dst < frame || (r.swap && r.srcUnit !== 2352)) return null;
      while (at < w.end && at < r.src + size) {
        var to = Math.min(r.src + size, w.end);
        cuts.forEach(function (c) { if (c > at && c < to) to = c; });
        if ((at - r.src) % r.srcUnit || (to - r.src) % r.srcUnit) return null;
        list.push([at, to, r.dst / CD_FRAME + (at - r.src) / r.srcUnit, r]);
        at = to;
      }
      frame = r.dst + r.units * CD_FRAME;
    }
    return at < w.end || !list.length ? null : list;
  }
  var parts = wanted.map(function (w) {
    var mine = runs.filter(function (r) { return r.file === w.file; });
    if (mine.length === 1 && mine[0].dstUnit === 1 && mine[0].srcUnit === 1) {
      if (mine[0].dst || w.start !== mine[0].src || w.end - w.start !== mine[0].units || mine[0].units !== logical) return null;
      whole = true;
      return [[0, logical]];
    }
    return pieces(w, []);
  });
  // one stretch can hold others, as a .bin does its tracks: cut where any of them starts or ends
  if (!whole) parts = parts.map(function (had, i) {
    if (!had) return null;
    var cuts = [];
    wanted.forEach(function (o, k) { if (parts[k] && o.file === wanted[i].file) cuts.push(o.start, o.end); });
    return pieces(wanted[i], cuts).map(function (p) {
      var k = wanted[i].file + ' ' + p[0];
      if (!(k in numbers)) {
        numbers[k] = count;
        segs.push([p[2], p[2] + (p[1] - p[0]) / p[3].srcUnit, count++, p[3].srcUnit, p[3].swap ? 1 : 0]);
      }
      return [numbers[k], p[1] - p[0]];
    });
  });
  if (!whole && !count) return null;
  segs.sort(function (a, b) { return a[0] - b[0]; });
  for (var s = 1; s < segs.length; s++) if (segs[s][0] < segs[s - 1][1]) return null;
  return { segs: whole ? null : [].concat.apply([], segs), count: whole ? 0 : count, whole: whole, parts: parts };
}
// sums: [[CRC-32, bytes], ...] by number. Returns the CRC-32 of each stretch, or null
function sumStretches(plan, sums) {
  return plan.parts.map(function (list) {
    if (!list || !list.every(function (p) { return sums[p[0]] && sums[p[0]][1] === p[1]; })) return null;
    return list.reduce(function (crc, p) { return crcCombine(crc, sums[p[0]][0], p[1]); }, 0);
  });
}
// the CRC-32 of two pieces of data, one after the other, from theirs and the length of the second (as zlib's
// crc32_combine: the first is moved on by that many zero bytes, squaring the step for one zero bit)
function crcCombine(first, second, length) {
  function times(matrix, v) { for (var sum = 0, i = 0; v; v >>>= 1, i++) if (v & 1) sum ^= matrix[i]; return sum; }
  function square(m) { return m.map(function (v) { return times(m, v); }); }
  if (!length) return first;
  var step = [0xEDB88320 | 0], i;
  for (i = 0; i < 31; i++) step.push(1 << i);
  for (i = 0; i < 3; i++) step = square(step); // one zero byte
  for (; length; length = Math.floor(length / 2), step = square(step)) if (length % 2) first = times(step, first);
  return (first ^ second) >>> 0;
}

function swapPairs(bytes, at, len) {
  if (!((bytes.byteOffset + at) & 1)) {
    var words = new Uint16Array(bytes.buffer, bytes.byteOffset + at, len >> 1);
    for (var i = 0; i < words.length; i++) words[i] = (words[i] << 8) | (words[i] >> 8);
    return;
  }
  for (var k = at; k + 1 < at + len; k += 2) { var t = bytes[k]; bytes[k] = bytes[k + 1]; bytes[k + 1] = t; }
}

