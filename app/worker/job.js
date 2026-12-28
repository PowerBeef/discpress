/* ---------------- job role ---------------- */

function makeLineSink(stream) {
  var bytes = [];
  var dec = new TextDecoder('utf-8');
  function text() { var t = dec.decode(new Uint8Array(bytes)); bytes = []; return t; }
  return {
    put: function (ch) {
      if (ch === null || ch === undefined) return;
      if (ch < 0) ch += 256;
      if (ch === 10) postMessage({ type: 'line', stream: stream, text: text() });
      else if (ch === 13) { var t = text(); if (t.trim()) postMessage({ type: 'progress', stream: stream, text: t }); }
      else bytes.push(ch);
    },
    flush: function () { if (bytes.length) postMessage({ type: 'line', stream: stream, text: text() }); }
  };
}

// Results streamed into a folder (StreamStore) that the page hasn't written yet: over SINK_MAX, chdman
// pauses (wasm_out_full) until the page's s-ack messages bring it under half of that
var sinkPending = 0, sinkWaiter = null, SINK_MAX = 64 << 20;
function sinkFull() { return sinkPending > SINK_MAX; }
function sinkDrained() {
  return new Promise(function (resolve) { if (sinkPending <= SINK_MAX / 2) resolve(); else sinkWaiter = resolve; });
}
function sinkAck(bytes) {
  sinkPending = Math.max(0, sinkPending - bytes);
  if (sinkWaiter && sinkPending <= SINK_MAX / 2) { var w = sinkWaiter; sinkWaiter = null; w(); }
}

var coordM = null, coordCHDFS = null, curOut = null, curErr = null, curAborted = null;
// Pressure may change while the coordinator is still preparing files.
var activeLimit = 0;
var ckptUrgent = false, activeBacking = null;

function bytesToHex(b) {
  var s = '';
  for (var i = 0; i < b.length; i++) s += ('0' + b[i].toString(16)).slice(-2);
  return s;
}
function hexToBytes(hex, dst, off) {
  for (var i = 0; i < hex.length; i += 2) dst[off + (i >> 1)] = parseInt(hex.slice(i, i + 2), 16) & 255;
}
function readCkptJson(handle) {
  try {
    var sz = handle.getSize();
    if (!(sz > 4 && sz < 65536)) return null;
    var buf = new Uint8Array(sz);
    if (handle.read(buf, { at: 0 }) !== sz) return null;
    var dv = new DataView(buf.buffer, buf.byteOffset, 4);
    var want = dv.getUint32(0, true);
    var got = (crcUpdate(-1, buf.subarray(4)) ^ -1) >>> 0;
    if (got !== want) return null;
    return JSON.parse(new TextDecoder('utf-8').decode(buf.subarray(4)));
  } catch (e) { return null; }
}
function writeCkptJson(handle, obj) {
  var json = new TextEncoder().encode(JSON.stringify(obj));
  var pkt = new Uint8Array(4 + json.length);
  new DataView(pkt.buffer).setUint32(0, (crcUpdate(-1, json) ^ -1) >>> 0, true);
  pkt.set(json, 4);
  useStorage(pkt.length);
  if (handle.write(pkt, { at: 0 }) !== pkt.length) return false;
  handle.truncate(pkt.length);
  handle.flush();
  return true;
}

// A new result file is published only after the UI received the completed job.
// A torn record fails CRC/readback, leaving the previous checkpoint intact.
async function recordResult(msg) {
  var h;
  try {
    h = await openSyncHandle(await msg.dir.getFileHandle('result.v1', { create: true }));
    if (!writeCkptJson(h, msg.record)) return false;
    return JSON.stringify(readCkptJson(h)) === JSON.stringify(msg.record);
  } catch (e) { return false; }
  finally { if (h) try { h.close(); } catch (e) { /* readback also checked by page */ } }
}

// The converted part of a source, checked against the checkpoint's SHA-1s in runs of hunks, by whoever
// reads them. done(ok): all of it is as it was, or some of it isn't (or can't be read)
function sourceCheck(M, comp, sums, hb, done) {
  var self = { next: 0, count: sums.length / 20, left: sums.length / 20, failed: false, take: take, here: here, finish: finish }, said = 0;
  // the next hunks to check, at most n
  function take(n) {
    n = Math.min(n, self.count - self.next);
    var run = { first: self.next, n: n, sums: sums.slice(self.next * 20, (self.next + n) * 20) };
    self.next += n;
    return run;
  }
  function finish(run, ok) {
    if (self.failed) return;
    self.left -= run.n;
    if (!ok) self.failed = true;
    else if (performance.now() - said > 250) {
      said = performance.now();
      postMessage({ type: 'progress', stream: 2, text: 'Checking the converted part, ' + (100 * (1 - self.left / self.count)).toFixed(1) + '% complete... ' });
    }
    if (!ok || !self.left) done(ok);
  }
  // in the job worker, as chdman reads
  function here(run) {
    if (self.failed) return;
    var at = wasmAlloc(M, run.n * 20);
    var ok = M._wasm_ckpt_hash_source(comp, run.first, run.n, at) && run.sums.every(function (v, i) { return v === M.HEAPU8[at + i]; });
    M._free(at);
    finish(run, !!ok);
  }
  return self;
}

async function setupCheckpoint(M, backing, msg) {
  var dir = backing.dir, slot0 = backing.slots && backing.slots[0];
  if (backing.mode !== 'opfs' || !dir || !slot0 || !msg.ckpt || !msg.ckpt.enabled) return null;
  var logH = null, h0 = null, h1 = null;
  try {
    logH = await openSyncHandle(await dir.getFileHandle('ckpt.log', { create: true }));
    h0 = await openSyncHandle(await dir.getFileHandle('ckpt.0', { create: true }));
    h1 = await openSyncHandle(await dir.getFileHandle('ckpt.1', { create: true }));
    var cand = null;
    if (msg.resume) {
      var a = readCkptJson(h0), b = readCkptJson(h1);
      if (a && b) cand = (a.seq >= b.seq) ? a : b;
      else cand = a || b || null;
    } else {
      logH.truncate(0);
      h0.truncate(0);
      h1.truncate(0);
    }
    var metaH = [h0, h1], seq = 0, metaEndSaved = 0, runParams = null;
    var closeHandles = async function (remove) {
      M.ckptEnabled = M.ckptRequested = M.ckptSave = M.ckptTryResume = null;
      [logH, h0, h1].forEach(function (h) { if (h) { try { h.close(); } catch (e) { /* ignore */ } } });
      logH = h0 = h1 = null;
      if (remove) {
        for (var k = 0; k < 3; k++) {
          try { await dir.removeEntry(['ckpt.log', 'ckpt.0', 'ckpt.1'][k]); } catch (e) { /* ignore */ }
        }
      }
    };
    var cfg = msg.ckpt;
    M.ckptEnabled = function (hb, hc) {
      if (hc <= 512) return 0;
      if (cfg.stride && cfg.stride > 0) return cfg.stride >>> 0;
      var targetBytes = cfg.short ? (16 << 20) : (32 << 20);
      return Math.max(256, Math.round(targetBytes / hb)) >>> 0;
    };
    M.ckptRequested = function () { return ckptUrgent ? 1 : 0; };
    M.ckptTryResume = function (comp, hb, hc, ub, comps, logical, metaEnd, outStatePtr) {
      metaEndSaved = metaEnd;
      runParams = { hb: hb, hc: hc, ub: ub, comps: comps.slice(), logical: logical };
      var st = slot0.store;
      var fail = function () {
        if (st && st.preserveOnInit) {
          st.preserveOnInit = false;
          try { st.flush(); slot0.handle.truncate(st.sizeV); } catch (e) { /* ignore */ }
        }
        try { logH.truncate(0); h0.truncate(0); h1.truncate(0); } catch (e) { /* ignore */ }
        return false;
      };
      if (!msg.resume || !cand || cand.v !== 1 || !st) return fail();
      if (!cand.jobMeta || !cfg.meta || cand.jobMeta.argsSig !== cfg.meta.argsSig ||
          JSON.stringify(cand.jobMeta.inputs) !== JSON.stringify(cfg.meta.inputs)) return fail();
      if (cand.hunkBytes !== hb || cand.hunkCount !== hc || cand.unitBytes !== ub || cand.logicalBytes !== logical || cand.metaEnd !== metaEnd) return fail();
      if (!cand.comps || cand.comps.length !== 4 || cand.comps[0] !== comps[0] || cand.comps[1] !== comps[1] || cand.comps[2] !== comps[2] || cand.comps[3] !== comps[3]) return fail();
      if (!(cand.nextHunk > 0 && (cand.nextHunk % 256) === 0 && cand.nextHunk + 256 < hc)) return fail();
      if (!(cand.writeOffset >= metaEnd && cand.sha1 && cand.sha1.length === 184)) return fail();
      if (slot0.handle.getSize() < cand.writeOffset || logH.getSize() < cand.nextHunk * 32) return fail();
      // sums: the SHA-1 of every converted hunk (a repeat, type 5, has the one of the hunk it repeats)
      var tmp = 0, CHUNK = 2048, sums = new Uint8Array(cand.nextHunk * 20);
      try {
        tmp = wasmAlloc(M, CHUNK * 32);
        var buf = new Uint8Array(CHUNK * 32), entry = new DataView(buf.buffer);
        for (var doneH = 0; doneH < cand.nextHunk; doneH += CHUNK) {
          var cnt = Math.min(CHUNK, cand.nextHunk - doneH), bytes = cnt * 32;
          if (logH.read(buf.subarray(0, bytes), { at: doneH * 32 }) !== bytes) return fail();
          M.HEAPU8.set(buf.subarray(0, bytes), tmp);
          if (!M._wasm_ckpt_restore_chunk(comp, doneH, tmp, cnt)) return fail();
          for (var e = 0; e < cnt; e++) {
            var of = entry.getUint32(e * 32 + 6);
            if (buf[e * 32] !== 5) sums.set(buf.subarray(e * 32 + 12, e * 32 + 32), (doneH + e) * 20);
            else if (of < doneH + e) sums.copyWithin((doneH + e) * 20, of * 20, of * 20 + 20);
          }
        }
      } catch (e) { return fail(); }
      finally { if (tmp) M._free(tmp); }
      try { logH.truncate(cand.nextHunk * 32); } catch (e) { return fail(); }
      st.preserveOnInit = false;
      seq = cand.seq || 0;
      var dv = new DataView(M.HEAPU8.buffer, outStatePtr, 112);
      dv.setUint32(0, cand.nextHunk >>> 0, true);
      dv.setUint32(4, cand.writeOffset >>> 0, true);
      dv.setUint32(8, Math.floor(cand.writeOffset / 4294967296) >>> 0, true);
      dv.setUint32(12, cand.totalOut >>> 0, true);
      dv.setUint32(16, Math.floor(cand.totalOut / 4294967296) >>> 0, true);
      hexToBytes(cand.sha1, M.HEAPU8, outStatePtr + 20);
      // The source must still hold what was converted: then the finished CHD is the one that a conversion
      // of it from the start would make. Helpers that read the source check it in parallel, before they
      // get anything to compress (runChdman); without them, the job worker does it here
      var check = sourceCheck(M, comp, sums, hb, function (ok) {
        if (ok) postMessage({ type: 'resumed', nextHunk: cand.nextHunk, hunkCount: hc, pct: 100 * cand.nextHunk / hc });
        else postMessage({ type: 'fatal', changed: true, message: 'The source has changed since the checkpoint.' });
      });
      if (M.parCheck && M.parCheck(check)) return 1;
      while (check.next < check.count) check.here(check.take(256));
      return check.failed ? -1 : 1;
    };
    function saveCheckpoint (nextHunk, hunkCount, writeOffset, totalOut, sha1Ptr, deltaPtr, deltaCount) {
      var st = slot0.store;
      if (!st || !runParams) return false;
      try {
        st.flush();
        slot0.handle.flush();
        var deltaBytes = deltaCount * 32;
        var deltaOff = (nextHunk - deltaCount) * 32;
        var deltaView = M.HEAPU8.subarray(deltaPtr, deltaPtr + deltaBytes);
        useStorage(deltaBytes);
        if (logH.write(deltaView, { at: deltaOff }) !== deltaBytes) return false;
        logH.flush();
        var nextSeq = seq + 1;
        var obj = {
          v: 1,
          seq: nextSeq,
          jobMeta: cfg.meta || null,
          hunkBytes: runParams.hb,
          hunkCount: hunkCount,
          unitBytes: runParams.ub,
          comps: runParams.comps,
          logicalBytes: runParams.logical,
          metaEnd: metaEndSaved,
          nextHunk: nextHunk,
          writeOffset: writeOffset,
          totalOut: totalOut,
          sha1: bytesToHex(M.HEAPU8.subarray(sha1Ptr, sha1Ptr + 92)),
          ts: Date.now()
        };
        if (!writeCkptJson(metaH[nextSeq & 1], obj)) return false;
        seq = nextSeq;
        ckptUrgent = false;
        postMessage({ type: 'ckpt', nextHunk: nextHunk, hunkCount: hunkCount, writeOffset: writeOffset, pct: 100 * nextHunk / hunkCount });
        return true;
      } catch (e) { return false; }
    };
    M.ckptSave = function () {
      var start = performance.now();
      var ok = saveCheckpoint.apply(null, arguments);
      metrics.checkpointMs += performance.now() - start;
      if (ok) metrics.checkpoints++;
      if (!ok) postMessage({ type: 'notice', level: 'info', message: 'Recovery could not save a new checkpoint. Keep this page open until you save the result.' });
      return ok;
    };
    return { close: closeHandles };
  } catch (e) {
    [logH, h0, h1].forEach(function (h) { if (h) { try { h.close(); } catch (x) { /* ignore */ } } });
    return null;
  }
}

function emitBinProgress(M, lastSeq, final) {
  var now = performance.now();
  if (!metrics.binary) return lastSeq;
  var skip = !final && lastSeq && now - metrics.lastUpdate < 200;
  if (skip && metrics.firstCommitMs != null) return lastSeq;
  if (!M._wasm_progress_ptr) return lastSeq;
  var ptr = M._wasm_progress_ptr();
  if (!ptr) return lastSeq;
  var dv = new DataView(M.HEAPU8.buffer, ptr, 48);
  var seq = dv.getUint32(44, true);
  if (seq === lastSeq) return lastSeq;
  var hunks = dv.getUint32(32, true);
  if (hunks && metrics.firstCommitMs == null) metrics.firstCommitMs = now - metrics.start;
  if (skip) return lastSeq;
  metrics.lastUpdate = now;
  metrics.updates++;
  postMessage({
    type: 'prog-bin',
    done: 100 * dv.getFloat64(0, true),
    ratio: 100 * dv.getFloat64(8, true),
    bytesIn: dv.getUint32(16, true) + dv.getUint32(20, true) * 4294967296,
    bytesOut: dv.getUint32(24, true) + dv.getUint32(28, true) * 4294967296,
    hunksDone: dv.getUint32(32, true),
    hunksTotal: dv.getUint32(36, true),
    phase: dv.getUint32(40, true)
  });
  return seq;
}

// Runs a chdman command line and resolves with its exit code. A command that compresses with
// helper workers pauses after each step (chdman_begin/chdman_resume return -1) until M.parWait()
// says the next hunk is in, so the worker keeps receiving their results. Extract and verify pause
// the same way while helpers decompress the hunks they are about to read (M.rdWait()).
async function runChdman(M, args) {
  var argv = wasmAlloc(M, 4 * (args.length + 2));
  var ptrs = [];
  ['chdman'].concat(args).forEach(function (a, i) { var p = M.stringToNewUTF8(a); ptrs.push(p); M.HEAPU32[(argv >>> 2) + i] = p; });
  M.HEAPU32[(argv >>> 2) + args.length + 1] = 0;
  var lastSeq = 0, code = -1;
  try {
    code = M._chdman_begin(args.length + 1, argv);
    lastSeq = emitBinProgress(M, lastSeq, code !== -1);
    if (code === -1 && M.parChecked) await M.parChecked();
    while (code === -1) {
      var waitAt = performance.now();
      if (sinkFull()) await sinkDrained();
      if (M.rdBusy && M.rdBusy()) await M.rdWait();
      else if (M.parWait) await M.parWait();
      metrics.waitMs += performance.now() - waitAt;
      code = M._chdman_resume();
      lastSeq = emitBinProgress(M, lastSeq, code !== -1);
    }
    return code;
  } finally {
    if (code === -1 && M._chdman_abort) { try { M._chdman_abort(); } catch (e) { /* ignore */ } }
    if (M.parClose) M.parClose();
    for (var i = 0; i < ptrs.length; i++) M._free(ptrs[i]);
    M._free(argv);
  }
}

// this worker's engine, which stays for its next jobs
async function jobEngine(msg) {
  await loadModule(msg);
  if (coordM) return coordM;
  var M = await instantiate({
    stdin: function () { return null; },
    stdout: function (c) { if (curOut) curOut.put(c); },
    stderr: function (c) { if (curErr) curErr.put(c); },
    onAbort: function (what) { curAborted = 'chdman stopped unexpectedly: ' + what; coordM = null; }
  });
  coordCHDFS = makeFS(M.FS);
  M.FS.mkdir('/in');
  M.FS.mkdir('/out');
  return coordM = M;
}

async function runJob(msg) {
  sinkPending = 0; sinkWaiter = null; lastWriter = null; ckptUrgent = false;
  SINK_MAX = msg.debugSinkMax || (64 << 20);
  storageLeft = msg.debugStorageFull || Infinity;
  minDeadline = msg.debugDeadline || 5000;
  await loadModule(msg);
  var out = makeLineSink(1), err = makeLineSink(2), M;
  curOut = out; curErr = err; curAborted = null;
  // the engine first: the page can only end this worker once it has started (stopWorker), and a Cancel while
  // the inputs below are copied shouldn't wait
  try { await jobEngine(msg); }
  catch (e) {
    postMessage({ type: 'done', code: -1, error: curAborted || errText(e), outputs: [], aborted: !!curAborted });
    return;
  }
  var backing = await makeBacking(msg);
  postMessage({ type: 'storage', mode: backing.mode, reason: memReason });

  msg.stageBudget = Math.max(0, (msg.stageBudget || 0) - (backing.mode === 'mem' ? msg.outputBudget || 0 : 0));
  metrics.stageBudget = msg.stageBudget;
  var stages = [], inStores = [], allStores = [];
  async function dropStages() {
    for (var si = 0; si < stages.length; si++) {
      try { stages[si].slot.handle.close(); } catch (e) { /* ignore */ }
      try { await stages[si].dir.removeEntry(stages[si].slot.name); } catch (e) { /* ignore */ }
    }
    stages = [];
  }
  function freeStores() {
    for (var i = 0; i < allStores.length; i++) if (allStores[i].store && allStores[i].store.free) allStores[i].store.free();
  }
  function unmountFS(M) {
    if (!M || !M.FS) return;
    try { M.FS.chdir('/'); } catch (e) { /* ignore */ }
    try { M.FS.unmount('/in'); } catch (e) { /* ignore */ }
    try { M.FS.unmount('/out'); } catch (e) { /* ignore */ }
  }

  // copies of inputs chdman must modify in place (verify --fix, addmeta, delmeta)
  var outFiles = [];
  var wl = msg.writable || [];
  for (var wi = 0; wi < wl.length; wi++) {
    var w = wl[wi];
    try {
      var store = backing.create(w.name, true), step = 8 << 20;
      for (var pos = 0; pos < w.blob.size; pos += step) {
        var to = Math.min(w.blob.size, pos + step), chunk;
        try { chunk = readNow(w.blob, pos, to); }
        catch (e) { chunk = await readSoon(w.blob, pos, to); }
        store.write(chunk, pos);
      }
      outFiles.push({ name: w.name, store: store });
    } catch (e) {
      await backing.finalize(false);
      await dropStages();
      postMessage({ type: 'done', code: -1, error: 'Could not prepare "' + w.name + '": ' + errText(e), outputs: [] });
      return;
    }
  }

  // inputs: read directly when possible, otherwise staged first (also supports virtual zero/concat stores)
  var inputs = msg.inputs || [], storeByName = Object.create(null);
  for (var ii = 0; ii < inputs.length; ii++) {
    var inp = inputs[ii], bs;
    if (inp.zero != null) {
      bs = new ZeroStore(inp.zero);
    } else if (inp.stride) {
      var sref = storeByName[inp.stride.ref];
      var subRef = inp.stride.subRef ? storeByName[inp.stride.subRef] : null;
      if (!sref || (inp.stride.subRef && !subRef)) {
        await dropStages();
        await backing.finalize(false);
        postMessage({ type: 'done', code: -1, error: 'Missing virtual sector source "' + (inp.stride.ref || inp.stride.subRef) + '".', outputs: [] });
        return;
      }
      bs = new StrideSliceStore(sref, inp.stride.offset, inp.stride.count, inp.stride.dataSize, inp.stride.stride, subRef, inp.stride.subOffset);
    } else if (inp.concat) {
      var cparts = [];
      for (var ci = 0; ci < inp.concat.length; ci++) {
        var cp = inp.concat[ci];
        if (cp.zero != null) {
          cparts.push({ store: new ZeroStore(cp.zero), start: 0, len: cp.zero });
        } else {
          var ref = storeByName[cp.ref];
          if (!ref) {
            await dropStages();
            await backing.finalize(false);
            postMessage({ type: 'done', code: -1, error: 'Missing virtual input source "' + cp.ref + '".', outputs: [] });
            return;
          }
          var st0 = cp.start || 0;
          var autoLen = cp.len == null;
          var ln0 = autoLen ? Math.max(0, ref.sizeV - st0) : cp.len;
          cparts.push({ store: ref, start: st0, len: ln0, autoLen: autoLen });
        }
      }
      bs = new ConcatStore(cparts);
    } else {
      bs = new BlobStore(inp.blob);
      if (msg.debugStage || !storeReadable(bs)) {
        var stageAt = performance.now();
        try { bs = await stageInput(msg, ii, stages); metrics.stageMs += performance.now() - stageAt; }
        catch (e) {
          await dropStages();
          await backing.finalize(false);
          var full = e && typeof e.errno === 'number';
          postMessage({ type: 'done', code: -1, readFail: !full && !e.budget, error: e.budget ? e.message : full ? 'Could not copy "' + inp.name + '" to private storage: ' + errText(e) + '.' : 'The browser could not read "' + inp.name + '": ' + errText(e), outputs: [] });
          return;
        }
      }
      // a CSO/ZSO compressed ISO, an ECM image, a PS1 PBP's disc, or a decoded audio track
      if (inp.ciso || inp.ecm || inp.pbp || inp.audio) {
        var label = inp.blob.name || inp.name;
        try {
          bs = inp.ciso ? new CisoStore(bs, 0, label)
            : inp.pbp ? new PbpStore(bs, inp.pbp, label)
            : inp.audio ? new AudioStore(bs, label)
            : new EcmStore(bs, label);
        } catch (e) {
          await dropStages();
          await backing.finalize(false);
          postMessage({ type: 'done', code: -1, error: '"' + label + '" could not be read as ' + (inp.ciso ? 'a compressed ISO' : inp.pbp ? 'a PS1 PBP file' : inp.audio ? 'an audio track' : 'an ECM image') + ': ' + (e && e.message || e), outputs: [] });
          return;
        }
      }
    }
    storeByName[inp.name] = bs;
    allStores.push({ name: inp.name, store: bs });
    if (!inp.hidden) inStores.push({ name: inp.name, store: bs });
  }

  try {
    M = coordM;
    allStores.forEach(function (st) { if (st.store.setModule) st.store.setModule(M); });
    backing.M = M;
    M.outFull = sinkFull; // wasm_out_full: chdman pauses while a folder is behind
    M.FS.mount(coordCHDFS, { files: inStores }, '/in');
    M.FS.mount(coordCHDFS, { files: outFiles, backing: backing }, '/out');
    M.FS.chdir('/out');
  } catch (e) {
    unmountFS(M);
    freeStores();
    await backing.finalize(false);
    await dropStages();
    postMessage({ type: 'done', code: -1, error: curAborted || errText(e), outputs: [], aborted: !!curAborted });
    return;
  }

  if (msg.ports && msg.ports.length) setupParallel(M, msg.ports, msg);
  var ckpt = await setupCheckpoint(M, backing, msg);
  activeBacking = backing;

  var started = performance.now(), code;
  metrics.start = started;
  try {
    code = await runChdman(M, msg.args);
    metrics.engineMs = performance.now() - started;
    // the job worker's own work: all but its waits, in which it still handled the helpers' answers
    metrics.jobMs = metrics.engineMs - metrics.waitMs + metrics.replyMs;
    metrics.helperMs = metrics.helperMs.map(Math.round);
    delete metrics.waitMs; delete metrics.replyMs;
    M._fflush(0);
  } catch (e) {
    out.flush(); err.flush();
    unmountFS(M);
    freeStores();
    activeBacking = null;
    if (ckpt) await ckpt.close(true);
    await backing.finalize(false);
    await dropStages();
    postMessage({ type: 'done', code: -1, error: curAborted || String(e && e.message || e), outputs: [], ms: performance.now() - started, aborted: !!curAborted, memBytes: M ? M.HEAPU8.buffer.byteLength : 0 });
    return;
  }
  out.flush(); err.flush();
  unmountFS(M);
  freeStores();
  activeBacking = null;
  // A stopped worker can finish synchronous wasm before termination takes effect.
  // Keep the checkpoint until the page has recorded the completed OPFS outputs.
  if (ckpt) await ckpt.close(code !== 0);
  var flushAt = performance.now();
  var flushError = code === 0 ? backing.flush() : null;
  if (flushError) {
    await backing.finalize(false, !!ckpt && metrics.checkpoints > 0);
    await dropStages();
    postMessage({ type: 'done', code: -1, error: flushError, prefixKept: !!ckpt && metrics.checkpoints > 0, outputs: [], ms: performance.now() - started, aborted: !!curAborted, memBytes: M ? M.HEAPU8.buffer.byteLength : 0 });
    return;
  }
  var outputs = await backing.finalize(code === 0);
  await dropStages();
  metrics.flushMs = performance.now() - flushAt;
  delete metrics.start; delete metrics.lastUpdate;
  postMessage({ type: 'done', code: code, outputs: outputs, metrics: metrics, flushFailed: !!backing.flushFailed, ms: performance.now() - started, aborted: !!curAborted, memBytes: M ? M.HEAPU8.buffer.byteLength : 0 },
    []);
}

