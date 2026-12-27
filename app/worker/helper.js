/* ---------------- helper role (persistent warm worker) ---------------- */

var helperState = null;
async function initHelper(msg) {
  await loadModule(msg);
  var M = await instantiate({});
  helperState = {
    M: M, port: null, fail: false, lie: false,
    codecsPtr: wasmAlloc(M, 256 * 4), metaPtr: wasmAlloc(M, 256 * 32),
    hb: 0, dinbuf: 0, doutbuf: 0, dhb: 0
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
  var at = wasmAlloc(M, 92);
  M._wasm_hash_state(at);
  var state = M.HEAPU8.slice(at, at + 92);
  M._free(at);
  return state;
}

function attachHelper(msg) {
  var hs = helperState;
  if (!hs) return;
  if (hs.port) { hs.port.onmessage = null; try { hs.port.close(); } catch (e) { /* ignore */ } }
  hs.port = msg.port || null;
  hs.fail = !!msg.fail;
  hs.lie = !!msg.lie;
  hs.unread = !!msg.unread;
  hs.plan = null;
  if (!hs.port) {
    postMessage({ type: 'detached', memBytes: hs.M.HEAPU8.buffer.byteLength });
    return;
  }
  var M = hs.M, port = hs.port;
  function readBlob(index, at, len) {
    var bytes = new Uint8Array(getReader().readAsArrayBuffer(hs.plan.blobs[index].slice(at, at + len)));
    if (bytes.length !== len) throw new Error('the file is shorter than it was');
    return bytes;
  }
  port.onmessage = function (e) {
    var m = e.data;
    try {
      if (m.type === 'ping') { port.postMessage({ type: 'pong', id: m.id }); return; }
      if (m.type === 'dinit') {
        var dr = M._wasm_helper_dinit(m.hunkbytes, m.unitbytes, m.comps[0], m.comps[1], m.comps[2], m.comps[3]);
        if (dr !== 0) throw new Error('codec init failed (' + dr + ')');
        hs.dinbuf = M._wasm_helper_dinbuf();
        hs.doutbuf = M._wasm_helper_doutbuf();
        hs.dhb = m.hunkbytes;
        port.postMessage({ type: 'initialized', role: 'dinit', gen: m.gen });
        return;
      }
      var workAt = performance.now();
      if ((m.type === 'dbatch' || m.type === 'batch' || m.type === 'hash') && hs.fail) throw new Error('Out of bounds memory access (a test: DEBUG.failHelpers)');
      if (m.type === 'dbatch') {
        var dmeta = m.meta, ddata = new Uint8Array(m.data), dn = dmeta.length / 3;
        var ok = new Uint8Array(dn), dout = new Uint8Array(dn * hs.dhb), doff = 0;
        for (var di = 0; di < dn; di++) {
          var dlen = dmeta[di * 3 + 2];
          if (dlen > hs.dhb) { doff += dlen; continue; }
          M.HEAPU8.set(ddata.subarray(doff, doff + dlen), hs.dinbuf);
          doff += dlen;
          if (M._wasm_helper_decompress(dmeta[di * 3 + 1], dlen) === 0) {
            ok[di] = 1;
            dout.set(M.HEAPU8.subarray(hs.doutbuf, hs.doutbuf + hs.dhb), di * hs.dhb);
          }
        }
        port.postMessage({ type: 'dresult', id: m.id, gen: m.gen, ms: performance.now() - workAt, meta: dmeta, ok: ok, out: dout }, [dmeta.buffer, ok.buffer, dout.buffer]);
        return;
      }
      if (m.type === 'init') {
        var r = M._wasm_helper_init(m.hunkbytes, m.unitbytes, m.comps[0], m.comps[1], m.comps[2], m.comps[3], m.flags || 0);
        if (r !== 0) throw new Error('codec init failed (' + r + ')');
        hs.hb = m.hunkbytes;
        port.postMessage({ type: 'initialized', role: 'init', gen: 1 });
        return;
      }
      if (m.type === 'source') { hs.plan = m.plan; return; }
      if (m.type === 'hash-begin') { hashBegin(M, m); return; }
      if (m.type === 'hash') {
        var state = hashAdd(M, m);
        port.postMessage({ type: 'hashed', id: m.id, ms: performance.now() - workAt, end: m.end, state: state, data: m.data }, [m.data]);
        return;
      }
      if (m.type === 'batch') {
        var n = m.items.length, hb = hs.hb, codecs = m.codecs, data;
        if (m.first == null) data = new Uint8Array(m.data, 0, n * hb);
        else {
          // hunks from m.first on, for this helper to read
          try {
            if (hs.unread) throw new Error('a test: DEBUG.failHelpers');
            var whole = planStretch(hs.plan, m.first, n);
            if (whole) {
              data = readBlob(whole.blob, whole.at, whole.len);
              m.data = data.buffer;
            } else {
              if (!m.data) m.data = new ArrayBuffer(m.size);
              data = new Uint8Array(m.data, 0, n * hb);
              planHunks(hs.plan, m.first, n, data, readBlob);
            }
          } catch (err) { port.postMessage({ type: 'unread', id: m.id, message: errText(err) }); return; }
        }
        var inbuf = M._wasm_helper_inbuf_batch(n);
        var outbuf = M._wasm_helper_outbuf_batch(n);
        if (!inbuf || !outbuf) throw new Error('helper batch allocation failed');
        M.HEAPU8.set(data, inbuf);
        var cp32 = hs.codecsPtr >>> 2;
        for (var ci = 0; ci < n; ci++) M.HEAPU32[cp32 + ci] = codecs ? codecs[ci] : 15;
        var total = M._wasm_helper_compress_batch(n, hs.codecsPtr, hs.metaPtr, m.flags || 0);
        if (total < 0) throw new Error('codec compression failed (' + total + ')');
        var meta = M.HEAPU32.slice(hs.metaPtr >>> 2, (hs.metaPtr >>> 2) + n * 8);
        var out = M.HEAPU8.slice(outbuf, outbuf + total);
        if (hs.lie) m.items[0] += 64; // a test (DEBUG.failHelpers 'lie'): an answer for another hunk
        var xfer = [m.items.buffer, meta.buffer, out.buffer];
        if (m.data && m.data.byteLength > 0) xfer.push(m.data);
        port.postMessage({ type: 'result', id: m.id, ms: performance.now() - workAt, heap: M.HEAPU8.byteLength, items: m.items, meta: meta, out: out, recyc: m.data }, xfer);
        return;
      }
      if (m.type === 'ciso-batch') {
        var ccount = m.count | 0, cfmt = m.fmt, cshift = m.shift || 1, clevel = m.level || 6;
        var cmax = 2048 - cshift;
        if (!hs.cisoIn) {
          hs.cisoIn = wasmAlloc(M, 2048);
          hs.cisoOutA = wasmAlloc(M, 2048);
          hs.cisoOutB = wasmAlloc(M, 2048);
        }
        var csrc = new Uint8Array(m.blocks, 0, ccount * 2048);
        var clens = new Uint16Array(ccount), cflags = new Uint8Array(ccount);
        var cout = new Uint8Array(ccount * 2048), cpos = 0;
        for (var bi = 0; bi < ccount; bi++) {
          var boff = bi * 2048;
          M.HEAPU8.set(csrc.subarray(boff, boff + 2048), hs.cisoIn);
          var bestLen = 2048, bestFlag = (cfmt === 'cso2') ? 0 : 1, bestPtr = 0;
          if (cfmt === 'zso') {
            var zl = M._wasm_lz4_compress_block(hs.cisoIn, 2048, hs.cisoOutA, cmax);
            if (zl > 0 && zl <= cmax) { bestLen = zl; bestFlag = 0; bestPtr = hs.cisoOutA; }
          } else if (cfmt === 'cso1') {
            var dl = M._wasm_deflate_raw(hs.cisoIn, 2048, hs.cisoOutA, cmax, clevel);
            if (dl > 0 && dl <= cmax) { bestLen = dl; bestFlag = 0; bestPtr = hs.cisoOutA; }
          } else {
            var l2 = M._wasm_lz4_compress_block(hs.cisoIn, 2048, hs.cisoOutA, cmax);
            var d2 = M._wasm_deflate_raw(hs.cisoIn, 2048, hs.cisoOutB, cmax, clevel);
            if (d2 > 0 && d2 <= cmax && (l2 <= 0 || d2 <= l2)) { bestLen = d2; bestFlag = 0; bestPtr = hs.cisoOutB; }
            else if (l2 > 0 && l2 <= cmax) { bestLen = l2; bestFlag = 1; bestPtr = hs.cisoOutA; }
          }
          clens[bi] = bestLen;
          cflags[bi] = bestFlag;
          if (bestPtr) cout.set(M.HEAPU8.subarray(bestPtr, bestPtr + bestLen), cpos);
          else cout.set(csrc.subarray(boff, boff + 2048), cpos);
          cpos += bestLen;
        }
        var ctrim = cout.slice(0, cpos);
        port.postMessage({ type: 'ciso-result', id: m.id, seq: m.seq, lens: clens, flags: cflags, out: ctrim }, [clens.buffer, cflags.buffer, ctrim.buffer]);
      }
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

