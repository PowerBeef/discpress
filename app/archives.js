/* ============================================================
   .zip and .7z archives
   An archive's files join the list as if picked one by one (their paths inside it, under its name), and its
   directory tells their names, sizes and CRC-32s. Only what the page must have whole is unpacked at once
   (UNPACK_FIRST). A disc image is a PackedFile, which stands in for its File: the page reads the sectors that
   tell the game from it, unpacked from its start. Its job unpacks it when it starts and deletes it when the
   result is saved (Unpacked), so 100 archives take the space of two discs, not of 100.
   Files go to private storage (chdman-unzip/<visit>, like results, cleared once the visit is over), else into
   memory up to UNZIP_MEM_MAX, and their CRC-32 must be the archive's. What a zip stores uncompressed is read in
   place, and checked before it is converted. Other methods and encrypted files are refused.
   ============================================================ */
var UNZIP_MEM_MAX = Math.min(1024, device.budget) * 1048576;
var ZIP_METHODS = { 1: 'Shrink', 6: 'Implode', 9: 'Deflate64', 12: 'BZIP2', 14: 'LZMA', 93: 'Zstandard', 95: 'XZ', 98: 'PPMd' };
// text, and the formats that a worker opens to tell what they hold
var UNPACK_FIRST = /^(cue|gdi|toc|ccd|ins|mds|sbi|lsd|dat|xml|chd|pbp|ecm|cso|zso|mdf|cdi|nrg|avi|wav|flac|aif|aiff|aifc|ogg|mp3)$/;
var SMALL_FILE = 1 << 20; // unpacked into memory
async function zipBytes(file, at, n) { return new Uint8Array(await file.slice(at, at + n).arrayBuffer()); }
// the zip's files: [{name, method, csize, usize, crc, local, time, encrypted}], or throws with the reason
async function zipDirectory(file) {
  var tailLen = Math.min(file.size, 65557), tail = await zipBytes(file, file.size - tailLen, tailLen), e = -1;
  for (var i = tail.length - 22; i >= 0; i--) if (le32(tail, i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('it is not a zip archive, or it is damaged');
  var count = le16(tail, e + 10), cdSize = le32(tail, e + 12), cdAt = le32(tail, e + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdAt === 0xffffffff) {
    // zip64: its locator sits just before the end record
    var loc = e - 20;
    if (loc < 0 || le32(tail, loc) !== 0x07064b50) throw new Error('its zip64 directory is missing');
    var z = await zipBytes(file, le64(tail, loc + 8), 56);
    if (le32(z, 0) !== 0x06064b50) throw new Error('its zip64 directory is damaged');
    count = le64(z, 32); cdSize = le64(z, 40); cdAt = le64(z, 48);
  }
  if (cdSize > 64 << 20 || cdAt + cdSize > file.size) throw new Error('its directory is damaged');
  var cd = await zipBytes(file, cdAt, cdSize), out = [], p = 0;
  for (var k = 0; k < count; k++) {
    if (p + 46 > cd.length || le32(cd, p) !== 0x02014b50) throw new Error('its directory is damaged');
    var flags = le16(cd, p + 8), nl = le16(cd, p + 28), xl = le16(cd, p + 30), cl = le16(cd, p + 32);
    var ent = { method: le16(cd, p + 10), crc: le32(cd, p + 16), csize: le32(cd, p + 20), usize: le32(cd, p + 24), local: le32(cd, p + 42), encrypted: !!(flags & 1) };
    var raw = cd.subarray(p + 46, p + 46 + nl), name = null;
    // extras: zip64 sizes and offset (only the fields that overflowed, in this order); Info-ZIP's UTF-8 name
    for (var x = p + 46 + nl, xe = x + xl; x + 4 <= xe;) {
      var id = le16(cd, x), len = le16(cd, x + 2), d = x + 4;
      if (id === 1) {
        if (ent.usize === 0xffffffff) { ent.usize = le64(cd, d); d += 8; }
        if (ent.csize === 0xffffffff) { ent.csize = le64(cd, d); d += 8; }
        if (ent.local === 0xffffffff) { ent.local = le64(cd, d); d += 8; }
      } else if (id === 0x7075 && len > 5) {
        try { name = new TextDecoder('utf-8', { fatal: true }).decode(cd.subarray(x + 9, x + 4 + len)); } catch (err) { /* keep the other */ }
      }
      x += 4 + len;
    }
    if (name === null) {
      try { name = new TextDecoder('utf-8', { fatal: !(flags & 0x800) }).decode(raw); }
      catch (err) { name = new TextDecoder('windows-1252').decode(raw); }
    }
    var tm = le16(cd, p + 12), dt = le16(cd, p + 14);
    ent.time = new Date(1980 + (dt >> 9), ((dt >> 5) & 15) - 1, dt & 31, tm >> 11, (tm >> 5) & 63, (tm & 31) * 2).getTime();
    ent.name = name.replace(/\\/g, '/');
    if (!/\/$/.test(ent.name)) out.push(ent);
    p += 46 + nl + xl + cl;
  }
  return out;
}

/* ---------- a file still in its archive ---------- */
// ent: { size, crc (hex, '': unknown), time, at and csize (a deflated file of a .zip) or z7 (its entry in a .7z) }
function PackedFile(archive, name, ent) {
  this.packed = true;
  this.fromZip = archive;
  this.name = name;
  this.ent = ent;
  this.size = ent.size;
  this.lastModified = ent.time;
  this.windows = new Map(); // what was read lately, in pieces of WINDOW bytes
  this.head = null;         // its first bytes, if something else in the block of a .7z was unpacked
  this.stream = null;
  this.reads = Promise.resolve();
  if (ent.crc) knownCrc(this, ent.crc);
}
PackedFile.WINDOW = 262144;
PackedFile.prototype.toJSON = function () { return this.size; }; // (checkpointSignature)
// as much of a Blob as the page uses
PackedFile.prototype.slice = function (from, to) {
  var self = this;
  from = Math.min(from || 0, this.size);
  to = to == null ? this.size : Math.min(to, this.size);
  return { size: Math.max(0, to - from), arrayBuffer: function () { return self.read(from, Math.max(from, to)).then(function (b) { return b.buffer; }); } };
};
PackedFile.prototype.read = function (from, to) {
  var self = this, p = this.reads.then(function () {
    var file = Unpacked.file(self);
    if (!file) return self.peek(from, to);
    return file.slice(from, to).arrayBuffer().then(function (b) { return new Uint8Array(b); }, function (e) {
      if (Unpacked.file(self) === file) throw e;
      return self.peek(from, to); // (deleted meanwhile)
    });
  });
  this.reads = p.catch(function () { /* the reader's to handle */ });
  return p;
};
PackedFile.prototype.peek = async function (from, to) {
  if (this.head && to <= this.head.length) return this.head.slice(from, to);
  if (to - from > PackedFile.WINDOW) return this.unpack(from, to);
  var out = new Uint8Array(to - from), W = PackedFile.WINDOW * (this.ent.z7 ? 4 : 1); // (each is a pass over the block)
  for (var at = from - from % W; at < to; at += W) {
    var b = this.windows.get(at);
    if (!b) {
      b = await this.unpack(at, Math.min(at + W, this.size));
      if (this.windows.size >= 8) this.windows.delete(this.windows.keys().next().value);
      this.windows.set(at, b);
    }
    out.set(b.subarray(Math.max(0, from - at), to - at), Math.max(0, at - from));
  }
  return out;
};
// its bytes from `from` to `to`, unpacked from its start, or from where the last read of a zip's file ended
PackedFile.prototype.unpack = async function (from, to) {
  if (this.ent.z7) return (await from7z(this.fromZip, [], [{ idx: this.ent.z7.idx, at: from, len: to - from }])).ranges[0];
  var s = this.stream, out = new Uint8Array(to - from), have = 0;
  if (!s || s.pos > from) {
    this.close();
    s = this.stream = { pos: 0, rest: null, reader: this.fromZip.slice(this.ent.at, this.ent.at + this.ent.csize).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader() };
  }
  try {
    while (have < out.length) {
      var b = s.rest, at = from + have - s.pos;
      s.rest = null;
      if (!b) {
        var r = await s.reader.read();
        if (r.done) throw new Error('its data ends early');
        b = r.value;
      }
      var n = Math.max(0, Math.min(b.length - at, out.length - have));
      if (n) out.set(b.subarray(at, at + n), have);
      have += n;
      if (n && at + n < b.length) { s.rest = b.subarray(at + n); s.pos += at + n; } else s.pos += b.length;
    }
  } catch (e) {
    this.close();
    throw new Error(this.name + ' is damaged in the zip: ' + (e && e.message || e));
  }
  return out;
};
PackedFile.prototype.close = function () {
  if (this.stream) this.stream.reader.cancel().catch(function () { /* damaged */ });
  this.stream = null;
};
// what was kept of it to read more of it soon isn't needed any more
PackedFile.prototype.forget = function () {
  var self = this;
  this.reads = this.reads.then(function () { self.close(); self.windows.clear(); self.head = null; });
};
function crcHex(crc) { return ('00000000' + crc.toString(16).toUpperCase()).slice(-8); }
// an archive says what the CRC-32 of a file is, which is checked when the file is unpacked, or before its job uses it
function knownCrc(file, crc) {
  crcCache.set(file, new Map([[crcKey(file), Promise.resolve(crc)]]));
}

/* ---------- unpacking ---------- */
var Unzip = {
  seq: 0,
  fresh: new Set(), // the folders of files being added, which no job has yet
  root: async function () { return (await navigator.storage.getDirectory()).getDirectoryHandle('chdman-unzip', { create: true }); },
  visit: async function () { return (await this.root()).getDirectoryHandle(Store.session); },
  // the files unpacked in visits that are over
  cleanup: async function () {
    var held = await heldLocks(), root, names = [];
    try { root = await this.root(); for await (var n of root.keys()) names.push(n); } catch (e) { return; }
    for (var i = 0; i < names.length; i++) {
      if (names[i] === Store.session) continue;
      var t = parseInt(names[i].slice(1, 9), 36);
      if (held ? held.has('chdman-web-' + names[i]) : t && Date.now() - t < 6 * 3600e3) continue;
      try { await root.removeEntry(names[i], { recursive: true }); } catch (e) { /* in use */ }
    }
  },
  // this visit's unpacked files that no job uses any more
  prune: async function () {
    var used = new Set(this.fresh);
    jobs.forEach(function (j) { jobFiles(j).forEach(function (f) { used.add(f.unzipDir); }); });
    looseFiles.concat(looseSbi).forEach(function (e) { used.add(e.file.unzipDir); });
    Unpacked.changed();
    Unpacked.sets.forEach(function (s) { s.dirs.forEach(function (d) { used.add(d); }); });
    try {
      var dir = await this.visit(), names = [];
      for await (var n of dir.keys()) names.push(n);
      for (var i = 0; i < names.length; i++) if (!used.has(names[i])) { try { await dir.removeEntry(names[i], { recursive: true }); } catch (e) { /* in use */ } }
    } catch (e) { /* nothing unpacked */ }
  },
  // a file of a .zip, unpacked by a worker (runUnzip). ctl: { dirs, cancel } (what it writes, and how to stop it)
  unpack: async function (zip, name, ent, onProgress, ctl) {
    var id = 'u' + (++this.seq), small = ent.size <= SMALL_FILE;
    await Store.ready;
    if (!small) { if (ctl) ctl.dirs.push(id); else this.fresh.add(id); }
    var res = await Engine.unpack('unzip', {
      zip: zip, at: ent.at, csize: ent.csize, usize: ent.size, crc: parseInt(ent.crc, 16),
      baseName: name, session: Store.session, id: id, useOpfs: Store.available && !small,
      memMax: UNZIP_MEM_MAX, sizeLabel: fmtBytes(ent.size), debugUnzipFull: unzipFull()
    }, onProgress, ctl);
    return this.file(name, res.usedOpfs ? id : '', res.blob, ent.time, res.crc);
  },
  // the File of an unpacked file: in private storage (id: its folder there) or in memory
  file: async function (name, id, blob, time, crc) {
    var f = id ? await (await (await (await this.visit()).getDirectoryHandle(id)).getFileHandle(name)).getFile() : new File([blob], name, { lastModified: time });
    f.unzipDir = id;
    knownCrc(f, crc);
    return f;
  }
};
// files (their entries, as op 'list' of runUn7z gives them) of a .7z, unpacked in one pass over their blocks, and
// ranges ([{ idx, at, len }]) of others that it passes: { files: [File], ranges: [bytes] }
async function from7z(archive, files, ranges, onProgress, ctl) {
  await Store.ready;
  var want = files.map(function (f) { return { idx: f.idx, id: 'u' + (++Unzip.seq), mem: f.size <= SMALL_FILE }; });
  want.forEach(function (w) { if (!w.mem) { if (ctl) ctl.dirs.push(w.id); else Unzip.fresh.add(w.id); } });
  var res = await Engine.unpack('un7z', Object.assign({ op: 'unpack', files: want, ranges: ranges, session: Store.session, useOpfs: Store.available, memMax: UNZIP_MEM_MAX, debugUnzipFull: unzipFull() }, about7z(archive)), onProgress, ctl);
  var out = [];
  for (var i = 0; i < files.length; i++) out.push(await Unzip.file(files[i].baseName, res.files[i].stored ? want[i].id : '', res.files[i].blob, archive.lastModified, res.files[i].crc));
  return { files: out, ranges: res.ranges };
}
// tests: storage is full, always, or ('shared') while another disc is unpacked
function unzipFull() { return DEBUG.unzipFull === 'shared' ? Unpacked.sets.length > 1 : !!DEBUG.unzipFull; }
function about7z(archive) {
  return { blob: archive, name: archive.name, maxDicBytes: Math.min(isIOS ? 128 : 256, device.budget / 4) * 1048576 };
}

// The files that jobs have unpacked, in sets: a job's, with those of other jobs in the same block of a .7z. There are
// two at most: what the running job reads, and what comes next (unpackNext). One that nothing holds makes room for another
var Unpacked = {
  sets: [], waiting: [], removing: Promise.resolve(),
  max: function () { return Store.available ? 2 : 1; },
  file: function (f) {
    var s = this.sets.find(function (x) { return x.files.has(f); });
    return s ? s.files.get(f) : null;
  },
  find: function (files) { return this.sets.find(function (s) { return files.every(function (f) { return s.want.has(f); }); }); },
  room: function () { return this.sets.length < this.max(); },
  // the sets that may go: those nothing holds, the one used longest ago first, then those only unpacked ahead
  spare: function () {
    return this.sets.filter(function (s) { return s.holds === s.ahead; }).sort(function (a, b) { return a.holds - b.holds || a.used - b.used; });
  },
  // a hold on these PackedFiles: ready once they are unpacked, until release(). ahead: for a job that isn't started
  hold: function (files, onProgress, ahead) {
    var self = this, h = { set: null, over: false, ready: null, release: function () {
      if (h.over) return;
      h.over = true;
      if (h.set) {
        h.set.used = performance.now();
        // (nobody waits for it now: stop unpacking)
        if (ahead) h.set.ahead--;
        if (!--h.set.holds && h.set.filling) self.remove(h.set);
      }
      self.changed();
    } };
    h.ready = (async function () {
      while (!h.over) {
        var set = self.find(files);
        if (!set && !self.room()) {
          var old = self.spare()[0];
          if (old) self.remove(old);
        }
        if (!set && self.room()) set = self.fill(files);
        if (set) {
          h.set = set;
          set.holds++;
          if (ahead) set.ahead++;
          if (onProgress) set.tell.push(onProgress);
          return set.ready;
        }
        await new Promise(function (go) { self.waiting.push(go); });
      }
    })();
    h.ready.catch(function () { /* its holder's to handle */ });
    return h;
  },
  add: function (files) {
    var set = { want: new Set(files), files: new Map(), dirs: [], holds: 0, ahead: 0, used: 0, tell: [], filling: true, cancel: null, gone: false, ready: Promise.resolve() };
    this.sets.push(set);
    return set;
  },
  fill: function (files) {
    var self = this, all = new Set(files);
    // with them, what their job has, and what jobs still need of the same blocks: unpacking those again would take as long
    jobs.forEach(function (j) {
      var own = packedFiles(j);
      if (own.some(function (f) { return files.indexOf(f) >= 0; })) own.forEach(function (f) { all.add(f); });
    });
    jobs.forEach(function (j) {
      if (/^(done|error)$/.test(j.state)) return;
      packedFiles(j).forEach(function (o) { if (o.ent.z7 && files.some(function (f) { return f.ent.z7 && o.fromZip === f.fromZip && o.ent.z7.block === f.ent.z7.block; })) all.add(o); });
    });
    var set = this.add(Array.from(all));
    set.ready = this.unpack(set).catch(function (e) {
      // no space: others that can go do, and it is tried once more
      var spare = self.spare().filter(function (s) { return s !== set; });
      if (set.gone || set.holds === set.ahead || !spare.length || !/storage is full/.test(e.message)) throw e;
      spare.forEach(function (s) { self.remove(s); });
      self.erase(set.dirs);
      set.dirs = [];
      set.files.clear();
      return self.unpack(set);
    }).then(function () { set.filling = false; }, function (e) {
      if (set.gone) self.erase(set.dirs.slice()); // (what was written since it was stopped)
      else self.remove(set);
      throw e;
    });
    set.ready.catch(function () { /* the holders' to handle */ });
    return set;
  },
  unpack: async function (set) {
    var files = Array.from(set.want), total = files.reduce(function (n, f) { return n + f.size; }, 0), before = 0;
    var tell = function (n) { set.tell.forEach(function (fn) { fn(total ? Math.min(1, (before + n) / total) : 1); }); };
    var parts = [], by7z = new Map();
    files.forEach(function (f) {
      if (!f.ent.z7) parts.push([f]);
      else if (by7z.has(f.fromZip)) by7z.get(f.fromZip).push(f);
      else { var l = [f]; by7z.set(f.fromZip, l); parts.push(l); }
    });
    await this.removing; // (their space may be needed)
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i], got;
      if (set.gone) break;
      if (part[0].ent.z7) {
        got = (await from7z(part[0].fromZip, part.map(function (f) { return f.ent.z7; }), [], function (done, of) { tell(done / of * part.reduce(function (n, f) { return n + f.size; }, 0)); }, set)).files;
      } else got = [await Unzip.unpack(part[0].fromZip, part[0].name, part[0].ent, tell, set)];
      part.forEach(function (f, k) { set.files.set(f, got[k]); before += f.size; });
    }
    if (set.gone) throw Object.assign(new Error('stopped'), { canceled: true });
  },
  remove: function (set) {
    if (set.gone) return;
    set.gone = true;
    this.sets = this.sets.filter(function (s) { return s !== set; });
    if (set.filling && set.cancel) set.cancel();
    this.erase(set.dirs.slice());
  },
  erase: function (dirs) {
    if (!dirs.length || !Store.available) return;
    this.removing = this.removing.then(async function () {
      try {
        var visit = await Unzip.visit();
        for (var i = 0; i < dirs.length; i++) {
          // (a worker just stopped may hold its file a little longer)
          for (var n = 0; n < 5; n++) {
            try { await visit.removeEntry(dirs[i], { recursive: true }); break; }
            catch (e) { if (e.name === 'NotFoundError') break; await sleep(100); }
          }
        }
      } catch (e) { /* nothing there */ }
    });
  },
  // files were added, with those unpacked on the way to a cue sheet (un7zEntries)
  added: function () {
    this.sets.forEach(function (s) { if (s.adding) { s.adding = false; s.holds--; s.used = performance.now(); } });
    Unzip.fresh.clear();
    this.changed();
  },
  changed: function () {
    this.tidy();
    this.waiting.splice(0).forEach(function (go) { go(); });
    unpackNext();
  },
  // deletes what no job needs any more
  tidy: function () {
    var self = this, needed = new Set();
    jobs.forEach(function (j) { if (j.state !== 'done') jobFiles(j).forEach(function (f) { needed.add(f); }); });
    this.sets.slice().forEach(function (s) {
      if (s.adding || (s.holds && !s.filling)) return;
      var over = Array.from(s.want).filter(function (f) { return !needed.has(f); });
      if (over.length === s.want.size) { self.remove(s); return; }
      if (s.filling) return;
      var dirs = over.map(function (f) { var d = s.files.get(f).unzipDir; s.want.delete(f); s.files.delete(f); return d; }).filter(Boolean);
      s.dirs = s.dirs.filter(function (d) { return dirs.indexOf(d) < 0; });
      self.erase(dirs);
    });
  }
};
// every file a job has
function jobFiles(job) {
  return job.files.map(function (f) { return f.file; }).concat(job.descFile || [], job.subFile || [], job.sbi ? job.sbi.file : []);
}
function packedFiles(job) { return jobFiles(job).filter(function (f) { return f.packed; }); }
// whether its files are in an archive, and it hasn't been started
function stillPacked(job) {
  return /^(ready|canceled)$/.test(job.state) && packedFiles(job).some(function (f) { return !Unpacked.file(f); });
}
// the files that a started job reads, unpacked (job.unpacked holds them until it ends) and checked
async function unpackForJob(job, onProgress) {
  var packed = packedFiles(job);
  if (packed.length && !job.unpacked) job.unpacked = Unpacked.hold(packed, onProgress);
  if (job.unpacked) await job.unpacked.ready;
  var stored = jobFiles(job).filter(function (f) { return f.zipCrc; }), total = stored.reduce(function (n, f) { return n + f.size; }, 0), before = 0;
  for (var i = 0; i < stored.length && !job.aborted; i++) {
    var f = stored[i], crc = await crcOf(f, 0, f.size, function (p) { onProgress((before + p * f.size) / total, 'Checking'); });
    if (crc !== f.zipCrc) throw new Error(f.name + ' is damaged in the zip: its checksum doesn\u2019t match');
    f.zipCrc = '';
    before += f.size;
  }
}
// The files of the job that comes next are unpacked while another runs, or while nothing does, so that it starts at once
var nextTimer = 0;
function unpackNext() {
  if (!nextTimer) nextTimer = setTimeout(function () { nextTimer = 0; prepareNext(); }, 0);
}
async function prepareNext() {
  if (!Store.available || identBusy || identQueue.length || Tuning.running || Unpacked.waiting.length) return;
  var job = queue[0] || (current ? null : jobs.find(function (j) { return j.state === 'ready' && j.kind === 'create'; }));
  if (!job || job.unpackFailed) return;
  var files = packedFiles(job);
  var can = function () { return files.length && !Unpacked.find(files) && (Unpacked.room() || Unpacked.sets.some(function (s) { return !s.holds; })); };
  if (!can()) return;
  if (current) {
    // (not in the space that the running job's results need)
    var est = await Store.estimate();
    if (est && est.quota && est.quota - est.usage < 1.2 * (files.reduce(function (n, f) { return n + f.size; }, 0) + jobImageBytes(current))) return;
    if (queue[0] !== job || !can()) return;
  }
  var h = Unpacked.hold(files, null, true);
  h.ready.then(function () {
    if (!stillPacked(job) && job.state === 'ready') returnChecksums(job);
    h.release();
  }, function (e) {
    if (!e.canceled) job.unpackFailed = true; // (its card says so when it starts)
    h.release();
  });
}
// the inputs of a run, with the unpacked files in place of the packed ones
function unpackedInputs(inputs) {
  return inputs.map(function (i) { return i.blob && i.blob.packed ? Object.assign({}, i, { blob: Unpacked.file(i.blob) }) : i; });
}

/* ---------- reading an archive ---------- */
// what the page would ignore anyway isn't unpacked. A CloneCD / DiscImageCreator / redumper subchannel file (.sub
// or .subcode) goes with its descriptor (PS1 LibCrypt data)
function archiveFilter(names) {
  var stems = new Set(names.filter(function (n) { return /\.(ccd|cue|toc|ins)$/i.test(n); }).map(function (n) { return bare(n).toLowerCase(); }));
  function bare(n) { return n.replace(/\.[^.\/]*$/, ''); }
  return function (n) {
    var nm = n.replace(/^.*\//, ''), x = ext(nm);
    return /^\._/.test(nm) || /(^|\/)__MACOSX\//.test(n) || (IGNORE.test(x) && !/^(dat|xml)$/.test(x) && !(/^sub(code)?$/.test(x) && stems.has(bare(n).toLowerCase())));
  };
}
// Archives picked and not read yet. A card stands for them, in place of the start screen: a .7z with a cue sheet can
// take minutes on a phone, and a page that looks as before says that nothing was added
var Opening = {
  total: 0, done: 0, batches: [], el: null, timer: 0, ctl: null, name: '', at: 0,
  isArchive: function (path) { return /^(zip|7z)$/.test(ext(path)); },
  // files are added: what addEntriesNow is to pass to next(), and to give to over() once it is done with them
  expect: function (entries) {
    var batch = { left: entries.filter(function (e) { return Opening.isArchive(e.path); }).length, stopped: false, missed: [] };
    this.total += batch.left;
    this.batches.push(batch);
    this.draw();
    return batch;
  },
  // the next archive of a batch: what stops it ({ cancel, dirs }, see Engine.unpack), or null if the user stopped them all
  next: function (batch, e) {
    batch.left--;
    this.done++;
    this.ctl = null;
    if (batch.stopped) { batch.missed.push(base(e.path)); return null; }
    this.name = base(e.path);
    this.size = e.file.size;
    this.seven = ext(e.path) === '7z';
    this.at = performance.now();
    this.part = 0;
    this.what = 'Opening';
    var written = [];
    this.ctl = { cancel: null, batch: batch, written: written, dirs: { push: function (d) { written.push(d); Unzip.fresh.add(d); } } };
    if (!this.el && !this.timer) this.timer = setTimeout(function () { Opening.timer = 0; Opening.show(); }, 150); // (most take less)
    this.draw();
    return this.ctl;
  },
  // f: how much of the archive that is read now, of n bytes
  progress: function (what, f, n) {
    if (what !== this.what) { this.what = what; this.at = performance.now(); }
    this.part = Math.min(1, f);
    this.bytes = n;
    this.draw();
  },
  stopped: function (ctl) { return !!(ctl && ctl.batch.stopped); },
  cancel: function () {
    this.batches.forEach(function (b) { b.stopped = true; });
    var ctl = this.ctl;
    if (!ctl) return;
    if (ctl.cancel) ctl.cancel();
    if (ctl.file) abortChecksums([ctl.file]);
  },
  over: function (batch) {
    this.done += batch.left; // (it failed)
    this.batches = this.batches.filter(function (b) { return b !== batch; });
    this.ctl = null;
    if (batch.missed.length) toast('Stopped. \u201c' + batch.missed[0] + '\u201d' + (batch.missed.length > 1 ? ' and ' + plural(batch.missed.length - 1, 'more archive', 'more archives') + ' weren\u2019t added.' : ' wasn\u2019t added.'));
    if (this.done < this.total) return;
    this.total = this.done = 0;
    clearTimeout(this.timer);
    this.timer = 0;
    if (this.el) {
      this.el.remove();
      this.el = null;
      updateTabCount();
      releaseWake();
    }
  },
  show: function () {
    var self = this;
    this.el = el('section', { class: 'job', id: 'opening', 'data-state': 'running', 'aria-label': 'Opening archives' },
      el('div', { class: 'job-head' }, el('div', { class: 'badge' }), el('div', { class: 'job-title' }, el('h3'), el('p', { class: 'sub' }))),
      el('div', { class: 'job-body' },
        el('div', { class: 'prog' }, el('div', { class: 'bar', role: 'progressbar', 'aria-label': 'Progress', 'aria-valuemin': '0', 'aria-valuemax': '100' }, el('i')), el('div', { class: 'ptext' })),
        el('p', { class: 'opening-hint' })),
      el('div', { class: 'job-foot' }, el('button', { class: 'btn danger sm fit', onclick: function () { self.cancel(); } }, 'Cancel')));
    $('#queueTools').before(this.el);
    updateTabCount();
    acquireWake(); // (a phone that turns its screen off stops the page)
    this.draw();
    announce('Opening ' + this.name);
    if (this.el.scrollIntoView) this.el.scrollIntoView({ behavior: scrollBehavior(), block: 'nearest' });
  },
  draw: function () {
    if (!this.el || !this.name) return;
    var card = this.el, bar = card.querySelector('.bar'), text = card.querySelector('.ptext'), f = this.part, s = (performance.now() - this.at) / 1000;
    var pct = Math.floor(100 * f), label = f ? this.what + ' ' + pct + '%' : 'Opening\u2026';
    card.querySelector('.badge').textContent = this.seven ? '7z' : 'ZIP';
    card.querySelector('h3').textContent = this.name;
    card.querySelector('.sub').textContent = (this.total > 1 ? 'Archive ' + this.done + ' of ' + this.total : this.seven ? '7z archive' : 'Zip archive') + ' \u00b7 ' + fmtBytes(this.size);
    card.querySelector('.opening-hint').textContent = (this.total > 1 ? 'The games appear here once every archive is open.' : 'The game appears here once this is done.') + ' Keep this page open.';
    bar.classList.toggle('indet', !f);
    bar.firstChild.style.width = f ? 100 * f + '%' : '';
    if (f) bar.setAttribute('aria-valuenow', pct); else bar.removeAttribute('aria-valuenow');
    bar.setAttribute('aria-valuetext', label);
    text.replaceChildren(el('b', null, label));
    if (f && this.bytes) text.append(el('span', null, fmtBytes(f * this.bytes) + ' of ' + fmtBytes(this.bytes)));
    if (f > 0.01 && f < 1 && s > 2) text.append(el('span', null, fmtDur(s * (1 - f) / f) + ' left'));
  }
};
// a picked .zip's files as picked files ({file, path}), and the reasons some couldn't be read
async function zipEntries(e, ctl) {
  var zip = e.file, out = [], problems = [], skipped = [], list, total = 0, before = 0;
  await Store.ready;
  try { list = await zipDirectory(zip); }
  catch (err) { return { entries: [], problems: ['This zip can\u2019t be read: ' + err.message + '.'], skipped: [] }; }
  var ignored = archiveFilter(list.map(function (z) { return z.name; }));
  list.forEach(function (z) { if (UNPACK_FIRST.test(ext(z.name)) && !ignored(z.name)) total += z.usize; });
  for (var i = 0; i < list.length && !Opening.stopped(ctl); i++) {
    var z = list[i], nm = z.name.replace(/^.*\//, ''), first = UNPACK_FIRST.test(ext(nm)), file;
    if (ignored(z.name)) { skipped.push(nm); continue; }
    if (z.encrypted) { problems.push(nm + ' is encrypted.'); continue; }
    if (z.method !== 0 && z.method !== 8) { problems.push(nm + ' uses ' + (ZIP_METHODS[z.method] || 'method ' + z.method) + ' compression, which can\u2019t be read here. Re-zip it with ordinary (Deflate) compression, or unzip it first.'); continue; }
    var head;
    try { head = await zipBytes(zip, z.local, 30); } catch (err) { problems.push(nm + ' can\u2019t be read.'); continue; }
    if (le32(head, 0) !== 0x04034b50) { problems.push(nm + ' is damaged in the zip.'); continue; }
    var ent = { at: z.local + 30 + le16(head, 26) + le16(head, 28), csize: z.csize, size: z.usize, crc: crcHex(z.crc), time: z.time };
    var progress = function (f) { if (first && total) Opening.progress('Unpacking', (before + f * z.usize) / total, total); };
    if (ent.at + z.csize > zip.size) { problems.push(nm + ' is cut short in the zip.'); continue; }
    if (z.method === 0) {
      file = new File([zip.slice(ent.at, ent.at + z.usize)], nm, { lastModified: z.time });
      if (first) {
        ctl.file = file;
        try {
          if (await crcCached(file, 0, file.size, progress) !== ent.crc) { problems.push(nm + ' is damaged in the zip: its checksum doesn\u2019t match.'); continue; }
        } catch (err) { problems.push(nm + ' can\u2019t be read.'); continue; }
        finally { before += z.usize; }
      } else {
        knownCrc(file, ent.crc);
        file.zipCrc = ent.crc; // (unpackForJob checks it)
      }
    } else if (typeof DecompressionStream !== 'function') { problems.push(nm + ' is compressed, and this browser can\u2019t unpack it. Unzip it first.'); continue; }
    else if (first) {
      try { file = await Unzip.unpack(zip, nm, ent, function (n) { progress(z.usize ? n / z.usize : 1); }, ctl); }
      catch (err) { problems.push(err.message); continue; }
      finally { before += z.usize; }
    } else if (!Store.available && z.usize > UNZIP_MEM_MAX) { problems.push(nm + ' is too large (' + fmtBytes(z.usize) + ') to unpack in this browser. Unzip it first, or use a browser with private storage (Discpress online).'); continue; }
    else file = new PackedFile(zip, nm, ent);
    out.push({ file: file, path: e.path + '/' + z.name });
  }
  return { entries: out, problems: problems, skipped: skipped };
}

// the same for a .7z
var KEEP_FROM = 32 << 20; // bytes of images on the way
async function un7zEntries(e, ctl) {
  var archive = e.file, out = [], skipped = [], keep = null;
  await Store.ready;
  try {
    var list = (await Engine.unpack('un7z', Object.assign({ op: 'list' }, about7z(archive)), null, ctl)).entries;
    if (Opening.stopped(ctl)) throw new Error('stopped');
    var ignored = archiveFilter(list.map(function (z) { return z.name; })), first = [], packed = [], upTo = new Map(), passed = 0;
    if (!Store.available && list.reduce(function (n, z) { return n + z.size; }, 0) > UNZIP_MEM_MAX) throw new Error(base(e.path) + ' is too large to unpack without private storage. Extract it externally first, or use Discpress online.');
    list.forEach(function (z) {
      if (ignored(z.name)) { skipped.push(z.baseName); return; }
      if (z.size && !UNPACK_FIRST.test(ext(z.name))) { packed.push(new PackedFile(archive, z.baseName, { size: z.size, crc: z.crc, time: archive.lastModified, z7: z })); return; }
      first.push(z);
      if (z.size) upTo.set(z.block, Math.max(upTo.get(z.block) || 0, z.at + z.size));
    });
    // Cue sheets come last in most archives, after all of their block. The images before them are kept then, if there
    // is room, or else the start of each, which tells the game
    var onTheWay = packed.filter(function (f) { return f.ent.z7.at < (upTo.get(f.ent.z7.block) || 0); });
    onTheWay.forEach(function (f) { passed += f.size; });
    if (passed >= (DEBUG.keepFrom || KEEP_FROM) && Unpacked.room()) {
      keep = Unpacked.add(packed.filter(function (f) { return upTo.has(f.ent.z7.block); }));
      keep.adding = true;
      keep.holds = 1;
    }
    var rest = keep ? [] : onTheWay, headLen = Math.min(SMALL_FILE, Math.max(PackedFile.WINDOW / 2, Math.floor((16 << 20) / rest.length)));
    if (first.length) {
      var kept = keep ? Array.from(keep.want) : [];
      var got = await from7z(archive, first.concat(kept.map(function (f) { return f.ent.z7; })), rest.map(function (f) { return { idx: f.ent.z7.idx, at: 0, len: headLen }; }),
        function (done, of) { if (of) Opening.progress('Unpacking', done / of, of); }, ctl);
      kept.forEach(function (f, i) {
        var file = got.files[first.length + i];
        keep.files.set(f, file);
        if (file.unzipDir) keep.dirs.push(file.unzipDir);
      });
      rest.forEach(function (f, i) { f.head = got.ranges[i]; });
    }
    if (keep) keep.filling = false;
    var files = new Map();
    first.forEach(function (z, i) { files.set(z.idx, got.files[i]); });
    packed.forEach(function (f) { files.set(f.ent.z7.idx, f); });
    list.forEach(function (z) { if (files.has(z.idx)) out.push({ file: files.get(z.idx), path: e.path + '/' + z.name }); });
  } catch (err) {
    if (keep) Unpacked.remove(keep);
    return { entries: [], problems: [err && err.message || 'This 7z archive can\u2019t be unpacked.'], skipped: skipped };
  }
  return { entries: out, problems: [], skipped: skipped };
}
