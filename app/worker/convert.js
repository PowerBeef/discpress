// Writes a CSO v1, CSO v2 or ZSO in blocks of 2,048 bytes, for PSP, PS Vita Adrenaline and PS2 OPL, from an ISO,
// another CSO or ZSO, or a DVD CHD. Helpers read or unpack a batch of the source, pack its blocks and check them
// (packBlocks); this worker puts the batches in order and writes them, and the index at the end. It reads the
// source itself if the helpers can't (a child CHD, a copied file, a retry), and does everything without helpers.
async function runCisoWrite(msg) {
  sinkPending = 0; sinkWaiter = null; lastWriter = null;
  SINK_MAX = msg.debugSinkMax || (64 << 20);
  var started = performance.now();
  await loadModule(msg);
  var M = await instantiate({});
  var backing = await makeBacking(msg);
  postMessage({ type: 'storage', mode: backing.mode, reason: memReason });

  var FS = M.FS, CHDFS = makeFS(FS);
  var bs = new BlobStore(msg.blob);
  var srcStore = null, chdOpen = false, totalBytes = 0, room = 0, direct = !msg.noPlan, places = 0, hb = 0;
  var fmt = msg.fmt || 'cso1'; // 'cso1' | 'cso2' | 'zso'
  var level = msg.level || 6;
  var helpers = (msg.ports || []).map(function (port, i) { return { port: port, inflight: 0, id: i, dead: false }; });

  try {
    if (msg.sourceKind === 'chd') {
      FS.mkdir('/in');
      var inF = [{ name: 'in.chd', store: bs }];
      if (msg.parent) inF.push({ name: 'parent.chd', store: new BlobStore(msg.parent) });
      FS.mount(CHDFS, { files: inF }, '/in');
      var p1 = M.stringToNewUTF8('/in/in.chd'), p2 = msg.parent ? M.stringToNewUTF8('/in/parent.chd') : 0;
      var kind = M._wasm_probe_open(p1, p2);
      M._free(p1); if (p2) M._free(p2);
      if (kind !== 2) throw new Error('Only DVD/raw CHDs can be converted to CSO or ZSO.');
      totalBytes = M._wasm_probe_logical();
      chdOpen = true;
      // (its hunks, if they hold whole blocks: 4,096 or 2,048 bytes)
      var info = wasmAlloc(M, 44), q = info >>> 2;
      M._wasm_chd_inspect(info);
      hb = M.HEAPU32[q + 1];
      var chd = { type: 'dinit', gen: 1, hunkbytes: hb, unitbytes: M.HEAPU32[q + 3], comps: Array.from(M.HEAPU32.subarray(q + 4, q + 8)) };
      M._free(info);
      direct = direct && !msg.parent && hb % 2048 === 0 && hb <= 1 << 20 && chd.comps[0] !== 0;
      if (direct) helpers.forEach(function (h) { h.port.postMessage(chd); h.port.postMessage({ type: 'dsource', blob: msg.blob }); });
    } else if (msg.sourceKind === 'ciso') {
      srcStore = new CisoStore(bs, 0, msg.blob.name || 'image');
      srcStore.setModule(M);
      totalBytes = srcStore.sizeV;
      direct = direct && srcStore.bs <= 65536;
    } else {
      srcStore = bs;
      totalBytes = bs.sizeV;
    }
    if (!(totalBytes > 0)) throw new Error('Input image is empty.');
    var bsSize = 2048;
    var nblocks = Math.ceil(totalBytes / bsSize);
    var align = totalBytes > 1900 * 1024 * 1024 ? 2 : 0;
    var shift = 1 << align, how = { fmt: fmt, level: level, align: shift };
    var indexBytes = (nblocks + 1) * 4;
    var dataStart = Math.ceil((24 + indexBytes) / shift) * shift;

    var outStore = backing.create(msg.outName || (fmt === 'zso' ? 'output.zso' : 'output.cso'));
    if (outStore instanceof StreamStore) {
      outStore.pin = Math.min(32, Math.max(outStore.pin, Math.ceil(dataStart / BLOCK) + 1));
    }

    // Write placeholder header + index table so sequential block writes start at dataStart
    var head = new Uint8Array(24), hdv = new DataView(head.buffer);
    var magic = fmt === 'zso' ? 'ZISO' : 'CISO';
    for (var mi = 0; mi < 4; mi++) head[mi] = magic.charCodeAt(mi);
    hdv.setUint32(4, 24, true);
    hdv.setUint32(8, totalBytes >>> 0, true);
    hdv.setUint32(12, Math.floor(totalBytes / 4294967296) >>> 0, true);
    hdv.setUint32(16, bsSize, true);
    head[20] = fmt === 'cso2' ? 2 : 1;
    head[21] = align;
    outStore.write(head, 0);
    var index = new Uint32Array(nblocks + 1);
    var padHdr = dataStart - (24 + indexBytes);
    if (padHdr > 0) outStore.write(new Uint8Array(padHdr), 24 + indexBytes);

    var writePos = dataStart, doneBlocks = 0, lastProg = 0;
    var perHunk = hb / 2048, BATCH = direct && hb ? perHunk * Math.min(256, Math.floor(512 / perHunk)) : 512; // 1 MiB, or 256 hunks
    if (direct && hb) places = wasmAlloc(M, 256 * 20);
    metrics.planned = direct && helpers.length > 0;
    function commitBatch(startBlock, lens, flags, outBytes) {
      for (var k = 0, at = writePos; k < lens.length; k++) {
        index[startBlock + k] = (at / shift & 0x7FFFFFFF | (flags[k] ? 0x80000000 : 0)) >>> 0;
        at += lens[k];
      }
      outStore.write(outBytes, writePos);
      writePos += outBytes.length;
      doneBlocks += lens.length;
      var now = Date.now();
      if (now - lastProg > 120 || doneBlocks >= nblocks) {
        lastProg = now;
        postMessage({
          type: 'prog-bin',
          done: 100 * doneBlocks / nblocks,
          ratio: doneBlocks ? 100 * writePos / (doneBlocks * bsSize) : 100,
          bytesIn: Math.min(totalBytes, doneBlocks * bsSize),
          bytesOut: writePos,
          hunksDone: doneBlocks,
          hunksTotal: nblocks,
          phase: 1
        });
      }
    }

    // blocks of the source into room, in the engine's memory: here, for a helper that can't read them, or without helpers
    room = wasmAlloc(M, BATCH * bsSize);
    function readBlocks(startBlock, count) {
      var pos = startBlock * bsSize, len = count * bsSize, want = Math.min(len, totalBytes - pos);
      if (chdOpen) {
        if (M._wasm_probe_read_bytes(pos, room, len) !== 0) throw new Error('Failed to read blocks ' + startBlock + ' to ' + (startBlock + count - 1) + ' from the CHD.');
        return;
      }
      if (srcStore.read(M.HEAPU8.subarray(room, room + want), pos, want) !== want) throw new Error('Failed to read input image.');
      M.HEAPU8.fill(0, room + want, room + len);
    }

    if (helpers.length > 0) {
      var nextSend = 0, nextCommit = 0, totalBatches = Math.ceil(nblocks / BATCH);
      var readyMap = Object.create(null), batchStarts = Object.create(null), owner = Object.create(null);
      var maxAhead = Math.min(16, helpers.length * 2), watch;
      await new Promise(function (resolve, reject) {
        var failed = false, draining = false;
        function stop(h, reason) {
          if (failed) return;
          failed = true;
          quarantine(h);
          reject(new Error('Multi-core compression failed (' + reason + ').'));
        }
        watch = watchHelpers(helpers, stop);
        function pump() {
          if (failed || draining) return;
          while (readyMap[nextCommit]) {
            var res = readyMap[nextCommit];
            delete readyMap[nextCommit];
            try { commitBatch(batchStarts[nextCommit], res.lens, res.flags, res.out); }
            catch (e) { failed = true; reject(e); return; }
            delete batchStarts[nextCommit];
            nextCommit++;
          }
          if (nextCommit >= totalBatches) { resolve(); return; }
          if (sinkFull()) { draining = true; sinkDrained().then(function () { draining = false; pump(); }); return; }
          for (var hi = 0; hi < helpers.length && nextSend < totalBatches && nextSend - nextCommit < maxAhead; hi++) {
            var h = helpers[hi];
            if (h.dead || h.inflight >= 2) continue;
            send(h, nextSend++, !direct);
          }
        }
        // a batch for a helper: where to read it, or the blocks themselves (here)
        function send(h, seq, here) {
          var sb = seq * BATCH, cnt = Math.min(BATCH, nblocks - sb), m = { type: 'ciso-batch', id: seq, first: sb, count: cnt }, move = [];
          if (!here && chdOpen) {
            var n = m.n = Math.ceil(cnt / perHunk), first = sb / perHunk;
            if (M._wasm_probe_places(first, n, places)) {
              m.meta = new Uint32Array(n * 4);
              m.at = new Float64Array(n);
              for (var i = 0, p = places >>> 2; i < n; i++, p += 5) {
                m.meta.set([first + i, M.HEAPU32[p], M.HEAPU32[p + 1], M.HEAPU32[p + 2]], i * 4);
                m.at[i] = M.HEAPU32[p + 3] + M.HEAPU32[p + 4] * 4294967296;
              }
              move.push(m.meta.buffer, m.at.buffer);
            } else here = true;
          }
          if (here) {
            try { readBlocks(sb, cnt); }
            catch (e) { failed = true; reject(e); return; }
            m.blocks = M.HEAPU8.slice(room, room + cnt * bsSize).buffer;
            move.push(m.blocks);
          }
          batchStarts[seq] = sb;
          owner[seq] = h;
          watch.sent(h, seq);
          metrics.peakAhead = Math.max(metrics.peakAhead, nextSend - nextCommit);
          h.inflight++;
          h.port.postMessage(m, move);
        }
        helpers.forEach(function (h) {
          h.port.onmessage = function (e) {
            var m = e.data;
            if (failed) return;
            if (!m || m.type === 'error') { stop(h, m && m.message || 'helper error'); return; }
            if ((m.type !== 'ciso-result' && m.type !== 'unread') || !Number.isInteger(m.id) || owner[m.id] !== h) return;
            if (m.type === 'unread') {
              // this worker reads the batch, or says why it can't be read
              watch.answered(h, m.id);
              h.inflight--;
              send(h, m.id, true);
              return;
            }
            var count = Math.min(BATCH, nblocks - batchStarts[m.id]), bytes = 0;
            var valid = m.lens instanceof Uint16Array && m.flags instanceof Uint8Array &&
              m.out instanceof Uint8Array && m.lens.length === count && m.flags.length === count;
            for (var j = 0; valid && j < count; j++) {
              var len = m.lens[j], flag = m.flags[j];
              valid = flag <= 1 && (len === 2048 ? flag === (fmt === 'cso2' ? 0 : 1) :
                len > 0 && len <= 2048 - shift && len % shift === 0 && (fmt === 'cso2' || !flag));
              bytes += len;
            }
            if (!valid || bytes !== m.out.length) { stop(h, 'invalid block result'); return; }
            watch.answered(h, m.id);
            delete owner[m.id];
            h.inflight--;
            if (m.ms > 0) metrics.helperMs[h.id] += m.ms;
            readyMap[m.id] = m;
            pump();
          };
        });
        helpers.forEach(function (h) { h.port.postMessage({ type: 'ciso-init', fmt: fmt, level: level, align: shift, blob: direct && !chdOpen ? msg.blob : null, packed: msg.sourceKind === 'ciso', size: totalBytes }); });
        pump();
      }).finally(function () { if (watch) watch.close(); });
    } else {
      for (var sb2 = 0; sb2 < nblocks; sb2 += BATCH) {
        if (sinkFull()) await sinkDrained();
        var cnt2 = Math.min(BATCH, nblocks - sb2), res2;
        readBlocks(sb2, cnt2);
        res2 = packBlocks(M, how, room, cnt2);
        commitBatch(sb2, res2.lens, res2.flags, res2.out);
      }
    }

    index[nblocks] = (writePos / shift) >>> 0;
    outStore.write(new Uint8Array(index.buffer, index.byteOffset, index.byteLength), 24);
    var ferr = backing.flush();
    if (ferr) throw new Error(ferr);
    var outputs = await backing.finalize(true);
    helpers.forEach(function (h) { h.port.onmessage = null; try { h.port.close(); } catch (e) {} });
    if (srcStore && srcStore.free) srcStore.free();
    if (room) M._free(room);
    if (places) M._free(places);
    postMessage({ type: 'done', code: 0, outputs: outputs, metrics: metrics, flushFailed: !!backing.flushFailed, memBytes: M.HEAPU8.buffer.byteLength, ms: performance.now() - started });
  } catch (e) {
    helpers.forEach(function (h) { h.port.onmessage = null; try { h.port.close(); } catch (x) {} });
    if (srcStore && srcStore.free) srcStore.free();
    if (room) M._free(room);
    if (places) M._free(places);
    await backing.finalize(false);
    postMessage({ type: 'done', code: -1, error: errText(e), outputs: [], ms: performance.now() - started });
  }
}

// Clean-room Original Xbox XDVDFS scrubber/repacker (.iso -> scrubbed .xiso.iso for xemu).
// Handles both full Redump XGD1 ISOs (partition at 0x18300000) and un-scrubbed XISOs (partition at 0),
// preserving exact XDVDFS AVL directory tables, FILETIME, and attributes while stripping random padding.
async function runXisoRepack(msg) {
  sinkPending = 0; sinkWaiter = null; lastWriter = null;
  SINK_MAX = msg.debugSinkMax || (64 << 20);
  var started = performance.now();
  var backing = await makeBacking(msg);
  postMessage({ type: 'storage', mode: backing.mode, reason: memReason });

  var bs = new BlobStore(msg.blob);
  try {
    var SIG = 'MICROSOFT*XBOX*MEDIA';
    function checkSig(buf, off) {
      for (var i = 0; i < 20; i++) if (buf[off + i] !== SIG.charCodeAt(i)) return false;
      return true;
    }
    var partBase = -1, vd = new Uint8Array(2048);
    var bases = [0x18300000, 0];
    for (var bi = 0; bi < bases.length; bi++) {
      var off = bases[bi] + 32 * 2048;
      if (off + 2048 <= bs.sizeV && bs.read(vd, off, 2048) === 2048 && checkSig(vd, 0) && checkSig(vd, 0x7EC)) {
        partBase = bases[bi];
        break;
      }
    }
    if (partBase < 0) throw new Error('Not a recognized Original Xbox XDVDFS disc image.');

    var vdv = new DataView(vd.buffer);
    var rootSec = vdv.getUint32(0x14, true), rootSize = vdv.getUint32(0x18, true);
    if (!rootSec || !rootSize || rootSize > (64 << 20)) throw new Error('Invalid Xbox XDVDFS root directory.');

    var dirs = [], files = [], totalFileBytes = 0;
    function walkDir(sec, size) {
      var aligned = Math.ceil(size / 2048) * 2048;
      var buf = new Uint8Array(aligned);
      buf.fill(0xFF);
      var byteOff = partBase + sec * 2048;
      if (byteOff + size > bs.sizeV || bs.read(buf.subarray(0, size), byteOff, size) !== size) {
        throw new Error('Truncated Xbox XDVDFS directory at sector ' + sec + '.');
      }
      var dirRec = { origSec: sec, size: size, aligned: aligned, buf: buf, newSec: 0, entries: [] };
      dirs.push(dirRec);
      var dv = new DataView(buf.buffer), visited = Object.create(null), stack = [0];
      while (stack.length) {
        var noff = stack.pop();
        if (noff + 14 > size || (noff & 3) || visited[noff]) continue;
        visited[noff] = true;
        var left = dv.getUint16(noff, true), right = dv.getUint16(noff + 2, true);
        if (left === 0xFFFF && right === 0xFFFF) continue;
        var esec = dv.getUint32(noff + 4, true), esize = dv.getUint32(noff + 8, true);
        var attrs = buf[noff + 12];
        var isDir = (attrs & 0x10) !== 0;
        if (left && left !== 0xFFFF) stack.push(left * 4);
        if (right && right !== 0xFFFF) stack.push(right * 4);
        if (isDir) {
          var child = (esize > 0 && esec > 0) ? walkDir(esec, esize) : null;
          dirRec.entries.push({ nodeOff: noff, isDir: true, child: child });
        } else {
          var frec = (esize > 0 && esec > 0) ? { dir: dirRec, nodeOff: noff, origSec: esec, size: esize, newSec: 0 } : null;
          if (frec) { files.push(frec); totalFileBytes += esize; }
          dirRec.entries.push({ nodeOff: noff, isDir: false, file: frec });
        }
      }
      return dirRec;
    }
    var rootDir = walkDir(rootSec, rootSize);
    files.sort(function (a, b) { return a.origSec - b.origSec; });

    // Assign compact sectors: 0..31 zero, 32 VD, 33.. dirs, then non-empty files
    var nextSec = 33;
    for (var di = 0; di < dirs.length; di++) {
      dirs[di].newSec = nextSec;
      nextSec += dirs[di].aligned / 2048;
    }
    for (var fi = 0; fi < files.length; fi++) {
      files[fi].newSec = nextSec;
      nextSec += Math.ceil(files[fi].size / 2048);
    }

    // Patch directory node sector pointers in-place (preserves exact AVL tree + attributes)
    for (var di2 = 0; di2 < dirs.length; di2++) {
      var dr = dirs[di2], ddv = new DataView(dr.buf.buffer);
      for (var ei = 0; ei < dr.entries.length; ei++) {
        var en = dr.entries[ei];
        var ns = en.isDir ? (en.child ? en.child.newSec : 0) : (en.file ? en.file.newSec : 0);
        ddv.setUint32(en.nodeOff + 4, ns >>> 0, true);
      }
    }
    vdv.setUint32(0x14, rootDir.newSec >>> 0, true);

    var outStore = backing.create(msg.outName || 'output.xiso.iso');
    var totalOutBytes = nextSec * 2048;
    // Sectors 0..31 (64 KiB zero) + Sector 32 (VD)
    outStore.write(new Uint8Array(32 * 2048), 0);
    outStore.write(vd, 32 * 2048);
    var writePos = 33 * 2048;
    for (var di3 = 0; di3 < dirs.length; di3++) {
      outStore.write(dirs[di3].buf, writePos);
      writePos += dirs[di3].aligned;
    }

    var CHUNK = 4 << 20, buf4 = new Uint8Array(CHUNK), doneBytes = 0, lastProg = 0;
    var secPad = new Uint8Array(2048);
    for (var fi2 = 0; fi2 < files.length; fi2++) {
      var fl = files[fi2], srcPos = partBase + fl.origSec * 2048, rem = fl.size;
      while (rem > 0) {
        if (sinkFull()) await sinkDrained();
        var n = Math.min(CHUNK, rem);
        if (bs.read(buf4.subarray(0, n), srcPos, n) !== n) throw new Error('Truncated Xbox file data at sector ' + fl.origSec + '.');
        outStore.write(buf4.subarray(0, n), writePos);
        srcPos += n; writePos += n; rem -= n; doneBytes += n;
        var now = Date.now();
        if (now - lastProg > 120) {
          lastProg = now;
          postMessage({
            type: 'prog-bin',
            done: totalFileBytes ? 100 * doneBytes / totalFileBytes : 100,
            ratio: bs.sizeV ? 100 * totalOutBytes / bs.sizeV : 100,
            bytesIn: doneBytes, bytesOut: writePos,
            hunksDone: fi2 + 1, hunksTotal: files.length, phase: 1
          });
        }
      }
      var tail = fl.size % 2048;
      if (tail) {
        var pad = 2048 - tail;
        outStore.write(secPad.subarray(0, pad), writePos);
        writePos += pad;
      }
    }
    var ferr = backing.flush();
    if (ferr) throw new Error(ferr);
    var outputs = await backing.finalize(true);
    postMessage({
      type: 'done', code: 0, outputs: outputs, flushFailed: !!backing.flushFailed, ms: performance.now() - started,
      xisoMeta: { origBytes: bs.sizeV, outBytes: writePos, fileCount: files.length, dirCount: dirs.length }
    });
  } catch (e) {
    await backing.finalize(false);
    postMessage({ type: 'done', code: -1, error: errText(e), outputs: [], ms: performance.now() - started });
  }
}

// Multi-session DiscJuggler .cdi -> .cue + track .bin unpacker
async function runCdiExtract(msg) {
  sinkPending = 0; sinkWaiter = null; lastWriter = null;
  SINK_MAX = msg.debugSinkMax || (64 << 20);
  var started = performance.now();
  var backing = await makeBacking(msg);
  postMessage({ type: 'storage', mode: backing.mode, reason: memReason });

  var bs = new BlobStore(msg.blob);
  try {
    var cueBytes = new TextEncoder().encode(msg.cueText);
    var cueStore = backing.create(msg.cueName);
    cueStore.write(cueBytes, 0);
    var tracks = msg.tracks || [], totalBytes = 0, doneBytes = 0, lastProg = 0;
    for (var ti = 0; ti < tracks.length; ti++) totalBytes += tracks[ti].count * tracks[ti].dataSize;
    var buf = new Uint8Array(2 << 20);
    for (var i = 0; i < tracks.length; i++) {
      var tr = tracks[i];
      var slice = new StrideSliceStore(bs, tr.offset, tr.count, tr.dataSize, tr.stride);
      var outStore = backing.create(tr.name);
      for (var pos = 0; pos < slice.sizeV; pos += buf.length) {
        if (sinkFull()) await sinkDrained();
        var n = Math.min(buf.length, slice.sizeV - pos);
        if (slice.read(buf.subarray(0, n), pos, n) !== n) throw new Error('Truncated CDI track ' + (i + 1) + '.');
        outStore.write(buf.subarray(0, n), pos);
        doneBytes += n;
        var now = Date.now();
        if (now - lastProg > 120) {
          lastProg = now;
          postMessage({ type: 'prog-bin', done: totalBytes ? 100 * doneBytes / totalBytes : 100, ratio: 100, bytesIn: doneBytes, bytesOut: doneBytes, hunksDone: i + 1, hunksTotal: tracks.length, phase: 2 });
        }
      }
      slice.free();
    }
    var ferr = backing.flush();
    if (ferr) throw new Error(ferr);
    var outputs = await backing.finalize(true);
    postMessage({ type: 'done', code: 0, outputs: outputs, metrics: metrics, flushFailed: !!backing.flushFailed, ms: performance.now() - started });
  } catch (e) {
    await backing.finalize(false);
    postMessage({ type: 'done', code: -1, error: errText(e), outputs: [], ms: performance.now() - started });
  }
}

