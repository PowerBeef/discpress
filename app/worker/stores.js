/* ---------------- storage backends ---------------- */

function BlobStore(blob) {
  this.blob = blob;
  this.sizeV = blob.size;
  this.cache = new Map();
  this.readonly = true;
}
// The files read last, newest at the end. Only these keep their blocks: the job reads a disc's files one after
// another, with a look into a neighbour, and a disc in 60 files would otherwise keep 6 MB of each until the end.
var blobRecent = [], BLOBS_KEPT = 3;
BlobStore.prototype.block = function (bi) {
  if (blobRecent[blobRecent.length - 1] !== this) {
    var at = blobRecent.indexOf(this);
    if (at >= 0) blobRecent.splice(at, 1);
    blobRecent.push(this);
    if (blobRecent.length > BLOBS_KEPT) blobRecent.shift().cache.clear();
  }
  var b = this.cache.get(bi);
  if (b) {
    this.cache.delete(bi);
    this.cache.set(bi, b);
    return b;
  }
  var start = bi * BLOCK;
  b = readNow(this.blob, start, Math.min(this.sizeV, start + BLOCK));
  this.cache.set(bi, b);
  if (this.cache.size > 6) this.cache.delete(this.cache.keys().next().value);
  return b;
};
BlobStore.prototype.read = function (dst, pos, len) {
  try { return this.read2(dst, pos, len); }
  catch (e) {
    if (e && typeof e.errno === 'number') throw e;
    postMessage({ type: 'notice', level: 'error', message: 'Reading the input failed: ' + (e && e.message || e) });
    throw { errno: ERR.EIO };
  }
};
BlobStore.prototype.read2 = function (dst, pos, len) {
  if (pos >= this.sizeV) return 0;
  len = Math.min(len, this.sizeV - pos);
  if (len >= BLOCK) {
    dst.set(readNow(this.blob, pos, pos + len), 0);
    return len;
  }
  var done = 0;
  while (done < len) {
    var p = pos + done, bi = Math.floor(p / BLOCK), off = p - bi * BLOCK;
    var blk = this.block(bi);
    var n = Math.min(len - done, blk.length - off);
    if (n <= 0) break;
    dst.set(blk.subarray(off, off + n), done);
    done += n;
  }
  return done;
};

// What a store is made of, for the source plan (planSource): parts of Blobs, and zeros. Null when only
// the job worker can read it: decoded or strided data, and copies in private storage, which it has locked.
function storeParts(store) {
  if (store instanceof BlobStore) return [{ blob: store.blob, at: 0, len: store.sizeV }];
  if (store instanceof ZeroStore) return [{ blob: null, at: 0, len: store.sizeV }];
  if (!(store instanceof ConcatStore)) return null;
  var list = [];
  for (var i = 0; i < store.parts.length; i++) {
    var part = store.parts[i], inner = storeParts(part.store), from = part.start, left = part.len;
    if (!inner) return null;
    for (var k = 0; k < inner.length && left > 0; k++) {
      if (from >= inner[k].len) { from -= inner[k].len; continue; }
      var n = Math.min(left, inner[k].len - from);
      list.push({ blob: inner[k].blob, at: inner[k].at + from, len: n });
      left -= n; from = 0;
    }
    if (left > 0) return null;
  }
  return list;
}

function MemStore() {
  this.chunks = [];
  this.sizeV = 0;
}
MemStore.prototype.read = function (dst, pos, len) {
  if (pos >= this.sizeV) return 0;
  len = Math.min(len, this.sizeV - pos);
  var done = 0;
  while (done < len) {
    var p = pos + done, ci = Math.floor(p / BLOCK), off = p - ci * BLOCK;
    var n = Math.min(len - done, BLOCK - off);
    var c = this.chunks[ci];
    if (c) dst.set(c.subarray(off, off + n), done);
    else dst.fill(0, done, done + n);
    done += n;
  }
  return done;
};
MemStore.prototype.write = function (src, pos) {
  var len = src.length, done = 0;
  while (done < len) {
    var p = pos + done, ci = Math.floor(p / BLOCK), off = p - ci * BLOCK;
    var n = Math.min(len - done, BLOCK - off);
    var c = this.chunks[ci];
    if (!c) {
      try { c = this.chunks[ci] = new Uint8Array(BLOCK); }
      catch (e) { throw { errno: ERR.ENOSPC }; }
    }
    c.set(src.subarray(done, done + n), off);
    done += n;
  }
  if (pos + len > this.sizeV) this.sizeV = pos + len;
  return len;
};
MemStore.prototype.truncate = function (n) {
  if (n < this.sizeV) {
    var keep = Math.ceil(n / BLOCK);
    this.chunks.length = Math.min(this.chunks.length, keep);
    var tail = n - (keep - 1) * BLOCK;
    if (keep > 0 && this.chunks[keep - 1] && tail < BLOCK) this.chunks[keep - 1].fill(0, tail);
  }
  this.sizeV = n;
};
var zeroBlock = null;
MemStore.prototype.toBlob = function () {
  var parts = [], remaining = this.sizeV;
  for (var i = 0; remaining > 0; i++) {
    var n = Math.min(BLOCK, remaining);
    var c = this.chunks[i];
    if (!c) {
      if (!zeroBlock) zeroBlock = new Uint8Array(BLOCK);
      c = zeroBlock;
    }
    parts.push(n === BLOCK ? c : c.subarray(0, n));
    remaining -= n;
  }
  return new Blob(parts, { type: 'application/octet-stream' });
};

// Virtual zero-filled file of arbitrary length (zero RAM): used for materialized PREGAP/POSTGAP
// and PC multi-session lead-out repairs without copying or allocating buffers.
function ZeroStore(size) {
  this.sizeV = Math.max(0, size || 0);
  this.readonly = true;
}
ZeroStore.prototype.read = function (dst, pos, len) {
  if (pos >= this.sizeV) return 0;
  len = Math.min(len, this.sizeV - pos);
  dst.fill(0, 0, len);
  return len;
};

// Virtual concatenation of { store, start, len } slices (including ZeroStore, BlobStore,
// OpfsStore, EcmStore, PbpStore) with zero copying or temporary files.
function ConcatStore(parts) {
  this.rawParts = parts || [];
  this.parts = [];
  this.readonly = true;
  this.sizeV = 0;
  this.last = 0;
  this.rebuild();
}
ConcatStore.prototype.rebuild = function () {
  this.parts = [];
  var off = 0;
  for (var i = 0; i < this.rawParts.length; i++) {
    var p = this.rawParts[i];
    if (!p || !p.store) continue;
    var st = p.start || 0;
    var ln = p.autoLen ? Math.max(0, p.store.sizeV - st) : (p.len || 0);
    if (!(ln > 0)) continue;
    this.parts.push({ store: p.store, start: st, len: ln, off: off });
    off += ln;
  }
  this.sizeV = off;
  this.last = 0;
};
ConcatStore.prototype.setModule = function () {
  this.rebuild();
};
ConcatStore.prototype.read = function (dst, pos, len) {
  if (pos >= this.sizeV) return 0;
  len = Math.min(len, this.sizeV - pos);
  var done = 0, parts = this.parts, idx = this.last;
  if (idx >= parts.length || pos < parts[idx].off || pos >= parts[idx].off + parts[idx].len) {
    var lo = 0, hi = parts.length - 1;
    while (lo < hi) {
      var mid = (lo + hi + 1) >> 1;
      if (parts[mid].off <= pos) lo = mid; else hi = mid - 1;
    }
    idx = lo;
  }
  while (done < len && idx < parts.length) {
    var p = parts[idx], rel = (pos + done) - p.off;
    if (rel >= p.len) { idx++; continue; }
    var want = Math.min(len - done, p.len - rel);
    var got = p.store.read(dst.subarray(done, done + want), p.start + rel, want);
    if (got <= 0) break;
    done += got;
    if (rel + got >= p.len) idx++;
  }
  this.last = Math.min(idx, Math.max(0, parts.length - 1));
  return done;
};

// Virtual sector-strided slice of a disc image (Alcohol 120% .mdf, DiscJuggler .cdi, or
// CloneCD .img + planar .sub transposed to bit-interleaved 96-byte RW_RAW subchannels).
function StrideSliceStore(base, offset, count, dataSize, stride, subStore, subOffset) {
  this.base = base;
  this.offset = offset || 0;
  this.count = count || 0;
  this.dataSize = dataSize || 2352;
  this.stride = stride || this.dataSize;
  this.subStore = subStore || null;
  this.subOffset = subOffset || 0;
  this.outSec = this.subStore ? (this.dataSize + 96) : this.dataSize;
  this.sizeV = this.count * this.outSec;
  this.readonly = true;
  this.chunkSecs = 256;
  this.cache = null;
}
StrideSliceStore.prototype.transposePlanarSub = function (src, sOff, dst, dOff) {
  for (var s = 0; s < 96; s++) {
    var bi = s >> 3, sh = 7 - (s & 7), v = 0;
    if ((src[sOff + bi] >>> sh) & 1) v |= 0x80;
    if ((src[sOff + 12 + bi] >>> sh) & 1) v |= 0x40;
    if ((src[sOff + 24 + bi] >>> sh) & 1) v |= 0x20;
    if ((src[sOff + 36 + bi] >>> sh) & 1) v |= 0x10;
    if ((src[sOff + 48 + bi] >>> sh) & 1) v |= 0x08;
    if ((src[sOff + 60 + bi] >>> sh) & 1) v |= 0x04;
    if ((src[sOff + 72 + bi] >>> sh) & 1) v |= 0x02;
    if ((src[sOff + 84 + bi] >>> sh) & 1) v |= 0x01;
    dst[dOff + s] = v;
  }
};
StrideSliceStore.prototype.chunk = function (ci) {
  if (this.cache && this.cache.ci === ci) return this.cache.data;
  var first = ci * this.chunkSecs;
  var n = Math.min(this.chunkSecs, this.count - first);
  var out = new Uint8Array(n * this.outSec);
  var raw = new Uint8Array(n * this.stride);
  var got = this.base.read(raw, this.offset + first * this.stride, raw.length);
  var subRaw = null;
  if (this.subStore) {
    subRaw = new Uint8Array(n * 96);
    this.subStore.read(subRaw, this.subOffset + first * 96, subRaw.length);
  }
  for (var i = 0; i < n; i++) {
    var rOff = i * this.stride, oOff = i * this.outSec;
    if (rOff + this.dataSize <= got) out.set(raw.subarray(rOff, rOff + this.dataSize), oOff);
    else if (rOff < got) out.set(raw.subarray(rOff, got), oOff);
    if (subRaw) this.transposePlanarSub(subRaw, i * 96, out, oOff + this.dataSize);
  }
  this.cache = { ci: ci, data: out };
  return out;
};
StrideSliceStore.prototype.read = function (dst, pos, len) {
  if (pos >= this.sizeV) return 0;
  len = Math.min(len, this.sizeV - pos);
  if (!this.subStore && this.stride === this.dataSize) {
    return this.base.read(dst, this.offset + pos, len);
  }
  var done = 0, span = this.chunkSecs * this.outSec;
  while (done < len) {
    var p = pos + done, ci = Math.floor(p / span), data = this.chunk(ci), off = p - ci * span;
    var n = Math.min(len - done, data.length - off);
    if (n <= 0) break;
    dst.set(data.subarray(off, off + n), done);
    done += n;
  }
  return done;
};
StrideSliceStore.prototype.free = function () { this.cache = null; };

// Windowed on-demand Red Book 44.1 kHz 16-bit LE stereo PCM decoder backed by wasm/audio.cpp
// (FLAC, extended WAV/RF64, AIFF/AIFC, Ogg Vorbis, MP3). Exact 2,352-byte sector boundary padding.
var AUD_WIN = 112 * 2352; // 263,424 bytes = 65,856 stereo frames (~1.5 s)
var audSeq = 0;
var AUD_DAMAGED = -2; // wasm/audio.cpp's answer for a track that is damaged or cut short
function audDamagedText(label) {
  return '"' + label + '" is damaged or incomplete, so its audio can\u2019t be read in full. Get a good copy of the file, then try again.';
}
function ensureAudMount(M) {
  if (M._audRoot) return M._audRoot;
  var chdfs = makeFS(M.FS);
  try { M.FS.mkdir('/aud'); } catch (e) { /* already exists */ }
  M.FS.mount(chdfs, { files: [] }, '/aud');
  M._audRoot = M.FS.lookupPath('/aud').node;
  M._audCHDFS = chdfs;
  return M._audRoot;
}
function AudioStore(base, label) {
  this.base = base;
  this.label = label || 'audio track';
  this.sizeV = 0;
  this.readonly = true;
  this.M = null;
  this.handle = 0;
  this.buf = 0;
  this.audKey = '';
  this.reported = false;
  this.audInfo = null;
  this.windows = [];
}
AudioStore.prototype.setModule = function (M) {
  this.M = M;
  var root = ensureAudMount(M);
  this.audKey = 'a' + (++audSeq) + '.aud';
  M._audCHDFS.createNode(root, this.audKey, RO_FILE_MODE, this.base);
  var path = '/aud/' + this.audKey;
  var pPath = M.stringToNewUTF8(path);
  var pInfo = wasmAlloc(M, 32);
  var h = M._wasm_aud_open(pPath, pInfo);
  M._free(pPath);
  if (h <= 0) {
    M._free(pInfo);
    delete root.contents[this.audKey];
    this.audKey = '';
    if (h === AUD_DAMAGED) throw new Error(audDamagedText(this.label));
    throw new Error('"' + this.label + '" could not be decoded as a supported audio track.');
  }
  var q = pInfo >>> 2, hu = M.HEAPU32;
  var framesPad = hu[q + 1] + hu[q + 2] * 4294967296;
  this.audInfo = {
    fmt: hu[q],
    framesPad: framesPad,
    origRate: hu[q + 3],
    origCh: hu[q + 4],
    origBits: hu[q + 5],
    isLossy: !!hu[q + 6]
  };
  M._free(pInfo);
  this.handle = h;
  this.sizeV = framesPad * 4;
  this.buf = wasmAlloc(M, AUD_WIN);
  this.windows = [];
};
AudioStore.prototype.free = function () {
  if (this.M) {
    if (this.handle) { this.M._wasm_aud_close(this.handle); this.handle = 0; }
    if (this.buf) { this.M._free(this.buf); this.buf = 0; }
    if (this.audKey && this.M._audRoot) { delete this.M._audRoot.contents[this.audKey]; this.audKey = ''; }
  }
  this.windows = [];
};
AudioStore.prototype.window = function (w) {
  for (var i = 0; i < this.windows.length; i++) if (this.windows[i].w === w) return this.windows[i].data;
  var M = this.M, bytePos = w * AUD_WIN;
  var want = Math.min(AUD_WIN, this.sizeV - bytePos);
  if (want <= 0 || !M || !this.handle) return new Uint8Array(0);
  var framePos = Math.floor(bytePos / 4);
  var got = M._wasm_aud_read(this.handle, framePos >>> 0, Math.floor(framePos / 4294967296) >>> 0, this.buf, want);
  if (got === AUD_DAMAGED && !this.reported) {
    this.reported = true;
    postMessage({ type: 'notice', level: 'error', message: audDamagedText(this.label) });
  }
  if (got < 0) throw { errno: ERR.EIO };
  var data = M.HEAPU8.slice(this.buf, this.buf + got);
  this.windows = [{ w: w, data: data }].concat(this.windows.slice(0, 1));
  return data;
};
AudioStore.prototype.read = function (dst, pos, len) {
  if (pos >= this.sizeV) return 0;
  len = Math.min(len, this.sizeV - pos);
  var M = this.M, heap = M && dst.buffer === M.HEAPU8.buffer, addr = dst.byteOffset, done = 0, parts = [];
  while (done < len) {
    var p = pos + done, w = Math.floor(p / AUD_WIN), data = this.window(w), off = p - w * AUD_WIN;
    var n = Math.min(len - done, data.length - off);
    if (n <= 0) break;
    parts.push({ data: data, off: off, n: n, at: done });
    done += n;
  }
  if (heap && dst.byteLength === 0) dst = M.HEAPU8.subarray(addr, addr + len);
  parts.forEach(function (q) { dst.set(q.data.subarray(q.off, q.off + q.n), q.at); });
  return done;
};

// A CSO (CISO, versions 1 and 2) or ZSO (ZISO) compressed ISO, read as the ISO itself: blocks are
// decompressed as they are read, a chunk of them at a time (chunkBytes, 4 MiB by default; formats:
// maxcso's README_CSO/ZSO). Deflate blocks go through the module's zlib (setModule); LZ4 blocks are
// decoded here. `label` names the file in the message about a damaged block.
function CisoStore(base, chunkBytes, label) {
  var h = new Uint8Array(24), dv;
  if (base.read(h, 0, 24) !== 24) throw new Error('not a CSO/ZSO image');
  dv = new DataView(h.buffer);
  var magic = String.fromCharCode(h[0], h[1], h[2], h[3]);
  if (magic !== 'CISO' && magic !== 'ZISO') throw new Error('not a CSO/ZSO image');
  this.base = base;
  this.zso = magic === 'ZISO';
  this.v2 = !this.zso && h[20] === 2;
  this.sizeV = dv.getUint32(8, true) + dv.getUint32(12, true) * 4294967296;
  this.bs = dv.getUint32(16, true);
  if (h[21] > 20) throw new Error('unusual CSO alignment ' + h[21]);
  if (!Number.isSafeInteger(this.sizeV)) throw new Error('unusual CSO image size');
  this.shift = Math.pow(2, h[21]);
  if (!this.bs || this.bs > (1 << 24) || this.bs % 2048) throw new Error('unusual CSO block size ' + this.bs);
  this.nblocks = Math.ceil(this.sizeV / this.bs);
  // (an index longer than the file, from a damaged header, isn't allocated: it can't be read anyway)
  if (base.sizeV != null && 24 + (this.nblocks + 1) * 4 > base.sizeV) throw new Error('truncated CSO index');
  var raw = new Uint8Array((this.nblocks + 1) * 4);
  if (base.read(raw, 24, raw.length) !== raw.length) throw new Error('truncated CSO index');
  this.index = new Uint32Array(raw.buffer);
  this.readonly = true;
  this.chunkBlocks = Math.max(1, Math.floor((chunkBytes || 4 << 20) / this.bs));
  this.chunks = [];   // the two most recent chunks: {first, data}
  this.M = null;
  this.label = label || 'the image';
  this.reported = false;
}
CisoStore.prototype.damaged = function (b) {
  if (!this.reported) {
    this.reported = true;
    postMessage({ type: 'notice', level: 'error', message: '"' + this.label + '" is damaged or incomplete: block ' + b + ' of ' + this.nblocks + ' could not be read.' });
  }
  return { errno: ERR.EIO };
};
// the module's memory for n bytes; a failure (the page's memory exhausted) stops the job with a message
// rather than let it write through a null pointer. (Pointers from the module are used as they come,
// signed: right while its memory can't grow past 2 GB, MAXIMUM_MEMORY in wasm/link.sh)
function wasmAlloc(M, n) {
  var p = M._malloc(n);
  if (!p) throw new Error('Out of memory: the browser gave this job no more memory. Close other tabs and try again.');
  return p;
}
CisoStore.prototype.setModule = function (M) {
  this.M = M;
  this.srcCap = this.bs + 64;
  this.src = wasmAlloc(M, this.srcCap);
  this.dst = wasmAlloc(M, this.bs);
};
CisoStore.prototype.free = function () {
  if (this.M) {
    if (this.src) { this.M._free(this.src); this.src = 0; }
    if (this.dst) { this.M._free(this.dst); this.dst = 0; }
  }
  this.srcCap = 0;
  this.chunks = [];
};
// the block's stored bytes start and length, and how they are stored: 0 raw, 1 deflate, 2 LZ4
CisoStore.prototype.block = function (b) {
  var e = this.index[b], next = this.index[b + 1];
  var start = (e & 0x7fffffff) * this.shift, len = (next & 0x7fffffff) * this.shift - start;
  var high = e >>> 31, how;
  if (this.zso) how = high ? 0 : 2;
  else if (this.v2) how = len >= this.bs ? 0 : high ? 2 : 1;
  else how = high ? 0 : 1;
  return { start: start, len: len, how: how };
};
CisoStore.prototype.chunk = function (c) {
  for (var i = 0; i < this.chunks.length; i++) if (this.chunks[i].first === c) return this.chunks[i].data;
  var first = c * this.chunkBlocks, last = Math.min(this.nblocks, first + this.chunkBlocks);
  var b0 = this.block(first), end = (this.index[last] & 0x7fffffff) * this.shift;
  // aligned CSOs may omit trailing EOF alignment padding on the last block
  if (last === this.nblocks && this.base.sizeV != null && end > this.base.sizeV && end - this.base.sizeV < this.shift) end = this.base.sizeV;
  // blocks are at most a little larger than block_size (padding; deflate's worst case), unless damaged
  if (!(end >= b0.start && end - b0.start <= (last - first) * (2 * this.bs + this.shift) + 4096)) throw this.damaged(first);
  var stored = new Uint8Array(end - b0.start), got = this.base.read(stored, b0.start, stored.length);
  var bs = this.bs, out = new Uint8Array((last - first) * bs), M = this.M;
  for (var b = first; b < last; b++) {
    var blk = this.block(b), at = blk.start - b0.start, want = Math.min(bs, this.sizeV - b * bs), o = (b - first) * bs;
    var blen = blk.len;
    if (b === this.nblocks - 1 && blen > got - at && blen - (got - at) < this.shift) blen = got - at;
    if (!(blen >= 0 && at >= 0 && at + blen <= got)) throw this.damaged(b);
    if (blk.how === 0) {
      if (blen < want) throw this.damaged(b);
      out.set(stored.subarray(at, at + want), o);
    } else if (blk.how === 2) {
      if (M && M._wasm_lz4_block) {
        if (blen > this.srcCap || !this.src) {
          if (this.src) M._free(this.src);
          this.src = 0; this.srcCap = 0;
          this.src = wasmAlloc(M, blen);
          this.srcCap = blen;
        }
        M.HEAPU8.set(stored.subarray(at, at + blen), this.src);
        if (M._wasm_lz4_block(this.src, blen, this.dst, want) !== want) throw this.damaged(b);
        out.set(M.HEAPU8.subarray(this.dst, this.dst + want), o);
      } else {
        if (lz4Block(stored, at, at + blen, out, o, want) !== want) throw this.damaged(b);
      }
    } else {
      if (!M) throw this.damaged(b);
      if (blen > this.srcCap || !this.src) {
        if (this.src) M._free(this.src);
        this.src = 0;
        this.srcCap = 0;
        this.src = wasmAlloc(M, blen);
        this.srcCap = blen;
      }
      M.HEAPU8.set(stored.subarray(at, at + blen), this.src);
      if (M._wasm_inflate_raw(this.src, blen, this.dst, want) !== want) throw this.damaged(b);
      out.set(M.HEAPU8.subarray(this.dst, this.dst + want), o);
    }
  }
  this.chunks = [{ first: c, data: out }].concat(this.chunks.slice(0, 1));
  return out;
};
CisoStore.prototype.read = function (dst, pos, len) {
  if (pos >= this.sizeV) return 0;
  len = Math.min(len, this.sizeV - pos);
  var M = this.M, heap = M && dst.buffer === M.HEAPU8.buffer, addr = dst.byteOffset, done = 0, span = this.chunkBlocks * this.bs;
  var parts = [];
  while (done < len) {
    var p = pos + done, c = Math.floor(p / span), data = this.chunk(c), off = p - c * span;
    var n = Math.min(len - done, data.length - off);
    if (n <= 0) break;
    parts.push({ data: data, off: off, n: n, at: done });
    done += n;
  }
  // chdman's buffer is in the module's memory, which may have grown (and moved) meanwhile
  if (heap && dst.byteLength === 0) dst = M.HEAPU8.subarray(addr, addr + len);
  parts.forEach(function (q) { dst.set(q.data.subarray(q.off, q.off + q.n), q.at); });
  return done;
};

// A disc in a PS1 EBOOT.PBP (popstation's format; the page reads its TOC, sniffPbp), read as the raw CD
// image it packs: from track 1's INDEX 01, 2,352-byte sectors in blocks of 16, each deflated, or
// stored as it is when that isn't smaller. The disc's header (PSISOIMG0000, at `pbp.at`) holds the
// offset of its blocks at 0xBFC and their table at 0x4000: per block its offset from there and its
// stored size, 32 bytes apart. `pbp.sectors`: the image's length, from the TOC.
var PBP_BLOCK = 16 * 2352, PBP_TABLE = 0x4000, PBP_BLOCKS = 32256;
function PbpStore(base, pbp, label) {
  var head = new Uint8Array(0xC00), dv = new DataView(head.buffer);
  if (base.read(head, pbp.at, head.length) !== head.length || String.fromCharCode.apply(null, head.subarray(0, 12)) !== 'PSISOIMG0000') throw new Error('not a PS1 disc image');
  if (dv.getUint32(0x400, true) === 0x44475000) throw new Error('encrypted');
  this.base = base;
  this.sizeV = pbp.sectors * 2352;
  this.nblocks = Math.ceil(this.sizeV / PBP_BLOCK);
  if (!this.nblocks || this.nblocks > PBP_BLOCKS) throw new Error('unusual image size');
  var raw = new Uint8Array(this.nblocks * 32), tv = new DataView(raw.buffer);
  if (base.read(raw, pbp.at + PBP_TABLE, raw.length) !== raw.length) throw new Error('truncated block table');
  var from = pbp.at + dv.getUint32(0xBFC, true);
  this.blocks = [];
  for (var b = 0; b < this.nblocks; b++) this.blocks.push({ start: from + tv.getUint32(b * 32, true), len: tv.getUint16(b * 32 + 4, true) });
  this.readonly = true;
  this.cache = [];
  this.M = null;
  this.label = label || 'the PBP file';
  this.reported = false;
}
PbpStore.prototype.damaged = CisoStore.prototype.damaged;
PbpStore.prototype.setModule = function (M) {
  this.M = M;
  this.src = wasmAlloc(M, PBP_BLOCK + 64);
  this.dst = wasmAlloc(M, PBP_BLOCK);
};
PbpStore.prototype.free = function () {
  if (this.M) {
    if (this.src) { this.M._free(this.src); this.src = 0; }
    if (this.dst) { this.M._free(this.dst); this.dst = 0; }
  }
  this.cache = [];
  this.rbuf = null;
};
PbpStore.prototype.readBase = function (dst, pos, len) {
  if (this.base instanceof BlobStore) return this.base.read(dst, pos, len);
  // buffer 1 MiB at a time when staged in OPFS/MemStore so 37 KiB blocks don't each incur a sync-handle read
  if (!this.rbuf) { this.rbuf = new Uint8Array(BLOCK); this.rpos = -1; this.rlen = 0; }
  if (len > BLOCK) return this.base.read(dst, pos, len);
  if (pos < this.rpos || pos + len > this.rpos + this.rlen) {
    this.rpos = pos;
    this.rlen = this.base.read(this.rbuf, pos, BLOCK);
  }
  var n = Math.min(len, Math.max(0, this.rpos + this.rlen - pos));
  if (n > 0) dst.set(this.rbuf.subarray(pos - this.rpos, pos - this.rpos + n), 0);
  return n;
};
PbpStore.prototype.block = function (b) {
  for (var i = 0; i < this.cache.length; i++) if (this.cache[i].b === b) return this.cache[i].data;
  var blk = this.blocks[b], want = Math.min(PBP_BLOCK, this.sizeV - b * PBP_BLOCK), M = this.M;
  if (!blk || !blk.len || blk.len > PBP_BLOCK) throw this.damaged(b);
  var stored = new Uint8Array(blk.len);
  if (this.readBase(stored, blk.start, blk.len) !== blk.len) throw this.damaged(b);
  var out;
  if (blk.len === PBP_BLOCK) out = stored.subarray(0, want);
  else {
    if (!M) throw this.damaged(b);
    M.HEAPU8.set(stored, this.src);
    if (M._wasm_inflate_raw(this.src, blk.len, this.dst, want) !== want) throw this.damaged(b);
    out = M.HEAPU8.slice(this.dst, this.dst + want);
  }
  this.cache = [{ b: b, data: out }].concat(this.cache.slice(0, 1));
  return out;
};
PbpStore.prototype.read = function (dst, pos, len) {
  if (pos >= this.sizeV) return 0;
  len = Math.min(len, this.sizeV - pos);
  var M = this.M, heap = M && dst.buffer === M.HEAPU8.buffer, addr = dst.byteOffset, done = 0, parts = [];
  while (done < len) {
    var p = pos + done, b = Math.floor(p / PBP_BLOCK), data = this.block(b), off = p - b * PBP_BLOCK;
    var n = Math.min(len - done, data.length - off);
    if (n <= 0) break;
    parts.push({ data: data, off: off, n: n, at: done });
    done += n;
  }
  if (heap && dst.byteLength === 0) dst = M.HEAPU8.subarray(addr, addr + len);
  parts.forEach(function (q) { dst.set(q.data.subarray(q.off, q.off + q.n), q.at); });
  return done;
};

// An ECM image (the ecm tools' Error Code Modeler format, described in wasm/ecm.cpp), read as the
// CD image it packs. A scan of its chunk headers maps the image's bytes to the file's, with a
// checkpoint about every ECM_WINDOW bytes of the image (on a sector boundary, or inside a chunk
// of bytes stored as they are); the windows between checkpoints are rebuilt by the module
// (wasm_ecm_decode: sync, headers, EDC, ECC) as they are read. An image read in order to its end
// must have the EDC the file ends with, as ecm2bin checks: otherwise it is damaged.
var ECM_STORED = [1, 2051, 2052, 2328], ECM_SIZE = [1, 2352, 2336, 2336], ECM_WINDOW = 1 << 20;
function EcmStore(base, label) {
  var head = new Uint8Array(4);
  if (base.read(head, 0, 4) !== 4 || head[0] !== 69 || head[1] !== 67 || head[2] !== 77 || head[3] !== 0) throw new Error('not an ECM image');
  this.base = base;
  this.label = label || 'the image';
  this.readonly = true;
  this.M = null;
  this.reported = false;
  // checkpoints: the image's offset, the file's, and the chunk's type and units left there (0: a header)
  var cpOut = [], cpIn = [], cpType = [], cpLeft = [], next = 0;
  var size = base.sizeV, pos = 4, out = 0, buf = new Uint8Array(1 << 20), bufAt = 0, bufLen = 0;
  var fail = function (why) { return new Error(why + ' (at byte ' + pos + ' of ' + size + ')'); };
  var byteAt = function (p) {
    if (p >= bufAt + bufLen || p < bufAt) {
      if (p >= size) throw fail('it ends before the image it holds does');
      bufAt = p;
      try { bufLen = base.read(buf, p, Math.min(buf.length, size - p)); } catch (e) { bufLen = 0; }
      if (bufLen <= 0) throw fail('it could not be read');
    }
    return buf[p - bufAt];
  };
  var mark = function (o, i, type, left) { cpOut.push(o); cpIn.push(i); cpType.push(type); cpLeft.push(left); next = o + ECM_WINDOW; };
  // the scan reads the whole file when its chunks are short: the page shows how far it got (every 1%, from 8 MB)
  var step = Math.max(size / 100, 8 << 20), report = step;
  for (;;) {
    if (out >= next) mark(out, pos, 0, 0);
    var at = pos, c = byteAt(pos++), type = c & 3, n = (c >> 2) & 31, bits = 5;
    while (c & 128) {
      if (bits > 26) throw fail('a chunk header is invalid');
      c = byteAt(pos++);
      n += (c & 127) * Math.pow(2, bits);
      bits += 7;
    }
    if (n > 0xFFFFFFFF) throw fail('a chunk header is invalid');
    if (n === 0xFFFFFFFF) break; // the end; the EDC follows
    var count = n + 1, isz = ECM_STORED[type], osz = ECM_SIZE[type];
    if (pos + count * isz > size) throw fail('it ends before the image it holds does');
    // checkpoints inside a long chunk
    for (var u = Math.ceil((next - out) / osz); u < count; u = Math.ceil((next - out) / osz)) mark(out + u * osz, pos + u * isz, type, count - u);
    pos += count * isz;
    out += count * osz;
    if (pos >= report) { report = pos + step; postMessage({ type: 'scan', done: pos, total: size }); }
  }
  if (cpOut[cpOut.length - 1] !== out) mark(out, at, 0, 0);
  if (pos + 4 > size) throw fail('it ends before its checksum');
  this.edcWant = (byteAt(pos) | (byteAt(pos + 1) << 8) | (byteAt(pos + 2) << 16) | (byteAt(pos + 3) << 24)) >>> 0;
  this.cp = { out: cpOut, inp: cpIn, type: cpType, left: cpLeft };
  this.sizeV = out;
  this.maxIn = 0;
  this.maxOut = 0;
  for (var w = 0; w + 1 < cpOut.length; w++) {
    this.maxIn = Math.max(this.maxIn, cpIn[w + 1] - cpIn[w]);
    this.maxOut = Math.max(this.maxOut, cpOut[w + 1] - cpOut[w]);
  }
  this.windows = []; // the two most recent: {w, data}
  this.last = 0;
  this.edc = 0;      // of the image read in order so far, up to edcAt
  this.edcAt = 0;
}
EcmStore.prototype.damaged = function (o, why) {
  if (!this.reported) {
    this.reported = true;
    postMessage({ type: 'notice', level: 'error', message: '"' + this.label + '" is damaged: ' + (why || 'the image it holds could not be rebuilt at byte ' + o + '.') });
  }
  return { errno: ERR.EIO };
};
EcmStore.prototype.setModule = function (M) {
  this.M = M;
  // share one growable scratch buffer pair across all ECM tracks in this WASM instance
  var sc = M._ecmScratch || (M._ecmScratch = { src: 0, srcCap: 0, dst: 0, dstCap: 0 });
  var needIn = Math.max(1, this.maxIn), needOut = Math.max(1, this.maxOut);
  if (needIn > sc.srcCap) {
    if (sc.src) M._free(sc.src);
    sc.src = 0; sc.srcCap = 0;
    sc.src = wasmAlloc(M, needIn);
    sc.srcCap = needIn;
  }
  if (needOut > sc.dstCap) {
    if (sc.dst) M._free(sc.dst);
    sc.dst = 0; sc.dstCap = 0;
    sc.dst = wasmAlloc(M, needOut);
    sc.dstCap = needOut;
  }
  this.scratch = sc;
};
// the window holding image offset p
EcmStore.prototype.find = function (p) {
  var o = this.cp.out, w = this.last;
  if (o[w] <= p && p < o[w + 1]) return w;
  if (o[w + 1] <= p && p < o[w + 2]) return (this.last = w + 1);
  var lo = 0, hi = o.length - 2;
  while (lo < hi) {
    var mid = (lo + hi + 1) >> 1;
    if (o[mid] <= p) lo = mid; else hi = mid - 1;
  }
  return (this.last = lo);
};
EcmStore.prototype.window = function (w) {
  // an image whose checksum didn't match stays damaged: read again, it doesn't give its data
  if (this.bad) throw this.damaged(0);
  for (var i = 0; i < this.windows.length; i++) if (this.windows[i].w === w) return this.windows[i].data;
  var M = this.M, cp = this.cp, inLen = cp.inp[w + 1] - cp.inp[w], outLen = cp.out[w + 1] - cp.out[w];
  if (!M || !this.scratch) throw this.damaged(cp.out[w]);
  var src = this.scratch.src, dst = this.scratch.dst;
  if (this.base.read(M.HEAPU8.subarray(src, src + inLen), cp.inp[w], inLen) !== inLen) throw this.damaged(cp.out[w]);
  if (M._wasm_ecm_decode(src, inLen, dst, outLen, cp.type[w], cp.left[w]) !== inLen) throw this.damaged(cp.out[w]);
  if (cp.out[w] === this.edcAt) {
    this.edc = M._wasm_ecm_edc(this.edc, dst, outLen) >>> 0;
    this.edcAt += outLen;
    if (this.edcAt === this.sizeV && this.edc !== this.edcWant) { this.bad = true; throw this.damaged(0, 'the image rebuilt from it doesn’t match the checksum it ends with.'); }
  }
  var data = M.HEAPU8.slice(dst, dst + outLen);
  this.windows = [{ w: w, data: data }].concat(this.windows.slice(0, 1));
  return data;
};
EcmStore.prototype.read = function (dst, pos, len) {
  if (pos >= this.sizeV) return 0;
  len = Math.min(len, this.sizeV - pos);
  var M = this.M, heap = M && dst.buffer === M.HEAPU8.buffer, addr = dst.byteOffset, done = 0, parts = [];
  while (done < len) {
    var p = pos + done, w = this.find(p), data = this.window(w), off = p - this.cp.out[w];
    var n = Math.min(len - done, data.length - off);
    if (n <= 0) break;
    parts.push({ data: data, off: off, n: n, at: done });
    done += n;
  }
  if (heap && dst.byteLength === 0) dst = M.HEAPU8.subarray(addr, addr + len);
  parts.forEach(function (q) { dst.set(q.data.subarray(q.off, q.off + q.n), q.at); });
  return done;
};

// LZ4 block format: decodes src[from, to) into out at o, up to `want` bytes; returns the count,
// or -1 if the data is damaged. Like maxcso, it stops there: a block can be followed by padding,
// and an image's last block can decode to more, the zeros that fill it to the block size.
function lz4Block(src, from, to, out, o, want) {
  var i = from, start = o, end = o + want;
  while (i < to && o < end) {
    var token = src[i++], n = token >>> 4;
    if (n === 15) {
      var b;
      do {
        if (i >= to) return -1;
        b = src[i++];
        n += b;
      } while (b === 255);
    }
    if (i + n > to) return -1;
    var lit = Math.min(n, end - o);
    out.set(src.subarray(i, i + lit), o);
    i += n; o += lit;
    if (i >= to || o >= end) break; // the last sequence has only literals
    if (i + 2 > to) return -1;
    var off = src[i] | (src[i + 1] << 8);
    i += 2;
    var m = (token & 15) + 4;
    if ((token & 15) === 15) {
      var c;
      do {
        if (i >= to) return -1;
        c = src[i++];
        m += c;
      } while (c === 255);
    }
    if (!off || off > o - start) return -1; // invalid back-reference
    m = Math.min(m, end - o);
    if (off >= m) out.copyWithin(o, o - off, o - off + m);
    else for (var k = 0; k < m; k++) out[o + k] = out[o + k - off]; // overlapping: repeats the last bytes
    o += m;
  }
  return o - start;
}

// Every access-handle write has a fixed cost (up to ~0.7 ms measured in Chromium), and chdman
// writes each compressed hunk separately (4 KiB for DVDs), so small writes are gathered in
// write-back buffers: hundreds of times fewer writes, and the job worker no longer starves the
// helpers. A few independent ranges per file cover chdman's patterns (uncompressed CHDs
// alternate between hunk data at the end and map entries near the start). Buffered ranges never
// overlap, reads flush what they touch, and switching to another file writes this one's out,
// so only one file holds buffers at a time.
var WBUF = 2 << 20, NBUF = 4, lastWriter = null;
// (tests: DEBUG.storageFull, how many bytes a run can write before its storage is full)
var storageLeft = Infinity;
function useStorage(n) {
  if ((storageLeft -= n) < 0) throw new DOMException('a test', 'QuotaExceededError');
}
function OpfsStore(slot, preserveOnInit) {
  this.slot = slot;
  this.h = slot.handle;
  this.sizeV = 0;
  this.bufs = [];
  this.tick = 0;
  this.preserveOnInit = !!preserveOnInit;
}
OpfsStore.prototype.put = function (src, pos) {
  var n;
  try { useStorage(src.length); n = this.h.write(src, { at: pos }); }
  catch (e) {
    postMessage({ type: 'notice', level: 'error', message: 'Storage full: the browser refused to write more data (' + (e && e.name || e) + ').' });
    throw { errno: ERR.ENOSPC };
  }
  if (n !== src.length) throw { errno: ERR.ENOSPC };
};
OpfsStore.prototype.flushBuf = function (b) {
  if (!b.len) return;
  this.put(b.data.subarray(0, b.len), b.pos);
  b.len = 0;
};
// write out buffered ranges overlapping [pos, pos + len), except `keep`
OpfsStore.prototype.flushRange = function (pos, len, keep) {
  for (var i = 0; i < this.bufs.length; i++) {
    var b = this.bufs[i];
    if (b !== keep && b.len && pos < b.pos + b.len && pos + len > b.pos) this.flushBuf(b);
  }
};
OpfsStore.prototype.flush = function () {
  for (var i = 0; i < this.bufs.length; i++) this.flushBuf(this.bufs[i]);
};
OpfsStore.prototype.release = function () {
  this.flush();
  this.bufs = [];
  if (lastWriter === this) lastWriter = null;
};
OpfsStore.prototype.read = function (dst, pos, len) {
  if (pos >= this.sizeV) return 0;
  len = Math.min(len, this.sizeV - pos);
  this.flushRange(pos, len, null);
  var n;
  // (the browser's own error, a DOMException, as the file system's: chdman reports a read error)
  try { n = this.h.read(dst.subarray(0, len), { at: pos }); }
  catch (e) {
    postMessage({ type: 'notice', level: 'error', message: 'The browser could not read back "' + this.name + '" from its storage (' + (e && e.name || e) + ').' });
    throw { errno: ERR.EIO };
  }
  // below the file's size, a part never written (past the end of what's on disk) reads as zeros, as in POSIX
  if (n < len) dst.fill(0, n, len);
  return len;
};
OpfsStore.prototype.write = function (src, pos) {
  var len = src.length;
  if (lastWriter !== this) {
    if (lastWriter) lastWriter.release();
    lastWriter = this;
  }
  if (len >= WBUF) {
    this.flushRange(pos, len, null);
    this.put(src, pos);
  } else {
    // a range this write extends or overwrites, else a free one, else the least recently used
    var b = null, i;
    for (i = 0; i < this.bufs.length && !b; i++) {
      var c = this.bufs[i];
      if (c.len && pos >= c.pos && pos <= c.pos + c.len && pos + len <= c.pos + WBUF) b = c;
    }
    this.flushRange(pos, len, b);
    if (!b) {
      for (i = 0; i < this.bufs.length && !b; i++) if (!this.bufs[i].len) b = this.bufs[i];
      if (!b && this.bufs.length < NBUF) {
        var mem;
        try { mem = new Uint8Array(WBUF); }
        catch (e) { throw { errno: ERR.ENOSPC }; }
        this.bufs.push(b = { pos: 0, len: 0, tick: 0, data: mem });
      }
      if (!b) {
        b = this.bufs[0];
        for (i = 1; i < this.bufs.length; i++) if (this.bufs[i].tick < b.tick) b = this.bufs[i];
        this.flushBuf(b);
      }
      b.pos = pos;
    }
    b.data.set(src, pos - b.pos);
    b.len = Math.max(b.len, pos - b.pos + len);
    b.tick = ++this.tick;
  }
  if (pos + len > this.sizeV) this.sizeV = pos + len;
  return len;
};
OpfsStore.prototype.truncate = function (n) {
  if (this.preserveOnInit && n === 0) {
    this.bufs = [];
    this.sizeV = 0;
    return;
  }
  for (var i = 0; i < this.bufs.length; i++) {
    var b = this.bufs[i];
    if (!b.len) continue;
    if (b.pos >= n) b.len = 0;
    else if (b.pos + b.len > n) b.len = n - b.pos;
  }
  if (n > 0) this.flush();
  try { this.h.truncate(n); }
  catch (e) { throw { errno: e && e.name === 'QuotaExceededError' ? ERR.ENOSPC : ERR.EIO }; }
  this.sizeV = n;
};
OpfsStore.prototype.discard = function () {
  this.bufs = [];
  if (lastWriter === this) lastWriter = null;
  try { this.h.truncate(0); } catch (e) { /* ignore */ }
  this.sizeV = 0;
};

/* Stream store: results go straight to a folder the user picked. The page writes
   the chunks to disk; only the first few MB (headers, metadata) stay readable here. */
var PIN = 8, PIN_MAX = 64;
var streamSeq = 0;
function StreamStore(name) {
  this.id = ++streamSeq;
  this.chunks = [];
  this.flushed = [];
  this.sizeV = 0;
  this.scanned = 0;
  this.pin = PIN;
  postMessage({ type: 's-open', id: this.id, name: name });
}
StreamStore.prototype.checkPin = function () {
  var c0 = this.chunks[0];
  if (!c0 || this.sizeV < 64) return;
  // Uncompressed CHD v5 keeps a 4-byte map entry per hunk at mapoffset, plus metadata right after it:
  // pin the map region (up to 64 MiB) so large uncompressed DVDs don't thrash 4-byte disk writes or fail metadata reads.
  if (c0[0] !== 0x4d || c0[1] !== 0x43 || c0[2] !== 0x6f || c0[3] !== 0x6d ||
      c0[4] !== 0x70 || c0[5] !== 0x72 || c0[6] !== 0x48 || c0[7] !== 0x44) return;
  var dv = new DataView(c0.buffer, c0.byteOffset, 64);
  if (dv.getUint32(8, false) !== 124 || dv.getUint32(12, false) !== 5) return;
  if (dv.getUint32(16, false) || dv.getUint32(20, false) || dv.getUint32(24, false) || dv.getUint32(28, false)) return;
  var logical = dv.getUint32(32, false) * 4294967296 + dv.getUint32(36, false);
  var mapOff = dv.getUint32(40, false) * 4294967296 + dv.getUint32(44, false);
  var hb = dv.getUint32(56, false);
  if (!hb || !logical) return;
  var mapEnd = mapOff + Math.ceil(logical / hb) * 4 + 65536;
  var want = Math.min(PIN_MAX, Math.max(PIN, Math.ceil(mapEnd / BLOCK)));
  if (want > this.pin) this.pin = want;
};
StreamStore.prototype.read = function (dst, pos, len) {
  if (pos >= this.sizeV) return 0;
  len = Math.min(len, this.sizeV - pos);
  var done = 0;
  while (done < len) {
    var p = pos + done, ci = Math.floor(p / BLOCK), off = p - ci * BLOCK;
    var n = Math.min(len - done, BLOCK - off);
    var c = this.chunks[ci];
    if (c) dst.set(c.subarray(off, off + n), done);
    else if (this.flushed[ci]) throw { errno: ERR.EIO };
    else dst.fill(0, done, done + n);
    done += n;
  }
  return done;
};
StreamStore.prototype.write = function (src, pos) {
  var len = src.length, done = 0, touched0 = false;
  while (done < len) {
    var p = pos + done, ci = Math.floor(p / BLOCK), off = p - ci * BLOCK;
    var n = Math.min(len - done, BLOCK - off);
    if (this.flushed[ci]) {
      // region already on disk: forward a positional write
      var slice = src.slice(done, done + n);
      sinkPending += n;
      postMessage({ type: 's-write', id: this.id, pos: p, data: slice }, [slice.buffer]);
    } else {
      var c = this.chunks[ci];
      if (!c) {
        try { c = this.chunks[ci] = new Uint8Array(BLOCK); }
        catch (e) { throw { errno: ERR.ENOSPC }; }
      }
      c.set(src.subarray(done, done + n), off);
      if (ci === 0) touched0 = true;
      if (ci >= this.pin && ci < this.scanned) this.scanned = ci;
    }
    done += n;
  }
  if (pos + len > this.sizeV) this.sizeV = pos + len;
  if (touched0 && this.pin === PIN) this.checkPin();
  // hand finished chunks (well behind the write position) to the page
  var upto = Math.floor(pos / BLOCK) - 1;
  for (var k = Math.max(this.pin, this.scanned); k < upto; k++) {
    var ch = this.chunks[k];
    if (ch) {
      this.chunks[k] = null;
      this.flushed[k] = true;
      sinkPending += ch.length;
      postMessage({ type: 's-write', id: this.id, pos: k * BLOCK, data: ch }, [ch.buffer]);
    }
  }
  if (upto > this.scanned) this.scanned = upto;
  return len;
};
StreamStore.prototype.truncate = function (n) {
  if (n < this.sizeV) {
    var keep = Math.ceil(n / BLOCK);
    for (var k = keep; k < this.chunks.length; k++) this.chunks[k] = null;
    for (var f = keep; f < this.flushed.length; f++) this.flushed[f] = false;
    this.flushed.length = Math.min(this.flushed.length, keep);
    if (this.scanned > keep) this.scanned = keep;
    var tail = n - (keep - 1) * BLOCK;
    if (keep > 0 && this.chunks[keep - 1] && tail < BLOCK) this.chunks[keep - 1].fill(0, tail);
  }
  this.sizeV = n;
  postMessage({ type: 's-trunc', id: this.id, size: n });
};
StreamStore.prototype.finish = function (keep) {
  if (!keep || this.deleted) { postMessage({ type: 's-remove', id: this.id }); return; }
  var total = this.sizeV;
  for (var k = 0; k < this.chunks.length; k++) {
    var ch = this.chunks[k];
    if (!ch || k * BLOCK >= total) continue;
    var n = Math.min(BLOCK, total - k * BLOCK);
    var data = n === BLOCK ? ch : ch.slice(0, n);
    postMessage({ type: 's-write', id: this.id, pos: k * BLOCK, data: data }, [data.buffer]);
    this.chunks[k] = null;
  }
  postMessage({ type: 's-close', id: this.id, size: total });
};

// An output that is only checksummed (outMode 'crc', to compare with Redump): the CRC-32 of the file
// as written. extractcd and extractdvd write each file front to back; a write elsewhere makes the
// checksum unknown.
function CrcStore(backing) {
  this.backing = backing;
  this.sizeV = 0;
  this.crc = 0;
  this.inOrder = true;
}
CrcStore.prototype.write = function (src, pos) {
  var M = this.backing.M, n = src.length;
  if (pos !== this.sizeV) this.inOrder = false;
  else if (M && src.buffer === M.HEAPU8.buffer) this.crc = M._crc32(this.crc, src.byteOffset, n) >>> 0; // zlib's, on chdman's buffer
  else this.crc = (crcUpdate(this.crc ^ -1, src) ^ -1) >>> 0;
  this.sizeV = Math.max(this.sizeV, pos + n);
  return n;
};
CrcStore.prototype.read = function () { throw { errno: ERR.EIO }; };
CrcStore.prototype.truncate = function (n) {
  if (n !== this.sizeV) this.inOrder = false;
  this.sizeV = n;
};

