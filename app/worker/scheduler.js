/* ---------------- multi-core compression and decompression (job side) ---------------- */

// Each run owns fresh MessagePorts. Track the oldest unanswered request on each
// port, even when newer replies arrive. A pong alone cannot replace a lost batch.
var jobHidden = false, visibilityEpoch = 0, metrics;
function watchHelpers(helpers, fail) {
  var samples = [], last = performance.now(), epoch = visibilityEpoch;
  helpers.forEach(function (h) { h.pending = new Map(); });
  var timer = setInterval(function () {
    var now = performance.now(), reset = jobHidden || visibilityEpoch !== epoch || now - last > 3000 || sinkFull() || !!sinkWaiter;
    last = now; epoch = visibilityEpoch;
    var sorted = samples.slice().sort(function (a, b) { return a - b; });
    var grace = Math.max(5000, Math.min(60000, 10 * (sorted[Math.ceil(sorted.length * 0.95) - 1] || 0)));
    helpers.forEach(function (h) {
      if (h.dead || !h.pending.size) return;
      if (reset) {
        h.pending.forEach(function (_, id) { h.pending.set(id, now); });
        h.probe = null;
        return;
      }
      var id = h.pending.keys().next().value, age = now - h.pending.get(id);
      metrics.oldestMs = Math.max(metrics.oldestMs, Math.round(age));
      if (age < grace) return;
      if (h.probe && h.probe.id === id) {
        if (now - h.probe.at >= grace) fail(h, 'no result after a second deadline');
      } else {
        h.probe = { id: id, at: now };
        h.port.postMessage({ type: 'ping', id: id });
      }
    });
  }, 1000);
  return {
    sent: function (h, id) { h.pending.set(id, performance.now()); },
    answered: function (h, id) {
      var age = performance.now() - h.pending.get(id);
      h.pending.delete(id);
      if (!jobHidden && age < 6000) { samples.push(age); if (samples.length > 64) samples.shift(); }
      if (h.id >= 0) metrics.batches[h.id]++;
      metrics.oldestMs = Math.max(metrics.oldestMs, Math.round(age));
    },
    close: function () { clearInterval(timer); }
  };
}
function quarantine(h) {
  h.dead = true;
  postMessage({ type: 'quarantine', index: h.id });
}

// Hashes the image in order: in a hash worker (port), or without one in the job worker itself. The job
// worker reads nothing it converts any more, so what it has left is mostly this SHA-1.
// progress: more is hashed, and its buffers can be used again; fail: the hash worker is gone.
function makeHasher(M, port, progress, fail) {
  var self = { hashed: 0, sent: 0, close: close, begin: begin, add: add }, dead = false, seq = 0;
  var peer = { port: port, id: -1, dead: false }, watch = port ? watchHelpers([peer], down) : null;
  function down(h, message) { if (dead) return; dead = h.dead = true; fail('hashing: ' + message); }
  function close() {
    dead = true;
    if (!port) return;
    watch.close();
    port.onmessage = port.onmessageerror = null;
    try { port.close(); } catch (e) { /* ignore */ }
  }
  // state: a SHA-1 in progress (92 bytes), or null. segs: verify --redump's tracks (see wasm_hash_begin)
  function begin(state, segs, tracks, whole) {
    var msg = { type: 'hash-begin', state: state, segs: segs || null, tracks: tracks || 0, whole: !!whole };
    if (port) port.postMessage(msg); else hashBegin(M, msg);
  }
  // data: an ArrayBuffer, given away. want: also the state after it, and the tracks' CRCs
  function add(offset, data, len, end, want) {
    self.sent = end;
    if (port) {
      var id = ++seq;
      watch.sent(peer, id);
      port.postMessage({ type: 'hash', id: id, offset: offset, data: data, len: len, end: end, want: !!want }, [data]);
      return;
    }
    var state = hashAdd(M, { offset: offset, data: data, len: len, want: want });
    self.hashed = end;
    progress(end, state, data);
  }
  if (port) {
    port.onmessageerror = function () { down(peer, 'unreadable reply'); };
    port.onmessage = function (e) {
      var m = e.data;
      if (dead || !m) return;
      if (m.type === 'error') { down(peer, m.message); return; }
      if (m.type !== 'hashed' || !peer.pending.has(m.id)) return;
      watch.answered(peer, m.id);
      metrics.hashMs += m.ms;
      self.hashed = m.end;
      progress(m.end, m.state, m.data);
    };
  }
  return self;
}

function setupParallel(M, ports, hashPort, noPlan) {
  // sent/dsent: the batches a helper has and hasn't answered yet, kept until it does. A helper that fails
  // (a WebAssembly trap: some Safari versions' optimizing compiler miscompiles now and then) is dropped,
  // and the others do its batches: compression is deterministic, so the CHD is the same
  var helpers = ports.map(function (port, i) { return { port: port, inflight: 0, id: i, dead: false, sent: {}, dsent: {} }; });
  function liveHelpers() { return helpers.filter(function (h) { return !h.dead; }); }
  var hunkbytes = 0, batchSize = 1, scratch = 0, parComps = [], bufPool = [], open = null, pending = [], fifo = [], watch = watchHelpers(helpers, helperDown);
  var sleeper = null, seq = 0, failed = null, closed = false, maxActive = helpers.length;
  // plan: the helpers read the source themselves. hasher: raw batches, in order, make the image's SHA-1:
  // done early, they wait in raw. states: that SHA-1 before some hunks, for checkpoints and the end
  var runs = [], plan = null, hasher = null, raw = new Map(), nextRaw = 0, states = new Map(), wantState = 0, image = null, unreadable = false;
  M.setThrottle = function (n) { maxActive = Math.max(1, Math.min(helpers.length, n | 0)); };
  if (activeLimit) M.setThrottle(activeLimit);
  var mc = new MessageChannel(), wakeFn = null;
  mc.port1.onmessage = function () { var w = wakeFn; wakeFn = null; if (w) w(); };
  function wake(w) { wakeFn = w; mc.port2.postMessage(0); }
  function takeBuf() {
    if (bufPool.length) return bufPool.pop();
    return new Uint8Array(batchSize * hunkbytes);
  }
  function giveBuf(ab) {
    if (ab instanceof ArrayBuffer && ab.byteLength === batchSize * hunkbytes && bufPool.length < 16) bufPool.push(new Uint8Array(ab));
  }
  function hashRaw() {
    for (var r; (r = raw.get(nextRaw)); ) {
      raw.delete(nextRaw);
      var at = nextRaw * hunkbytes, end = nextRaw + r.n;
      hasher.add(at, r.data, Math.min(end * hunkbytes, image.logical) - at, end, end % 256 === 0 || end === image.count);
      nextRaw = end;
    }
  }

  function flushOpen() {
    if (open && open.n) { pending.push(open); fifo.push(open); }
    open = null;
  }
  function dispatch() {
    flushOpen();
    for (var round = 0; round < 2; round++) {
      var activeSeen = 0;
      for (var i = 0; i < helpers.length && pending.length; i++) {
        var h = helpers[i];
        if (h.dead) continue;
        if (activeSeen++ >= maxActive) break;
        if (h.inflight > round) continue;
        // hashing lags: its batches hold memory that the engine doesn't count
        if (hasher && pending[0].first - hasher.hashed > Math.max(512, (32 << 20) / hunkbytes)) return;
        var b = pending.shift(), id = ++seq;
        h.inflight++;
        h.sent[id] = b;
        watch.sent(h, id);
        var items = b.items.slice(0, b.n), codecs = b.codecs.slice(0, b.n), flags = (plan ? 1 : 0) | (plan && b.replayed ? 2 : 0);
        if (plan && !b.ptrs) {
          // the helper reads these hunks: it gets a buffer to put them in, if there is one to spare
          var spare = bufPool.length ? bufPool.pop().buffer : null;
          h.port.postMessage({ type: 'batch', id: id, items: items, codecs: codecs, flags: flags, first: b.first, size: batchSize * hunkbytes, data: spare }, [items.buffer, codecs.buffer].concat(spare ? [spare] : []));
          continue;
        }
        // Zero-copy ping-pong transfer: b.buf is transferred directly and recycled on reply;
        // if retried after a helper died (b.buf was neutered), refill from chdman's untouched item.m_data.
        var sendBuf = (b.buf && b.buf.buffer.byteLength >= b.n * hunkbytes) ? b.buf : null;
        if (!sendBuf) {
          sendBuf = takeBuf();
          for (var k = 0; k < b.n; k++) sendBuf.set(M.HEAPU8.subarray(b.ptrs[k], b.ptrs[k] + hunkbytes), k * hunkbytes);
        }
        b.buf = null;
        var ab = sendBuf.buffer;
        h.port.postMessage({ type: 'batch', id: id, items: items, codecs: codecs, flags: flags, data: ab }, [items.buffer, codecs.buffer, ab]);
      }
    }
  }
  function headDone() {
    while (fifo.length && fifo[0].done) fifo.shift();
  }
  function maybeWake() {
    if (!sleeper) return;
    if (failed) {
      sleeper = null;
      postMessage({ type: 'fatal', engine: true, message: 'Multi-core compression failed (' + failed + ').' });
      return;
    }
    if (unreadable || (wantState ? hasher.hashed >= wantState : fifo.length === 0 || fifo[0].done)) {
      headDone();
      var s = sleeper; sleeper = null; wake(s);
    }
  }
  // a helper failed: its unanswered batches go back in the queue for the others; with none left, a
  // compression fails (the page runs the job again once), and the job worker decompresses by itself
  function helperDown(h, message) {
    if (h.dead) return;
    quarantine(h);
    h.inflight = 0;
    var lost = Object.keys(h.sent).map(function (k) { return h.sent[k]; });
    var dlost = Object.keys(h.dsent).map(function (k) { return h.dsent[k]; });
    h.sent = {}; h.dsent = {};
    var left = liveHelpers().length;
    // (compressing, nothing can take new hunks now: the run stops, and the page runs the job again;
    // an extract or verify decompresses by itself instead)
    // One replay per compression batch. A second loss takes the bounded
    // restart path even when idle helpers have yet to receive any work.
    if (M.parActive && (!left || lost.some(function (b) { return b.replayed; }))) failed = message;
    lost.forEach(function (b) { b.replayed = true; });
    postMessage({ type: 'notice', level: 'info', message: 'A helper thread stopped (' + message + ')' + (left ? '; the ' + (left === 1 ? 'other took' : left + ' others took') + ' over its work.' : '.') });
    pending = lost.concat(pending);
    rd.queue = dlost.filter(function (b) { return b.gen === rd.gen; }).concat(rd.queue);
    rd.busy -= dlost.filter(function (b) { return b.gen !== rd.gen; }).reduce(function (n, b) { return n + b.n; }, 0);
    if (left && !failed) dispatch();
    rdDispatch();
    maybeWake();
    rdWake();
  }
  helpers.forEach(function (h) {
    h.port.onmessageerror = function () { if (!closed) helperDown(h, 'unreadable reply'); };
    h.port.onmessage = function (e) {
      var at = performance.now();
      answer(e.data);
      metrics.replyMs += performance.now() - at;
    };
    function worked(ms) { if (ms > 0) metrics.helperMs[h.id] += ms; }
    function answer(m) {
      // chdman ended (done, or failed): its work items and CHD handles are gone, so nothing more is written to them
      if (closed) return;
      if (!m) { helperDown(h, 'invalid reply'); return; }
      if (m.type === 'initialized') {
        if (m.role === 'init') h.init = m.gen;
        else if (m.role === 'dinit') h.dinit = m.gen;
        return;
      }
      if (m.type === 'error') { helperDown(h, m.message); return; }
      if (h.dead) return; // a result it sent before failing: its batches were given to the others
      if (m.type !== 'result' && m.type !== 'dresult' && m.type !== 'unread') return;
      if (!Number.isSafeInteger(m.id)) { helperDown(h, 'invalid batch number'); return; }
      if (m.type === 'dresult') {
        var db = h.dsent[m.id];
        if (!db) return; // not a batch this helper has (anything else would be a fault)
        // the batch's own hunks, each a hunk long: anything else would count hunks it never had
        var dm = m.meta, dok = m.ok, dlive = db.gen === rd.gen;
        var dfit = dm instanceof Uint32Array && dok instanceof Uint8Array && (!dlive || h.dinit === rd.gen) && m.gen === db.gen && dm.length === db.n * 3 && dok.length === db.n && (!dlive || (m.out instanceof Uint8Array && m.out.length === db.n * rd.hb));
        for (var dq = 0; dfit && dq < db.n; dq++) if (dok[dq] > 1 || dm[dq * 3] !== db.meta[dq * 3]) dfit = false;
        if (!dfit) { helperDown(h, 'it answered for other hunks'); return; }
        watch.answered(h, m.id);
        delete h.dsent[m.id];
        h.inflight--;
        worked(m.ms);
        rdResult(m);
        rdDispatch();
        rdWake();
        return;
      }
      // results go into chdman's work items only for the batch this helper was given, item by item:
      // an answer for another batch, or for other items, would write over hunks it doesn't hold. And
      // each as the compressor gives it: a codec slot that was tried, shorter than a hunk; -1 (stored)
      // a whole hunk; -2 (a repeat, compressed by chdman itself) nothing
      var sentB = h.sent[m.id];
      if (!sentB) return;
      if (m.type === 'unread') { unread(h, m.id, sentB); return; }
      var items = m.items, meta = m.meta, out = m.out;
      var fits = h.init === 1 && items instanceof Uint32Array && meta instanceof Uint32Array && out instanceof Uint8Array &&
        items.length === sentB.n && meta.length === sentB.n * 8;
      for (var q = 0, total = 0; fits && q < sentB.n; q++) {
        var qc = meta[q * 8] | 0, qlen = meta[q * 8 + 1] >>> 0;
        if (qc >= 0 || (qc === -1 && plan)) total += qlen;
        var allowQc = qc >= 0 && qc <= 3 && parComps[qc] && (
          ((sentB.codecs[q] >> qc) & 1) === 1 ||
          ((sentB.codecs[q] & 0x10) !== 0 && parComps[qc] === 0x63647a6c) ||
          ((sentB.codecs[q] & 0x20) !== 0 && parComps[qc] === 0x666c6163)
        );
        fits = items[q] === sentB.items[q] && (meta[q * 8 + 2] >>> 0) <= 65535 && total <= out.length &&
          (qc === -2 ? qlen === 0 : qc === -1 ? qlen === hunkbytes : allowQc && qlen > 0 && qlen < hunkbytes);
      }
      if (!fits || total !== out.length || (hasher && !(m.recyc instanceof ArrayBuffer && m.recyc.byteLength >= sentB.n * hunkbytes))) {
        helperDown(h, 'it answered for other hunks, or not as the compressor does');
        return;
      }
      if (hasher) raw.set(sentB.first, { n: sentB.n, data: m.recyc });
      else giveBuf(m.recyc);
      watch.answered(h, m.id);
      delete h.sent[m.id];
      h.inflight--;
      // Only trusted addresses cross the wasm boundary. No per-hunk heap views.
      var metaPtr = scratch + batchSize * 4, payload = metaPtr + batchSize * 32;
      M.HEAPU32.set(sentB.items, scratch >>> 2);
      M.HEAPU32.set(meta, metaPtr >>> 2);
      M.HEAPU8.set(out, payload);
      M._wasm_par_complete_batch(scratch, metaPtr, payload, sentB.n);
      sentB.done = true;
      if (hasher) hashRaw();
      worked(m.ms);
      metrics.returnedBytes += out.length;
      metrics.helperHeap[h.id] = Math.max(metrics.helperHeap[h.id] || 0, m.heap || 0);
      for (var i = 0; i < sentB.n; i++) if (meta[i * 8] === 0xffffffff) metrics.storedBytes += hunkbytes;
      dispatch();
      maybeWake();
    }
  });
  // A helper couldn't read its hunks (the file changed or is gone, or the browser refused): chdman reads
  // them, and a helper compresses them. If it can't either, it reports the error as it always did.
  function unread(h, id, b) {
    watch.answered(h, id);
    delete h.sent[id];
    h.inflight--;
    M.HEAPU32.set(b.items.subarray(0, b.n), scratch >>> 2);
    if (M._wasm_par_load(scratch, b.n, scratch + batchSize * 4)) {
      b.ptrs = M.HEAPU32.slice((scratch >>> 2) + batchSize, (scratch >>> 2) + batchSize + b.n);
      pending.unshift(b);
    } else unreadable = true;
    dispatch();
    maybeWake();
  }

  // flags: bit 0 = libdeflate, bit 1 = ultra, bits 8..15 = zstd level
  M.parSetup = function (hb, ub, comps, flags) {
    var live = liveHelpers();
    if (!live.length) return false;
    // the LaserDisc codec (avhu) reads settings from the CHD's own metadata: keep it single-threaded
    if (comps.indexOf(0x61766875) >= 0) return false;
    hunkbytes = hb;
    parComps = comps.slice();
    // match chd.cpp's 256-hunk work-buffer rounding (8 MiB target clamped to 256..4096 hunks)
    // so each half-buffer splits cleanly into >= 2 balanced batches per helper without tail stalls
    var targetHunks = Math.max(256, Math.min(4096, Math.floor((8 << 20) / hb)));
    var halfHunks = Math.max(128, Math.floor(targetHunks / 256) * 128);
    // (1 MiB, because a small read of a file costs about as much as a big one; a quarter of that with --ultra
    // and high zstd levels, whose batches would come close to the watchdog's deadline on a slow device)
    var slow = (flags & 2) !== 0 || ((flags >>> 8) >= 19 && comps.some(function (c) { return c === 0x63647a73 || c === 0x7a737464; }));
    batchSize = Math.max(1, Math.min(slow ? 64 : 256, Math.floor((slow ? 256 : 1024) * 1024 / hb), Math.floor(halfHunks / (2 * live.length))));
    if (scratch) { M._free(scratch); scratch = 0; }
    scratch = M._malloc(batchSize * (36 + hb));
    if (!scratch) return false;
    bufPool = [];
    live.forEach(function (h) { h.port.postMessage({ type: 'init', hunkbytes: hb, unitbytes: ub, comps: comps, flags: flags || 0 }); });
    M.parActive = true;
    postMessage({ type: 'notice', level: 'debug', message: 'multi-core compression: ' + live.length + ' helper threads, batch ' + batchSize });
    return true;
  };
  // chdman describes its input run by run, then asks whether the helpers can read it
  M.parSourceRun = function (file, dst, src, units, srcUnit, dstUnit, swap) {
    runs.push({ file: file, dst: dst, src: src, units: units, srcUnit: srcUnit, dstUnit: dstUnit, swap: swap });
  };
  M.parSourceReady = function (logical) {
    if (!noPlan) plan = planSource(runs, logical, hunkbytes, function (name) {
      try { return storeParts(M.FS.lookupPath(name, { follow: true }).node.store); }
      catch (e) { return null; }
    });
    runs = [];
    metrics.planned = !!plan;
    if (plan) liveHelpers().forEach(function (h) { h.port.postMessage({ type: 'source', plan: plan }); });
    return !!plan;
  };
  M.parHashBegin = function (state, first, count, logical, planned) {
    if (!hashPort && !planned) return false;
    image = { count: count, logical: logical };
    nextRaw = first;
    hasher = makeHasher(M, hashPort, function (end, state, data) {
      if (state) states.set(end, state);
      giveBuf(data);
      if (hashPort) { dispatch(); maybeWake(); }
    }, function (message) { failed = message; maybeWake(); });
    hasher.hashed = hasher.sent = first;
    hasher.begin(M.HEAPU8.slice(state, state + 92));
    return true;
  };
  M.parHashState = function (hunk, to) {
    var state = states.get(hunk);
    wantState = state ? 0 : hunk;
    if (!state) return false;
    if (to) M.HEAPU8.set(state, to);
    states.forEach(function (_, at) { if (at < hunk) states.delete(at); });
    return true;
  };
  // chdman has ended: late answers are dropped (their work items and CHD handles no longer exist)
  M.parClose = function () {
    closed = true;
    watch.close();
    if (hasher) hasher.close();
    else if (hashPort) try { hashPort.close(); } catch (e) { /* ignore */ }
    raw.clear();
    M.parActive = false;
    if (scratch) { M._free(scratch); scratch = 0; }
    bufPool = [];
    rd.chd = 0;
    rd.gen++;
    rd.queue = [];
    rd.open = null;
    rd.busy = 0;
    helpers.forEach(function (h) { h.sent = {}; h.dsent = {}; h.port.onmessage = null; try { h.port.close(); } catch (e) { /* ignore */ } });
    try { mc.port1.close(); mc.port2.close(); } catch (e) { /* ignore */ }
    M.parSourceRun = M.parSourceReady = M.parHashBegin = M.parHashState = M.parSetup = M.parSubmit = M.parWait = M.parClose = M.rdSetup = M.rdSubmit = M.rdClose = M.rdBusy = M.rdWait = M.setThrottle = null;
  };
  // codecs: the codec slots the codec plan tries for this hunk, a bit each (15 = all; bits 4-5 adaptive)
  // ptr: the hunk's data, or 0 when the helpers read it
  M.parSubmit = function (item, ptr, len, codecs, hunk) {
    if (!open) open = { n: 0, first: hunk, items: new Uint32Array(batchSize), ptrs: ptr ? new Uint32Array(batchSize) : null, codecs: new Uint8Array(batchSize), buf: ptr ? takeBuf() : null };
    if (ptr) {
      open.buf.set(M.HEAPU8.subarray(ptr, ptr + len), open.n * hunkbytes);
      open.ptrs[open.n] = ptr;
    }
    open.codecs[open.n] = codecs;
    open.items[open.n++] = item;
    // (a batch ends where a checkpoint may need the SHA-1)
    if (open.n === batchSize || (hasher && (hunk + 1) % 256 === 0)) flushOpen();
  };
  // chdman paused after a compression step: resolves when it can go on (its next hunk is in)
  M.parWait = function () {
    return new Promise(function (resolve) {
      if (failed) {
        // abort the whole run: helper failed, results would be incomplete
        postMessage({ type: 'fatal', engine: true, message: 'Multi-core compression failed (' + failed + ').' });
        return; // never resolves: the job worker is terminated by the page
      }
      dispatch();
      headDone();
      sleeper = resolve;
      maybeWake();
    });
  };

  // Extract and verify: helpers decompress the hunks chdman is about to read (chd_file::wasm_read_ahead
  // hands them over with wasm_rd_submit); the results go straight into the engine's cache slots.
  // One file at a time; a closed file's late results are dropped by generation.
  var rd = { chd: 0, gen: 0, hb: 0, batch: 1, open: null, queue: [], busy: 0, waiting: null };
  function rdFlush() {
    if (rd.open && rd.open.n) rd.queue.push(rd.open);
    rd.open = null;
  }
  // Every batch goes out at once, to the least busy helper: the job worker can't hand out work while
  // chdman uses a window of hunks, so helpers need their queue (at most two windows, see wasm_read_ahead)
  function rdDispatch() {
    rdFlush();
    var live = liveHelpers();
    while (rd.queue.length) {
      var b = rd.queue.shift();
      if (!live.length) {
        // no helper left: the job worker decompresses these hunks itself, as it does a hunk a helper couldn't
        rdResult({ gen: b.gen, meta: b.meta.slice(0, b.n * 3), ok: new Uint8Array(b.n), out: new Uint8Array(0) });
        continue;
      }
      var h = live[0];
      for (var i = 1; i < live.length; i++) if (live[i].inflight < h.inflight) h = live[i];
      var id = ++seq;
      h.inflight++;
      h.dsent[id] = b;
      watch.sent(h, id);
      var meta = b.meta.slice(0, b.n * 3), data = b.data.slice(0, b.used);
      h.port.postMessage({ type: 'dbatch', id: id, gen: b.gen, meta: meta, data: data.buffer }, [meta.buffer, data.buffer]);
    }
  }
  function rdResult(m) {
    var live = rd.chd && m.gen === rd.gen, meta = m.meta, ok = m.ok, out = m.out;
    for (var i = 0; i < ok.length; i++) {
      rd.busy--;
      if (!live) continue;
      var hunk = meta[i * 3];
      var slot = ok[i] ? M._wasm_rd_slot(rd.chd, hunk) : 0;
      if (slot) M.HEAPU8.set(out.subarray(i * rd.hb, (i + 1) * rd.hb), slot);
      M._wasm_rd_done(rd.chd, hunk, slot ? 1 : 0);
    }
  }
  function rdWake() {
    if (rd.waiting) { var w = rd.waiting; rd.waiting = null; wake(w); }
  }
  M.rdSetup = function (chd, hb, ub, comps) {
    var live = liveHelpers();
    if (!live.length || rd.chd) return false;
    // the LaserDisc codec (avhu) reads settings from the CHD's own metadata
    if (comps.indexOf(0x61766875) >= 0) return false;
    rd.chd = chd; rd.gen++; rd.hb = hb;
    rd.batch = Math.max(1, Math.min(64, Math.floor((512 * 1024) / hb)));
    live.forEach(function (h) { h.port.postMessage({ type: 'dinit', gen: rd.gen, hunkbytes: hb, unitbytes: ub, comps: comps }); });
    postMessage({ type: 'notice', level: 'debug', message: 'multi-core decompression: ' + live.length + ' helper threads, batch ' + rd.batch });
    return true;
  };
  M.rdSubmit = function (chd, hunk, codec, ptr, len) {
    if (chd !== rd.chd) return;
    if (!liveHelpers().length) { M._wasm_rd_done(chd, hunk, 0); return; }
    if (!rd.open) rd.open = { gen: rd.gen, n: 0, used: 0, meta: new Uint32Array(3 * rd.batch), data: new Uint8Array(rd.batch * rd.hb) };
    var o = rd.open;
    o.data.set(M.HEAPU8.subarray(ptr, ptr + len), o.used);
    o.meta[o.n * 3] = hunk; o.meta[o.n * 3 + 1] = codec; o.meta[o.n * 3 + 2] = len;
    o.used += len;
    o.n++;
    rd.busy++;
    if (o.n === rd.batch) rdDispatch();
  };
  M.rdClose = function (chd) {
    if (chd !== rd.chd) return;
    rdFlush();
    rd.queue.forEach(function (b) { rd.busy -= b.n; });
    rd.queue = [];
    rd.chd = 0;
    rd.gen++;
  };
  M.rdBusy = function () { return rd.busy > 0; };
  // chdman paused until hunks it is about to read are in: resolves when more results arrive
  M.rdWait = function () {
    return new Promise(function (resolve) {
      rdDispatch();
      rd.waiting = resolve;
      if (!rd.busy) rdWake();
    });
  };
}

