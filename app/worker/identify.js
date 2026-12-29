/* ---------------- game identification helpers ---------------- */

// Opens a CHD to read sectors from, for the page's identification: answers 'read' (id, track, lba) with 2,048 bytes
// of user data, until 'reader-close', after which this worker can do something else. The first answer has what the
// card shows of a CHD, too, as chdman's info would. msg.ciso: a CSO/ZSO compressed ISO instead, read like a DVD CHD;
// msg.ecm: ECM, PBP, audio and strided images, read as they decode
var reader = null; // { read(m): the bytes or null, close() }
async function runReader(msg) {
  var M = await jobEngine(msg);
  closeReader();
  var ready = msg.ciso ? openCisoReader(M, msg) : msg.ecm ? openEcmReader(M, msg) : openChdReader(M, msg);
  postMessage(Object.assign({ type: 'reader-ready', kind: 2, tracks: [], logical: 0 }, ready));
}
function closeReader() {
  var r = reader;
  reader = null;
  if (r) r.close();
}
function readerMessage(m) {
  if (m.type === 'reader-close') {
    closeReader();
    postMessage({ type: 'reader-closed', memBytes: coordM ? coordM.HEAPU8.byteLength : 0 });
    return;
  }
  var data = null;
  try { data = reader && reader.read(m); } catch (err) { /* unreadable: null */ }
  postMessage({ type: 'sector', id: m.id, data: data });
}
function openChdReader(M, msg) {
  M.FS.mount(coordCHDFS, { files: [{ name: msg.name, store: new BlobStore(msg.blob) }].concat(msg.parent ? [{ name: 'parent.chd', store: new BlobStore(msg.parent) }] : []) }, '/in');
  var path = M.stringToNewUTF8('/in/' + msg.name), parent = msg.parent ? M.stringToNewUTF8('/in/parent.chd') : 0;
  var kind = M._wasm_probe_open(path, parent), info = wasmAlloc(M, 44), buf = wasmAlloc(M, 2048), tracks = [], q = info >>> 2;
  M._free(path);
  if (parent) M._free(parent);
  reader = {
    read: function (m) { return M._wasm_probe_read(m.track | 0, m.lba >>> 0, buf) === 0 ? M.HEAPU8.slice(buf, buf + 2048) : null; },
    close: function () {
      M._wasm_probe_close();
      M._free(buf);
      M.FS.unmount('/in');
    }
  };
  for (var t = 0, n = kind === 1 ? M._wasm_probe_tracks() : 0; t < n; t++) {
    M._wasm_probe_track_info(t, info);
    var h = M.HEAPU32;
    tracks.push({ type: h[q], frames: h[q + 1], pregap: h[q + 2], datasize: h[q + 3], gdrom: !!h[q + 4],
      subtype: h[q + 5], hasSubcode: h[q + 5] === 0 || h[q + 5] === 1, postgap: h[q + 6], padframes: h[q + 7], pgdatasize: h[q + 8], logframeofs: h[q + 9], stored: h[q + 10] });
  }
  var inspect = kind > 0 && M._wasm_chd_inspect(info) === 0 ? inspectChd(M, M.HEAPU32.slice(q, q + 10)) : null, error = '';
  M._free(info);
  if (!inspect) for (var at = M._wasm_probe_error(), end = M.HEAPU8.indexOf(0, at); at < end; at++) error += String.fromCharCode(M.HEAPU8[at]);
  return { kind: kind, tracks: tracks, logical: M._wasm_probe_logical(), inspect: inspect, error: error };
}
// h: wasm_chd_inspect's numbers
function inspectChd(M, h) {
  var tagStr = function (v) { return v ? String.fromCharCode(v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255) : ''; };
  var shas = wasmAlloc(M, 60), tags = wasmAlloc(M, 256 * 4), found = M._wasm_chd_sha1(shas) === 0;
  var hex = function (at) {
    var s = '';
    for (var k = 0; found && k < 20; k++) s += ('0' + M.HEAPU8[shas + at + k].toString(16)).slice(-2);
    return /^0+$/.test(s) ? '' : s;
  };
  var count = Math.min(256, Math.max(0, M._wasm_chd_metadata_list(tags, 256)));
  var out = { version: h[0], hunkbytes: h[1], hunkcount: h[2], unitbytes: h[3], comps: Array.from(h.slice(4, 8)).filter(Boolean).map(tagStr),
    parentState: h[8], compressed: !!h[9], sha1: hex(0), rawSha1: hex(20), parentSha1: hex(40), tags: Array.from(M.HEAPU32.slice(tags >>> 2, (tags >>> 2) + count), tagStr) };
  M._free(shas);
  M._free(tags);
  return out;
}

function openCisoReader(M, msg) {
  var iso = new CisoStore(new BlobStore(msg.blob), 2048);
  iso.setModule(M);
  reader = {
    read: function (m) {
      var b = new Uint8Array(2048);
      return iso.read(b, m.lba * 2048, 2048) === 2048 ? b : null;
    },
    close: function () { iso.free(); }
  };
  return { logical: iso.sizeV };
}

// the CD images in a job's ECM/PBP/Audio/Stride files (msg.ecm): their sizes (null: not readable, or damaged) and
// what the audio is; then answers 'read' (id, file, pos, len)
function openEcmReader(M, msg) {
  var images = msg.ecm.map(function (it) {
    try {
      var blob = it.blob || it;
      var s = it.pbp ? new PbpStore(new BlobStore(blob), it.pbp, blob.name)
        : it.audio ? new AudioStore(new BlobStore(blob), blob.name)
        : it.stride ? new StrideSliceStore(new BlobStore(blob), it.stride.offset, it.stride.count, it.stride.dataSize, it.stride.stride)
        : new EcmStore(new BlobStore(blob), blob.name);
      if (s.setModule) s.setModule(M);
      return s;
    } catch (e) { return null; }
  });
  reader = {
    read: function (m) {
      var s = images[m.file], n = Math.max(0, Math.min(m.len, s.sizeV - m.pos)), b = new Uint8Array(n);
      return s.read(b, m.pos, n) === n ? b : null;
    },
    close: function () { images.forEach(function (s) { if (s && s.free) s.free(); }); }
  };
  return {
    kind: 3,
    sizes: images.map(function (s) { return s ? s.sizeV : null; }),
    audInfos: images.map(function (s) { return s && s.audInfo ? s.audInfo : null; })
  };
}

// CRC-32 of a byte range of a file (slicing-by-8)
var CRC_T = null;
function crcTables() {
  if (CRC_T) return CRC_T;
  CRC_T = new Int32Array(256 * 8);
  for (var n = 0; n < 256; n++) {
    var c = n;
    for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    CRC_T[n] = c;
  }
  for (n = 0; n < 256; n++) {
    c = CRC_T[n];
    for (k = 1; k < 8; k++) { c = CRC_T[c & 255] ^ (c >>> 8); CRC_T[k * 256 + n] = c; }
  }
  return CRC_T;
}
function crcUpdate(crc, b) {
  var T = crcTables(), i = 0, n = b.length;
  var t0 = 0, t1 = 256, t2 = 512, t3 = 768, t4 = 1024, t5 = 1280, t6 = 1536, t7 = 1792;
  for (; i + 8 <= n; i += 8) {
    var a = (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) ^ crc;
    crc = T[t7 + (a & 255)] ^ T[t6 + ((a >>> 8) & 255)] ^ T[t5 + ((a >>> 16) & 255)] ^ T[t4 + (a >>> 24)] ^
      T[t3 + b[i + 4]] ^ T[t2 + b[i + 5]] ^ T[t1 + b[i + 6]] ^ T[t0 + b[i + 7]];
  }
  for (; i < n; i++) crc = T[(crc ^ b[i]) & 255] ^ (crc >>> 8);
  return crc;
}
async function runCrc(msg) {
  if (msg.debugSlow) await new Promise(function (r) { setTimeout(r, msg.debugSlow); }); // testing: a long checksum
  var blob = msg.blob, start = msg.start || 0, end = msg.end != null ? msg.end : blob.size;
  var step = 8 << 20, r = getReader(), last = 0;
  // zlib's crc32 in WebAssembly is several times faster than the JavaScript loop below it
  var M = null, buf = 0, iso = null;
  if (msg.wasmModule || msg.wasmBytes) {
    try {
      await loadModule(msg);
      M = await instantiate({});
      if (typeof M._crc32 === 'function' && (buf = M._malloc(step))) { /* the module's crc32 */ } else M = null;
    } catch (e) { M = null; }
  }
  // msg.ciso/ecm/pbp/audio/stride: checksum of the decoded/sliced image
  if (msg.ciso || msg.ecm || msg.pbp || msg.audio || msg.stride) {
    if (!M && !msg.stride) throw new Error('cannot decompress');
    iso = msg.ciso ? new CisoStore(new BlobStore(blob), 0, blob.name)
      : msg.pbp ? new PbpStore(new BlobStore(blob), msg.pbp, blob.name)
      : msg.audio ? new AudioStore(new BlobStore(blob), blob.name)
      : msg.stride ? new StrideSliceStore(new BlobStore(blob), msg.stride.offset, msg.stride.count, msg.stride.dataSize, msg.stride.stride)
      : new EcmStore(new BlobStore(blob), blob.name);
    if (iso.setModule) iso.setModule(M);
    if (msg.end == null) end = iso.sizeV;
  }
  var crc = M ? 0 : -1;
  try {
    for (var pos = start; pos < end; pos += step) {
      var n = Math.min(end, pos + step) - pos;
      if (iso) {
        if (M) {
          if (iso.read(M.HEAPU8.subarray(buf, buf + n), pos, n) !== n) throw new Error('truncated image');
          crc = M._crc32(crc, buf, n) >>> 0;
        } else {
          var tmp = new Uint8Array(n);
          if (iso.read(tmp, pos, n) !== n) throw new Error('truncated image');
          crc = crcUpdate(crc, tmp);
        }
      } else {
        var chunk = new Uint8Array(r.readAsArrayBuffer(blob.slice(pos, pos + n)));
        if (chunk.length !== n) throw new Error('truncated image');
        if (M) { M.HEAPU8.set(chunk, buf); crc = M._crc32(crc, buf, chunk.length) >>> 0; }
        else crc = crcUpdate(crc, chunk);
      }
      var now = Date.now();
      if (now - last > 250) { last = now; postMessage({ type: 'crc-progress', done: pos - start, total: end - start }); }
    }
    crc = M ? crc >>> 0 : (crc ^ -1) >>> 0;
    postMessage({ type: 'crc', crc: ('00000000' + crc.toString(16).toUpperCase()).slice(-8) });
  } finally {
    if (iso && iso.free) iso.free();
    if (M && buf) M._free(buf);
  }
}

