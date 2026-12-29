/* ---------------- multi-core compression and decompression (job side) ---------------- */

// Each run owns fresh MessagePorts. Track the oldest unanswered request on each
// port, even when newer replies arrive. A pong alone cannot replace a lost batch.
var jobHidden = false, visibilityEpoch = 0, metrics, minDeadline = 5000;
function watchHelpers(helpers, fail) {
  var samples = [], last = performance.now(), epoch = visibilityEpoch;
  helpers.forEach(function (h) { h.pending = new Map(); });
  var timer = setInterval(function () {
    var now = performance.now(), reset = jobHidden || visibilityEpoch !== epoch || now - last > 3000 || sinkFull() || !!sinkWaiter;
    last = now; epoch = visibilityEpoch;
    var sorted = samples.slice().sort(function (a, b) { return a - b; });
    var grace = Math.max(minDeadline, Math.min(60000, 10 * (sorted[Math.ceil(sorted.length * 0.95) - 1] || 0)));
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
    var sum = hashAdd(M, { offset: offset, data: data, len: len, want: want });
    self.hashed = end;
    progress(end, sum, data);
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
      progress(m.end, m.sum, m.data);
    };
  }
  return self;
}

// The first conversion on a device finds its thread count while it runs. Some batches also time a fixed piece
// of work (timeProbe), so what the disc holds doesn't matter, only how much of the CPU the other threads leave.
// A count's rate is that speed times the helpers at work, less the time they wait for batches. From the count
// that the page guessed, it tries more threads and then fewer, until that stops paying (8%), and the run keeps
// the best. A count that looks better is believed once the one before it was measured again: the browser may
// still have been optimizing the code the first time.
// tune: { counts, start, cores }. done(threads, steps): steps [[count, MB/s], ...], null if it gave up
function makeTuner(tune, done) {
  var counts = tune.counts, first = counts.indexOf(tune.start), up = true, misses = 0, rates = {}, samples = [], since = 0;
  var best = first, trial = -1; // places in counts. Without a trial, the best is what is being measured
  var self = { limit: tune.start, epoch: 1, sample: sample, stop: stop };
  function level(i) { self.limit = counts[i]; self.epoch++; samples = []; }
  function stop() { self.epoch = 0; done(counts[best], null); }
  function finish() {
    self.epoch = 0;
    done(counts[best], Object.keys(rates).map(function (n) { return [+n, +rates[n].toFixed(2)]; }));
  }
  function pays() {
    var now = rates[counts[trial]], before = rates[counts[best]];
    return up ? now > before * 1.08 : before <= now * 1.08;
  }
  function sample(speed, ms, idle) {
    if (!samples.length) since = performance.now();
    samples.push([speed, ms, idle]);
    if (samples.length < Math.max(6, 2 * self.limit) || performance.now() - since < 400) return;
    var n = self.limit, busy = 0, wait = 0, slow = 0, again = rates[n];
    samples.forEach(function (s) { slow += 1 / s[0]; busy += s[1]; wait += s[2]; });
    rates[n] = n * samples.length / slow * busy / (busy + wait) * 1000 / 1048576;
    if (trial >= 0) {
      if (n === counts[trial]) {
        if (pays()) { level(best); return; } // is it really better? the one before it, again
        misses++;
      } else {
        rates[n] = (rates[n] + again) / 2;
        if (pays()) { best = trial; misses = 0; } else misses++;
      }
    }
    var last = trial < 0 ? first : trial;
    // one count that doesn't pay ends it; going up to the reported core count, two do, as one may be noise
    if (up && last + 1 < counts.length && misses < (counts[last] > tune.cores ? 1 : 2)) { level(trial = last + 1); return; }
    if (up) { up = false; misses = 0; last = first; if (best !== first) { finish(); return; } }
    if (misses || !last) finish(); else level(trial = last - 1);
  }
  return self;
}

// opts: hashPort, noPlan, sums (stretches of the source whose CRC-32 the page wants: planSums), tune (makeTuner), selfCheck: helpers decompress what they compressed and compare. That
// takes them about a tenth longer, so it is for browsers whose WebAssembly has gone wrong before (Safari), and
// for the rest of a run in which a helper failed
function setupParallel(M, ports, opts) {
  var hashPort = opts.hashPort || null, noPlan = !!opts.noPlan, sums = null, wantSums = opts.sums && opts.sums.length ? opts.sums : null, tune = opts.tune || null, selfCheck = !!opts.selfCheck;
  // sent/dsent: the batches a helper has and hasn't answered yet, kept until it does. A helper that fails
  // (a WebAssembly trap: some Safari versions' optimizing compiler miscompiles now and then) is dropped,
  // and the others do its batches: compression is deterministic, so the CHD is the same
  var helpers = ports.map(function (port, i) { return { port: port, inflight: 0, id: i, dead: false, sent: {}, dsent: {}, checks: {} }; });
  function liveHelpers() { return helpers.filter(function (h) { return !h.dead; }); }
  // batchSize: hunks in a batch at most; fit: how many suit a number of helpers
  var hunkbytes = 0, batchSize = 1, fit = null, scratch = 0, parComps = [], bufPool = [], open = null, pending = [], fifo = [], watch = watchHelpers(helpers, helperDown);
  var sleeper = null, seq = 0, failed = null, closed = false, maxActive = helpers.length;
  // plan: the helpers read the source themselves. hasher: raw batches, in order, make the image's SHA-1:
  // done early, they wait in raw. states: that SHA-1 before some hunks, for checkpoints and the end
  var runs = [], plan = null, hasher = null, raw = new Map(), nextRaw = 0, states = new Map(), wantState = 0, image = null, unreadable = false, checks = null;
  M.setThrottle = function (n) {
    maxActive = Math.max(1, Math.min(helpers.length, n | 0));
    if (tuner && maxActive < tuner.limit) tuner.stop();
  };
  var tuner = null, tuned = helpers.length, firstBatch = 0, spares = false;
  if (activeLimit) M.setThrottle(activeLimit);
  if (tune && maxActive === helpers.length) tuner = makeTuner(tune, function (threads, steps) {
    tuner = null;
    tuned = threads;
    spares = true;
    metrics.tuned = steps ? threads : 0;
    postMessage({ type: 'tuned', threads: threads, steps: steps });
  });
  else if (tune) { tuned = tune.start; spares = true; }
  function helperCount() { return tuner ? tuner.limit : Math.min(maxActive, tuned); }
  // helpers that the tuner tried and the run doesn't need: they go once they have nothing left to do
  function dropSpares() {
    var extra = liveHelpers().slice(tuned);
    if (extra.some(function (h) { return h.inflight; })) return;
    spares = false;
    extra.forEach(function (h) { h.dead = true; });
    if (extra.length) postMessage({ type: 'spare', helpers: extra.map(function (h) { return h.id; }) });
  }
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
      hasher.add(at, r.data, Math.min(end * hunkbytes, image.logical) - at, end, end === image.count || (!rd.hold && end % 256 === 0));
      nextRaw = end;
    }
  }

  function flushOpen() {
    if (open && open.n) { pending.push(open); fifo.push(open); }
    open = null;
  }
  function dispatch() {
    flushOpen();
    var limit = helperCount(), probe = 0;
    if (tuner) {
      // a count is measured once its helpers have warmed up, and those beyond it have finished
      var live = liveHelpers();
      if (jobHidden) tuner.stop();
      else if (performance.now() - firstBatch > 500 && live.every(function (h, i) { return i < limit ? metrics.batches[h.id] : !h.inflight; })) probe = tuner.epoch;
    }
    if (spares) dropSpares();
    for (var round = 0; round < 2; round++) {
      var activeSeen = 0;
      for (var i = 0; i < helpers.length && pending.length; i++) {
        var h = helpers[i];
        if (h.dead) continue;
        if (activeSeen++ >= limit) break;
        if (h.inflight > round) continue;
        // hashing lags: its batches hold memory that the engine doesn't count
        if (hasher && pending[0].first - hasher.hashed > Math.max(512, (32 << 20) / hunkbytes)) return;
        var b = pending.shift(), id = ++seq;
        h.inflight++;
        h.sent[id] = b;
        watch.sent(h, id);
        b.probe = probe;
        if (!firstBatch) firstBatch = performance.now();
        var items = b.items.slice(0, b.n), codecs = b.codecs.slice(0, b.n), flags = (plan ? 1 : 0) | (plan && b.replayed ? 2 : 0) | (selfCheck ? 4 : 0);
        if (plan && !b.ptrs) {
          // the helper reads these hunks: it gets a buffer to put them in, if there is one to spare
          var spare = bufPool.length ? bufPool.pop().buffer : null;
          h.port.postMessage({ type: 'batch', id: id, items: items, codecs: codecs, flags: flags, first: b.first, size: batchSize * hunkbytes, data: spare, probe: !!probe }, [items.buffer, codecs.buffer].concat(spare ? [spare] : []));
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
        h.port.postMessage({ type: 'batch', id: id, items: items, codecs: codecs, flags: flags, data: ab, probe: !!probe }, [items.buffer, codecs.buffer, ab]);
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
    if (checks) checks.again = Object.keys(h.checks).map(function (k) { return h.checks[k]; }).concat(checks.again);
    h.sent = {}; h.dsent = {}; h.checks = {};
    var left = liveHelpers().length;
    // (compressing, nothing can take new hunks now: the run stops, and the page runs the job again;
    // an extract or verify decompresses by itself instead)
    if (tuner) tuner.stop();
    selfCheck = true;
    // One replay per compression batch. A second loss takes the bounded
    // restart path even when idle helpers have yet to receive any work.
    if (M.parActive && (!left || lost.some(function (b) { return b.replayed; }))) failed = message;
    lost.forEach(function (b) { b.replayed = true; });
    postMessage({ type: 'notice', level: 'info', message: 'A helper thread stopped (' + message + ')' + (left ? '; the ' + (left === 1 ? 'other took' : left + ' others took') + ' over its work.' : '.') });
    pending = lost.concat(pending);
    rd.queue = dlost.filter(function (b) { return b.gen === rd.gen; }).concat(rd.queue);
    rd.busy -= dlost.filter(function (b) { return b.gen !== rd.gen; }).reduce(function (n, b) { return n + b.n; }, 0);
    if (checks) { checkNext(); return; }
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
      if (m.type === 'checked') { checkedRun(h, m); return; }
      if (m.type !== 'result' && m.type !== 'dresult' && m.type !== 'unread') return;
      if (!Number.isSafeInteger(m.id)) { helperDown(h, 'invalid batch number'); return; }
      if (m.type === 'dresult') {
        var db = h.dsent[m.id];
        if (!db) return; // not a batch this helper has (anything else would be a fault)
        // the batch's own hunks, each a hunk long: anything else would count hunks it never had
        var dm = m.meta, dok = m.ok, dlive = db.gen === rd.gen;
        var dfit = dm instanceof Uint32Array && dok instanceof Uint8Array && (!dlive || h.dinit === rd.gen) && m.gen === db.gen && dm.length === db.n * 4 && dok.length === db.n && (!dlive || (m.out instanceof ArrayBuffer && m.out.byteLength >= db.n * rd.hb));
        for (var dq = 0; dfit && dq < db.n; dq++) if ((dok[dq] !== 0 && dok[dq] !== 2) || dm[dq * 4] !== db.meta[dq * 4]) dfit = false;
        if (!dfit) { helperDown(h, 'it answered for other hunks'); return; }
        watch.answered(h, m.id);
        delete h.dsent[m.id];
        h.inflight--;
        worked(m.ms);
        rdResult(db, dok, m.out);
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
          ((sentB.codecs[q] & 0x20) !== 0 && parComps[qc] === 0x666c6163) // (0x40, deflate first, adds none)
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
      // (a helper that was idle at another count didn't wait at this one)
      if (tuner && sentB.probe && sentB.probe === tuner.epoch && m.speed > 0) tuner.sample(m.speed, m.ms, h.epoch === sentB.probe ? m.idle : 0);
      h.epoch = sentB.probe;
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
    fit = function (n) { return Math.max(1, Math.min(slow ? 64 : 256, Math.floor((slow ? 256 : 1024) * 1024 / hb), Math.floor(halfHunks / (2 * n)))); };
    batchSize = fit(tune ? tune.counts[0] : live.length);
    if (scratch) { M._free(scratch); scratch = 0; }
    scratch = M._malloc(batchSize * (36 + hb));
    if (!scratch) return false;
    bufPool = [];
    live.forEach(function (h) { h.port.postMessage({ type: 'init', hunkbytes: hb, unitbytes: ub, comps: comps, flags: flags || 0 }); });
    M.parActive = true;
    postMessage({ type: 'notice', level: 'debug', message: 'multi-core compression: ' + live.length + ' helper threads, batch ' + batchSize });
    return true;
  };
  // A resumed conversion (sourceCheck): helpers read the converted part again, two runs of hunks each at a
  // time, and compare. False when they can't read the source. parChecked resolves once it is all checked; it
  // never does if the source has changed, as the page then stops this worker
  M.parCheck = function (check) {
    if (!plan) return false;
    checks = { check: check, again: [], resolve: null };
    return true;
  };
  M.parChecked = function () {
    if (!checks) return null;
    return new Promise(function (resolve) { checks.resolve = resolve; checkNext(); });
  };
  function checkNext() {
    if (!checks || !checks.resolve || checks.check.failed) return;
    var check = checks.check, live = liveHelpers();
    if (!check.left || !live.length) { checks.resolve(); checks = null; return; } // (no helper left: see parWait)
    for (var round = 0; round < 2; round++) live.forEach(function (h) {
      if (h.inflight > round || !(checks.again.length || check.next < check.count)) return;
      var run = checks.again.pop() || check.take(batchSize), id = ++seq;
      h.inflight++;
      h.checks[id] = run;
      watch.sent(h, id);
      h.port.postMessage({ type: 'check', id: id, first: run.first, n: run.n, sums: run.sums });
    });
  }
  function checkedRun(h, m) {
    var run = h.checks[m.id];
    if (!run || !checks) return;
    watch.answered(h, m.id);
    delete h.checks[m.id];
    h.inflight--;
    if (m.ok === -1) checks.check.here(run); // it couldn't read: chdman may
    else checks.check.finish(run, m.ok === 1);
    checkNext();
  }
  // chdman describes its input run by run, then asks whether the helpers can read it
  M.parSourceRun = function (file, dst, src, units, srcUnit, dstUnit, swap) {
    runs.push({ file: file, dst: dst, src: src, units: units, srcUnit: srcUnit, dstUnit: dstUnit, swap: swap });
  };
  M.parSourceReady = function (logical) {
    if (!noPlan) plan = planSource(runs, logical, hunkbytes, function (name) {
      try { return storeParts(M.FS.lookupPath(name, { follow: true }).node.store); }
      catch (e) { return null; }
    });
    if (wantSums && (plan || hashPort)) sums = planSums(runs, logical, wantSums);
    if (!sums) noSums();
    runs = [];
    metrics.planned = !!plan;
    if (plan) liveHelpers().forEach(function (h) { h.port.postMessage({ type: 'source', plan: plan }); });
    return !!plan;
  };
  // the page gets its checksums some other way, and needn't wait
  function noSums() {
    if (wantSums) postMessage({ type: 'sums', crcs: null });
    sums = wantSums = null;
  }
  M.parHashBegin = function (state, first, count, logical, planned) {
    if ((!hashPort && !planned) || first) noSums(); // (a resumed conversion doesn't hash its first part)
    if (!hashPort && !planned) return false;
    image = { count: count, logical: logical };
    nextRaw = first;
    hasher = makeHasher(M, hashPort, function (end, sum, data) {
      if (sum) states.set(end, sum.state);
      if (sums && end === count && sum) {
        postMessage({ type: 'sums', crcs: sumStretches(sums, sum.tracks).map(function (c) { return c === null ? null : crcHex(c); }) });
        sums = wantSums = null;
      }
      giveBuf(data);
      if (hashPort) { dispatch(); maybeWake(); }
    }, function (message) { failed = message; maybeWake(); });
    hasher.hashed = hasher.sent = first;
    hasher.begin(M.HEAPU8.slice(state, state + 92), sums && sums.segs, sums ? sums.count : 0, sums && sums.whole);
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
    M.parCheck = M.parChecked = M.parSourceRun = M.parSourceReady = M.parHashBegin = M.parHashState = M.parSetup = M.parSubmit = M.parWait = M.parClose = M.rdSetup = M.rdDirect = M.rdSubmit = M.rdSubmitAt = M.rdHold = M.rdHoldAdd = M.rdHoldResult = M.rdClose = M.rdBusy = M.rdWait = M.setThrottle = null;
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
    if (open.n >= (tune ? fit(helperCount()) : batchSize) || (hasher && (hunk + 1) % 256 === 0)) flushOpen();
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

  // Extract and verify: helpers decompress the hunks chdman is about to read (chd_file::wasm_read_ahead) and
  // check their CRCs. They read them too when the CHD is a file the page was given (rdDirect); otherwise
  // chdman does, and hands them over. The results go into the engine's cache slots or, when all chdman wants
  // is their hash (rdHold), straight to the hasher. One file at a time; a closed file's late results are
  // dropped by generation.
  var rd = { chd: 0, gen: 0, hb: 0, batch: 1, open: null, queue: [], busy: 0, waiting: null, direct: false, hold: false, sum: null, lost: false, spare: [] };
  function rdFlush() {
    if (rd.open && rd.open.n) rd.queue.push(rd.open);
    rd.open = null;
  }
  // Every batch goes out at once, to the least busy helper: the job worker can't hand out work while
  // chdman uses a window of hunks, so helpers need their queue (at most two windows, see wasm_read_ahead).
  // Only a hasher that falls behind holds them back, as what waits for it is in memory
  function rdDispatch() {
    rdFlush();
    var live = liveHelpers();
    while (rd.queue.length) {
      if (rd.hold && (rd.queue[0].meta[0] - hasher.hashed) * rd.hb > (48 << 20)) return;
      var b = rd.queue.shift();
      if (!live.length) {
        // no helper left: the job worker decompresses these hunks itself, as it does a hunk a helper couldn't
        rdResult(b, new Uint8Array(b.n), null);
        continue;
      }
      var h = live[0];
      for (var i = 1; i < live.length; i++) if (live[i].inflight < h.inflight) h = live[i];
      var id = ++seq;
      h.inflight++;
      h.dsent[id] = b;
      watch.sent(h, id);
      var meta = b.meta.slice(0, b.n * 4), at = b.at.slice(0, b.n), spare = rd.spare.pop() || null, move = [meta.buffer, at.buffer];
      var data = b.data ? b.data.slice(0, b.used).buffer : null;
      if (data) move.push(data);
      if (spare) move.push(spare);
      h.port.postMessage({ type: 'dbatch', id: id, gen: b.gen, n: b.n, meta: meta, at: at, data: data, spare: spare }, move);
    }
  }
  // ok: per hunk, 2 = decompressed, with the right CRC
  function rdResult(b, ok, out) {
    rd.busy -= b.n;
    if (!rd.chd || b.gen !== rd.gen) return;
    for (var i = 0, whole = true; i < b.n; i++) {
      var hunk = b.meta[i * 4], slot = ok[i] && !rd.hold ? M._wasm_rd_slot(rd.chd, hunk) : 0;
      if (slot) M.HEAPU8.set(new Uint8Array(out, i * rd.hb, rd.hb), slot);
      if (!ok[i] || hunk !== b.meta[0] + i) whole = false;
      M._wasm_rd_done(rd.chd, hunk, rd.hold && ok[i] ? 2 : slot ? 1 : 0);
    }
    if (!rd.hold) { rdSpare(out); return; }
    if (whole) raw.set(b.meta[0], { n: b.n, data: out });
    else for (i = 0; i < b.n; i++) if (ok[i]) raw.set(b.meta[i * 4], { n: 1, data: out.slice(i * rd.hb, (i + 1) * rd.hb) });
    hashRaw();
  }
  function rdSpare(buf) {
    if (buf && buf.byteLength === rd.batch * rd.hb && rd.spare.length < 2 * helpers.length) rd.spare.push(buf);
  }
  function rdPending() { return rd.busy > 0 || (rd.hold && hasher.hashed < hasher.sent); }
  function rdWake() {
    if (rd.waiting) { var w = rd.waiting; rd.waiting = null; wake(w); }
  }
  M.rdSetup = function (chd, hb, ub, comps) {
    var live = liveHelpers();
    if (!live.length || rd.chd) return false;
    // the LaserDisc codec (avhu) reads settings from the CHD's own metadata
    if (comps.indexOf(0x61766875) >= 0) return false;
    rd.chd = chd; rd.gen++; rd.hb = hb; rd.direct = false; rd.spare = [];
    // up to 1 MiB, as for compression, but every helper gets some of chdman's two windows of 8 MiB
    rd.batch = Math.max(1, Math.min(256, Math.floor((1 << 20) / hb), Math.floor((16 << 20) / hb / (3 * live.length))));
    live.forEach(function (h) { h.port.postMessage({ type: 'dinit', gen: rd.gen, hunkbytes: hb, unitbytes: ub, comps: comps }); });
    postMessage({ type: 'notice', level: 'debug', message: 'multi-core decompression: ' + live.length + ' helper threads, batch ' + rd.batch });
    return true;
  };
  // the CHD whose header this is, if it is one of the picked files (and only one)
  M.rdDirect = function (chd, header, len) {
    if (noPlan || chd !== rd.chd) return false;
    var want = M.HEAPU8.slice(header, header + len), have = new Uint8Array(len), found = null, files;
    try { files = M.FS.lookupPath('/in').node.contents; } catch (e) { return false; }
    for (var name in files) {
      var parts = files[name].store && storeParts(files[name].store);
      if (!parts || parts.length !== 1 || !parts[0].blob || parts[0].len < len) continue;
      if (files[name].store.read(have, 0, len) !== len || have.some(function (v, i) { return v !== want[i]; })) continue;
      if (found) return false;
      found = parts[0].blob;
    }
    if (!found) return false;
    liveHelpers().forEach(function (h) { h.port.postMessage({ type: 'dsource', blob: found }); });
    metrics.planned = rd.direct = true;
    return true;
  };
  function rdAdd(hunk, codec, len, crc) {
    if (!rd.open) rd.open = { gen: rd.gen, n: 0, used: 0, meta: new Uint32Array(4 * rd.batch), at: new Float64Array(rd.batch), data: rd.direct ? null : new Uint8Array(rd.batch * rd.hb) };
    var o = rd.open;
    o.meta.set([hunk, codec, len, crc], o.n * 4);
    o.n++;
    rd.busy++;
    return o;
  }
  M.rdSubmit = function (chd, hunk, codec, ptr, len, crc) {
    if (chd !== rd.chd) return;
    if (!liveHelpers().length) { M._wasm_rd_done(chd, hunk, 0); return; }
    var o = rdAdd(hunk, codec, len, crc);
    o.data.set(M.HEAPU8.subarray(ptr, ptr + len), o.used);
    o.at[o.n - 1] = o.used;
    o.used += len;
    if (o.n === rd.batch) rdDispatch();
  };
  // codec: 4 = stored as it is. offset: where in the CHD its len bytes are
  M.rdSubmitAt = function (chd, hunk, codec, offset, len, crc) {
    if (chd !== rd.chd) return;
    if (!liveHelpers().length) { M._wasm_rd_done(chd, hunk, 0); return; }
    var o = rdAdd(hunk, codec, len, crc);
    o.at[o.n - 1] = offset;
    if (o.n === rd.batch) rdDispatch();
  };
  M.rdHold = function (chd, count, logical, segs, segments, tracks, crc) {
    if (noPlan || chd !== rd.chd || hasher) return false;
    hunkbytes = rd.hb;
    image = { count: count, logical: logical };
    nextRaw = 0;
    hasher = makeHasher(M, hashPort, function (end, sum, data) {
      if (sum) rd.sum = sum;
      rdSpare(data);
      if (hashPort) { rdDispatch(); rdWake(); }
    }, function (message) {
      // chdman verifies again, by itself
      postMessage({ type: 'notice', level: 'info', message: 'A helper thread stopped (' + message + '); checking again without it.' });
      rd.lost = true; rd.hold = false;
      rdDispatch();
      rdWake();
    });
    hasher.begin(null, segments ? M.HEAPU32.slice(segs >>> 2, (segs >>> 2) + segments * 5) : null, tracks, crc);
    rd.hold = true;
    return true;
  };
  M.rdHoldAdd = function (hunk, ptr, len) {
    if (!rd.hold) return;
    raw.set(hunk, { n: 1, data: M.HEAPU8.slice(ptr, ptr + len).buffer });
    hashRaw();
  };
  M.rdHoldResult = function (state, crcs, sizes) {
    if (rd.lost) return -1;
    if (!state || !rd.sum) return 0;
    var view = new DataView(M.HEAPU8.buffer);
    M.HEAPU8.set(rd.sum.state, state);
    rd.sum.tracks.forEach(function (t, i) { view.setUint32(crcs + i * 4, t[0], true); view.setFloat64(sizes + i * 8, t[1], true); });
    rd.hold = false;
    return 1;
  };
  M.rdClose = function (chd) {
    if (chd !== rd.chd) return;
    rdFlush();
    rd.queue.forEach(function (b) { rd.busy -= b.n; });
    rd.queue = [];
    rd.chd = 0;
    rd.gen++;
    rd.hold = false;
  };
  M.rdBusy = function () { return rdPending(); };
  // chdman paused until hunks it is about to read are in: resolves when more results arrive
  M.rdWait = function () {
    return new Promise(function (resolve) {
      rdDispatch();
      rd.waiting = resolve;
      if (!rdPending()) rdWake();
    });
  };
}
