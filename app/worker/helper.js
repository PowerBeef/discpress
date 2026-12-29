/* ---------------- helper role (persistent warm worker) ---------------- */

var helperState = null;
async function initHelper(msg) {
  await loadModule(msg);
  var M = await instantiate({});
  helperState = {
    M: M, port: null, fail: false, lie: false,
    codecsPtr: wasmAlloc(M, 256 * 4), metaPtr: wasmAlloc(M, 256 * 32),
    hb: 0, dhb: 0
  };
  if (msg.port) attachHelper(msg);
  postMessage({ type: 'helper-ready' });
}

// The hash role: hashBegin and hashAdd run in a hash worker, or in the job worker when it has none
function hashBegin(M, m) {
  var segs = m.segs, at = wasmAlloc(M, 92 + (segs ? segs.length * 4 : 0));
  if (m.state) M.HEAPU8.set(m.state, at);
  if (segs) M.HEAPU32.set(segs, (at + 92) >>> 2);
  M._wasm_hash_begin(m.state ? at : 0, segs ? at + 92 : 0, segs ? segs.length / 5 : 0, m.tracks, m.whole ? 1 : 0);
  M._free(at);
}
function hashAdd(M, m) {
  var buf = M._wasm_hash_buffer(m.len);
  if (!buf) throw new Error('out of memory');
  M.HEAPU8.set(new Uint8Array(m.data, 0, m.len), buf);
  M._wasm_hash_append(m.offset, m.len);
  if (!m.want) return null;
  // the SHA-1 up to here, and the CRC-32 and size of each track (or of everything)
  var at = wasmAlloc(M, 104), tracks = [], view;
  M._wasm_hash_state(at);
  var state = M.HEAPU8.slice(at, at + 92);
  view = new DataView(M.HEAPU8.buffer, at, 104);
  for (var i = 0, count = M._wasm_hash_track(0, at + 92, at + 96); i < count; i++) {
    M._wasm_hash_track(i, at + 92, at + 96);
    tracks.push([view.getUint32(92, true), view.getFloat64(96, true)]);
  }
  M._free(at);
  return { state: state, tracks: tracks };
}

// Decompresses a batch of a CHD's hunks (m: n, meta, at, data) and checks their CRCs: ok[k] is 2 for a good one.
// Without data, this helper reads the stored hunks from the file: they mostly lie one after the other, apart from
// repeats of earlier ones. Returns where they are in the engine's memory, or 0.
function decompressHunks(hs, m, ok) {
  var M = hs.M, n = m.n, meta = m.meta, at = m.at, entries = 0, used = 0, out = 0, i;
  try {
    if (hs.unread) throw new Error('a test: DEBUG.failHelpers');
    var spans = [], place = new Array(n);
    for (i = 0; i < n && !m.data; i++) {
      var from = at[i], to = from + meta[i * 4 + 2], span = spans[spans.length - 1];
      if (span && from >= span.end && from - span.end <= 65536) span.end = to;
      else if (!span || from < span.at || to > span.end) {
        span = null;
        for (var k = 0; k < spans.length && !span; k++) if (from >= spans[k].at && to <= spans[k].end) span = spans[k];
        if (!span) spans.push(span = { at: from, end: to });
      }
      place[i] = span;
    }
    spans.forEach(function (s) { s.pos = used; used += s.end - s.at; });
    if (m.data) used = m.data.byteLength;
    entries = wasmAlloc(M, n * 17 + used);
    var buf = entries + n * 17, table = new Uint32Array(n * 4);
    if (m.data) M.HEAPU8.set(new Uint8Array(m.data), buf);
    spans.forEach(function (s) {
      M.HEAPU8.set(readNow(hs.chd, s.at, s.end), buf + s.pos);
    });
    for (i = 0; i < n; i++) {
      table[i * 4] = meta[i * 4 + 1];
      table[i * 4 + 1] = m.data ? at[i] : place[i].pos + at[i] - place[i].at;
      table[i * 4 + 2] = meta[i * 4 + 2];
      table[i * 4 + 3] = meta[i * 4 + 3];
    }
    M.HEAPU32.set(table, entries >>> 2);
    out = M._wasm_helper_decompress_batch(n, entries, buf, used, entries + n * 16);
    if (out) ok.set(M.HEAPU8.subarray(entries + n * 16, entries + n * 17));
  } catch (e) {
    // the job worker reads these hunks itself, and says what is wrong. A trap is this helper's end
    if (e instanceof WebAssembly.RuntimeError) throw e;
    ok.fill(0);
    out = 0;
  } finally { if (entries) M._free(entries); }
  return out;
}
function decompressBatch(hs, m, workAt) {
  var size = m.n * hs.dhb, ok = new Uint8Array(m.n), from = decompressHunks(hs, m, ok);
  var out = m.spare && m.spare.byteLength >= size ? m.spare : new ArrayBuffer(size);
  if (from) new Uint8Array(out).set(hs.M.HEAPU8.subarray(from, from + size));
  return [{ type: 'dresult', id: m.id, gen: m.gen, ms: performance.now() - workAt, meta: m.meta, ok: ok, out: out }, [m.meta.buffer, ok.buffer, out]];
}

// a CSO or ZSO as its ISO, without BlobStore's cache: a helper reads a piece here and there, once each
function openIso(hs, index, blob) {
  if (hs.isos[index]) return hs.isos[index];
  var iso = hs.isos[index] = new CisoStore({ sizeV: blob.size, read: function (dst, pos, n) { dst.set(readNow(blob, pos, pos + n)); return n; } });
  iso.setModule(hs.M);
  iso.reported = true; // the job worker reads what this helper can't, and says what is wrong
  return iso;
}

// Packs count blocks of 2,048 bytes at `from` in the engine's memory for a CSO or ZSO, and checks each.
// how: fmt ('zso', 'cso1' or 'cso2'), level, align (runCisoWrite). Also the job worker's, without helpers
function packBlocks(M, how, from, count, spoil) {
  var out = wasmAlloc(M, count * 2051), lens = out + count * 2048, flags = lens + count * 2;
  try {
    var size = M._wasm_ciso_pack(['zso', 'cso1', 'cso2'].indexOf(how.fmt), from, count, how.level, how.align, out, lens, flags, spoil ? 1 : 0);
    if (size < 0) throw new Error('what it compressed doesn\u2019t decompress to the same');
    return { lens: new Uint16Array(M.HEAPU8.slice(lens, flags).buffer), flags: M.HEAPU8.slice(flags, flags + count), out: M.HEAPU8.slice(out, out + size) };
  } finally { M._free(out); }
}
// A batch of blocks for a CSO or ZSO. They come along (m.blocks), or this helper reads them from an ISO, a CSO or ZSO,
// or a CHD (m.meta and m.at: its hunks, as for decompressHunks). Returns the answer and what to transfer
function cisoBatch(hs, m, workAt) {
  var M = hs.M, how = hs.pack, size = m.count * 2048, at = 0, mine = 0, packed;
  try {
    try {
      if (m.meta) {
        var ok = new Uint8Array(m.n);
        at = decompressHunks(hs, m, ok);
        if (!at || ok.some(function (v) { return v !== 2; })) throw new Error('unreadable hunks');
      } else {
        var from = m.first * 2048, len = Math.min(size, how.size - from), blocks;
        if (hs.unread && !m.blocks) throw new Error('a test: DEBUG.failHelpers');
        blocks = m.blocks ? new Uint8Array(m.blocks) : how.packed ? openIso(hs, 0, how.blob).unpack(from, len) : readNow(how.blob, from, from + len);
        at = mine = wasmAlloc(M, size);
        M.HEAPU8.set(blocks, at);
        M.HEAPU8.fill(0, at + blocks.length, at + size);
      }
    } catch (e) {
      if (m.blocks || e instanceof WebAssembly.RuntimeError) throw e;
      return [{ type: 'unread', id: m.id, message: errText(e) }, []];
    }
    packed = packBlocks(M, how, at, m.count, hs.spoil);
  } finally { if (mine) M._free(mine); }
  return [{ type: 'ciso-result', id: m.id, ms: performance.now() - workAt, lens: packed.lens, flags: packed.flags, out: packed.out }, [packed.lens.buffer, packed.flags.buffer, packed.out.buffer]];
}

// A fixed piece of work for the tuner (makeTuner): how many bytes per ms this helper compresses while the
// others work too. Half of it is like text and half noise, like a typical disc
function timeProbe(hs, codecs) {
  var M = hs.M, hb = hs.hb, n = Math.max(1, Math.floor(65536 / hb)), at, ms, done = 0, i, rnd = 0x9e3779b9;
  if (!hs.probe || hs.probe.length !== n * hb) {
    hs.probe = new Uint8Array(n * hb);
    for (i = 0; i < n * hb; i++) {
      rnd ^= rnd << 13; rnd ^= rnd >>> 17; rnd ^= rnd << 5;
      hs.probe[i] = i % 4096 < 2048 ? 97 + ((rnd >>> 0) % 12) : rnd & 255;
    }
  }
  var inbuf = M._wasm_helper_inbuf_batch(n);
  if (!inbuf || !M._wasm_helper_outbuf_batch(n)) throw new Error('helper batch allocation failed');
  M.HEAPU32.fill(codecs, hs.codecsPtr >>> 2, (hs.codecsPtr >>> 2) + n);
  at = performance.now();
  do { // (long enough for a clock that counts whole milliseconds)
    M.HEAPU8.set(hs.probe, inbuf);
    M._wasm_helper_compress_batch(n, hs.codecsPtr, hs.metaPtr, 2);
    done += n * hb;
    ms = performance.now() - at;
  } while (ms < 10);
  return done / ms;
}

function attachHelper(msg) {
  var hs = helperState;
  if (!hs) return;
  if (hs.port) { hs.port.onmessage = null; try { hs.port.close(); } catch (e) { /* ignore */ } }
  hs.port = msg.port || null;
  hs.fail = !!msg.fail;
  hs.lie = !!msg.lie;
  hs.unread = !!msg.unread;
  hs.spoil = !!msg.spoil;
  hs.plan = hs.chd = null;
  hs.isos = [];
  if (!hs.port) {
    postMessage({ type: 'detached', memBytes: hs.M.HEAPU8.buffer.byteLength });
    return;
  }
  var M = hs.M, port = hs.port;
  function readBlob(index, at, len) {
    var blob = hs.plan.blobs[index];
    if (!hs.plan.packed[index]) return readNow(blob, at, at + len);
    return openIso(hs, index, blob).unpack(at, len);
  }
  // the source's hunks from m.first on, in m.data (which comes with the message when there is one to use again)
  function readHunks(m, n) {
    if (hs.unread) throw new Error('a test: DEBUG.failHelpers');
    var whole = planStretch(hs.plan, m.first, n), data;
    if (whole) {
      data = readBlob(whole.blob, whole.at, whole.len);
      m.data = data.buffer;
      return data;
    }
    if (!m.data) m.data = new ArrayBuffer(m.size || n * hs.hb);
    data = new Uint8Array(m.data, 0, n * hs.hb);
    planHunks(hs.plan, m.first, n, data, readBlob);
    return data;
  }
  port.onmessage = function (e) {
    var m = e.data;
    try {
      if (m.type === 'ping') { port.postMessage({ type: 'pong', id: m.id }); return; }
      if (m.type === 'dinit') {
        var dr = M._wasm_helper_dinit(m.hunkbytes, m.unitbytes, m.comps[0], m.comps[1], m.comps[2], m.comps[3]);
        if (dr !== 0) throw new Error('codec init failed (' + dr + ')');
        hs.dhb = m.hunkbytes;
        port.postMessage({ type: 'initialized', role: 'dinit', gen: m.gen });
        return;
      }
      var workAt = performance.now();
      if ((m.type === 'dbatch' || m.type === 'batch' || m.type === 'hash' || m.type === 'ciso-batch') && hs.fail) throw new Error('Out of bounds memory access (a test: DEBUG.failHelpers)');
      if (m.type === 'dsource') { hs.chd = m.blob; return; }
      if (m.type === 'dbatch') {
        port.postMessage.apply(port, decompressBatch(hs, m, workAt));
        return;
      }
      if (m.type === 'init') {
        var r = M._wasm_helper_init(m.hunkbytes, m.unitbytes, m.comps[0], m.comps[1], m.comps[2], m.comps[3], m.flags || 0);
        if (r !== 0) throw new Error('codec init failed (' + r + ')');
        hs.hb = m.hunkbytes;
        port.postMessage({ type: 'initialized', role: 'init', gen: 1 });
        return;
      }
      if (m.type === 'source') { hs.plan = m.plan; hs.isos = []; return; }
      if (m.type === 'check') {
        // are these hunks still what a checkpoint was made from? 1 = yes, 0 = no, -1 = can't read them
        var same = -1, sums = 0, bytes = null;
        try { bytes = readHunks(m, m.n); } catch (err) { if (err instanceof WebAssembly.RuntimeError) throw err; /* else the job worker reads them */ }
        if (bytes) {
          var room = M._wasm_helper_inbuf_batch(m.n);
          if (!room) throw new Error('helper batch allocation failed');
          M.HEAPU8.set(bytes, room);
          sums = wasmAlloc(M, m.n * 20);
          M._wasm_helper_sha1_batch(m.n, sums);
          same = m.sums.every(function (v, i) { return v === M.HEAPU8[sums + i]; }) ? 1 : 0;
          M._free(sums);
        }
        port.postMessage({ type: 'checked', id: m.id, ok: same });
        return;
      }
      if (m.type === 'hash-begin') { hashBegin(M, m); return; }
      if (m.type === 'hash') {
        var sum = hashAdd(M, m);
        port.postMessage({ type: 'hashed', id: m.id, ms: performance.now() - workAt, end: m.end, sum: sum, data: m.data }, [m.data]);
        return;
      }
      if (m.type === 'batch') {
        var n = m.items.length, hb = hs.hb, codecs = m.codecs, data, idle = workAt - (hs.freeAt || workAt);
        var speed = m.probe ? timeProbe(hs, codecs[0]) : 0;
        if (m.first == null) data = new Uint8Array(m.data, 0, n * hb);
        else {
          // hunks from m.first on, for this helper to read
          try { data = readHunks(m, n); }
          catch (err) {
            if (err instanceof WebAssembly.RuntimeError) throw err;
            port.postMessage({ type: 'unread', id: m.id, message: errText(err) });
            return;
          }
        }
        var inbuf = M._wasm_helper_inbuf_batch(n);
        var outbuf = M._wasm_helper_outbuf_batch(n);
        if (!inbuf || !outbuf) throw new Error('helper batch allocation failed');
        M.HEAPU8.set(data, inbuf);
        var cp32 = hs.codecsPtr >>> 2;
        for (var ci = 0; ci < n; ci++) M.HEAPU32[cp32 + ci] = codecs ? codecs[ci] : 15;
        var total = M._wasm_helper_compress_batch(n, hs.codecsPtr, hs.metaPtr, (m.flags || 0) | (hs.spoil ? 8 : 0));
        if (total === -2) throw new Error('what it compressed doesn\u2019t decompress to the same');
        if (total < 0) throw new Error('codec compression failed (' + total + ')');
        var meta = M.HEAPU32.slice(hs.metaPtr >>> 2, (hs.metaPtr >>> 2) + n * 8);
        var out = M.HEAPU8.slice(outbuf, outbuf + total);
        if (hs.lie) m.items[0] += 64; // a test (DEBUG.failHelpers 'lie'): an answer for another hunk
        var xfer = [m.items.buffer, meta.buffer, out.buffer];
        if (m.data && m.data.byteLength > 0) xfer.push(m.data);
        hs.freeAt = performance.now();
        port.postMessage({ type: 'result', id: m.id, ms: hs.freeAt - workAt, idle: idle, speed: speed, heap: M.HEAPU8.byteLength, items: m.items, meta: meta, out: out, recyc: m.data }, xfer);
        return;
      }
      // CSO and ZSO files (runCisoWrite)
      if (m.type === 'ciso-init') { hs.pack = m; hs.isos = []; return; }
      if (m.type === 'ciso-batch') port.postMessage.apply(port, cisoBatch(hs, m, workAt));
    } catch (err) {
      port.onmessage = null;
      port.postMessage({ type: 'error', id: m && m.id, message: errText(err) });
    }
  };
}
async function runHelper(msg) {
  if (!helperState) await initHelper(msg);
  else attachHelper(msg);
}

