/* ============================================================
   zip archives
   A zip's files join the list as if picked one by one (their paths inside the zip, under its name).
   Stored files are read in place, as slices of the zip; deflated ones are unpacked first, into private
   storage (chdman-unzip/<visit>, like results, cleared once the visit is over), else into memory up to
   UNZIP_MEM_MAX, and their CRC-32 must be the zip's. Other methods and encrypted files are refused.
   ============================================================ */
var UNZIP_MEM_MAX = Math.min(1024, device.budget) * 1048576;
var ZIP_METHODS = { 1: 'Shrink', 6: 'Implode', 9: 'Deflate64', 12: 'BZIP2', 14: 'LZMA', 93: 'Zstandard', 95: 'XZ', 98: 'PPMd' };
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
var Unzip = {
  seq: 0,
  root: async function () { return (await navigator.storage.getDirectory()).getDirectoryHandle('chdman-unzip', { create: true }); },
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
    var used = new Set();
    jobs.forEach(function (j) {
      j.files.forEach(function (f) { if (f.file.unzipDir) used.add(f.file.unzipDir); });
      if (j.descFile && j.descFile.unzipDir) used.add(j.descFile.unzipDir);
      if (j.subFile && j.subFile.unzipDir) used.add(j.subFile.unzipDir);
      if (j.sbi && j.sbi.file.unzipDir) used.add(j.sbi.file.unzipDir);
    });
    looseFiles.concat(looseSbi).forEach(function (e) { if (e.file.unzipDir) used.add(e.file.unzipDir); });
    try {
      var dir = await (await this.root()).getDirectoryHandle(Store.session), names = [];
      for await (var n of dir.keys()) names.push(n);
      for (var i = 0; i < names.length; i++) if (!used.has(names[i])) { try { await dir.removeEntry(names[i], { recursive: true }); } catch (e) { /* in use */ } }
    } catch (e) { /* nothing unpacked */ }
  },
  // a deflated file unpacked in a Worker via OPFS createSyncAccessHandle() (unblocks iOS 16.4-25.x,
  // avoids main-thread stalls, and pre-seeds crcCache with the verified CRC-32)
  unpack: async function (zip, ent, at, onProgress) {
    var base_ = ent.name.replace(/^.*\//, ''), id = 'u' + (++this.seq);
    await Store.ready;
    var res = await Engine.unpack('unzip', {
      zip: zip, at: at, csize: ent.csize, usize: ent.usize, crc: ent.crc,
      baseName: base_, session: Store.session, id: id, useOpfs: Store.available,
      memMax: UNZIP_MEM_MAX, sizeLabel: fmtBytes(ent.usize), debugUnzipFull: !!DEBUG.unzipFull
    }, onProgress);
    var f;
    if (res.usedOpfs) {
      var sess = await (await this.root()).getDirectoryHandle(Store.session);
      var dir = await sess.getDirectoryHandle(id);
      var fh = await dir.getFileHandle(base_);
      f = await fh.getFile();
      f.unzipDir = id;
    } else {
      f = new File([res.blob], base_, { lastModified: ent.time });
    }
    if (res.crc && typeof crcCache !== 'undefined') {
      var cm = new Map();
      cm.set('0:' + f.size + ':', Promise.resolve(res.crc));
      crcCache.set(f, cm);
    }
    return f;
  }
};
// a picked .zip's files as picked files ({file, path}), and the reasons some couldn't be read
async function zipEntries(e) {
  var zip = e.file, out = [], problems = [], skipped = [];
  var list;
  try { list = await zipDirectory(zip); }
  catch (err) { return { entries: [], problems: ['This zip can\u2019t be read: ' + err.message + '.'], skipped: [] }; }
  var total = 0, doneBefore = 0;
  list.forEach(function (ent) { if (ent.method === 8 || ent.method === 0) total += ent.usize; });
  var progress = function (f) {
    setChip('chipUnzip', (ent.method ? 'Unpacking ' : 'Checking ') + base(e.path) + ', ' + (total ? Math.floor(100 * (doneBefore + (f || 0) * ent.usize) / total) : 100) + '%', '');
  };
  // a CloneCD / DiscImageCreator / redumper subchannel file (.sub or .subcode) goes with its descriptor (PS1 LibCrypt data)
  var descStems = new Set(list.filter(function (ent) { return /\.(ccd|cue|toc)$/i.test(ent.name); }).map(function (ent) { return ent.name.replace(/\.(ccd|cue|toc)$/i, '').toLowerCase(); }));
  for (var i = 0; i < list.length; i++) {
    var ent = list[i], nm = ent.name.replace(/^.*\//, ''), x = ext(nm), path = e.path + '/' + ent.name;
    var subOfDesc = (x === 'sub' || x === 'subcode') && descStems.has(ent.name.replace(/\.(sub|subcode)$/i, '').toLowerCase());
    // what the page would ignore anyway isn't unpacked
    if (/^\._/.test(nm) || /(^|\/)__MACOSX\//.test(ent.name) || (IGNORE.test(x) && !/^(dat|xml)$/.test(x) && !subOfDesc)) { skipped.push(nm); continue; }
    if (ent.encrypted) { problems.push(nm + ' is encrypted.'); continue; }
    if (ent.method !== 0 && ent.method !== 8) { problems.push(nm + ' uses ' + (ZIP_METHODS[ent.method] || 'method ' + ent.method) + ' compression, which can\u2019t be read here. Re-zip it with ordinary (Deflate) compression, or unzip it first.'); continue; }
    var head;
    try { head = await zipBytes(zip, ent.local, 30); } catch (err) { problems.push(nm + ' can\u2019t be read.'); continue; }
    if (le32(head, 0) !== 0x04034b50) { problems.push(nm + ' is damaged in the zip.'); continue; }
    var at = ent.local + 30 + le16(head, 26) + le16(head, 28), file;
    if (ent.method === 0) {
      if (at + ent.usize > zip.size) { problems.push(nm + ' is cut short in the zip.'); continue; }
      file = new File([zip.slice(at, at + ent.usize)], nm, { lastModified: ent.time });
      // read in place, but checked first, as unpacking checks the others. (crcCached keeps the checksum for
      // the identification and the DAT check, which would compute it anyway)
      var got = null;
      try { got = await crcCached(file, 0, file.size, progress); }
      catch (err) { problems.push(nm + ' can\u2019t be read.'); continue; }
      finally { doneBefore += ent.usize; }
      if (parseInt(got, 16) !== ent.crc >>> 0) { problems.push(nm + ' is damaged in the zip: its checksum doesn\u2019t match.'); continue; }
    } else {
      if (typeof DecompressionStream !== 'function') { problems.push(nm + ' is compressed, and this browser can\u2019t unpack it. Unzip it first.'); continue; }
      try {
        file = await Unzip.unpack(zip, ent, at, function (n) { progress(n / ent.usize); });
      } catch (err) { problems.push(err.message); continue; }
      finally { doneBefore += ent.usize; }
    }
    out.push({ file: file, path: path });
  }
  var chip = document.getElementById('chipUnzip');
  if (chip) chip.remove();
  return { entries: out, problems: problems, skipped: skipped };
}

// Streaming .7z archive unpacker via worker + LZMA SDK 23.01 (OPFS-backed, pre-seeds crcCache)
async function un7zEntries(e) {
  var out = [], problems = [], skipped = [];
  await Store.ready;
  var idBase = Unzip.seq;
  try {
    var res = await Engine.unpack('un7z', {
      blob: e.file, name: base(e.path), session: Store.session,
      useOpfs: Store.available, memMax: UNZIP_MEM_MAX,
        maxDicBytes: Math.min(isIOS ? 128 : 256, device.budget / 4) * 1048576, idBase: idBase
    }, function (done, total) {
      setChip('chipUnzip', 'Unpacking ' + base(e.path) + ', ' + (total ? Math.floor(100 * done / total) : 100) + '%', '');
    });
    var list = res.entries || [];
    Unzip.seq += list.length + 1;
    var descStems = new Set(list.filter(function (ent) { return /\.(ccd|cue|toc|ins)$/i.test(ent.name); }).map(function (ent) { return ent.name.replace(/\.(ccd|cue|toc|ins)$/i, '').toLowerCase(); }));
    var sess = null;
    for (var i = 0; i < list.length; i++) {
      var ent = list[i], nm = ent.baseName, x = ext(nm), path = e.path + '/' + ent.name;
      var subOfDesc = (x === 'sub' || x === 'subcode') && descStems.has(ent.name.replace(/\.(sub|subcode)$/i, '').toLowerCase());
      if (IGNORE.test(x) && !/^(dat|xml)$/.test(x) && !subOfDesc) {
        if (ent.usedOpfs) {
          try { if (!sess) sess = await (await Unzip.root()).getDirectoryHandle(Store.session); await sess.removeEntry(ent.id, { recursive: true }); } catch (ex) {}
        }
        skipped.push(nm);
        continue;
      }
      var f;
      if (ent.usedOpfs) {
        if (!sess) sess = await (await Unzip.root()).getDirectoryHandle(Store.session);
        var dir = await sess.getDirectoryHandle(ent.id);
        var fh = await dir.getFileHandle(nm);
        f = await fh.getFile();
        f.unzipDir = ent.id;
      } else {
        f = new File([ent.blob], nm);
      }
      if (ent.crc && typeof crcCache !== 'undefined') {
        var cm = new Map();
        cm.set('0:' + f.size + ':', Promise.resolve(ent.crc));
        crcCache.set(f, cm);
      }
      out.push({ file: f, path: path });
    }
  } catch (err) {
    problems.push(err && err.message || 'This 7z archive can\u2019t be unpacked.');
  } finally {
    var chip = document.getElementById('chipUnzip');
    if (chip) chip.remove();
  }
  return { entries: out, problems: problems, skipped: skipped };
}
