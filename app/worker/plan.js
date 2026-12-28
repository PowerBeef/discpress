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

function swapPairs(bytes, at, len) {
  if (!((bytes.byteOffset + at) & 1)) {
    var words = new Uint16Array(bytes.buffer, bytes.byteOffset + at, len >> 1);
    for (var i = 0; i < words.length; i++) words[i] = (words[i] << 8) | (words[i] >> 8);
    return;
  }
  for (var k = at; k + 1 < at + len; k += 2) { var t = bytes[k]; bytes[k] = bytes[k + 1]; bytes[k + 1] = t; }
}

