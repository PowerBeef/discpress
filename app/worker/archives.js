/* ---------------- .zip and .7z archives ---------------- */

// Where an unpacked file goes: to a file in private storage (handle), or into memory. Its bytes pass through a
// buffer in the engine's memory, for the engine's CRC-32: five times as fast as crcUpdate, which took a third
// of the time. bufAt: WBUF bytes there; one file at a time may use them (flush first)
function FileSink(M, bufAt, handle) {
  this.M = M;
  this.bufAt = bufAt;
  this.handle = handle || null;
  this.parts = [];
  this.crc = this.size = this.held = 0;
}
// len bytes in the engine's memory, which can't grow meanwhile
FileSink.prototype.store = function (at, len) {
  var M = this.M;
  this.crc = M._crc32(this.crc, at, len) >>> 0;
  if (!this.handle) this.parts.push(M.HEAPU8.slice(at, at + len));
  else if (this.handle.write(M.HEAPU8.subarray(at, at + len), { at: this.size }) !== len) throw new DOMException('storage full', 'QuotaExceededError');
  this.size += len;
};
FileSink.prototype.flush = function () {
  var n = this.held;
  this.held = 0;
  if (n) this.store(this.bufAt, n);
};
FileSink.prototype.put = function (bytes) {
  for (var at = 0; at < bytes.length;) {
    var n = Math.min(bytes.length - at, WBUF - this.held);
    this.M.HEAPU8.set(at || n < bytes.length ? bytes.subarray(at, at + n) : bytes, this.bufAt + this.held);
    this.held += n;
    at += n;
    if (this.held === WBUF) this.flush();
  }
};
// the file is complete: its checksum. The handle is closed either way
FileSink.prototype.finish = function () {
  var h = this.handle;
  try {
    this.flush();
    if (h) h.flush();
  } finally { this.close(); }
  return this.crc;
};
FileSink.prototype.close = function () {
  var h = this.handle;
  this.handle = null;
  if (h) try { h.close(); } catch (e) { /* ignore */ }
};
function crcHex(crc) { return ('00000000' + crc.toString(16).toUpperCase()).slice(-8); }

// chdman-unzip/<visit> in private storage, or null when this worker can't write there
async function unpackDir(msg) {
  if (!msg.useOpfs || !navigator.storage || !navigator.storage.getDirectory) return null;
  var dir, handle = null;
  try {
    dir = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('chdman-unzip', { create: true })).getDirectoryHandle(msg.session, { create: true });
    handle = await openSyncHandle(await dir.getFileHandle('.probe', { create: true }));
    // (old browsers' handles are only partly synchronous)
    var t = handle.truncate(0);
    if (t && typeof t.then === 'function') { await t; await handle.close(); return null; }
    handle.close();
    await dir.removeEntry('.probe');
    return dir;
  } catch (e) {
    if (handle) try { handle.close(); } catch (x) { /* ignore */ }
    return null;
  }
}
async function unpackFile(sess, id, name) {
  var dir = await sess.getDirectoryHandle(id, { create: true });
  var handle = await openSyncHandle(await dir.getFileHandle(name, { create: true }));
  handle.truncate(0);
  return handle;
}

// Unpacks one deflated file of a .zip with the browser's own inflate, and checks it. The page gets the
// CRC-32, so the identification and a DAT check needn't read the file for it again
async function runUnzip(msg) {
  var name = msg.baseName, M = await jobEngine(msg), bufAt = wasmAlloc(M, WBUF), sess = null, sink = null, done = 0, lastProg = 0;
  function reply(o) { postMessage(Object.assign({ type: 'unzip-done', reqId: msg.reqId, memBytes: M.HEAPU8.byteLength }, o)); }
  async function drop() {
    if (sink) sink.close();
    if (sess) try { await sess.removeEntry(msg.id, { recursive: true }); } catch (e) { /* ignore */ }
  }
  try {
    sess = await unpackDir(msg);
    var handle = null;
    if (sess) try { handle = await unpackFile(sess, msg.id, name); } catch (e) { await drop(); sess = null; }
    if (!sess && msg.usize > msg.memMax) {
      reply({ error: name + ' is too large (' + msg.sizeLabel + ') to unpack in this browser. Unzip it first, or use a browser with private storage (Discpress online).' });
      return;
    }
    sink = new FileSink(M, bufAt, handle);
    var reader = msg.zip.slice(msg.at, msg.at + msg.csize).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    try {
      for (var r; !(r = await reader.read()).done;) {
        done += r.value.length;
        if (done > msg.usize) { reader.cancel().catch(function () {}); throw new Error('it holds more than the zip says'); }
        if (sess && msg.debugUnzipFull && done > r.value.length) throw new DOMException('test', 'QuotaExceededError');
        sink.put(r.value);
        var now = Date.now();
        if (now - lastProg > 80) { lastProg = now; postMessage({ type: 'unzip-progress', reqId: msg.reqId, done: done }); }
      }
      sink.finish();
    } catch (e) {
      await drop();
      reply({ error: done > msg.usize ? name + ' is damaged in the zip: ' + e.message
        : name + ' could not be unpacked (' + (e && e.name === 'QuotaExceededError' ? 'the browser\u2019s storage is full' : e && e.message || e) + ')' });
      return;
    }
    if (sink.crc !== msg.crc >>> 0 || done !== msg.usize) {
      await drop();
      reply({ error: name + ' is damaged in the zip: its checksum doesn\u2019t match' });
      return;
    }
    reply({ usedOpfs: !!sess, id: msg.id, crc: crcHex(sink.crc), blob: sess ? null : new Blob(sink.parts) });
  } finally { M._free(bufAt); }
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
      ms.write(await readSoon(msg.blob, sp, Math.min(msg.blob.size, sp + step)), sp);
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

  var sess = await unpackDir(msg);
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
    var bufAt = wasmAlloc(M, WBUF);
    for (var fk = 0; fk < folderKeys.length; fk++) {
      var fidx2 = folderKeys[fk], list = folderMap[fidx2], sinks = Object.create(null), writeErr = null, open = null;
      for (var li = 0; li < list.length; li++) {
        var handle = null;
        if (sess) {
          createdIds.push(list[li].id);
          handle = await unpackFile(sess, list[li].id, list[li].baseName);
        }
        sinks[list[li].idx] = new FileSink(M, bufAt, handle);
      }
      M.on7zWrite = function (fileIdx, ptr, len) {
        var sk = sinks[fileIdx];
        if (!sk) return 0; // unselected file inside solid folder
        try {
          // a folder's files come one after the other
          if (open !== sk) { if (open) open.finish(); open = sk; }
          sk.put(M.HEAPU8.subarray(ptr, ptr + len));
          doneTotal += len;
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
      try { if (open && rc === 0 && !writeErr) open.finish(); } catch (e) { writeErr = e; }
      list.forEach(function (rec) { sinks[rec.idx].close(); });
      if (writeErr) throw writeErr;
      if (rc !== 0) {
        var rerr = rc === -2 ? 'is password-protected' : rc === -4 ? 'uses an unsupported 7z codec or exceeds memory limits' : 'is damaged or incomplete';
        throw new Error((msg.name || 'Archive') + ' ' + rerr);
      }
      for (var vi = 0; vi < list.length; vi++) {
        var rec3 = list[vi], sk3 = sinks[rec3.idx];
        if (sk3.size !== rec3.size || (rec3.hasCrc && sk3.crc !== rec3.crc)) {
          throw new Error(rec3.baseName + ' is damaged in the 7z archive: checksum mismatch');
        }
        outEntries.push({
          name: rec3.name, baseName: rec3.baseName, size: rec3.size,
          usedOpfs: !!sess, id: rec3.id, crc: crcHex(sk3.crc), blob: sess ? null : new Blob(sk3.parts)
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

