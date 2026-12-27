/* ---------------- output storage ---------------- */

// a file's synchronous access handle. A run started again right after a cancel finds the previous run's
// handles still being released (the browser frees them after the worker that held them is gone): wait
// for them for up to about 3 s rather than fall back to memory
async function openSyncHandle(fh) {
  for (var tries = 0; ; tries++) {
    try { return await fh.createSyncAccessHandle(); }
    catch (e) {
      if (tries >= 15 || !e || (e.name !== 'NoModificationAllowedError' && e.name !== 'InvalidStateError')) throw e;
      await new Promise(function (r) { setTimeout(r, 200); });
    }
  }
}
var memReason = '';

async function makeBacking(msg) {
  var registry = [], slots = [], dir = null;
  memReason = '';
  if ((msg.outMode === 'opfs' || (msg.writable && msg.writable.length)) && msg.slots > 0) {
    try {
      // testing: storage that fails, held by another run ('lock') or missing ('other')
      if (msg.debugStorage) throw new DOMException('test', msg.debugStorage === 'lock' ? 'NoModificationAllowedError' : 'NotSupportedError');
      dir = await navigator.storage.getDirectory();
      var path = msg.dirPath || ['chdman-work', msg.jobId];
      for (var pi = 0; pi < path.length; pi++) dir = await dir.getDirectoryHandle(path[pi], { create: true });
      if (!msg.resume) {
        try { await dir.removeEntry('result.v1'); } catch (e) { if (e.name !== 'NotFoundError') throw e; }
      }
      for (var i = 0; i < msg.slots; i++) {
        var name = 'slot' + i;
        var fh = await dir.getFileHandle(name, { create: true });
        var handle = await openSyncHandle(fh);
        var preserve = !!(msg.resume && i === 0);
        var probe = preserve ? handle.getSize() : handle.truncate(0);
        if (probe && typeof probe.then === 'function') {
          // early Safari versions only had asynchronous access handles
          try { await probe; await handle.close(); } catch (e) { /* ignore */ }
          throw new Error('synchronous file access is not supported');
        }
        slots.push({ name: name, handle: handle, used: false, store: null, preserveOnInit: preserve });
      }
    } catch (err) {
      slots.forEach(function (s) { try { s.handle.close(); } catch (e) { /* ignore */ } });
      slots = [];
      dir = null;
      memReason = err && err.name || String(err);
      postMessage({ type: 'notice', level: 'info', storage: 'mem', message: 'Disk storage unavailable (' + memReason + '); keeping results in memory.' });
    }
  }
  var streaming = msg.outMode === 'stream', crcOnly = msg.outMode === 'crc';
  var backing = {
    mode: crcOnly ? 'crc' : streaming ? 'stream' : dir ? 'opfs' : 'mem',
    dir: dir,
    slots: slots,
    M: null, // the module, once instantiated (CrcStore uses its crc32)
    create: function (name, writableCopy) {
      var slot = slots.find(function (s) { return !s.used; });
      var store;
      if (crcOnly && !writableCopy) store = new CrcStore(backing);
      else if (streaming && !writableCopy) store = new StreamStore(name);
      else if (slot) { slot.used = true; store = new OpfsStore(slot, slot.preserveOnInit); slot.store = store; }
      else store = new MemStore();
      store.name = name;
      registry.push(store);
      return store;
    },
    // write out buffered data; returns an error message if the storage refused it
    flush: function () {
      for (var i = 0; i < registry.length; i++) {
        var st = registry[i];
        if (!(st instanceof OpfsStore) || st.deleted) continue;
        try { st.flush(); }
        catch (e) { return 'Storage full: could not finish writing ' + st.name + '.'; }
      }
      return null;
    },
    finalize: async function (keep, preservePrefix) {
      var outputs = [];
      registry.forEach(function (st) {
        if (st instanceof CrcStore) {
          if (keep && !st.deleted) outputs.push({ name: st.name, size: st.sizeV, kind: 'crc', crc: st.inOrder ? ('00000000' + st.crc.toString(16).toUpperCase()).slice(-8) : null });
          return;
        }
        // Capture the v5 geometry and both SHA-1 fields before closing the
        // writer. A folder handle may point to different bytes on a later read.
        var header = null;
        if (keep && !st.deleted && /\.chd$/i.test(st.name) && st.sizeV >= 124) {
          var bytes = new Uint8Array(124);
          try { if (st.read(bytes, 0, 124) === 124) header = bytes; } catch (e) { /* unavailable */ }
        }
        if (st instanceof StreamStore) {
          st.finish(keep);
          if (keep && !st.deleted) outputs.push({ name: st.name, size: st.sizeV, header: header, kind: 'disk', id: st.id });
          return;
        }
        if (st.deleted || !keep) return;
        if (st instanceof OpfsStore) {
          // (the backing's flush, run before, reported a failed write; this one only makes it durable)
          try { st.flush(); st.h.flush(); } catch (e) { backing.flushFailed = true; postMessage({ type: 'notice', level: 'info', message: 'Storage: ' + st.name + ' could not be flushed (' + (e && e.name || e) + ').' }); }
          outputs.push({ name: st.name, size: st.sizeV, header: header, kind: 'opfs', slot: st.slot.name });
        } else {
          outputs.push({ name: st.name, size: st.sizeV, header: header, kind: 'blob', blob: st.toBlob() });
          st.chunks = [];
        }
      });
      slots.forEach(function (s) {
        try { s.handle.close(); } catch (e) { if (keep && s.used) backing.flushFailed = true; }
      });
      for (var i = 0; i < slots.length; i++) {
        var s = slots[i];
        if (preservePrefix && i === 0) continue;
        if (!keep || !s.used || (s.store && s.store.deleted)) {
          try { await dir.removeEntry(s.name); } catch (e) { /* ignore */ }
        }
      }
      return outputs;
    }
  };
  return backing;
}

/* ---------------- input staging ----------------
   Some browsers (notably iOS web views) hand workers File objects that cannot be
   read synchronously. Such inputs are first copied into private storage (or
   memory): read here asynchronously, or, failing that, sent over by the page. */

var stageWaiter = null;

function storeReadable(st) {
  try {
    var n = Math.min(BLOCK, st.sizeV);
    var rd = st.read2 || st.read;
    if (n) rd.call(st, new Uint8Array(n), 0, n);
    if (st.sizeV > BLOCK) rd.call(st, new Uint8Array(4096), st.sizeV - 4096, 4096);
    return true;
  } catch (e) {
    return false;
  }
}

async function stageTarget(msg, name, stages) {
  var h = null;
  try {
    var dir = await navigator.storage.getDirectory();
    var path = msg.dirPath || ['chdman-work', msg.jobId];
    for (var i = 0; i < path.length; i++) dir = await dir.getDirectoryHandle(path[i], { create: true });
    if (msg.debugStorage) throw new Error('no staging storage');
    var fname = 'stage-' + stages.length;
    var fh = await dir.getFileHandle(fname, { create: true });
    h = await openSyncHandle(fh);
    var t = h.truncate(0);
    if (t && typeof t.then === 'function') {
      try { await t; await h.close(); } catch (x) { /* ignore */ }
      h = null;
      throw new Error('async handles');
    }
    var slot = { name: fname, handle: h, used: true };
    stages.push({ dir: dir, slot: slot });
    h = null;
    return new OpfsStore(slot);
  } catch (e) {
    if (h) { try { h.close(); } catch (x) { /* ignore */ } }
    return new MemStore();
  }
}

async function stageInput(msg, index, stages) {
  var inp = msg.inputs[index], blob = inp.blob, size = blob.size;
  var dst = await stageTarget(msg, inp.name, stages);
  if (dst instanceof MemStore) {
    if (size > msg.stageBudget) {
      var limit = new Error('Private storage is unavailable for this copy. Save and clear finished results or free storage before trying again.');
      limit.budget = true;
      throw limit;
    }
    msg.stageBudget -= size;
    metrics.stagedMemory = (metrics.stagedMemory || 0) + size;
  }
  dst.name = inp.name;
  var step = 4 << 20, pos = 0, last = 0;
  postMessage({ type: 'notice', level: 'info', message: 'This browser cannot read "' + inp.name + '" directly in the background, so it is copied to ' + (dst instanceof MemStore ? 'memory' : 'private storage') + ' first.' });
  function prog() {
    var now = Date.now();
    if (now - last > 300) { last = now; postMessage({ type: 'progress', text: 'Copying input, ' + (size ? 100 * pos / size : 100).toFixed(1) + '% complete' }); }
  }
  try {
    if (msg.debugStage === 2) throw new Error('debug');
    for (; pos < size; pos += step) {
      var ab = await blob.slice(pos, Math.min(size, pos + step)).arrayBuffer();
      dst.write(new Uint8Array(ab), pos);
      prog();
    }
  } catch (e) {
    if (e && typeof e.errno === 'number') throw e; // the copy couldn't be written (storage full): not a read problem
    // async reads fail too: let the page read the file and send it over
    try {
      await new Promise(function (resolve, reject) {
        stageWaiter = { dst: dst, resolve: resolve, reject: reject, size: size, at: pos, onChunk: function (p) { pos = p; prog(); } };
        postMessage({ type: 'stage-request', index: index, from: pos });
      });
    } finally {
      stageWaiter = null;
    }
  }
  if (dst.release) dst.release();
  dst.sizeV = size;
  dst.readonly = true;
  return dst;
}

