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

// A .7z archive (LZMA SDK 23.01, wasm/7z_stream.c). Its files sit in blocks that can only be unpacked from their
// start, so a call makes one pass over each block that holds something wanted, up to the last of it.
// msg.op 'list': the archive's files, [{ idx, name, baseName, size, crc ('': none), block, at (where in its block) }]
// msg.op 'unpack': msg.files [{ idx, id, mem }] go to private storage, or into memory (mem, or without storage),
//   checked, and of msg.ranges [{ idx, at, len }] just these bytes are returned
async function runUn7z(msg) {
  var M = await jobEngine(msg), bs = new BlobStore(msg.blob), name = msg.name || 'Archive', reply = { type: 'un7z-done', reqId: msg.reqId };
  if (!storeReadable(bs)) {
    var ms = new MemStore(), step = 4 << 20;
    for (var sp = 0; sp < msg.blob.size; sp += step) ms.write(await readSoon(msg.blob, sp, Math.min(msg.blob.size, sp + step)), sp);
    ms.readonly = true;
    bs = ms;
  }
  M.FS.mount(coordCHDFS, { files: [{ name: 'archive.7z', store: bs }] }, '/in');
  try {
    var path = M.stringToNewUTF8('/in/archive.7z'), count = M._wasm_7z_open(path);
    M._free(path);
    if (count < 0) {
      throw new Error(name + ' ' + (count === -2 ? 'is password-protected or uses an unsupported 7z compression method'
        : count === -4 ? 'needs more memory than the browser allows'
        : 'is damaged or not a valid 7z archive') + '.');
    }
    var list = list7z(M, count, name, msg.maxDicBytes);
    if (msg.op === 'list') reply.entries = list;
    else await unpack7z(M, msg, name, list, reply);
  } catch (e) {
    reply.error = e && e.name === 'QuotaExceededError' ? 'the browser\u2019s storage is full' : (e && e.message || String(e));
  } finally {
    M._wasm_7z_close();
    M.FS.unmount('/in');
  }
  reply.memBytes = M.HEAPU8.byteLength;
  postMessage(reply, (reply.ranges || []).map(function (r) { return r.buffer; }));
}
function list7z(M, count, name, maxDic) {
  var nameBuf = wasmAlloc(M, 2048), meta = wasmAlloc(M, 32), dec = new TextDecoder('utf-8'), out = [], filled = Object.create(null);
  try {
    for (var i = 0; i < count; i++) {
      var n = M._wasm_7z_info(i, nameBuf, 2048, meta);
      if (n < 0) continue;
      var h = M.HEAPU32.slice(meta >>> 2, (meta >>> 2) + 8), size = h[0] + h[1] * 4294967296, block = size ? h[3] : 0xFFFFFFFF;
      if (h[4]) continue; // a folder
      var at = filled[block] || 0;
      filled[block] = at + size;
      var nm = dec.decode(M.HEAPU8.subarray(nameBuf, nameBuf + n)).replace(/\\/g, '/').replace(/^\/+/, ''), last = nm.split('/').pop();
      if (!last || /^\._/.test(last) || /^__MACOSX\//.test(nm)) continue;
      if (h[7]) throw new Error(name + ' is password-protected; unpack it first.');
      if (h[6] > maxDic) {
        throw new Error(name + ' uses a ' + Math.round(h[6] / 1048576) + ' MB LZMA dictionary, which exceeds this browser\u2019s safe limit (' + Math.round(maxDic / 1048576) + ' MB). Extract it externally first.');
      }
      out.push({ idx: i, name: nm, baseName: last, size: size, crc: h[5] ? crcHex(h[2]) : size ? '' : '00000000', block: block, at: at });
    }
  } finally {
    M._free(nameBuf);
    M._free(meta);
  }
  return out;
}
async function unpack7z(M, msg, name, list, reply) {
  var byIdx = new Map(list.map(function (f) { return [f.idx, f]; })), blocks = new Map(), files = [], total = 0, passed = 0, lastProg = 0, made = [], bytes = 0;
  // what is wanted of a file: { file, sink, ranges }, by block and file
  function want(idx, upTo) {
    var f = byIdx.get(idx), b = blocks.get(f.block), w;
    if (!b) blocks.set(f.block, b = { end: 0, takes: new Map() });
    b.end = Math.max(b.end, f.at + upTo);
    w = b.takes.get(idx);
    if (!w) b.takes.set(idx, w = { file: f, sink: null, ranges: [], pos: 0 });
    return w;
  }
  reply.ranges = (msg.ranges || []).map(function (r) {
    var buf = new Uint8Array(Math.max(0, Math.min(r.len, byIdx.get(r.idx).size - r.at)));
    if (buf.length) want(r.idx, r.at + buf.length).ranges.push({ at: r.at, buf: buf });
    return buf;
  });
  (msg.files || []).forEach(function (o) {
    var f = byIdx.get(o.idx);
    files.push({ file: f, id: o.id, mem: o.mem || !f.size, take: f.size ? want(f.idx, f.size) : null });
    if (!files[files.length - 1].mem) bytes += f.size;
  });
  var sess = bytes ? await unpackDir(msg) : null;
  if (bytes && !sess && bytes > msg.memMax) throw new Error(name + ' is too large to unpack without private storage. Extract it externally first, or use Discpress online.');
  blocks.forEach(function (b) { total += b.end; });
  var bufAt = wasmAlloc(M, WBUF);
  try {
    for (var i = 0; i < files.length; i++) {
      var handle = null;
      if (sess && !files[i].mem) {
        made.push(files[i].id);
        handle = await unpackFile(sess, files[i].id, files[i].file.baseName);
      }
      if (files[i].take) files[i].take.sink = new FileSink(M, bufAt, handle);
    }
    blocks.forEach(function (b, block) { pass(b, block); });
    reply.files = files.map(function (o) {
      var sink = o.take && o.take.sink;
      return { id: o.id, stored: !!sess && !o.mem, crc: crcHex(sink ? sink.crc : 0), blob: sess && !o.mem ? null : new Blob(sink ? sink.parts : []) };
    });
  } catch (e) {
    files.forEach(function (o) { if (o.take && o.take.sink) o.take.sink.close(); });
    for (var di = 0; di < made.length; di++) try { await sess.removeEntry(made[di], { recursive: true }); } catch (x) { /* ignore */ }
    throw e;
  } finally { M._free(bufAt); }

  function pass(b, block) {
    var at = 0, writeErr = null, open = null;
    M.on7zWrite = function (idx, ptr, len) {
      try {
        var w = b.takes.get(idx), src = w && M.HEAPU8.subarray(ptr, ptr + len);
        if (w && w.sink) {
          if (msg.debugUnzipFull) throw new DOMException('test', 'QuotaExceededError');
          // (a block's files come one after the other, and share the buffer)
          if (open !== w) { if (open) open.sink.finish(); open = w; }
          w.sink.put(src);
        }
        if (w) {
          w.ranges.forEach(function (r) {
            var from = Math.max(r.at, w.pos), to = Math.min(r.at + r.buf.length, w.pos + len);
            if (from < to) r.buf.set(src.subarray(from - w.pos, to - w.pos), from - r.at);
          });
          w.pos += len;
        }
        at += len;
        var now = Date.now();
        if (now - lastProg > 80) { lastProg = now; postMessage({ type: 'un7z-progress', reqId: msg.reqId, done: passed + Math.min(at, b.end), total: total }); }
        return at >= b.end ? 1 : 0; // (the rest of the block isn't needed)
      } catch (e) {
        writeErr = e;
        return -1;
      }
    };
    var rc = M._wasm_7z_extract_folder(block, msg.maxDicBytes);
    M.on7zWrite = null;
    if (writeErr) throw writeErr;
    if (at < b.end) throw new Error(name + ' ' + (rc === -2 ? 'is password-protected' : rc === -4 ? 'uses an unsupported 7z codec or exceeds memory limits' : 'is damaged or incomplete'));
    if (open) open.sink.finish();
    passed += b.end;
    b.takes.forEach(function (w) {
      if (w.sink && (w.sink.size !== w.file.size || (w.file.crc && crcHex(w.sink.crc) !== w.file.crc))) throw new Error(w.file.baseName + ' is damaged in the 7z archive: its checksum doesn\u2019t match');
    });
  }
}
