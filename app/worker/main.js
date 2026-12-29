self.addEventListener('error', function (e) {
  if (e && e.error && e.error.name === 'ExitStatus') { e.preventDefault(); }
});
self.addEventListener('unhandledrejection', function (e) {
  if (e && e.reason && e.reason.name === 'ExitStatus') { e.preventDefault(); }
});

self.onmessage = function (e) {
  var msg = e.data;
  if (msg.type === 'record-result') {
    recordResult(msg).then(function (ok) { postMessage({ type: 'recorded', ok: ok }); });
    return;
  }
  if (msg.type === 'stage-chunk' && stageWaiter) {
    try {
      // each piece where the last one ended (missing bytes would read as zeros)
      if (msg.pos !== stageWaiter.at) throw new Error('a piece of the file is missing');
      stageWaiter.dst.write(new Uint8Array(msg.data), msg.pos);
      stageWaiter.at = msg.pos + msg.data.byteLength;
      stageWaiter.onChunk(stageWaiter.at);
      postMessage({ type: 'stage-ack' });
    } catch (err) { stageWaiter.reject(err && typeof err.errno === 'number' ? err : new Error('could not store the copy (' + (err && err.name || err) + ')')); }
    return;
  }
  if (msg.type === 's-ack') { sinkAck(msg.bytes); return; }
  if (msg.type === 'stage-end' && stageWaiter) {
    if (stageWaiter.at < stageWaiter.size) stageWaiter.reject(new Error('could not store the copy (the page sent only ' + stageWaiter.at + ' of its ' + stageWaiter.size + ' bytes)'));
    else stageWaiter.resolve();
    return;
  }
  if (msg.type === 'stage-fail' && stageWaiter) { stageWaiter.reject(new Error(msg.message)); return; }
  if (msg.type === 'read' || msg.type === 'reader-close') { readerMessage(msg); return; }
  if (msg.type === 'stop') { stopWorker(); return; }
  if (msg.type === 'attach') { attachHelper(msg); return; }
  if (msg.type === 'detach') { attachHelper({ port: null }); return; }
  if (msg.type === 'visibility') {
    jobHidden = !!msg.hidden; visibilityEpoch++;
    ckptUrgent = jobHidden;
    if (msg.hidden && activeBacking && activeBacking.flush) { try { activeBacking.flush(); } catch (err) { /* ignore */ } }
    return;
  }
  if (msg.type === 'throttle') {
    activeLimit = msg.max;
    if (coordM && coordM.setThrottle) coordM.setThrottle(msg.max);
    return;
  }
  if (msg.type === 'unzip') { runUnzip(msg).catch(function (err) { postMessage({ type: 'unzip-done', reqId: msg.reqId, error: errText(err) }); }); return; }
  if (msg.type === 'un7z') { runUn7z(msg).catch(function (err) { postMessage({ type: 'un7z-done', reqId: msg.reqId, error: errText(err) }); }); return; }
  if (msg.type === 'crc') { runCrc(msg).catch(function (err) { postMessage({ type: 'fatal', message: errText(err) }); }); return; }
  jobHidden = !!msg.hidden;
  activeLimit = msg.maxActive || 0;
  metrics = { binary: !!msg.binaryProgress, batches: (msg.ports || []).map(function () { return 0; }), oldestMs: 0,
    helperMs: (msg.ports || []).map(function () { return 0; }), waitMs: 0, replyMs: 0, hashMs: 0,
    helperHeap: [], returnedBytes: 0, storedBytes: 0, stageMs: 0, checkpointMs: 0, checkpoints: 0, peakAhead: 0, updates: 0 };
  // (these two don't start the engine, and seldom look at their messages: Engine.stop needn't wait)
  if (msg.type === 'xiso-repack' || msg.type === 'cdi-extract') postMessage({ type: 'wasm-ready' });
  var p = msg.type === 'helper' ? runHelper(msg)
    : msg.type === 'run' ? runJob(msg)
    : msg.type === 'ciso-write' ? runCisoWrite(msg)
    : msg.type === 'xiso-repack' ? runXisoRepack(msg)
    : msg.type === 'cdi-extract' ? runCdiExtract(msg)
    : msg.type === 'reader' ? runReader(msg)
    : null;
  if (p) p.catch(function (err) { postMessage({ type: 'fatal', message: err && typeof err.errno === 'number' ? errText(err) : String(err && err.stack || err && err.message || err) }); });
};
