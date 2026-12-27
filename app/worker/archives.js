// Worker-side streaming .zip entry unpacker using OPFS createSyncAccessHandle() (unblocks iOS 16.4-25.x,
// eliminates main-thread UI/GC stalls, and returns verified CRC-32 so ident/DAT skips a second hash pass)
async function runUnzip(msg) {
  var stream = msg.zip.slice(msg.at, msg.at + msg.csize).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  var reader = stream.getReader(), crc = -1, done = 0, parts = [], handle = null, sess = null;
  var base_ = msg.baseName, id = msg.id, lastProg = 0;
  var wbuf = null, wlen = 0, wpos = 0;
  function flushWbuf() {
    if (!wlen || !handle) return;
    var n = handle.write(wbuf.subarray(0, wlen), { at: wpos });
    if (n !== wlen) throw new DOMException('storage full', 'QuotaExceededError');
    wpos += wlen;
    wlen = 0;
  }
  if (msg.useOpfs && navigator.storage && navigator.storage.getDirectory) {
    try {
      var root = await (await navigator.storage.getDirectory()).getDirectoryHandle('chdman-unzip', { create: true });
      sess = await root.getDirectoryHandle(msg.session, { create: true });
      var dir = await sess.getDirectoryHandle(id, { create: true });
      var fh = await dir.getFileHandle(base_, { create: true });
      handle = await openSyncHandle(fh);
      var t = handle.truncate(0);
      if (t && typeof t.then === 'function') {
        try { await t; await handle.close(); } catch (x) { /* ignore */ }
        handle = null;
        throw new Error('async handles');
      }
      wbuf = new Uint8Array(WBUF);
    } catch (e) {
      if (handle) { try { handle.close(); } catch (x) { /* ignore */ } handle = null; }
      if (sess) { try { await sess.removeEntry(id, { recursive: true }); } catch (x) { /* ignore */ } }
    }
  }
  if (!handle && msg.usize > msg.memMax) {
    postMessage({ type: 'unzip-done', reqId: msg.reqId, error: base_ + ' is too large (' + msg.sizeLabel + ') to unpack in this browser. Unzip it first, or use a browser with private storage (Discpress online).' });
    return;
  }
  try {
    for (;;) {
      var r = await reader.read();
      if (r.done) break;
      var val = r.value;
      done += val.length;
      if (done > msg.usize) { reader.cancel().catch(function () {}); throw new Error('it holds more than the zip says'); }
      crc = crcUpdate(crc, val);
      if (handle && msg.debugUnzipFull && done > val.length) throw new DOMException('test', 'QuotaExceededError');
      if (handle) {
        if (val.length >= WBUF) {
          flushWbuf();
          var wn = handle.write(val, { at: wpos });
          if (wn !== val.length) throw new DOMException('storage full', 'QuotaExceededError');
          wpos += val.length;
        } else {
          if (wlen + val.length > WBUF) flushWbuf();
          wbuf.set(val, wlen);
          wlen += val.length;
        }
      } else {
        parts.push(val);
      }
      var now = Date.now();
      if (now - lastProg > 80) { lastProg = now; postMessage({ type: 'unzip-progress', reqId: msg.reqId, done: done }); }
    }
    if (handle) { flushWbuf(); handle.flush(); handle.close(); handle = null; }
  } catch (e) {
    if (handle) { try { handle.close(); } catch (x) { /* ignore */ } handle = null; }
    if (sess) { try { await sess.removeEntry(id, { recursive: true }); } catch (x) { /* ignore */ } }
    var emsg = done > msg.usize
      ? base_ + ' is damaged in the zip: ' + e.message
      : base_ + ' could not be unpacked (' + (e && e.name === 'QuotaExceededError' ? 'the browser\u2019s storage is full' : e && e.message || e) + ')';
    postMessage({ type: 'unzip-done', reqId: msg.reqId, error: emsg });
    return;
  }
  var gotCrc = (crc ^ -1) >>> 0;
  if (gotCrc !== (msg.crc >>> 0) || done !== msg.usize) {
    if (sess) { try { await sess.removeEntry(id, { recursive: true }); } catch (x) { /* ignore */ } }
    postMessage({ type: 'unzip-done', reqId: msg.reqId, error: base_ + ' is damaged in the zip: its checksum doesn\u2019t match' });
    return;
  }
  var hexCrc = ('00000000' + gotCrc.toString(16).toUpperCase()).slice(-8);
  postMessage({ type: 'unzip-done', reqId: msg.reqId, usedOpfs: !!sess && !parts.length, id: id, crc: hexCrc, blob: parts.length ? new Blob(parts) : null });
}

// Streaming .7z archive unpacker backed by LZMA SDK 23.01 (wasm/7z_stream.c).
// Streams solid folders in <=2 MiB slices straight into OPFS chdman-unzip/<session>/<id>/<base>
// (or MemStore when OPFS is unavailable), verifies CRCs, and returns pre-verified CRC-32 values.
async function runUn7z(msg) {
  await loadModule(msg);
  var M = await instantiate({});
  var FS = M.FS, CHDFS = makeFS(FS);
  var bs = new BlobStore(msg.blob);
  if (!storeReadable(bs)) {
    var ms = new MemStore(), step = 4 << 20;
    for (var sp = 0; sp < msg.blob.size; sp += step) {
      ms.write(new Uint8Array(await msg.blob.slice(sp, Math.min(msg.blob.size, sp + step)).arrayBuffer()), sp);
    }
    ms.readonly = true;
    bs = ms;
  }
  FS.mkdir('/in');
  FS.mount(CHDFS, { files: [{ name: 'archive.7z', store: bs }] }, '/in');
  var pPath = M.stringToNewUTF8('/in/archive.7z');
  var numFiles = M._wasm_7z_open(pPath);
  M._free(pPath);
  if (numFiles < 0) {
    var oerr = numFiles === -2 ? 'is password-protected or uses an unsupported 7z compression method'
      : numFiles === -4 ? 'needs more memory than the browser allows'
      : 'is damaged or not a valid 7z archive';
    postMessage({ type: 'un7z-done', reqId: msg.reqId, error: (msg.name || 'Archive') + ' ' + oerr + '.' });
    return;
  }

  var maxDic = msg.maxDicBytes || (128 << 20);
  var nameBuf = wasmAlloc(M, 2048), metaPtr = wasmAlloc(M, 32), dec = new TextDecoder('utf-8');
  var files = [], folderMap = Object.create(null), totalBytes = 0, idSeq = msg.idBase || 0;
  try {
    for (var i = 0; i < numFiles; i++) {
      var nlen = M._wasm_7z_info(i, nameBuf, 2048, metaPtr);
      if (nlen < 0) continue;
      var q = metaPtr >>> 2, hu = M.HEAPU32;
      var fsz = hu[q] + hu[q + 1] * 4294967296;
      var fcrc = hu[q + 2] >>> 0, fidx = hu[q + 3] >>> 0;
      var isDir = !!hu[q + 4], hasCrc = !!hu[q + 5], dic = hu[q + 6] >>> 0, enc = !!hu[q + 7];
      var nm = dec.decode(M.HEAPU8.subarray(nameBuf, nameBuf + nlen)).replace(/\\/g, '/').replace(/^\/+/, '');
      if (isDir || !nm || nm.slice(-1) === '/' || nm.indexOf('__MACOSX/') === 0) continue;
      var base_ = nm.split('/').pop();
      if (!base_ || base_.indexOf('._') === 0) continue;
      if (enc) {
        M._wasm_7z_close();
        postMessage({ type: 'un7z-done', reqId: msg.reqId, error: (msg.name || 'Archive') + ' is password-protected; unpack it first.' });
        return;
      }
      if (dic > maxDic) {
        M._wasm_7z_close();
        postMessage({ type: 'un7z-done', reqId: msg.reqId, error: (msg.name || 'Archive') + ' uses a ' + Math.round(dic / (1 << 20)) + ' MB LZMA dictionary, which exceeds this browser\u2019s safe limit (' + Math.round(maxDic / (1 << 20)) + ' MB). Extract it externally first.' });
        return;
      }
      var rec = { idx: i, name: nm, baseName: base_, size: fsz, crc: fcrc, hasCrc: hasCrc, folderIdx: fidx, id: 'z7-' + (++idSeq) };
      files.push(rec);
      totalBytes += fsz;
      if (fidx !== 0xFFFFFFFF && fsz > 0) {
        if (!folderMap[fidx]) folderMap[fidx] = [];
        folderMap[fidx].push(rec);
      }
    }
  } finally {
    M._free(nameBuf); M._free(metaPtr);
  }
  postMessage({ type: 'un7z-list', reqId: msg.reqId, count: files.length, totalBytes: totalBytes });

  var sess = null, useOpfs = !!msg.useOpfs;
  if (useOpfs && navigator.storage && navigator.storage.getDirectory) {
    try {
      var root = await (await navigator.storage.getDirectory()).getDirectoryHandle('chdman-unzip', { create: true });
      sess = await root.getDirectoryHandle(msg.session, { create: true });
      // test sync access handle availability once
      var tfh = await sess.getFileHandle('.probe7z', { create: true });
      var th = await openSyncHandle(tfh);
      var tp = th.truncate(0);
      if (tp && typeof tp.then === 'function') { try { await tp; await th.close(); } catch (x) {} throw new Error('async'); }
      th.close();
      try { await sess.removeEntry('.probe7z'); } catch (x) {}
    } catch (e) { sess = null; }
  }
  if (!sess && totalBytes > (msg.memMax || (512 << 20))) {
    M._wasm_7z_close();
    postMessage({ type: 'un7z-done', reqId: msg.reqId, error: (msg.name || 'Archive') + ' is too large to unpack without private storage. Extract it externally first, or use Discpress online.' });
    return;
  }

  var doneTotal = 0, lastProg = 0, outEntries = [], createdIds = [];
  var folderKeys = Object.keys(folderMap).map(Number).sort(function (a, b) { return a - b; });
  try {
    // Emit any zero-byte files directly
    for (var zi = 0; zi < files.length; zi++) {
      if (files[zi].size === 0 || files[zi].folderIdx === 0xFFFFFFFF) {
        outEntries.push({ name: files[zi].name, baseName: files[zi].baseName, size: 0, usedOpfs: false, id: files[zi].id, crc: '00000000', blob: new Blob([]) });
      }
    }
    for (var fk = 0; fk < folderKeys.length; fk++) {
      var fidx2 = folderKeys[fk], list = folderMap[fidx2];
      var sinks = Object.create(null);
      var writeErr = null;
      for (var li = 0; li < list.length; li++) {
        var f = list[li];
        var sink = { rec: f, crc: -1, written: 0, parts: [], handle: null, wbuf: null, wlen: 0, wpos: 0 };
        if (sess) {
          var dir = await sess.getDirectoryHandle(f.id, { create: true });
          createdIds.push(f.id);
          var fh = await dir.getFileHandle(f.baseName, { create: true });
          sink.handle = await openSyncHandle(fh);
          sink.handle.truncate(0);
          sink.wbuf = new Uint8Array(WBUF);
        }
        sinks[f.idx] = sink;
      }
      var flushSink = function (sk) {
        if (!sk.wlen || !sk.handle) return;
        var wn = sk.handle.write(sk.wbuf.subarray(0, sk.wlen), { at: sk.wpos });
        if (wn !== sk.wlen) throw new DOMException('storage full', 'QuotaExceededError');
        sk.wpos += sk.wlen;
        sk.wlen = 0;
      };
      M.on7zWrite = function (fileIdx, ptr, len) {
        var sk = sinks[fileIdx];
        if (!sk) return 0; // unselected file inside solid folder
        try {
          var view = M.HEAPU8.subarray(ptr, ptr + len);
          sk.crc = crcUpdate(sk.crc, view);
          sk.written += len;
          doneTotal += len;
          if (sk.handle) {
            if (len >= WBUF) {
              flushSink(sk);
              var wn = sk.handle.write(view, { at: sk.wpos });
              if (wn !== len) throw new DOMException('storage full', 'QuotaExceededError');
              sk.wpos += len;
            } else {
              if (sk.wlen + len > WBUF) flushSink(sk);
              sk.wbuf.set(view, sk.wlen);
              sk.wlen += len;
            }
          } else {
            sk.parts.push(view.slice());
          }
          var now = Date.now();
          if (now - lastProg > 80) { lastProg = now; postMessage({ type: 'un7z-progress', reqId: msg.reqId, done: doneTotal, total: totalBytes }); }
          return 0;
        } catch (e) {
          writeErr = e;
          return -1;
        }
      };
      var rc = M._wasm_7z_extract_folder(fidx2, maxDic);
      M.on7zWrite = null;
      for (var ci = 0; ci < list.length; ci++) {
        var sk2 = sinks[list[ci].idx];
        try { if (sk2.handle) { if (rc === 0 && !writeErr) { flushSink(sk2); sk2.handle.flush(); } sk2.handle.close(); sk2.handle = null; } } catch (e) { if (!writeErr) writeErr = e; }
      }
      if (writeErr) throw writeErr;
      if (rc !== 0) {
        var rerr = rc === -2 ? 'is password-protected' : rc === -4 ? 'uses an unsupported 7z codec or exceeds memory limits' : 'is damaged or incomplete';
        throw new Error((msg.name || 'Archive') + ' ' + rerr);
      }
      for (var vi = 0; vi < list.length; vi++) {
        var sk3 = sinks[list[vi].idx], rec3 = sk3.rec;
        var gotCrc = (sk3.crc ^ -1) >>> 0;
        if (sk3.written !== rec3.size || (rec3.hasCrc && gotCrc !== rec3.crc)) {
          throw new Error(rec3.baseName + ' is damaged in the 7z archive: checksum mismatch');
        }
        var hex = ('00000000' + gotCrc.toString(16).toUpperCase()).slice(-8);
        outEntries.push({
          name: rec3.name, baseName: rec3.baseName, size: rec3.size,
          usedOpfs: !!sess, id: rec3.id, crc: hex, blob: sess ? null : new Blob(sk3.parts)
        });
      }
    }
    M._wasm_7z_close();
    postMessage({ type: 'un7z-done', reqId: msg.reqId, entries: outEntries });
  } catch (e) {
    M._wasm_7z_close();
    if (sess) {
      for (var di = 0; di < createdIds.length; di++) {
        try { await sess.removeEntry(createdIds[di], { recursive: true }); } catch (x) {}
      }
    }
    var msgTxt = e && e.name === 'QuotaExceededError' ? 'the browser\u2019s storage is full' : (e && e.message || String(e));
    postMessage({ type: 'un7z-done', reqId: msg.reqId, error: msgTxt });
  }
}

