'use strict';
(function () {

/* ============================================================
   small helpers
   ============================================================ */
var $ = function (s, r) { return (r || document).querySelector(s); };
var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
function el(tag, attrs) {
  var e = document.createElement(tag);
  if (attrs) for (var k in attrs) {
    var v = attrs[k];
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
    else if (k === 'style') e.setAttribute('style', v);
    else if (v === true) e.setAttribute(k, '');
    else e.setAttribute(k, v);
  }
  for (var i = 2; i < arguments.length; i++) {
    var c = arguments[i];
    if (c == null || c === false) continue;
    if (Array.isArray(c)) c.forEach(function (x) { if (x != null && x !== false) e.append(x); });
    else e.append(c);
  }
  return e;
}
function icon(id) {
  var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('aria-hidden', 'true');
  var u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  u.setAttribute('href', '#' + id);
  s.appendChild(u);
  return s;
}
function scrollBehavior() {
  return window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}
function fmtBytes(n) {
  if (n == null || isNaN(n)) return '';
  if (n < 1024) return n + ' B';
  var u = ['KB', 'MB', 'GB', 'TB'], i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return (n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2)) + ' ' + u[i];
}
function fmtDur(s) {
  if (!isFinite(s) || s < 0) return '';
  s = Math.round(s);
  if (s < 60) return s + 's';
  var m = Math.floor(s / 60), r = s % 60;
  if (m < 60) return m + 'm ' + (r < 10 ? '0' : '') + r + 's';
  return Math.floor(m / 60) + 'h ' + (m % 60) + 'm';
}
function ext(name) { var m = /\.([^.\/\\]+)$/.exec(name); return m ? m[1].toLowerCase() : ''; }
function base(name) { return name.replace(/^.*[\/\\]/, ''); }
function stem(name) { return base(name).replace(/\.[^.]*$/, ''); }
function dirOf(path) { var i = path.lastIndexOf('/'); return i < 0 ? '' : path.slice(0, i); }
function uid() { return Math.random().toString(36).slice(2, 10); }
// quoted as the Advanced tab reads commands back (shellWords)
function quoteArg(a) { return /^[A-Za-z0-9_.,:\/=+-]+$/.test(a) ? a : '"' + a.replace(/(["\\])/g, '\\$1') + '"'; }
function plural(n, w, p) { return n + ' ' + (n === 1 ? w : (p || w + 's')); }
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function yieldMain() {
  return typeof scheduler !== 'undefined' && typeof scheduler.yield === 'function' ? scheduler.yield() : sleep(0);
}

var toastBox = null;
function toast(msg, kind, ms) {
  toastBox = toastBox || $('#toasts');
  var t = el('div', { class: 'toast' + (kind === 'err' ? ' err' : ''), role: kind === 'err' ? 'alert' : 'status' }, msg);
  toastBox.appendChild(t);
  setTimeout(function () { t.remove(); }, ms || (kind === 'err' ? 7000 : 3800));
}
// for screen readers: what finished or failed, which the page otherwise only shows
function announce(msg) {
  var a = $('#announce');
  if (!a) return;
  a.textContent = '';
  setTimeout(function () { a.textContent = msg; }, 50);
}

/* ============================================================
   settings
   ============================================================ */
// Names are best-effort labels. Use platform limits, measured performance and
// actual feature probes for decisions. No model lookups or high-entropy hints.
function detectDevice() {
  var ua = navigator.userAgent || '', hints, ram, processors;
  try { hints = navigator.userAgentData; } catch (e) { /* optional */ }
  try { ram = navigator.deviceMemory; } catch (e) { /* optional */ }
  try { processors = navigator.hardwareConcurrency; } catch (e) { /* optional */ }
  if (!Number.isFinite(ram) || ram <= 0 || ram > 1024) ram = 0;
  if (!Number.isSafeInteger(processors) || processors < 1) processors = 0;
  var platform = hints && hints.platform || '';
  var ipad = /iPad/i.test(ua) || (!/iPhone|iPod/i.test(ua) && navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var ios = ipad || /iPhone|iPod/i.test(ua) || platform === 'iOS';
  var android = !ios && (/Android/i.test(ua) || platform === 'Android');
  var mobile = ios || android || !!(hints && hints.mobile) || !!(window.matchMedia && matchMedia('(pointer: coarse)').matches);
  var standalone = navigator.standalone === true || !!(window.matchMedia && matchMedia('(display-mode: standalone)').matches);
  var webView = ios && !standalone && !/Safari\//.test(ua);
  var os = ipad ? 'iPadOS' : ios ? 'iOS' : android ? 'Android' :
    /CrOS/.test(ua) || platform === 'Chrome OS' ? 'ChromeOS' :
    /Windows/.test(ua) || platform === 'Windows' ? 'Windows' :
    /Macintosh|Mac OS X/.test(ua) || platform === 'macOS' ? 'macOS' :
    /Linux/.test(ua) || platform === 'Linux' ? 'Linux' : 'Unknown OS';
  var brands = hints && Array.isArray(hints.brands) ? hints.brands.map(function (b) { return b && b.brand; }) : [];
  var browser = ios && standalone ? 'Home Screen' :
    /Edg(?:e|A|iOS)?\//.test(ua) || brands.includes('Microsoft Edge') ? 'Edge' :
    /FxiOS|Firefox\//.test(ua) ? 'Firefox' : /SamsungBrowser\//.test(ua) ? 'Samsung Internet' :
    /OPR\/|OPiOS\//.test(ua) || brands.includes('Opera') ? 'Opera' :
    /CriOS\//.test(ua) ? 'Chrome' : webView || (android && /; wv\)/.test(ua)) ? 'Web view' :
    /Safari\//.test(ua) && !/Chrom(?:e|ium)\//.test(ua) ? 'Safari' :
    brands.includes('Google Chrome') ? 'Chrome' : brands.includes('Chromium') || /Chromium\//.test(ua) ? 'Chromium' :
    /Chrome\//.test(ua) ? 'Chrome' : 'Unknown browser';

  // RAM is a rounded hint, never a promise of free memory. Only lower the
  // existing ceilings. Reserve most of the device for the browser and OS.
  var ceiling = ios && !ipad ? 4 : mobile ? 8 : 16;
  var budget = Math.min(mobile ? 1024 : 2048, ram ? Math.max(128, Math.floor(ram * 256)) : 2048);
  return {
    browser: browser, os: os, ios: ios, android: android, mobile: mobile, home: ios && standalone, webView: webView,
    processors: processors, ram: ram, budget: budget, pool: Math.floor(budget * 3 / 16),
    cap: Math.min(ceiling, Math.floor(budget / 128)), constrained: budget < (mobile ? 1024 : 2048)
  };
}
var device = detectDevice();
var isMobile = device.mobile, isIOS = device.ios, isTouchOS = isIOS || device.android;
// Safari's engine, also in every browser on iPhones and iPads
var isWebKit = isIOS || (/Safari\//.test(navigator.userAgent) && !/Chrome|Chromium|Edg\/|Firefox|OPR\//.test(navigator.userAgent));
var APP_VERSION = '/*VERSION*/', ENGINE_SHA = '/*ENGINE_SHA*/';
var cores = device.processors || 4;
var lowBattery = false, cpuCritical = false, restingHelpers = 0, restTimer = 0;
// an iPhone/iPad app's web view (not Safari, not a home-screen web app): usually no downloads (docs/ios)
var iosWebView = device.webView;
// opened from the Home Screen as a web app, where iOS may not start downloads (docs/ios/hosting.md)
var iosHomeApp = device.home;
// the online version: nothing to download, and big results on iPhone and iPad in Safari (web/README.md)
var HOSTED_URL = 'https://powerbeef.github.io/discpress/';
var maxThreads = Math.min(cores, 16);
// threads: 'auto' (measured per device, see Tuning) or a fixed number of compression threads
var TARGETS = {
  auto:            { label: 'Automatic (default)', short: 'Automatic', preset: 'auto', ps2cd: false, repair: false, keepCue: false, m3u: 'flat', desc: 'Uses balanced compression for recognized game CDs and DVDs, including PSP. Otherwise uses Universal. Both preserve the disc data. Choose Universal for exact MAME output.' },
  universal:       { label: 'Universal', short: 'Universal', preset: 'default', ps2cd: false, repair: false, keepCue: false, m3u: 'flat',  desc: 'Byte-identical to MAME 0.289 chdman. Works in every modern emulator.' },
  'fast-universal':{ label: 'Fast Universal',      short: 'Fast',      preset: 'plan',    ps2cd: false, repair: false, keepCue: false, m3u: 'flat',  desc: 'About 1.7\u00d7 faster with the same codecs and checksums. Works in every emulator.' },
  'esde-modern':   { label: 'ES-DE / RetroDECK / PC', short: 'ES-DE / PC', preset: 'plan', ps2cd: false, repair: true, keepCue: true, m3u: 'esde',   desc: 'Fast codecs, keeps cue sheets where safe, ES-DE <Game>.m3u/ folders, and auto-enables emulator layout repairs.' },
  'handheld-linux':{ label: 'Handheld (muOS/Knulli/Batocera/Android)', short: 'Handheld', preset: 'plan', ps2cd: true, repair: true, keepCue: false, m3u: 'discs', desc: 'PS2 DVDs as CD CHDs for NetherSX2/AetherSX2, _discs/ playlists, and emulator layout repairs.' },
  mister:          { label: 'MiSTer FPGA',         short: 'MiSTer',    preset: 'mister',  ps2cd: false, repair: true,  keepCue: false, m3u: 'flat',  desc: '4-sector Zstd+FLAC CD hunks for MiSTer CD cores (Fast Universal on consoles without a MiSTer core), plus layout repairs.' },
  legacy:          { label: 'Legacy / Older emulators', short: 'Legacy', preset: 'default', ps2cd: true, repair: true, keepCue: false, m3u: 'flat',  desc: 'PS2 DVDs as CD CHDs (AetherSX2, NetherSX2, older PCSX2), uncompressed PC CDs for DOSBox Pure, and Zstd warnings.' }
};
var CONSOLE_DIRS = {
  ps1: 'psx', ps2: 'ps2', psp: 'psp', saturn: 'saturn', dc: 'dreamcast', segacd: 'segacd',
  pcecd: 'pcenginecd', pcfx: 'pcfx', ngcd: 'neogeocd', '3do': '3do', cdi: 'cdimono1',
  cd32: 'amigacd32', cdtv: 'cdtv', amigacd: 'amiga', jagcd: 'jaguarcd',
  naomi: 'naomi', naomi2: 'naomi2', triforce: 'triforce', chihiro: 'chihiro',
  ks573: 'arcade', ns246: 'arcade', pc98: 'pc98', fmtowns: 'fmtowns', x68k: 'x68000',
  pippin: 'pippin', playdia: 'playdia', nuon: 'nuon', pc: 'dos'
};
var settings = { threads: 'auto', storage: 'auto', wake: true, theme: '', rename: true, scroll: 'auto', keepCue: false, notify: false, compat: false, verifyAfter: false, target: 'auto', folderLayout: 'flat', m3uLayout: 'auto' };
var outDir = null, savedOutDir = null; // folder picked for direct writing (persisted in HandleStore)
try {
  var saved = JSON.parse(localStorage.getItem('chdman-web-settings') || '{}');
  // each stored value of the type of its default (a damaged or foreign one is left out); threads: a
  // number or 'auto'
  if (saved && typeof saved === 'object') for (var sk in saved) {
    if (sk in settings && (typeof saved[sk] === typeof settings[sk] || (sk === 'threads' && (saved[sk] === 'auto' || typeof saved[sk] === 'number')))) settings[sk] = saved[sk];
  }
  // the compatibility mode was "PlayStation 2 DVD games: CD CHDs" (ps2dvd: 'cd') up to 1.8
  if (saved && saved.ps2dvd === 'cd' && typeof saved.compat !== 'boolean') settings.compat = true;
  if (!saved || typeof saved.target !== 'string' || !Object.prototype.hasOwnProperty.call(TARGETS, saved.target)) {
    settings.target = settings.compat ? 'legacy' : 'auto';
  }
  settings.compat = settings.target === 'legacy';
  if (!/^(flat|tree|console)$/.test(settings.folderLayout)) settings.folderLayout = 'flat';
  if (!/^(auto|flat|esde|discs|minui)$/.test(settings.m3uLayout)) settings.m3uLayout = 'auto';
} catch (e) { /* storage may be unavailable */ }
if (!Number.isSafeInteger(settings.threads) || settings.threads < 1) settings.threads = 'auto';
else settings.threads = Math.min(maxThreads, settings.threads);
if (!/^(auto|memory|folder)$/.test(settings.storage)) settings.storage = 'auto';
// A queued job can still be waiting for identification. Resolve it against the
// target that was in effect at Start, even if the next batch uses another one.
function targetProfile(job) {
  if (job && job.runTarget && (job.state === 'queued' || job.state === 'running')) return job.runTarget;
  return TARGETS[settings.target] || TARGETS.auto;
}
function effectiveM3uLayout() { return settings.m3uLayout === 'auto' ? (targetProfile().m3u || 'flat') : settings.m3uLayout; }
function defaultPresetFor(job) {
  var disc = job.disc, id = job.ident || {}, sys = id.sys, tgt = targetProfile(job);
  if (disc === 'ld') return 'default';
  if (tgt.preset === 'auto') {
    // Only use the measured, checksum-preserving plan on known console/media pairs.
    // Generic ISOs, GD-ROMs, arcade sets and unsupported media keep reference bytes.
    if (id.detected && (id.detected.video || id.detected.umdAudio)) return 'default';
    var media = profile(sys).balanced;
    return media && media.indexOf(disc) >= 0 ? 'plan' : 'default';
  }
  if (sys === 'pc' && tgt === TARGETS.legacy) return 'none';
  if (tgt.preset === 'mister') {
    var p = profile(sys), det = id.detected, name = id.name;
    var is32x = sys === 'segacd' && ((det && det.cd32x) || /\b32X\b/i.test(name || ''));
    if ((disc === 'cd' || disc === 'gdrom') && !p.noMister && !is32x) return 'mister';
    return 'plan';
  }
  return tgt.preset || 'default';
}
// Keep a concrete preset in opts for tuning, estimates, the command and checkpoints.
// 'auto' is a UI choice. A manual choice is pinned even if it matches today's default.
function applyPreset(job) {
  if (job.kind !== 'create') return;
  if (job.presetEdited && presetsFor(job.disc).some(function (p) { return p[0] === job.opts.preset; })) return;
  job.presetEdited = false;
  job.opts.preset = defaultPresetFor(job);
}
function refreshTarget(job) {
  if (job.ident && job.ident.sys === 'ps2' && job.ps2dvd && !job.discEdited) applyIdent(job);
  else applyPreset(job);
}
function saveSettings() {
  try { localStorage.setItem('chdman-web-settings', JSON.stringify(settings)); } catch (e) { /* ignore */ }
}
function applyTheme() {
  var t = settings.theme;
  if (t) document.documentElement.setAttribute('data-theme', t);
  else document.documentElement.removeAttribute('data-theme');
  var metas = $$('meta[name="theme-color"]');
  if (metas.length >= 2) {
    metas[0].setAttribute('content', t === 'dark' ? '#15122b' : '#f7f1e3');
    metas[1].setAttribute('content', t === 'light' ? '#f7f1e3' : '#15122b');
  }
}
applyTheme();

/* ============================================================
   engine: WebAssembly + workers
   ============================================================ */
var SIMD_TEST = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
var EH_TEST = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 8, 1, 6, 0, 6, 64, 25, 11, 11]);
var simdSupported = false;
try { simdSupported = WebAssembly.validate(SIMD_TEST); } catch (e) { /* Engine reports missing WebAssembly */ }

function b64bytes(s) {
  s = s.replace(/\s+/g, '');
  var bin = atob(s), n = bin.length, out = new Uint8Array(n);
  for (var i = 0; i < n; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// minimal raw-DEFLATE decoder, used only when DecompressionStream is missing
function inflateRaw(src, outLen) {
  var out = new Uint8Array(outLen), op = 0, ip = 0, bb = 0, bc = 0;
  function bits(n) {
    while (bc < n) { bb |= src[ip++] << bc; bc += 8; }
    var v = bb & ((1 << n) - 1);
    bb >>>= n; bc -= n;
    return v;
  }
  function build(lens, n) {
    var count = new Uint16Array(16), sym = new Uint16Array(n), offs = new Uint16Array(16), i;
    for (i = 0; i < n; i++) count[lens[i]]++;
    count[0] = 0;
    for (i = 1; i < 16; i++) offs[i] = offs[i - 1] + count[i - 1];
    for (i = 0; i < n; i++) if (lens[i]) sym[offs[lens[i]]++] = i;
    return { count: count, sym: sym };
  }
  function decode(t) {
    var code = 0, first = 0, index = 0;
    for (var len = 1; len < 16; len++) {
      code |= bits(1);
      var c = t.count[len];
      if (code - c < first) return t.sym[index + (code - first)];
      index += c; first += c; first <<= 1; code <<= 1;
    }
    throw new Error('corrupt data');
  }
  var LB = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  var LE = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  var DB = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  var DE = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  var ORD = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
  var fixedL = null, fixedD = null, last, type, i;
  do {
    last = bits(1); type = bits(2);
    if (type === 0) {
      bb = 0; bc = 0;
      var len = src[ip] | (src[ip + 1] << 8);
      ip += 4;
      out.set(src.subarray(ip, ip + len), op);
      ip += len; op += len;
      continue;
    }
    var lt, dt;
    if (type === 1) {
      if (!fixedL) {
        var l = new Uint8Array(288);
        for (i = 0; i < 144; i++) l[i] = 8;
        for (; i < 256; i++) l[i] = 9;
        for (; i < 280; i++) l[i] = 7;
        for (; i < 288; i++) l[i] = 8;
        fixedL = build(l, 288);
        var d = new Uint8Array(30).fill(5);
        fixedD = build(d, 30);
      }
      lt = fixedL; dt = fixedD;
    } else if (type === 2) {
      var nlen = bits(5) + 257, ndist = bits(5) + 1, ncode = bits(4) + 4;
      var cl = new Uint8Array(19);
      for (i = 0; i < ncode; i++) cl[ORD[i]] = bits(3);
      var ct = build(cl, 19), lens = new Uint8Array(nlen + ndist);
      for (i = 0; i < nlen + ndist;) {
        var s = decode(ct);
        if (s < 16) lens[i++] = s;
        else {
          var rep = 0, val = 0;
          if (s === 16) { val = lens[i - 1]; rep = 3 + bits(2); }
          else if (s === 17) rep = 3 + bits(3);
          else rep = 11 + bits(7);
          while (rep--) lens[i++] = val;
        }
      }
      lt = build(lens.subarray(0, nlen), nlen);
      dt = build(lens.subarray(nlen), ndist);
    } else throw new Error('corrupt data');
    for (;;) {
      var sym = decode(lt);
      if (sym < 256) out[op++] = sym;
      else if (sym === 256) break;
      else {
        sym -= 257;
        var n = LB[sym] + bits(LE[sym]);
        var ds = decode(dt);
        var dist = DB[ds] + bits(DE[ds]);
        for (var k = 0; k < n; k++, op++) out[op] = out[op - dist];
      }
    }
  } while (!last);
  return out;
}

var CRC32_T = null;
function crc32Bytes(u8) {
  if (!CRC32_T) {
    CRC32_T = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      CRC32_T[n] = c >>> 0;
    }
  }
  var crc = 0xFFFFFFFF;
  for (var i = 0; i < u8.length; i++) crc = CRC32_T[(crc ^ u8[i]) & 255] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}
// The bytes of a file from `from` to `to` (or its end): all of them, or an error (readSoon in app/worker/core.js)
async function readBytes(file, from, to) {
  to = Math.min(to, file.size);
  var bytes = new Uint8Array(await file.slice(from, to).arrayBuffer());
  if (bytes.length !== to - from) throw new Error('the file is shorter than it was when it was added');
  return bytes;
}
// Tells a source from another one of the same name and size, without reading all of it: a digest of its
// first and last MiB, which is all of a cue sheet, and where images keep their headers and track lists. What
// a checkpoint has converted is checked in full before it goes on, hunk by hunk (sourceCheck, app/worker/job.js).
var sourceHashes = new WeakMap();
async function sourceFingerprint(file) {
  if (sourceHashes.has(file)) return sourceHashes.get(file);
  var edge = 1048576, ends = file.size <= 2 * edge ? file : new Blob([file.slice(0, edge), file.slice(file.size - edge)]);
  var root = new Uint8Array(await crypto.subtle.digest('SHA-256', await readBytes(ends, 0, ends.size)));
  var fp = 'v3:' + file.size + ':' + Array.from(root, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  sourceHashes.set(file, fp);
  return fp;
}
function checkpointSignature(spec) {
  // Includes virtual slices, concatenations, decoder parameters and input order.
  return JSON.stringify([ENGINE_SHA, APP_VERSION, spec.args, spec.inputs], function (key, v) {
    return v instanceof Blob ? v.size : v;
  });
}
function canCheckpoint(job, spec) {
  return job.kind === 'create' && settings.storage !== 'folder' && spec.outMode === 'opfs' && job.opts.preset !== 'none' &&
    spec.inputs.length && window.crypto && window.crypto.subtle && /^create/.test(spec.args[0]);
}

async function gunzip(bytes, size) {
  if (typeof DecompressionStream === 'function') {
    try {
      var stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch (e) { /* fall back */ }
  }
  var out = inflateRaw(bytes.subarray(10), size);
  if (bytes.length >= 18) {
    var dv = new DataView(bytes.buffer, bytes.byteOffset + bytes.length - 8, 8);
    var wantCrc = dv.getUint32(0, true), wantSize = dv.getUint32(4, true);
    if (crc32Bytes(out) !== wantCrc || (out.length >>> 0) !== wantSize) {
      throw new Error('This copy of Discpress is incomplete or damaged (data checksum mismatch). Re-download it.');
    }
  }
  return out;
}

// writes results streamed by the worker into a folder the user picked
// opts.agreed: names the user already agreed to replace; opts.onFail(err): the first failure (a write
// the folder refused, or a file the user chose to keep), which stops the run
function makeSink(dir, opts) {
  opts = opts || {};
  var files = {}, failed = null, agreed = new Set(opts.agreed || []);
  function fail(e) {
    if (failed) return;
    failed = e;
    if (opts.onFail) opts.onFail(e);
  }
  function q(id, fn) {
    var f = files[id];
    if (!f) return;
    f.chain = f.chain.then(function () { if (!failed) return fn(f); }).catch(fail);
  }
  return {
    handle: function (m, worker) {
      if (m.type === 's-open') {
        // existed: a file of that name was already in the folder (the user agreed to replace it). The
        // browser writes to a temporary copy until close, so on cancel or failure it stays as it was:
        // only files this job created are removed
        var f = files[m.id] = { name: m.name, w: null, closed: false, size: 0, existed: false };
        if (failed) { f.chain = Promise.resolve(); return; }
        f.chain = fileExists(dir, m.name).then(function (exists) { f.existed = exists; })
          .then(function () {
            if (failed) return;
            // a file of the result (an extract's track file, say) that nobody asked about yet
            if (f.existed && !agreed.has(m.name)) {
              if (!confirm('\u201c' + m.name + '\u201d is already in the folder \u201c' + dir.name + '\u201d. Replace it?')) {
                var e = new Error('Stopped: \u201c' + m.name + '\u201d is already in the folder, and you chose to keep it.');
                e.kept = true;
                throw e;
              }
              agreed.add(m.name);
            }
            if (failed) return;
            return dir.getFileHandle(m.name, { create: true });
          })
          .then(function (fh) {
            if (!fh) return;
            f.made = true;
            if (failed) {
              f.gone = true;
              if (!f.existed) return dir.removeEntry(f.name).catch(function () {});
              return;
            }
            return fh.createWritable({ keepExistingData: false });
          })
          .then(function (w) {
            if (!w) return;
            if (failed) {
              f.gone = true;
              return w.abort().catch(function () {}).then(function () { if (!f.existed) return dir.removeEntry(f.name).catch(function () {}); });
            }
            f.w = w;
          }).catch(fail);
      } else if (m.type === 's-write') {
        q(m.id, function (f) { return f.w && f.w.write({ type: 'write', position: m.pos, data: m.data }); });
        // tells the worker, which pauses chdman while too much waits here (a slow USB drive or network folder)
        var n = m.data.byteLength, ack = function () { worker.postMessage({ type: 's-ack', bytes: n }); };
        if (files[m.id]) files[m.id].chain = files[m.id].chain.then(ack); else ack();
      } else if (m.type === 's-trunc') {
        q(m.id, function (f) { return f.w && f.w.truncate(m.size); });
      } else if (m.type === 's-close') {
        q(m.id, function (f) { f.closed = true; f.size = m.size; return f.w && f.w.close(); });
      } else if (m.type === 's-remove') {
        q(m.id, function (f) { f.closed = f.gone = true; return (f.w ? f.w.abort() : Promise.resolve()).then(function () { if (!f.existed) return dir.removeEntry(f.name); }).catch(function () {}); });
      }
    },
    finish: function () {
      return Promise.all(Object.keys(files).map(function (k) { return files[k].chain; })).then(function () { if (failed) throw failed; });
    },
    abort: function () {
      // writes still queued are skipped (a cancel while the last ones are saved: "Saving to folder").
      // Every file this job created goes, written or not (a cue sheet without its track, or the empty
      // file a close that failed leaves); one that was there before stays as the browser left it
      if (!failed) failed = new Error('canceled');
      return Promise.all(Object.keys(files).map(function (k) {
        var f = files[k];
        f.chain = f.chain.catch(function () {}).then(function () {
          if (!f.made || f.gone) return;
          f.gone = true;
          return (f.closed || !f.w ? Promise.resolve() : f.w.abort().catch(function () {}))
            .then(function () { if (!f.existed) return dir.removeEntry(f.name).catch(function () {}); });
        }).catch(function () {});
        return f.chain;
      }));
    }
  };
}

var DEBUG = {};
try { DEBUG = JSON.parse(localStorage.getItem('chdman-web-debug') || '{}') || {}; } catch (e) { /* ignore */ }
if (typeof DEBUG !== 'object') DEBUG = {}; // a stored null, number or string: no debug options

var Engine = {
  module: null, bytes: null, url: null, loading: null, error: null, simd: false,
  coordPool: [], helperPool: [], unzipSeq: 0,
  workerUrl: function () {
    if (!this.url) {
      var node = document.getElementById('worker-src');
      var src = node.textContent;
      var wantCrc = node.getAttribute('data-crc');
      if (wantCrc && /^[0-9a-f]{8}$/i.test(wantCrc)) {
        var gotCrc = ('00000000' + crc32Bytes(new TextEncoder().encode(src)).toString(16)).slice(-8);
        if (gotCrc !== wantCrc.toLowerCase()) {
          throw new Error('This copy of Discpress is incomplete or damaged (worker checksum mismatch). Re-download it.');
        }
      }
      this.url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    }
    return this.url;
  },
  ready: function () {
    if (!this.loading) this.loading = this._load();
    return this.loading;
  },
  _load: async function () {
    if (typeof WebAssembly !== 'object') throw new Error(isIOS ? 'WebAssembly is turned off, which Lockdown Mode does. Discpress needs it: turn Lockdown Mode off for this app or website (Settings → Privacy & Security → Lockdown Mode → Configure Web Browsing).' : 'This browser does not support WebAssembly.');
    if (!WebAssembly.validate(EH_TEST)) throw new Error('This browser is too old: it lacks WebAssembly exception handling (needs Chrome 95+, Firefox 100+, Safari 15.2+).');
    if (typeof Worker !== 'function') throw new Error('This browser does not support Web Workers.');
    this.simd = simdSupported;
    var node = document.getElementById(this.simd ? 'wasm-simd' : 'wasm-base'), other = document.getElementById(this.simd ? 'wasm-base' : 'wasm-simd');
    var bytes = await gunzip(b64bytes(node.textContent), +node.getAttribute('data-size'));
    // neither embedded copy is needed again (about 1.5 MB of text each): data-used says which one was
    node.textContent = other.textContent = '';
    node.setAttribute('data-used', '');
    this.bytes = bytes;
    this.module = await WebAssembly.compile(bytes);
    this.workerUrl();
    return this;
  },
  // gives a worker a job that needs the engine
  post: function (w, msg, transfer) {
    if (w._engine === undefined) {
      w._engine = 'starting';
      var started = function () {
        w._engine = 'started';
        if (w._stopTimer) { clearTimeout(w._stopTimer); w.terminate(); }
      };
      w.addEventListener('message', function (e) { var t = e.data && e.data.type; if (t === 'wasm-ready' || t === 'fatal') started(); });
      w.addEventListener('error', started);
    }
    try { msg.wasmModule = this.module; w.postMessage(msg, transfer || []); }
    catch (e) { delete msg.wasmModule; msg.wasmBytes = this.bytes; w.postMessage(msg, transfer || []); }
  },
  // Ends a worker: every worker ends here. Firefox before 159 crashes the tab when that happens while the worker
  // starts its WebAssembly, as when one helper fails and stops a job whose other helpers are still starting. Such
  // a worker says when it has started, or that it won't (stopWorker in app/worker/core.js), and ends then. One that
  // says nothing ends after 10 s.
  stop: function (w) {
    if (w._engine !== 'starting') { w.terminate(); return; }
    if (w._stopTimer) return;
    w._stopTimer = setTimeout(function () { w.terminate(); }, 10000);
    w.postMessage({ type: 'stop' });
  },
  poolIdleMs: function () {
    return typeof DEBUG.poolIdleMs === 'number' && DEBUG.poolIdleMs >= 0 ? DEBUG.poolIdleMs : device.constrained ? 10000 : isMobile ? 20000 : 60000;
  },
  poolMemCap: function (isHelper) {
    if (typeof DEBUG.poolMemCap === 'number' && DEBUG.poolMemCap > 0) return DEBUG.poolMemCap;
    return isHelper ? (64 << 20) : (96 << 20);
  },
  _cancelPoolTimer: function (w) {
    if (w && w._poolTimer) { clearTimeout(w._poolTimer); w._poolTimer = null; }
  },
  pooledBytes: function () {
    return this.coordPool.concat(this.helperPool).reduce(function (n, w) { return n + w._heap; }, 0);
  },
  _parkWorker: function (pool, w, bytes) {
    w._heap = bytes || w._heap || (16 << 20);
    if (this.pooledBytes() + w._heap > device.pool * 1048576) {
      Engine.stop(w);
      return;
    }
    var self = this;
    self._cancelPoolTimer(w);
    pool.push(w);
    var ms = self.poolIdleMs();
    if (ms > 0) {
      w._poolTimer = setTimeout(function () {
        w._poolTimer = null;
        var idx = pool.indexOf(w);
        if (idx >= 0) pool.splice(idx, 1);
        w.onmessage = null; w.onerror = null;
        try { Engine.stop(w); } catch (e) { /* ignore */ }
      }, ms);
    }
  },
  reapPools: function () {
    var self = this;
    [this.coordPool, this.helperPool].forEach(function (pool) {
      while (pool.length) {
        var w = pool.pop();
        self._cancelPoolTimer(w);
        w.onmessage = null; w.onerror = null;
        try { Engine.stop(w); } catch (e) { /* ignore */ }
      }
    });
  },
  borrowCoord: function () {
    var w = this.coordPool.length ? this.coordPool.pop() : null;
    if (w) { this._cancelPoolTimer(w); return w; }
    return new Worker(this.workerUrl());
  },
  returnCoord: function (w, memBytes, aborted) {
    if (!w) return;
    this._cancelPoolTimer(w);
    w.onmessage = null;
    w.onerror = null;
    if (aborted || (memBytes && memBytes > this.poolMemCap(false)) || this.coordPool.length >= 2) {
      Engine.stop(w);
      return;
    }
    this._parkWorker(this.coordPool, w, memBytes);
  },
  borrowHelpers: function (n, debugFail, onFatal) {
    var list = [], ports = [], self = this;
    for (var i = 0; i < n; i++) {
      try {
        var pooled = !debugFail && self.helperPool.length ? self.helperPool.pop() : null;
        if (pooled) self._cancelPoolTimer(pooled);
        var hw = pooled || new Worker(self.workerUrl());
        var ch = new MessageChannel();
        var rec = { w: hw, pooled: !debugFail, dead: false };
        (function (r) {
          hw.onmessage = function (e) {
            if (e.data && e.data.type === 'fatal') { r.dead = true; onFatal(e.data.message); }
          };
          hw.onerror = function (e) { r.dead = true; onFatal(e.message || 'failed to start'); };
        })(rec);
        var fail = debugFail === 'all' || (debugFail === 'one' && i === 0);
        var lie = debugFail === 'lie' && i === 0, unread = debugFail === 'unread' && i === 0, spoil = debugFail === 'spoil' && i === 0;
        if (pooled) hw.postMessage({ type: 'attach', port: ch.port2, fail: fail, lie: lie, unread: unread, spoil: spoil }, [ch.port2]);
        else self.post(hw, { type: 'helper', port: ch.port2, fail: fail, lie: lie, unread: unread, spoil: spoil }, [ch.port2]);
        list.push(rec);
        ports.push(ch.port1);
      } catch (e) { break; }
    }
    return { helpers: list, ports: ports };
  },
  releaseHelpers: function (list, terminateAll) {
    var self = this;
    list.forEach(function (rec) {
      var hw = rec.w;
      if (!hw) return;
      self._cancelPoolTimer(hw);
      if (terminateAll || !rec.pooled || rec.dead) {
        hw.onmessage = null; hw.onerror = null;
        Engine.stop(hw);
        return;
      }
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        hw.onmessage = null; hw.onerror = null;
        Engine.stop(hw);
      }, 500);
      hw.onmessage = function (e) {
        if (!e.data || e.data.type !== 'detached' || settled) return;
        settled = true;
        clearTimeout(timer);
        hw.onmessage = null; hw.onerror = null;
        if ((e.data.memBytes && e.data.memBytes > self.poolMemCap(true)) || self.helperPool.length >= Tuning.cap) {
          Engine.stop(hw);
        } else {
          self._parkWorker(self.helperPool, hw, e.data.memBytes);
        }
      };
      hw.onerror = function () {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        hw.onmessage = null; hw.onerror = null;
        Engine.stop(hw);
      };
      try { hw.postMessage({ type: 'detach' }); }
      catch (e) { clearTimeout(timer); settled = true; Engine.stop(hw); }
    });
  },
  adoptHelpers: function (workers) {
    var self = this;
    workers.forEach(function (hw) {
      if (!hw) return;
      self.releaseHelpers([{ w: hw, pooled: true, dead: false }], false);
    });
  },
  // unpacks with a job worker, which goes back to the pool: type 'unzip' (one file of a .zip) or 'un7z' (a .7z).
  // onProgress(bytes, of): of only for a .7z
  unpack: async function (type, opts, onProgress) {
    var self = this, w;
    await self.ready();
    try { w = self.borrowCoord(); }
    catch (e) { throw new Error('Could not start a background worker (' + e.message + ').'); }
    return new Promise(function (resolve, reject) {
      var reqId = ++self.unzipSeq;
      w.onmessage = function (e) {
        var m = e.data;
        if (!m) return;
        if (m.type === 'fatal') { Engine.stop(w); reject(new Error(m.message)); return; }
        if (m.reqId !== reqId) return;
        if (m.type === type + '-progress') { if (onProgress) onProgress(m.done, m.total); return; }
        if (m.type !== type + '-done') return;
        self.returnCoord(w, m.memBytes || 0, false);
        if (m.error) reject(new Error(m.error)); else resolve(m);
      };
      w.onerror = function (e) {
        Engine.stop(w);
        reject(new Error(e.message || 'Unpacking failed.'));
      };
      self.post(w, Object.assign({ type: type, reqId: reqId }, opts));
    });
  },
  // runs one chdman command (or sibling format writer); returns {promise, cancel}
  run: function (o) {
    var self = this, worker = null, helpers = [], hashers = [], finished = false, saving = false, rejectFn;
    var active = 0; // helpers compressing: fewer than there are once the run found its thread count (o.tune)
    var sink = o.outMode === 'stream' ? makeSink(o.outDir, {
      agreed: o.agreed,
      // a write into the folder failed, or the user kept a file: stop now (not after the whole conversion)
      onFail: function (e) {
        if (finished && !saving) return;
        if (e.kept) { e.canceled = true; toast(e.message); } // the user said no: canceled, as for the main file
        saving = false;
        cleanup(true);
        sink.abort();
        rejectFn(e);
      }
    }) : null;
    var ackWait = null;
    // Says when the job worker hasn't sent anything for a while, so that a stuck job doesn't just look slow. A
    // helper that stops answering is replaced after a deadline of up to a minute, so wait longer with helpers.
    // Time the page is hidden or the computer sleeps doesn't count: the workers may be paused then.
    var stallMs = DEBUG.stallMs || (o.helpers > 0 ? 90000 : 30000), silent = 0, tickAt = Date.now();
    var watch = o.onStall ? setInterval(function () {
      var now = Date.now(), before = silent;
      if (!document.hidden) silent += Math.min(now - tickAt, 2000);
      tickAt = now;
      if (before < stallMs && silent >= stallMs) {
        o.onStall('No update for ' + Math.round(stallMs / 1000) + ' seconds. You can wait, or cancel and try again' + (o.helpers > 0 ? ' with fewer CPU threads (Settings).' : '.'));
      }
    }, 1000) : 0;
    // the worker could not read an input itself: read it here and send it over
    async function feedStage(m) {
      var blob = o.inputs[m.index].blob, step = 4 << 20;
      try {
        for (var pos = m.from; pos < blob.size; pos += step) {
          if (finished) return;
          var ab = (await readBytes(blob, pos, pos + step)).buffer;
          if (finished) return;
          await new Promise(function (res) { ackWait = res; worker.postMessage({ type: 'stage-chunk', pos: pos, data: ab }, [ab]); });
        }
        if (!finished) worker.postMessage({ type: 'stage-end' });
      } catch (e) {
        if (!finished) worker.postMessage({ type: 'stage-fail', message: (e && e.message) || String(e) });
      }
    }
    function visibility() {
      silent = 0; tickAt = Date.now();
      if (worker && !finished) worker.postMessage({ type: 'visibility', hidden: document.hidden });
    }
    function cleanup(hard, memBytes, aborted) {
      document.removeEventListener('visibilitychange', visibility);
      clearInterval(watch);
      finished = true;
      // a chunk still waiting for the worker's answer: its staging ends (and lets go of the file)
      if (ackWait) { var a = ackWait; ackWait = null; a(); }
      var w = worker; worker = null;
      if (w) {
        if (hard) { w.onmessage = null; w.onerror = null; Engine.stop(w); }
        else self.returnCoord(w, memBytes, aborted);
      }
      var hs = helpers.concat(hashers); helpers = []; hashers = [];
      if (hs.length) self.releaseHelpers(hs, !!hard);
    }
    var promise = new Promise(function (resolve, reject) {
      rejectFn = reject;
      try { worker = self.borrowCoord(); }
      catch (e) { clearInterval(watch); reject(new Error('Could not start a background worker (' + e.message + '). If you opened this file directly, try another browser.')); return; }
      var ports = [], hashPort = null;
      // a helper that can't start (WebAssembly out of memory, on iPhones especially) would leave the job
      // worker waiting for its results forever: stop the job instead
      function helperFailed(message) {
        if (finished) return;
        cleanup(true);
        if (sink) sink.abort();
        reject(new Error('A helper thread stopped (' + message + '). Try again with fewer threads (Settings).'));
      }
      if (o.helpers > 0) {
        var borrowed = self.borrowHelpers(o.helpers, o.debugFail, helperFailed);
        helpers = borrowed.helpers;
        ports = borrowed.ports;
        active = helpers.length;
        // one more hashes the image, when the job worker would otherwise hold the helpers up
        if (wantsHashWorker(o, helpers.length)) {
          var extra = self.borrowHelpers(1, DEBUG.failHelpers === 'hash' && !o.plain ? 'all' : null, helperFailed);
          hashers = extra.helpers;
          hashPort = extra.ports[0] || null;
        }
      }
      function stopHelper(i) {
        var h = helpers[i];
        if (h) { h.dead = true; h.w.onmessage = h.w.onerror = null; Engine.stop(h.w); }
      }
      worker.onmessage = function (e) {
        var m = e.data;
        if (finished) return;
        silent = 0;
        if (m.type.charAt(0) === 's' && m.type.charAt(1) === '-') { if (sink) sink.handle(m, worker); }
        else if (m.type === 'quarantine') stopHelper(m.index);
        else if (m.type === 'spare') m.helpers.forEach(stopHelper);
        else if (m.type === 'tuned') { active = m.threads; o.onTuned && o.onTuned(m); }
        else if (m.type === 'stage-request') feedStage(m);
        else if (m.type === 'stage-ack') { var a = ackWait; ackWait = null; if (a) a(); }
        else if (m.type === 'sums') o.onSums && o.onSums(m.crcs);
        else if (m.type === 'line') o.onLine && o.onLine(m.stream, m.text);
        else if (m.type === 'progress') o.onProgress && o.onProgress(m.text);
        else if (m.type === 'prog-bin') o.onBinProgress && o.onBinProgress(m);
        else if (m.type === 'ckpt') o.onCkpt && o.onCkpt(m);
        else if (m.type === 'resumed') o.onResumed && o.onResumed(m);
        else if (m.type === 'scan') o.onScan && o.onScan(m.done / m.total);
        else if (m.type === 'notice') o.onNotice && o.onNotice(m);
        else if (m.type === 'storage') o.onStorage && o.onStorage(m.mode, m.reason);
        else if (m.type === 'fatal') { cleanup(true); if (sink) sink.abort(); reject(Object.assign(new Error(m.message), { changed: !!m.changed })); }
        else if (m.type === 'done') {
          cleanup(!!m.aborted, m.memBytes, !!m.aborted);
          if (!sink) { resolve(m); return; }
          o.onProgress && o.onProgress('Saving to folder, 100% complete');
          // chdman is done, the last writes are still going: Cancel can still stop them (saving)
          saving = true;
          sink.finish().then(function () { if (saving) { saving = false; resolve(m); } }, function (e) {
            if (!saving) return;
            saving = false;
            sink.abort(); // the files it created go (a failed write left an empty or partial one)
            reject(e && e.kept ? e : new Error('Could not write to the output folder: ' + (e && e.message || e)));
          });
        }
      };
      worker.onerror = function (e) {
        if (finished) return;
        cleanup(true);
        if (sink) sink.abort(); // a crashed worker's files in the folder: thrown away, like a cancel's
        reject(new Error(e.message || 'The background worker failed to start.'));
      };
      try {
        document.addEventListener('visibilitychange', visibility);
        var bytes = (o.inputs || []).reduce(function (n, f) { return n + (f.blob ? f.blob.size : 0); }, 0);
        var outputBudget = o.outputBudget || (o.slots ? bytes : 0);
        var headroom = memoryLimit() - memoryReserve(helpers.length + hashers.length, bytes, o.outMode);
        if (bytes + outputBudget + self.pooledBytes() > headroom) self.reapPools();
        self.post(worker, Object.assign({
          hidden: document.hidden, binaryProgress: !!o.onBinProgress, stageBudget: Math.max(0, headroom - self.pooledBytes()), outputBudget: outputBudget,
          maxActive: pressureLimit(helpers.length),
          type: o.workerType || 'run', jobId: o.jobId, dirPath: o.dirPath, args: o.args, inputs: o.inputs || [],
          writable: o.writable || [], slots: o.slots || 0, outMode: o.outMode || 'mem', ports: ports, hashPort: hashPort,
          noPlan: !!o.plain || DEBUG.sourcePlan === false, selfCheck: DEBUG.selfCheck != null ? !!DEBUG.selfCheck : isWebKit || !!o.plain,
          tune: o.tune && helpers.length >= o.tune.start ? Object.assign({}, o.tune, { counts: o.tune.counts.filter(function (n) { return n <= helpers.length; }) }) : null,
          ckpt: o.ckpt || null, resume: !!o.resume, sums: o.sums || null,
          debugStage: DEBUG.stage, debugSinkMax: DEBUG.sinkMax, debugStorage: DEBUG.failStorage,
          debugStorageFull: DEBUG.storageFull, debugDeadline: DEBUG.helperDeadline
        }, o.extraMsg || {}), hashPort ? ports.concat(hashPort) : ports);
      } catch (e) {
        cleanup(true);
        if (sink) sink.abort();
        reject(new Error('Could not send data to the background worker (' + (e && e.message || e) + ').'));
      }
    });
    return {
      promise: promise,
      postVisibility: function (hidden) {
        if (worker && !finished) { try { worker.postMessage({ type: 'visibility', hidden: !!hidden }); } catch (e) { /* ignore */ } }
      },
      applyPressure: function () {
        if (worker && !finished && helpers.length) {
          try { worker.postMessage({ type: 'throttle', max: pressureLimit(active) }); } catch (e) { /* ignore */ }
        }
      },
      cancel: function () {
        if (finished && !saving) return Promise.resolve();
        saving = false;
        cleanup(true);
        var doneAbort = sink ? sink.abort() : Promise.resolve();
        var err = new Error('Canceled');
        err.canceled = true;
        rejectFn(err);
        return doneAbort;
      }
    };
  }
};

// The SHA-1 of a whole image can't be split over helpers. With a few of them it takes the job worker about as
// long as everything else it does, so it gets a worker of its own (16 MB, which a phone is better without).
function wantsHashWorker(o, helpers) {
  if (!helpers || o.plain || !/^(create|copy|verify)/.test((o.args || [])[0] || '')) return false;
  if (DEBUG.hashWorker != null) return !!DEBUG.hashWorker;
  return helpers >= 3 && cores >= 4 && !isMobile;
}

/* ============================================================
   automatic thread count
   Once per device and browser, in the first seconds of a long enough conversion, the job
   worker tries more and fewer helpers until an extra one stops adding speed (makeTuner in
   app/worker/scheduler.js). The Measure button does it with synthetic data, at 1, 2, 3…
   threads. Measuring beats guessing from the device: browsers may under-report cores, fast
   and efficient cores differ, and nothing depends on recognizing the device, so old devices
   simply settle low.
   ============================================================ */
function isPsp(job) {
  return job.disc === 'dvd' && job.ident && job.ident.sys === 'psp';
}
function tuningClass(job) {
  if (!isPsp(job) || job.opts.hunk !== '2048' || job.opts.outFmt) return 'general';
  var p = job.opts.preset;
  return p === 'fast' || p === 'plan' || p === 'default' ? 'psp-' + p : 'general';
}
var COUNTS = [1, 2, 3, 4, 6, 8, 10, 12, 14, 16];
var Tuning = {
  workload: 'general', cache: Object.create(null),
  select: function (key) {
    if (this.workload === key && (!this.result || Date.now() - this.result.date < 45 * 86400000)) return;
    this.workload = key;
    this.load();
    updateChips();
  },
  result: null, running: null,
  hint: 0, // where to start: the count of a measurement that couldn't go higher then
  cap: device.cap,
  key: function () { return [device.processors, navigator.userAgent, device.ram, simdSupported ? 1 : 0].join('|'); },
  load: function () {
    try {
      var t = this.cache[this.workload] || JSON.parse(localStorage.getItem('chdman-web-tuning') || 'null');
      if (!t || t.workload !== this.workload) t = JSON.parse(localStorage.getItem('chdman-web-tuning-' + this.workload) || 'null');
      // a result that stopped at a lower limit than today's (1.3.1 tried 2 threads on iPhones) is measured again
      // (and only a whole one: its threads a whole number within today's limit, with valid rate/steps/date)
      this.result = t && t.version === 3 && t.workload === this.workload && !t.skewed &&
        t.date <= Date.now() && Date.now() - t.date < 45 * 86400000 && t.key === this.key() && t.threads === (t.threads | 0) && t.threads >= 1 && t.threads <= this.cap &&
        typeof t.rate === 'number' && isFinite(t.rate) && typeof t.date === 'number' && isFinite(t.date) &&
        t.rate > 0 && Array.isArray(t.steps) && t.steps.length > 0 && t.steps.length <= 10 &&
        t.steps.every(function (s) { return Array.isArray(s) && Number.isInteger(s[0]) && s[0] > 0 && s[0] <= 16 && Number.isFinite(s[1]) && s[1] > 0; }) ? t : null;
      this.hint = this.result && t.cap < this.cap && t.threads >= t.cap ? t.threads : 0;
      if (this.hint) this.result = null;
    } catch (e) { this.result = null; this.hint = 0; }
  },
  // what a conversion tries while it runs, or null if it needn't: from the count it would use anyway, up to
  // half as many threads more (each takes memory), and any fewer
  plan: function (bytes) {
    if (!needsCalibration(bytes) || document.hidden) return null;
    var start = threadCount(), top = Math.min(this.cap, Math.max(4, Math.ceil(start * 1.5)));
    var counts = COUNTS.filter(function (n) { return n <= top; });
    if (counts.indexOf(start) < 0) counts = counts.concat(start).sort(function (a, b) { return a - b; });
    return { counts: counts, start: start, cores: cores };
  },
  // checksums wait while a run measures (call what this returns once it has, or has ended)
  during: function () {
    var self = this, end, live = new Promise(function (resolve) { end = resolve; });
    pauseChecksums();
    self.running = live;
    return function () { if (self.running === live) self.running = null; end(); };
  },
  // m: the job worker's 'tuned' message. factor: how much faster its settings are than chdman's defaults
  adopt: function (m, factor) {
    if (!m.steps || document.hidden) return;
    var steps = m.steps.map(function (s) { return [s[0], Math.max(0.01, +(s[1] / factor).toFixed(2))]; });
    this.keep({ version: 3, workload: this.workload, key: this.key(), threads: m.threads, steps: steps, cores: cores, cap: m.cap, date: Date.now(),
      rate: steps.find(function (s) { return s[0] === m.threads; })[1] });
    updateChips();
  },
  keep: function (t) {
    this.cache[t.workload] = this.result = t;
    try {
      localStorage.setItem('chdman-web-tuning', JSON.stringify(t));
      localStorage.setItem('chdman-web-tuning-' + t.workload, JSON.stringify(t));
    } catch (e) { /* reuse in memory */ }
  },
  measure: function (onStep) {
    var self = this;
    if (!this.running) {
      this.running = this._measure(onStep).then(function (t) {
        if (!t.skewed) self.keep(t);
        self.running = null;
        updateChips();
        return t;
      }, function (e) { self.running = null; throw e; });
    }
    return this.running;
  },
  _measure: async function (onStep) {
    await Engine.ready();
    if (document.hidden) return { skewed: true };
    // a game's checksum (a core busy) stops now and starts over after the test (crcOf)
    pauseChecksums();
    var psp = this.workload !== 'general', fast = this.workload === 'psp-fast', plan = this.workload === 'psp-plan';
    var HB = psp ? 2048 : 4096, BATCH = psp ? 64 : 16, WARM = psp ? 160 : 250, WINDOW = psp ? 320 : 500, seq = 0;
    var mask = new Uint8Array(BATCH).fill(fast ? 1 : plan ? 0x67 : 15);
    // the default DVD codecs (lzma, zlib, huff, flac): the same work as a real conversion
    var comps = [0x6c7a6d61, 0x7a6c6962, 0x68756666, 0x666c6163];
    if (fast) comps = [0x7a6c6962, 0, 0, 0];
    var rnd = 0x9e3779b9;
    function batch() {
      var d = new Uint8Array(HB * BATCH), dv = new DataView(d.buffer);
      for (var h = 0; h < BATCH; h++) {
        var o = h * HB;
        dv.setUint32(o, ++seq); // every hunk unique, so none is skipped as a duplicate
        for (var i = 8; i < HB; i++) {
          rnd ^= rnd << 13; rnd ^= rnd >>> 17; rnd ^= rnd << 5;
          // half text-like (compressible), half noise, like a typical disc
          d[o + i] = i < HB / 2 ? 97 + ((rnd >>> 0) % 12) : rnd & 255;
        }
      }
      return d;
    }
    var sample = batch();
    var pool = [], steps = [], best = 0, bestN = 1, misses = 0, hidden = document.hidden, failed = false;
    function onVisibility() { if (document.hidden) hidden = true; }
    document.addEventListener('visibilitychange', onVisibility);
    function spawn() {
      var w = new Worker(Engine.workerUrl()), ch = new MessageChannel();
      Engine.post(w, { type: 'helper', port: ch.port2 }, [ch.port2]);
      function bad() { failed = true; }
      w.onmessage = function (e) { if (e.data.type === 'fatal') bad(); };
      w.onerror = w.onmessageerror = ch.port1.onmessageerror = bad;
      ch.port1.postMessage({ type: 'init', hunkbytes: HB, unitbytes: 2048, comps: comps, flags: fast || plan ? 1 : 0 });
      var h = { w: w, port: ch.port1, done: 0, counting: false, live: false, stopped: false };
      ch.port1.onmessage = function (e) {
        if (h.stopped || failed) return;
        var m = e.data;
        if (m && m.type === 'initialized' && m.role === 'init' && m.gen === 1) { h.ready = true; return; }
        if (!m || !h.ready || m.type !== 'result' || !m.meta || m.meta.length !== 8 * BATCH ||
            !h.pending.delete(m.id)) { bad(); return; }
        if (h.counting) h.done += BATCH;
        send(h);
      };
      return h;
    }
    function send(h) {
      if (failed || hidden || h.stopped) return;
      var d = sample.slice(), dv = new DataView(d.buffer);
      for (var k = 0; k < BATCH; k++) dv.setUint32(k * HB, ++seq);
      h.pending.add(seq);
      h.port.postMessage({ type: 'batch', id: seq, items: new Uint32Array(BATCH), codecs: mask, data: d.buffer }, [d.buffer]);
    }
    try {
      var counts = COUNTS.filter(function (n) { return n <= Tuning.cap; });
      for (var ci = 0; ci < counts.length; ci++) {
        var n = counts[ci];
        while (pool.length < n) pool.push(spawn());
        pool.forEach(function (h) { if (!h.live) { h.live = true; h.pending = new Set(); send(h); send(h); } });
        await sleep(WARM);
        if (failed || hidden) break;
        pool.forEach(function (h) { h.done = 0; h.counting = true; });
        var t0 = performance.now();
        await sleep(WINDOW);
        var dt = (performance.now() - t0) / 1000;
        pool.forEach(function (h) { h.counting = false; });
        if (hidden || failed || dt * 1000 > WINDOW * 1.5 || pool.some(function (h) { return !h.ready || !h.done; })) {
          failed = true;
          break;
        }
        var rate = pool.reduce(function (a, h) { return a + h.done; }, 0) * HB / 1048576 / dt;
        steps.push([n, +rate.toFixed(2)]);
        if (onStep) onStep(n, rate);
        if (rate > best * 1.08) { best = rate; bestN = n; misses = 0; }
        // past the reported core count one miss ends it; below it, allow one noisy step
        else if (++misses >= (n > cores ? 1 : 2)) break;
      }
    } catch (e) {
      failed = true;
      throw e;
    } finally {
      pool.forEach(function (h) { h.stopped = true; h.port.onmessage = null; try { h.port.close(); } catch (e) { /* ignore */ } });
      // Retain bestN warm helpers directly into Engine.helperPool so the first job starts with zero cold-start!
      if (!failed && !hidden && best > 0) {
        Engine.adoptHelpers(pool.slice(0, bestN).map(function (h) { return h.w; }));
        pool.slice(bestN).forEach(function (h) { Engine.stop(h.w); });
      } else {
        pool.forEach(function (h) { Engine.stop(h.w); });
      }
      document.removeEventListener('visibilitychange', onVisibility);
    }
    var t = { version: 3, workload: this.workload, key: this.key(), threads: bestN, rate: +best.toFixed(2), steps: steps, cores: cores, cap: Tuning.cap, date: Date.now() };
    if (hidden || failed || !(best > 0)) t.skewed = true;
    return t;
  }
};
Tuning.load();
// Chromium's CPU pressure is plain CPU use, and a conversion fills the CPU on purpose. Its own load would read
// as "critical", so a computer ignores it (see the observer in init). A phone or tablet eases off instead: one
// helper rests after each 30 seconds of unbroken "critical", down to half of them, and each quiet 30 seconds
// brings one back.
function pressureLimit(n) {
  return Math.max(Math.ceil(n / 2), n - restingHelpers);
}
function setCpuCritical(critical) {
  if (critical === cpuCritical) return;
  cpuCritical = critical;
  clearInterval(restTimer);
  restTimer = critical || restingHelpers ? setInterval(restHelpers, DEBUG.pressureStep || 30000) : 0;
}
function restHelpers() {
  var next = Math.max(0, Math.min(Math.floor(threadCount() / 2), restingHelpers + (cpuCritical ? 1 : -1)));
  if (!next && !cpuCritical) { clearInterval(restTimer); restTimer = 0; }
  if (next === restingHelpers) return;
  restingHelpers = next;
  // Limit active compression batches only, keeping the measurement and the idle worker pool intact.
  var run = current && current.run || cli.run;
  if (run && run.applyPressure) run.applyPressure();
  updateChips();
}
// compression threads to use now
function threadCount() {
  if (settings.threads !== 'auto') return settings.threads;
  return Math.min(Tuning.result ? Tuning.result.threads : Math.max(Tuning.hint, Math.min(maxThreads, isMobile ? 4 : 8)), Tuning.cap);
}
// helper workers for verify and extract, which decompress the hunks chdman is about to read. The job
// worker waits for them more than half the time on two cores, so it isn't given a core of its own.
function readHelpers() {
  var nt = threadCount();
  return nt > 1 ? nt : 0;
}
// A short desktop job can finish sooner than a full calibration. Never persist a guess.
function needsCalibration(bytes) {
  return settings.threads === 'auto' && !Tuning.result && Tuning.cap > 1 &&
    (isMobile || !(bytes > 0 && bytes <= 128 * 1048576));
}
function queuedImageBytes(job) {
  return queue.reduce(function (sum, j) {
    return j.kind === 'create' && j.disc !== 'ld' && j.opts.preset !== 'none' ? sum + jobImageBytes(j) : sum;
  }, jobImageBytes(job));
}

/* ============================================================
   private browser storage (OPFS) bookkeeping
   ============================================================ */
// the names of the Web Locks held now (open visits), or null where the browser can't tell
async function heldLocks() {
  try {
    if (navigator.locks && navigator.locks.query) {
      var q = await navigator.locks.query();
      return new Set((q.held || []).map(function (l) { return l.name; }));
    }
  } catch (e) { /* unknown */ }
  return null;
}
/* Persistent output folder handle (IndexedDB 'chdman-handles'): remembers the chosen directory across visits
   and checks/re-requests permission (Chrome 122+ persistent permissions) on the first click gesture. */
var HandleStore = {
  DB: 'chdman-handles', STORE: 'handles',
  open: function () {
    return new Promise(function (resolve, reject) {
      if (typeof indexedDB === 'undefined') { reject(new Error('no indexedDB')); return; }
      var req = indexedDB.open(HandleStore.DB, 1);
      req.onupgradeneeded = function () { req.result.createObjectStore(HandleStore.STORE); };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  },
  get: async function (key) {
    try {
      var db = await this.open();
      return await new Promise(function (resolve) {
        var tx = db.transaction(HandleStore.STORE, 'readonly');
        var req = tx.objectStore(HandleStore.STORE).get(key || 'outDir');
        req.onsuccess = function () { db.close(); resolve(req.result || null); };
        req.onerror = function () { db.close(); resolve(null); };
      });
    } catch (e) { return null; }
  },
  put: async function (handle, key) {
    try {
      var db = await this.open();
      await new Promise(function (resolve) {
        var tx = db.transaction(HandleStore.STORE, 'readwrite');
        tx.objectStore(HandleStore.STORE).put(handle, key || 'outDir');
        tx.oncomplete = tx.onerror = tx.onabort = function () { db.close(); resolve(); };
      });
    } catch (e) { /* uncloneable mock or private window */ }
  },
  clear: async function (key) {
    try {
      var db = await this.open();
      await new Promise(function (resolve) {
        var tx = db.transaction(HandleStore.STORE, 'readwrite');
        tx.objectStore(HandleStore.STORE).delete(key || 'outDir');
        tx.oncomplete = tx.onerror = tx.onabort = function () { db.close(); resolve(); };
      });
    } catch (e) { /* ignore */ }
  }
};

var storeKnown;
var Store = {
  available: false,
  // resolved once available is known, which Firefox can take a while over on a busy computer: whatever chooses
  // where to keep something waits for it
  ready: new Promise(function (resolve) { storeKnown = resolve; }),
  session: 's' + Date.now().toString(36) + uid(),
  init: async function () {
    // held while this visit lasts, so other visits can tell it is still open (Recovery)
    if (navigator.locks && navigator.locks.request) {
      var sessKey = 'chdman-web-' + this.session;
      await new Promise(function (acquired) {
        var timer = setTimeout(acquired, 500);
        navigator.locks.request(sessKey, function () {
          clearTimeout(timer);
          acquired();
          return new Promise(function () {});
        }).catch(function () { clearTimeout(timer); acquired(); });
      });
    }
    var work = null;
    if (DEBUG.storeDelay) await sleep(DEBUG.storeDelay); // testing: a slow check
    try {
      if (!navigator.storage || !navigator.storage.getDirectory) throw new Error('no private storage');
      var root = await navigator.storage.getDirectory();
      work = await root.getDirectoryHandle('chdman-work', { create: true });
      this.available = true;
      // silently ask for persistent storage in installed standalone PWAs / Home Screen apps
      var standalone = iosHomeApp || !!(window.matchMedia && matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches);
      if (standalone && navigator.storage.persist && navigator.storage.persisted) {
        navigator.storage.persisted().then(function (ok) { if (!ok) navigator.storage.persist().catch(function () {}); }).catch(function () {});
      }
    } catch (e) { this.available = false; }
    storeKnown();
    // (each step on its own: one that fails leaves the others, and the page, working)
    try {
      if (work) await this.cleanupStale(work);
      // results in memory (a page opened as a file in Chrome or Edge, older browsers): nothing to keep,
      // but say what an ended visit lost
      else Recovery.settle(Recovery.read(), [], await heldLocks(), {});
    } catch (e) { /* what an ended visit left stays for the next one */ }
    if (work) try { await Unzip.cleanup(); } catch (e) { /* ignore */ }
    this.checked = true;
  },
  readPacket: async function (dir, name) {
    var fh;
    try { fh = await dir.getFileHandle(name); }
    catch (e) { if (e.name === 'NotFoundError') return null; throw e; }
    var file = await fh.getFile();
    if (!file.size && name !== 'result.v1') return null;
    if (file.size < 5 || file.size >= 65536) throw new Error('Invalid recovery record size');
    var buf = await file.arrayBuffer(), bytes = new Uint8Array(buf, 4);
    if (new DataView(buf).getUint32(0, true) !== crc32Bytes(bytes)) throw new Error('Incomplete recovery record');
    return JSON.parse(new TextDecoder().decode(bytes));
  },
  // OPFS remains discoverable even after a failed or stale localStorage write.
  readCheckpoint: async function (dir, session, id) {
    var best = null, error = null;
    for (var i = 0; i < 2; i++) {
      try {
        var c = await this.readPacket(dir, 'ckpt.' + i);
        if (!c || c.v !== 1 || !c.jobMeta || !Array.isArray(c.jobMeta.inputs) ||
            typeof c.jobMeta.argsSig !== 'string' || typeof c.jobMeta.title !== 'string' ||
            !Number.isSafeInteger(c.nextHunk) || c.nextHunk <= 0 || c.nextHunk % 256 ||
            !(c.nextHunk + 256 < c.hunkCount) || !(c.writeOffset >= c.metaEnd)) continue;
        if (!best || c.seq > best.seq) best = c;
      } catch (e) { error = e; }
    }
    if (!best && error) throw error;
    if (!best) return null;
    var log = await (await dir.getFileHandle('ckpt.log')).getFile();
    var slot = await (await dir.getFileHandle('slot0')).getFile();
    if (log.size < best.nextHunk * 32 || slot.size < best.writeOffset) return null;
    return { jobId: id, session: session, title: best.jobMeta.title, outName: best.jobMeta.outName,
      inputs: best.jobMeta.inputs, argsSig: best.jobMeta.argsSig, pct: 100 * best.nextHunk / best.hunkCount,
      nextHunk: best.nextHunk, hunkCount: best.hunkCount, ts: best.ts };
  },
  readResult: async function (dir, session, id) {
    var rec = await this.readPacket(dir, 'result.v1');
    if (!rec) return null;
    if (rec.v !== 1 || rec.session !== session || rec.id !== id || typeof rec.title !== 'string' ||
        !Array.isArray(rec.outputs) || !rec.outputs.length) throw new Error('Invalid result identity');
    if (!/^[a-z0-9]{1,8}$/.test(rec.generation || '')) throw new Error('Invalid result generation');
    var slots = new Set();
    for (var i = 0; i < rec.outputs.length; i++) {
      var o = rec.outputs[i];
      if (o.kind !== 'opfs' || !/^slot[0-9]+$/.test(o.slot) || slots.has(o.slot) ||
          typeof o.name !== 'string' || !o.name || /[\\/]/.test(o.name)) throw new Error('Invalid result slot');
      slots.add(o.slot);
      o.generation = rec.generation;
      var output = await (await dir.getFileHandle(o.slot)).getFile();
      if (output.size !== o.size) throw new Error('Result size changed');
      if (o.header || /\.chd$/i.test(o.name)) {
        if (!Array.isArray(o.header) || o.header.length !== 124) throw new Error('Missing CHD header');
        var header = new Uint8Array(await output.slice(0, 124).arrayBuffer());
        if (header.length !== 124 || header.some(function (x, idx) { return x !== o.header[idx]; })) throw new Error('Result header changed');
      }
    }
    return rec;
  },
  publish: async function (job) {
    var id = job.storeId || job.id, session = job.storeSession || this.session;
    var outputs = job.outputs.filter(function (o) { return o.kind === 'opfs' && !o.input && !o.downloaded; });
    if (!outputs.length) return true;
    var generation = uid();
    var record = { v: 1, id: id, session: session, generation: generation, title: job.title, outputs: outputs.map(function (o) {
      o.generation = generation;
      return { kind: 'opfs', slot: o.slot, name: o.name, size: o.size, header: o.header ? Array.from(o.header) : null };
    }) };
    if (new TextEncoder().encode(JSON.stringify(record)).length >= 65532) return false;
    try {
      var dir = await navigator.storage.getDirectory(), path = this.dirPath(id, session);
      for (var i = 0; i < path.length; i++) dir = await dir.getDirectoryHandle(path[i]);
      var ok = await new Promise(function (resolve) {
        var w = Engine.borrowCoord(), settled = false, timer = setTimeout(function () { end(false); }, 5000);
        function end(success) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (success) Engine.returnCoord(w, 0, false);
          else Engine.stop(w);
          resolve(success);
        }
        w.onmessage = function (e) { if (e.data.type === 'recorded') end(e.data.ok); };
        w.onerror = function () { end(false); };
        try { w.postMessage({ type: 'record-result', dir: dir, record: record }); }
        catch (e) { end(false); }
      });
      if (!ok) return false;
      var check = await this.readResult(dir, session, id);
      return check && check.generation === generation;
    } catch (e) { return false; }
  },
  acknowledge: async function (session, id, out) {
    try {
      var d = await navigator.storage.getDirectory(), path = this.dirPath(id, session);
      for (var i = 0; i < path.length; i++) d = await d.getDirectoryHandle(path[i]);
      // An empty acknowledgement is atomic, even for a partial multi-file save.
      // A late acknowledgement must never retire a later run of the same job.
      await d.getFileHandle('saved-' + out.generation + '-' + out.slot, { create: true });
    } catch (e) { /* legacy job or already removed */ }
  },
  cleanupStale: async function (work) {
    var held = await heldLocks();
    var names = [];
    try { for await (var entry of work.keys()) names.push(entry); } catch (e) { return; }
    var records = Recovery.read(), ckptValid = {};
    for (var i = 0; i < names.length; i++) {
      var n = names[i];
      if (n === this.session) continue;
      var stale;
      if (held) stale = !held.has('chdman-web-' + n);
      else if (records[n] && records[n].alive) stale = Date.now() - records[n].alive >= 5 * 60000;
      else {
        var t = parseInt(n.slice(1, 9), 36);
        stale = !t || Date.now() - t > 6 * 3600e3;
      }
      if (!stale) continue;
      var sessionDir, uncertain = false;
      try { sessionDir = await work.getDirectoryHandle(n); } catch (e) { continue; }
      var record = records[n] || { results: {} };
      // Only a validated on-disk checkpoint can be offered, even with stale cache data.
      record.ckpt = null;
      for await (var entryPair of sessionDir.entries()) {
        var id = entryPair[0], sub = entryPair[1];
        if (sub.kind !== 'directory' || !/^[-a-zA-Z0-9_]+$/.test(id) || id in Object.prototype) continue;
        try {
          var completed;
          try { completed = await this.readResult(sub, n, id); }
          catch (err) { uncertain = true; delete record.results[id]; completed = null; }
          if (!completed) {
            var recovered = await this.readCheckpoint(sub, n, id);
            if (recovered && (!record.ckpt || recovered.ts >= record.ckpt.ts)) record.ckpt = recovered;
            if (!recovered && record.ckpt && record.ckpt.jobId === id) record.ckpt = null;
            continue;
          }
          if (record.retired && record.retired[id] === completed.generation) {
            delete record.results[id];
            continue;
          }
          var known = record.results[id], saved = new Set();
          for await (var filename of sub.keys()) saved.add(filename);
          if (known && known.generation !== completed.generation) known = null;
          // A partial save or late identification updates names and the unsaved subset.
          var outputs = completed.outputs.filter(function (o) {
            if (saved.has('saved-' + completed.generation + '-' + o.slot)) return false;
            if (!known) return true;
            var match = known.outputs.find(function (x) { return x.slot === o.slot; });
            if (match) o.name = match.name;
            return !!match;
          });
          if (outputs.length) record.results[id] = { title: known ? known.title : completed.title, generation: completed.generation, outputs: outputs };
          else delete record.results[id];
          if (record.ckpt && record.ckpt.jobId === id) record.ckpt = null;
        } catch (e) {
          // Never delete ambiguous storage on a transient read error or torn marker.
          uncertain = true;
          delete record.results[id];
        }
      }
      records[n] = record;
      var cOk = !!record.ckpt;
      ckptValid[n] = cOk;
      // a closed or reloaded visit: keep its finished results that weren't saved, or its resumable checkpoint (Recovery)
      if (Recovery.adopt(n, records[n], cOk) || uncertain) continue;
      try { await work.removeEntry(n, { recursive: true }); } catch (e) { /* in use */ }
    }
    Recovery.settle(records, names, held, ckptValid);
  },
  dirPath: function (jobId, session) { return ['chdman-work', session || this.session, jobId]; },
  // a run about to write the job's folder: a removal still retrying on it (removeJob) gives up
  runs: {},
  claim: function (jobId) { this.runs[jobId] = (this.runs[jobId] || 0) + 1; return this.dirPath(jobId); },
  // session: an earlier visit's (Recovery), else this one's
  file: async function (jobId, slot, session) {
    var d = await navigator.storage.getDirectory();
    var p = this.dirPath(jobId, session);
    for (var i = 0; i < p.length; i++) d = await d.getDirectoryHandle(p[i]);
    return (await d.getFileHandle(slot)).getFile();
  },
  clearCheckpoint: async function (jobId, session) {
    try {
      var d = await navigator.storage.getDirectory();
      var path = this.dirPath(jobId, session);
      for (var i = 0; i < path.length; i++) d = await d.getDirectoryHandle(path[i]);
      await Promise.all(['ckpt.0', 'ckpt.1', 'ckpt.log'].map(function (key) {
        return d.removeEntry(key).catch(function () { /* already removed */ });
      }));
    } catch (e) { /* a discarded job no longer has a directory */ }
  },
  removeJob: async function (jobId, session) {
    var run = this.runs[jobId];
    Recovery.forget(jobId, session);
    if (!navigator.storage || !navigator.storage.getDirectory) return;
    try {
      var d = await navigator.storage.getDirectory();
      d = await d.getDirectoryHandle('chdman-work');
      d = await d.getDirectoryHandle(session || this.session);
      // right after a cancel, the stopped worker's files can stay locked for a moment: try again,
      // unless the job runs again meanwhile
      for (var t = 0; ; t++) {
        if (!session && this.runs[jobId] !== run) return;
        try { await d.removeEntry(jobId, { recursive: true }); break; }
        catch (e) { if (e && e.name === 'NotFoundError' || t >= 5) throw e; await sleep(200 << t); }
      }
      if (session) { // an earlier visit's folder goes once it's empty
        var left = false;
        for await (var k of d.keys()) { left = true; void k; break; }
        if (!left) await (await (await navigator.storage.getDirectory()).getDirectoryHandle('chdman-work')).removeEntry(session, { recursive: true });
      }
    } catch (e) { /* ignore */ }
  },
  estimate: async function () {
    try { return await navigator.storage.estimate(); } catch (e) { return null; }
  }
};

/* ============================================================
   results that outlive a reload
   iOS reloads a page that it stopped to free memory or after it sat in the background
   (docs/ios/limits.md), and an unsaved CHD went with the old visit's storage. So each visit
   keeps a small record in localStorage (the job running now, and finished results in private
   storage not saved yet); at the next start, Store.cleanupStale keeps those results, and the
   page lists them, with the job that didn't finish.
   ============================================================ */
var Recovery = {
  KEY: 'chdman-web-sessions',
  earlier: [], // [{ session, jobId, title, outputs: [{ name, size, slot, kind, session }] }]
  resumable: [], // [{ session, jobId, title, outName, pct, nextHunk, hunkCount, inputs, argsSig, ts }]
  stopped: [], // titles of jobs that were running when their visit ended
  lost: [], // results an ended visit held only in memory: [{ title, name }]
  // the records, with only what has the shape this version writes (a damaged or foreign one is no more)
  read: function () {
    var v, out = {};
    try { v = JSON.parse(localStorage.getItem(this.KEY) || '{}'); } catch (e) { return {}; }
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    Object.keys(v).forEach(function (k) {
      var rec = v[k], results = {};
      if (!rec || typeof rec !== 'object') return;
      var rs = rec.results && typeof rec.results === 'object' ? rec.results : {};
      Object.keys(rs).forEach(function (id) {
        var r = rs[id];
        if (r && typeof r === 'object' && Array.isArray(r.outputs)) {
          results[id] = { title: String(r.title || ''), generation: r.generation, outputs: r.outputs.filter(function (o) { return o && typeof o === 'object' && typeof o.name === 'string'; }) };
        }
      });
      var ck = rec.ckpt && typeof rec.ckpt === 'object' && typeof rec.ckpt.jobId === 'string' && Array.isArray(rec.ckpt.inputs) ? rec.ckpt : null;
      out[k] = Object.assign({}, rec, { results: results, running: typeof rec.running === 'string' ? rec.running : null, ckpt: ck });
    });
    return out;
  },
  write: function (all) {
    try {
      if (Object.keys(all).length) localStorage.setItem(this.KEY, JSON.stringify(all));
      else localStorage.removeItem(this.KEY);
    } catch (e) { /* ignore */ }
  },
  update: function (fn, session) {
    var all = this.read(), key = session || Store.session;
    var rec = all[key] || { results: {} };
    rec.results = rec.results || {};
    fn(rec);
    if (key === Store.session) rec.alive = Date.now(); // for visits in browsers without Web Locks (settle)
    if (!rec.running && !rec.ckpt && !rec.retired && !Object.keys(rec.results).length) delete all[key];
    else all[key] = rec;
    this.write(all);
  },
  running: function (job) {
    this.runs++;
    this.update(function (rec) { rec.running = job ? job.title : null; });
  },
  // The running job failed. Once a reload or close has begun, WebKit fails the job worker's reads before the page
  // is gone. Such a job keeps its record and its checkpoint, so that the next visit says it didn't finish and can
  // go on with it. They go when the page is still here 3 s later (the visitor stayed), unless the job runs again.
  leaving: false,
  leave: function () {
    var self = this;
    this.leaving = true;
    clearTimeout(this.leaveTimer);
    this.leaveTimer = setTimeout(function () { self.leaving = false; }, 5000); // (still here: the visitor stayed)
  },
  runs: 0,
  failed: function (r, forget) {
    var self = this, at = this.runs, run = Store.runs[r.storeId];
    function clean() {
      if (self.runs === at) self.running(null);
      if (forget && Store.runs[r.storeId] === run) forgetStore(r);
    }
    if (this.leaving) setTimeout(clean, 3000);
    else clean();
  },
  checkpoint: function (meta, session) {
    this.update(function (rec) { rec.ckpt = meta || null; }, session);
  },
  forgetCkpt: function (jobId, session) {
    this.update(function (rec) { if (rec.ckpt && (!jobId || rec.ckpt.jobId === jobId)) rec.ckpt = null; }, session);
  },
  // results in memory ('blob') are recorded too: a reload loses them, and the next visit says so
  finished: function (job) {
    if (job.publishing || job.recoveryWarning) return;
    var outs = job.outputs.filter(function (o) { return (o.kind === 'opfs' || o.kind === 'blob') && !o.downloaded && !o.input; });
    var storeId = job.storeId || job.id, storeSess = job.storeSession || Store.session;
    this.update(function (rec) {
      if (rec.retired) delete rec.retired[storeId];
      if (rec.ckpt && rec.ckpt.jobId === storeId) rec.ckpt = null;
      if (outs.length) rec.results[storeId] = { title: job.title, generation: outs[0].generation, outputs: outs.map(function (o) { return { name: o.name, size: o.size, slot: o.slot, kind: o.kind }; }) };
      else delete rec.results[storeId];
    }, storeSess);
  },
  saved: function (job, out) {
    var id = out.storeJobId || job.storeId || job.id;
    var session = out.session || job.storeSession || Store.session;
    var last = out.kind === 'opfs' && !job.outputs.some(function (o) { return o !== out && o.kind === 'opfs' && !o.downloaded; });
    if (out.kind === 'opfs' && out.generation) Store.acknowledge(session, id, out);
    if (last && job.recoveryWarning) Store.clearCheckpoint(id, session);
    this.update(function (rec) {
      if (last) {
        if (out.generation) {
          rec.retired = rec.retired || {};
          rec.retired[id] = out.generation;
        }
        if (rec.ckpt && rec.ckpt.jobId === id) rec.ckpt = null;
      }
      var r = rec.results[id];
      if (!r) return;
      r.outputs = r.outputs.filter(function (o) { return o.slot != null ? o.slot !== out.slot : o.name !== out.name; });
      if (!r.outputs.length) delete rec.results[id];
    }, out.session || job.storeSession);
  },
  forget: function (jobId, session) {
    this.update(function (rec) {
      if (rec.retired) {
        delete rec.retired[jobId];
        if (!Object.keys(rec.retired).length) delete rec.retired;
      }
      delete rec.results[jobId];
      if (rec.ckpt && rec.ckpt.jobId === jobId) rec.ckpt = null;
    }, session);
  },
  // a record's results still in storage (records from before 1.3.4 have only those)
  kept: function (rec) {
    var out = {};
    Object.keys(rec.results || {}).forEach(function (id) {
      var r = rec.results[id], o = r.outputs.filter(function (x) { return (x.kind || 'opfs') === 'opfs'; });
      if (o.length) out[id] = { title: r.title, generation: r.generation, outputs: o };
    });
    return out;
  },
  // an ended visit's losses: the job it was running (unless resumable), and the results it held in memory
  report: function (rec, hasResumable) {
    var self = this;
    if (rec.running && !hasResumable) this.stopped.push(rec.running);
    Object.keys(rec.results || {}).forEach(function (id) {
      var r = rec.results[id];
      r.outputs.forEach(function (o) { if (o.kind === 'blob') self.lost.push({ title: r.title, name: o.name }); });
    });
  },
  // at start, for a visit that has ended: true if it left unsaved results or a resumable checkpoint (its folder is then kept)
  adopt: function (session, rec, ckptOk) {
    if (!rec) return false;
    if (this.earlier.some(function (e) { return e.session === session; }) || this.resumable.some(function (c) { return c.session === session; })) return true; // listed already
    var hasCkpt = !!(ckptOk && rec.ckpt);
    this.report(rec, hasCkpt);
    if (hasCkpt) {
      this.resumable.push(Object.assign({}, rec.ckpt, { session: session }));
    }
    var res = this.kept(rec), ids = Object.keys(res);
    for (var i = 0; i < ids.length; i++) {
      var r = res[ids[i]];
      this.earlier.push({ session: session, jobId: ids[i], title: r.title, outputs: r.outputs.map(function (o) { return { name: o.name, size: o.size, slot: o.slot, kind: 'opfs', generation: r.generation, session: session, storeJobId: ids[i] }; }) });
    }
    return ids.length > 0 || hasCkpt;
  },
  // records of other visits: keep those still open, and ended ones' results/checkpoints still in storage; report
  // what ended visits without a folder lost (they kept everything in memory, or ran no job to the end)
  settle: function (records, names, held, ckptValid) {
    var keep = {}, self = this;
    ckptValid = ckptValid || {};
    Object.keys(records).forEach(function (k) {
      if (k === Store.session) return;
      // open: holds its Web Lock; where the browser has none, wrote its record in the last few minutes
      var rec = records[k], open = held ? held.has('chdman-web-' + k) : !!rec.alive && Date.now() - rec.alive < 5 * 60000;
      if (open) { keep[k] = rec; return; }
      if (names.indexOf(k) >= 0) {
        var res = self.kept(rec), keepCk = ckptValid[k] ? rec.ckpt : null;
        if (Object.keys(res).length || keepCk) keep[k] = { results: res, ckpt: keepCk };
        return;
      }
      self.report(rec, false);
    });
    // records written meanwhile, while old folders were deleted: this visit's, and those of other open
    // visits (or visits opened since), which keep their newest state
    var all = this.read();
    Object.keys(all).forEach(function (k) {
      var open = held ? held.has('chdman-web-' + k) : !!all[k].alive && Date.now() - all[k].alive < 5 * 60000;
      if (k === Store.session || open || !(k in records)) keep[k] = all[k];
    });
    this.write(keep);
  }
};

// without Web Locks, a visit with a record keeps it fresh, so other visits leave it alone (settle)
if (!(navigator.locks && navigator.locks.query)) {
  setInterval(function () { if (Recovery.read()[Store.session]) Recovery.update(function () {}); }, 60000);
}

/* ============================================================
   disc descriptors (.cue / .gdi / .toc)
   ============================================================ */
// what to do about a descriptor without tracks: the image can come on its own
var NO_TRACKS_NEXT = ' Remove this card and add the image (.bin or .img) by itself: Discpress reads a data disc\u2019s image without a cue sheet, as a single track.';
// a descriptor line's words as chdman 0.289 reads them (cdrom_file::tokenize): double and single
// quotes each group a word and can start or end anywhere in it, and aren't part of it.
// Each word: {text, start, end} (its span in the line, quotes included)
function chdWords(line) {
  var out = [], i = 0, n = line.length;
  while (i < n) {
    while (i < n && /\s/.test(line[i])) i++;
    if (i >= n) break;
    var start = i, text = '', dq = false, sq = false;
    for (; i < n; i++) {
      var c = line[i];
      if (!sq && c === '"') dq = !dq;
      else if (!dq && c === "'") sq = !sq;
      else if (!sq && !dq && /\s/.test(c)) break;
      else text += c;
    }
    out.push({ text: text, start: start, end: i });
  }
  return out;
}
function tokenize(line) { return chdWords(line).map(function (w) { return w.text; }); }
// the file a cue FILE line or a TOC FILE/DATAFILE/AUDIOFILE line names: its word, or null
function refWord(kind, line) {
  var w = chdWords(line), k = w[0] && w[0].text.toUpperCase();
  if (w.length < 2) return null;
  if (kind === 'cue' ? k === 'FILE' : kind === 'toc' && /^(FILE|DATAFILE|AUDIOFILE)$/.test(k)) return w[1];
  return null;
}
// The name a file goes by in the engine: without double quotes, which a descriptor has no way to write (chdman, and
// chdWords as it does, reads "Game "Gold".bin" as Game Gold.bin)
function engineName(n) { return n.replace(/"/g, ''); }
function refKey(r) { return r.replace(/\\/g, '/').toLowerCase(); }
// the files a descriptor names, each once (Game.bin and game.bin are one file, as on Windows); all:
// every reference as written
function parseRefs(kind, text, all) {
  var refs = [], lines = text.replace(/^﻿/, '').split(/\r?\n/);
  if (kind === 'cue' || kind === 'toc') {
    lines.forEach(function (ln) {
      var w = refWord(kind, ln);
      if (w) refs.push(w.text);
    });
  } else if (kind === 'gdi') {
    lines.slice(1).forEach(function (ln) {
      var t = tokenize(ln);
      if (t.length >= 5) refs.push(t[4]);
    });
  }
  if (all) return refs.filter(Boolean);
  var low = refs.map(refKey);
  return refs.filter(function (r, i) { return r && low.indexOf(low[i]) === i; });
}
// map: a reference (lower case, / for \\) -> the file's name; only references that differ are rewritten
function rewriteRefs(kind, text, map) {
  var lines = text.replace(/^﻿/, '').split(/\r?\n/);
  var to_ = function (r) { var n = engineName(map[refKey(r)] || ''); return n && n !== r ? n : null; };
  return lines.map(function (ln, idx) {
    if (kind === 'cue' || kind === 'toc') {
      var w = refWord(kind, ln), to = w && to_(w.text);
      return to ? ln.slice(0, w.start) + '"' + to + '"' + ln.slice(w.end) : ln;
    }
    if (kind === 'gdi' && idx > 0) {
      var t = tokenize(ln), tg = t.length >= 5 && to_(t[4]);
      if (tg) {
        t[4] = /[\s']/.test(tg) ? '"' + tg + '"' : tg;
        return t.join(' ');
      }
    }
    return ln;
  }).join('\n');
}
// chdman reads a descriptor's bytes as they are and matches keywords case-sensitively: a byte order
// mark, UTF-16 or lower-case keywords leave it with no tracks, and with no tracks (or a track number
// outside 1-99) it never finishes. So the page decodes the text itself, gives chdman a corrected
// copy when needed (fixDescriptor), and refuses what chdman would not convert.
function decodeText(b) {
  if (b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) return { text: new TextDecoder().decode(b.subarray(3)), recoded: true };
  if (b[0] === 0xFF && b[1] === 0xFE) return { text: new TextDecoder('utf-16le').decode(b.subarray(2)), recoded: true };
  if (b[0] === 0xFE && b[1] === 0xFF) return { text: new TextDecoder('utf-16be').decode(b.subarray(2)), recoded: true };
  try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(b), recoded: false }; }
  catch (e) { return { text: new TextDecoder('windows-1252').decode(b), recoded: true }; }
}
// A CloneCD control file (.ccd, INI style) as a cue sheet for its image: the .img holds raw 2,352-byte
// sectors from LBA 0, and each [TRACK n] gives MODE (0 audio, 1 or 2 data) and INDEX n=LBA.
// Returns {text, changed, problem} like fixDescriptor. The .sub (subchannel) has no place in the CHD.
function ccdToCue(text, img) {
  var sec = {}, cur = null;
  text.split(/\r\n|\r|\n/).forEach(function (ln) {
    var m = /^\s*\[([^\]]+)\]\s*$/.exec(ln);
    if (m) { cur = sec[m[1].trim().toUpperCase().replace(/\s+/g, ' ')] = {}; return; }
    // key = value, split on the first "=" (a regex here backtracked for minutes on a long line without one)
    var eq = ln.indexOf('='), key = eq > 0 ? ln.slice(0, eq).trim() : '';
    if (key && key.indexOf(';') < 0 && cur) cur[key.toUpperCase().replace(/\s+/g, ' ')] = ln.slice(eq + 1).trim();
  });
  var fail = function (why) { return { text: '', changed: true, problem: why }; };
  if (!sec.CLONECD) return fail('This .ccd file is not a CloneCD control file.');
  var disc = sec.DISC || {};
  if (+disc.SESSIONS > 1) return fail('This CloneCD image has ' + (+disc.SESSIONS) + ' sessions; only single-session images can be converted.');
  if (+disc.DATATRACKSSCRAMBLED) return fail('This CloneCD image has scrambled data tracks.');
  var msf = function (f) { var p = function (n) { return (n < 10 ? '0' : '') + n; }; return p(Math.floor(f / 4500)) + ':' + p(Math.floor(f / 75) % 60) + ':' + p(f % 75); };
  var types = ['AUDIO', 'MODE1/2352', 'MODE2/2352'], lines = ['FILE "' + engineName(img) + '" BINARY'], n = 0, last = -1;
  for (var t = 1; t <= 99; t++) {
    var tr = sec['TRACK ' + t];
    if (!tr) continue;
    var type = /^\d+$/.test(tr.MODE || '') ? types[+tr.MODE] : null, i1 = tr['INDEX 1'], i0 = tr['INDEX 0'];
    if (!type) return fail('Track ' + t + ' has a mode (' + (tr.MODE || 'none') + ') CloneCD images don\u2019t use.');
    if (!/^\d+$/.test(i1 || '') || (i0 != null && !/^\d+$/.test(i0)) || (i0 != null && +i0 > +i1) || +(i0 != null ? i0 : i1) < last)
      return fail('Track ' + t + ' has unreadable or out-of-order index positions.');
    last = +i1;
    // numbered from 1 in order, as chdman reads a cue's track numbers as positions
    lines.push('  TRACK ' + (++n < 10 ? '0' : '') + n + ' ' + type);
    if (i0 != null && +i0 < +i1) lines.push('    INDEX 00 ' + msf(+i0));
    lines.push('    INDEX 01 ' + msf(+i1));
  }
  if (!n) {
    // CloneCD 2 omits [TRACK n] and stores tracks in [Entry 0]..[Entry K] (Point 0x01..0x63)
    var hexOrDec = function (v) { return /^0x/i.test(v || '') ? parseInt(v, 16) : parseInt(v || '', 10); };
    var dataMode = (sec['SESSION 1'] && +sec['SESSION 1'].PREGAPMODE === 2) ? 'MODE2/2352' : 'MODE1/2352';
    var entries = [];
    Object.keys(sec).forEach(function (k) {
      if (!/^ENTRY \d+$/.test(k)) return;
      var ent = sec[k];
      if (ent.SESSION != null && +ent.SESSION !== 1) return;
      var pt = hexOrDec(ent.POINT);
      if (!(pt >= 1 && pt <= 99)) return;
      var plba = /^-?\d+$/.test(ent.PLBA || '') ? +ent.PLBA
        : (/^\d+$/.test(ent.PMIN || '') && /^\d+$/.test(ent.PSEC || '') && /^\d+$/.test(ent.PFRAME || '')
          ? (+ent.PMIN * 60 + +ent.PSEC) * 75 + +ent.PFRAME - 150 : NaN);
      var ctrl = hexOrDec(ent.CONTROL);
      entries.push({ no: pt, plba: plba, type: !isNaN(ctrl) && (ctrl & 4) ? dataMode : 'AUDIO' });
    });
    entries.sort(function (a, b) { return a.no - b.no; });
    for (var ei = 0; ei < entries.length; ei++) {
      var ee = entries[ei];
      if (!isFinite(ee.plba) || ee.plba < 0 || ee.plba < last) return fail('Track ' + ee.no + ' has unreadable or out-of-order index positions.');
      last = ee.plba;
      lines.push('  TRACK ' + (++n < 10 ? '0' : '') + n + ' ' + ee.type);
      lines.push('    INDEX 01 ' + msf(ee.plba));
    }
  }
  if (!n) return fail('This .ccd file lists no tracks (CloneCD 3 and later list them as [TRACK n]).' + NO_TRACKS_NEXT);
  return { text: lines.join('\n') + '\n', changed: true, problem: '' };
}
// returns {text, changed, problem}: the text chdman should read, and why it can't be converted.
// Lines may end in CR alone (classic Mac OS), which chdman reads as a single line.
function fixDescriptor(kind, text) {
  var lines = text.split(/\r\n|\r|\n/), tracks = 0, problem = '';
  if (kind === 'cue') {
    lines = lines.map(function (ln) {
      var m = /^(\s*)(\S+)(.*)$/.exec(ln);
      if (!m) return ln;
      var k = m[2].toUpperCase(), rest = m[3];
      if (k === 'FILE') {
        // a name with spaces or an apostrophe, not in quotes (FILE Tony's Game.bin BINARY): chdman would
        // split it into words, so its copy gets the name in double quotes
        var uq = /^(\s+)([^"]+?)(\s+)(BINARY|MOTOROLA|WAVE|MP3|AIFF|FLAC|OGG|OPUS|WV|APE)(\s*)$/i.exec(rest);
        if (uq && /[\s']/.test(uq[2]) && !/^'[^']*'$/.test(uq[2])) rest = uq[1] + '"' + uq[2] + '"' + uq[3] + uq[4] + uq[5];
        // quotes inside the quotes (FILE "Game "Gold Edition".bin" BINARY) split the name too
        var iq = /^(\s+")(.*)("\s+\S+\s*)$/.exec(rest);
        if (iq) rest = iq[1] + engineName(iq[2]) + iq[3];
        rest = rest.replace(/^(\s+(?:"[^"]*"|'[^']*'|\S+)\s+)(\S+)/, function (a, pre, type) { return pre + type.toUpperCase(); });
      }
      else if (k === 'TRACK') {
        rest = rest.toUpperCase();
        tracks++;
        var n = parseInt(rest, 10);
        if (!(n >= 1 && n <= 99) && !problem) problem = 'Track numbers go from 01 to 99, but this CUE file has \u201c' + ln.trim() + '\u201d.';
        // CD+G (karaoke graphics in the subchannel): rewrite to AUDIO RW_RAW, which chdman 0.289 parses natively
        else if (/^\s+\d+\s+CDG\b/.test(rest)) rest = rest.replace(/^(\s+\d+\s+)CDG\b/, '$1AUDIO RW_RAW');
      } else if (k === 'FLAGS') rest = rest.toUpperCase();
      else if (k === 'REM') rest = rest.replace(/^(\s+)(SESSION|PREGAP|LEAD-OUT|LEAD-IN|SINGLE-DENSITY AREA|HIGH-DENSITY AREA)\b/i, function (a, sp, w) { return sp + w.toUpperCase(); });
      else if (!/^(INDEX|PREGAP|POSTGAP)$/.test(k)) return ln;
      return m[1] + k + rest;
    });
    if (!tracks) problem = 'This CUE file lists no tracks.' + NO_TRACKS_NEXT;
  } else if (kind === 'toc') {
    // the engine reads cdrdao's TOC grammar (a missing length is the rest of the file); a TOC without
    // tracks is still refused, as chdman 0.289 never finished on one
    lines.forEach(function (ln) { if (tokenize(ln)[0] === 'TRACK') tracks++; });
    if (!tracks) problem = 'This TOC file lists no tracks.' + NO_TRACKS_NEXT;
  } else if (kind === 'gdi') {
    lines.slice(1).forEach(function (ln) { if (tokenize(ln).length >= 5) tracks++; });
    if (!tracks) problem = 'This GDI file lists no tracks.' + NO_TRACKS_NEXT;
  } else {
    return { text: text, changed: false, problem: '' };
  }
  var out = lines.join('\n');
  return { text: out, changed: out !== text.split(/\r?\n/).join('\n'), problem: problem };
}
// a CSO (v1 or v2) or ZSO compressed ISO's header: {size} of the ISO inside (0 if the file can't be
// read here: converting it then says why), or null if it is not one
async function sniffCiso(file) {
  var b;
  try { b = new Uint8Array(await file.slice(0, 24).arrayBuffer()); } catch (e) { return { size: 0 }; }
  if (b.length < 24) return null;
  var magic = String.fromCharCode(b[0], b[1], b[2], b[3]), dv = new DataView(b.buffer);
  var size = dv.getUint32(8, true) + dv.getUint32(12, true) * 4294967296, bs = dv.getUint32(16, true);
  if ((magic !== 'CISO' && magic !== 'ZISO') || !bs || bs % 2048 || bs > 1 << 24 || !size) return null;
  return { size: size };
}
// an ECM image (the ecm tools' format, described in wasm/ecm.cpp): null if the file is not one, else
// a PS1 EBOOT.PBP (popstation's format): {discs: [{at, sectors, tracks, cue(binName)}], title}, or {problem}
// if it can't be converted, or null if it isn't a PBP. DATA.PSAR holds one disc (PSISOIMG0000) or a
// table of up to five (PSTITLEIMG000000, at +0x200); each disc's TOC (at +0x800, 10-byte entries:
// type, point, pregap and INDEX 01 times in BCD) lists its tracks: A0 the first, A1 the last, A2 the
// lead-out, then one per track. The image on file starts at track 1's INDEX 01.
async function sniffPbp(file) {
  var rd = async function (at, n) { return new Uint8Array(await file.slice(at, at + n).arrayBuffer()); };
  try {
    var h = await rd(0, 0x28);
    if (h.length < 0x28 || h[0] !== 0 || h[1] !== 0x50 || h[2] !== 0x42 || h[3] !== 0x50) return null;
    var psar = le32(h, 0x24), m = await rd(psar, 16), magic = String.fromCharCode.apply(null, m), at = [];
    if (magic === 'PSTITLEIMG000000') {
      var t = await rd(psar + 0x200, 20);
      if (t.length < 20) return { problem: 'This PBP file is damaged.' };
      for (var i = 0; i < 5; i++) {
        var o = le32(t, i * 4);
        if (o === 0x44475000) return { problem: 'This PBP file is encrypted (a PlayStation Store download), so it can\u2019t be read.' };
        if (o) at.push(psar + o);
      }
      if (!at.length) return { problem: 'This PBP file lists no discs.' };
    } else if (magic.slice(0, 12) === 'PSISOIMG0000') at.push(psar);
    else if (m.length >= 4 && le32(m, 0) === 0x44475000) return { problem: 'This PBP file is encrypted (a PlayStation Store download), so it can\u2019t be read.' };
    else return { problem: 'This PBP file holds a PSP program, not a PlayStation disc. PSP games convert from their .iso or .cso.' };
    var bcd = function (v) { return (v >> 4) * 10 + (v & 15); }, fr = function (b, o) { return (bcd(b[o]) * 60 + bcd(b[o + 1])) * 75 + bcd(b[o + 2]); };
    var discs = [];
    for (var d = 0; d < at.length; d++) {
      var hd = await rd(at[d], 0xC00);
      if (hd.length < 0xC00 || String.fromCharCode.apply(null, hd.subarray(0, 12)) !== 'PSISOIMG0000') return { problem: 'Disc ' + (d + 1) + ' of this PBP file is damaged.' };
      if (le32(hd, 0x400) === 0x44475000) return { problem: 'This PBP file is encrypted (a PlayStation Store download), so it can\u2019t be read.' };
      var toc = hd.subarray(0x800, 0x800 + 1020), e = function (k) { return toc.subarray(k * 10, k * 10 + 10); };
      if (e(0)[2] !== 0xA0 || e(1)[2] !== 0xA1 || e(2)[2] !== 0xA2) return { problem: 'Disc ' + (d + 1) + ' of this PBP file has no track list that can be read.' };
      var last = bcd(e(1)[7]), lead = fr(e(2), 7), tracks = [];
      for (var k = 1; k <= last && k <= 99; k++) {
        var te = e(k + 2);
        tracks.push({ no: k, audio: !(te[0] & 0x40), pregap: fr(te, 3), start: fr(te, 7) });
      }
      var base0 = tracks.length ? tracks[0].start : 0, sectors = lead - base0, ok = tracks.length && !tracks[0].audio && sectors > 0;
      for (var q = 1; ok && q < tracks.length; q++) ok = tracks[q].start > tracks[q - 1].start && tracks[q].pregap >= tracks[q - 1].start && tracks[q].start - base0 < sectors;
      if (!ok) return { problem: 'Disc ' + (d + 1) + ' of this PBP file has a track list Discpress can\u2019t read.' };
      discs.push({ at: at[d], sectors: sectors, tracks: tracks.length, list: tracks, base: base0 });
    }
    // its title, from PARAM.SFO: the file is usually named EBOOT.PBP, in a folder named after the serial
    var title = '';
    try {
      var so = le32(h, 8), se = le32(h, 12);
      if (se > so && se - so < 65536) title = (parseSfo(await rd(so, se - so)).TITLE || '').replace(/\s+/g, ' ').trim();
    } catch (e2) { /* no title then */ }
    discs.forEach(function (dd) {
      dd.cue = function (bin) {
        var out = 'FILE "' + engineName(bin) + '" BINARY\n';
        dd.list.forEach(function (t) {
          out += '  TRACK ' + ('0' + t.no).slice(-2) + (t.audio ? ' AUDIO' : ' MODE2/2352') + '\n';
          if (t.no > 1 && t.pregap < t.start) out += '    INDEX 00 ' + cueMsf(t.pregap - dd.base) + '\n';
          out += '    INDEX 01 ' + cueMsf(t.start - dd.base) + '\n';
        });
        return out;
      };
    });
    return { discs: discs, title: title };
  } catch (e) {
    return { problem: 'This file could not be read.' };
  }
}
function cueMsf(n) { var p = function (v) { return (v < 10 ? '0' : '') + v; }; return p(Math.floor(n / 4500)) + ':' + p(Math.floor(n / 75) % 60) + ':' + p(n % 75); }
// {sync} of the CD image inside as sniffSync tells it (0: no sync pattern), from its first chunk
async function sniffEcm(file) {
  var b;
  try { b = new Uint8Array(await file.slice(0, 64).arrayBuffer()); } catch (e) { return { sync: 0, unread: true }; }
  if (b.length < 5 || b[0] !== 69 || b[1] !== 67 || b[2] !== 77 || b[3] !== 0) return null;
  var c = b[4], i = 5, n = (c >> 2) & 31, bits = 5;
  if ((c & 3) === 1) return { sync: 1 }; // Mode 1 sectors, stored without their sync pattern
  if (c & 3) return { sync: 0 };         // Mode 2 sectors without sync and header
  while (c & 128 && i < b.length) { c = b[i++]; n += (c & 127) * Math.pow(2, bits); bits += 7; }
  // bytes stored as they are: the image's own
  var s = n >= 15 && i + 16 <= b.length ? b.subarray(i, i + 16) : null;
  if (!s || s[0] !== 0 || s[11] !== 0) return { sync: 0 };
  for (var k = 1; k < 11; k++) if (s[k] !== 255) return { sync: 0 };
  return { sync: s[15] === 2 ? 2 : 1 };
}
async function sniffSync(file) {
  try {
    var b = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    if (b.length < 16 || b[0] !== 0 || b[11] !== 0) return 0;
    for (var i = 1; i < 11; i++) if (b[i] !== 255) return 0;
    return b[15] === 2 ? 2 : 1;
  } catch (e) { return 0; }
}

/*IDENT*/

/*QUIRKS*/

/* ---------- identification scheduling ---------- */
var identQueue = [], identBusy = false;
// open: the reader of a CHD just opened (doProbe), which is identified at once: it has no checksum to wait for
function scheduleIdentify(job, open) {
  if (job.identPromise || (job.kind === 'create' && (job.missing.length || job.needCue || job.invalid))) return;
  job.identQueuedAt = performance.now();
  job.identState = 'pending';
  // settles once the game is known, possibly before the checksum that confirms it (identState 'checking')
  job.identKnown = new Promise(function (resolve) { job.identKnownResolve = resolve; });
  job.identPromise = new Promise(function (resolve) {
    if (open) identifyNext({ job: job, resolve: resolve, open: open }); else identQueue.push({ job: job, resolve: resolve });
  });
  pumpIdentify();
}
async function pumpIdentify() {
  if (identBusy) return;
  // the speed test measures the device: identification (its checksums) waits until it's done
  if (Tuning.running && identQueue.length) {
    identBusy = true;
    try { await Tuning.running; } catch (e) { /* measured or not, go on */ }
    identBusy = false;
    return pumpIdentify();
  }
  var it = identQueue.shift();
  if (!it) return;
  identBusy = true;
  // (a card whose checksum comes from its conversion doesn't hold up the next ones: crcWaits)
  await Promise.race([identifyNext(it), new Promise(function (go) { it.job.identFree = go; })]);
  identBusy = false;
  pumpIdentify();
}
async function identifyNext(it) {
  // whatever happens to this job, the queue moves on
  var job = it.job, identifyingAt = performance.now();
  job.selectionMs = identifyingAt - job.identQueuedAt;
  try {
    if (jobs.indexOf(job) >= 0) await identifyOne(job, it.open);
  } catch (e) {
    // (a bug: the card says what is known)
    if (!job.ident) job.ident = { error: e.message };
  } finally {
    if (it.open) it.open.close();
    if (job.identState !== 'done') {
      job.identState = 'done';
      if (job.ui && jobs.indexOf(job) >= 0) refreshJob(job, job.state !== 'running' && job.state !== 'queued');
    }
    // a start waiting on it must not wait forever (removed before its turn, too)
    if (job.identKnownResolve) job.identKnownResolve();
    job.identMs = performance.now() - identifyingAt;
    it.resolve();
  }
}
// whether a queued job's checksums can wait for its conversion, which has helpers and makes a compressed CHD of its
// files. Not when it writes into a folder: its files are named when they are created
function sumsWait(job) {
  return (job.state === 'queued' || (job.state === 'running' && job.starting)) && !job.engineRetried && !job.resumeFrom && !job.opts.outFmt && !folderRun() && job.disc !== 'ld' && job.opts.preset !== 'none' &&
    threadCount() > 1 && DEBUG.sourcePlan !== false;
}
function folderRun() { return settings.storage === 'folder' && !!outDir; }
// the checksums that this card waits for, or will, lent to its conversion: [{ sum: its entry, file, start, end }]
function lendSums(job, spec) {
  if (job.kind !== 'create' || !/^create/.test(spec.args[0] || '') || !spec.helpers || job.engineRetried || job.resumeFrom || DEBUG.sourcePlan === false) return [];
  if (job.identState === 'done' && job.datState !== 'checking') return [];
  var names = new Map();
  spec.inputs.forEach(function (i) { if (i.blob && !i.ecm && !i.pbp && !i.audio) names.set(i.blob, { file: '/in/' + i.name, how: i.ciso ? 'ciso' : '' }); });
  var ranges = (job.hashRanges || []).concat(Dats.list.length ? datItems(job).filter(function (it) { return !it.descriptor && Dats.size(it.size).length; }) : []);
  return lendChecksums(job, ranges.filter(function (r) { return names.has(r.file) && names.get(r.file).how === (r.how || ''); })).map(function (c) {
    return { sum: c, file: names.get(c.blob).file, start: c.start, end: c.end };
  });
}
async function identifyOne(job, open) {
  job.identState = 'running';
  job.identStatus = 'Identifying game…';
  if (job.ui && job.state !== 'running') renderNotes(job);
  if (DEBUG.identDelay) await sleep(DEBUG.identDelay); // testing: a slow identification
  try {
    job.ident = await identifyJob(job, function (msg, p) {
      job.identStatus = msg + (p ? ' ' + Math.round(p * 100) + '%' : '');
      var n = job.ui && job.ui.identLine;
      if (n) n.textContent = job.identStatus;
    }, function (provisional) {
      if (jobs.indexOf(job) < 0) return;
      job.ident = keepPick(job, provisional);
      job.identState = 'checking';
      applyIdent(job);
      detachSbi(job);
      scanSub(job);
      job.identKnownResolve();
      if (job.ui) refreshJob(job, job.state !== 'running' && job.state !== 'queued');
    }, open);
  } catch (e) {
    job.ident = { error: e.message, readFail: /I\/O read|NotReadable/i.test(e.message || '') };
  }
  // removed meanwhile: its results, if any, are gone, and nothing is to be named or recorded
  if (jobs.indexOf(job) < 0) return;
  keepPick(job, job.ident);
  job.identState = 'done';
  applyIdent(job);
  detachSbi(job);
  scanSub(job);
  if (job.subScan) await job.subScan;
  // a start waiting for the checksum goes on: the DAT check renames the results when it's done
  job.identKnownResolve();
  await datCheck(job, true);
  if (jobs.indexOf(job) < 0) return;
  // the checksum finished after the conversion started: name the results after the confirmed release
  if (job.state === 'done') renameOutputs(job);
  if (job.ui) refreshJob(job, job.state !== 'running' && job.state !== 'queued');
}
// a version picked under "Which version?" while the checksum ran stays picked, unless the checksum
// proved another release
function keepPick(job, id) {
  var alt = id && id.entry && id.entry.alternatives;
  if (job.versionPicked && alt && alt.indexOf(job.versionPicked) >= 0) id.name = job.versionPicked;
  return id;
}
// results are named after the game, unless the setting is off or a rule keeps the file's name (NAOMI)
function renameWanted(job) { return settings.rename && !quirkAct(job, 'norename') && !quirkAct(job, 'serialname'); }
function desiredOutName(job) {
  var id = job.ident;
  if (!id || !settings.rename) return '';
  if (quirkAct(job, 'serialname')) return naomiSerial(id.serial);
  if (quirkAct(job, 'norename')) return '';
  return id.name || '';
}
// the setting "Keep the cue sheet in CD CHDs", for a job it can apply to: a real cue sheet (not one
// written for chdman here); a rule may still leave it out (keepcue-strict)
function keepCueWanted(job) { return (!!settings.keepCue || !!targetProfile(job).keepCue) && job.kind === 'create' && job.src === 'cue' && !job.fromCcd && !!KIND[job.disc] && KIND[job.disc].cmd === 'createcd'; }
// starting: the job is about to run (state is already 'running') and may still take the name and type
function applyIdent(job, starting) {
  var id = job.ident;
  if (!id) return;
  var locked = !starting && (job.state === 'running' || job.state === 'done');
  var wantOut = desiredOutName(job);
  if (wantOut && !job.outEdited && !locked) job.opts.out = wantOut;
  // re-pair any waiting .sbi/.lsd now that the game's official title and PS1 serial are known
  if (looseSbi.length && (!id.sys || id.sys === 'ps1')) pairLooseSbi([job]);
  if (job.kind === 'chd') {
    if (typeof renderChdAudit === 'function') renderChdAudit();
    return;
  }
  if (job.kind !== 'create' || locked) return;
  if (!id.sys) { applyPreset(job); return; }
  // pick the right CHD flavour for the system
  if ((job.src === 'iso' || job.src === 'cso' || (job.src === 'bin' && job.choices)) && !job.discEdited) {
    // the system settles the type (unless the user picked one) (the "Create as" choice then moves into Options)
    var bySystem = true, pf = profile(id.sys);
    if (id.sys === 'ps2') {
      // a DVD's UDF volume, else a size no CD has (identification: hasUdf)
      // the release's file type, unless its serial (or base serial) also names a release of the other type
      // (SLUS-21015, SLUS-21083/GH) and no checksum proved which: then what the disc is, UDF on a DVD and its size
      var ser = id.serial || (id.entry && id.entry.serial) || '';
      var rows = id.entry && id.method !== 'hash' && ser
        ? GameDB.lookup(ser, 'ps2', false).concat(GameDB.lookup(ser, 'ps2', true))
        : [];
      var mixed = rows.length > 1 && rows.some(function (r) { return r.ext !== rows[0].ext; });
      var cdGame = id.entry && !mixed ? id.entry.ext === 'bin' : !(id.detected && id.detected.udf) && (job.isoSize || job.files[0].file.size) < 800 * 1048576;
      job.ps2dvd = !cdGame;
      // older emulators (AetherSX2, NetherSX2, PCSX2 before April 2023) read CD CHDs only
      job.disc = cdGame || targetProfile(job).ps2cd ? 'cd' : 'dvd';
    } else if (id.sys === 'pc') {
      // PC CD-ROM ISOs must become CD CHDs (DOSBox-X, DOSBox Pure, MiSTer ao486 and MAME reject DVD CHDs);
      // keep the Create as toggle visible up front since PC/data detection is generic
      var pcSize = job.isoSize || (job.files[0] && job.files[0].file.size) || 0;
      job.disc = (id.detected && id.detected.udf) || pcSize > 900 * 1048576 ? 'dvd' : 'cd';
      bySystem = false;
    } else if (id.sys === 'xbox' && job.src === 'iso') {
      job.disc = 'dvd';
      if (!job.outFmtEdited) job.opts.outFmt = 'xiso';
      bySystem = true;
    } else if (pf.keep) bySystem = false;
    else {
      job.disc = pf.disc || 'cd';
      if (pf.hunk && !job.hunkEdited) job.opts.hunk = pf.hunk;
    }
    if (job.choices && job.choices.indexOf(job.disc) < 0) { job.disc = job.choices[0]; bySystem = false; }
    if (!(HUNKS[job.disc] || []).some(function (h) { return h[0] === job.opts.hunk; })) job.opts.hunk = '';
    job.discBySystem = bySystem;
    if (job.disc !== 'dvd' && /^(cso1|cso2|zso)$/.test(job.opts.outFmt || '')) {
      job.opts.outFmt = '';
      job.outFmtEdited = false;
      toast('Switched to CHD because the selected target uses CD format.');
    }
    job.action = KIND[job.disc].cmd;
  }
  applyPreset(job);
}
// after a conversion that started before the checksum finished, rename its results
// if the confirmed release has a different name (unless the user named them or already saved one)
function renameOutputs(job) {
  var id = job.ident, wantOut = desiredOutName(job);
  if (job.kind !== 'create' || !id || !wantOut || job.outEdited) return;
  if (job.outputs.some(function (o) { return o.downloaded || o.kind === 'disk'; })) return;
  var from = outBase(job);
  job.opts.out = wantOut;
  var to = outBase(job);
  if (from === to) return;
  job.outputs.forEach(function (o) { if (o.name.indexOf(from + '.') === 0) o.name = to + o.name.slice(from.length); });
  if (job.state === 'done') { Recovery.finished(job); refreshDiscSets(job, true); }
}
function identNote(job) {
  if (job.identState === 'pending' || job.identState === 'running') {
    var n = el('div', { class: 'note' }, job.identStatus || 'Identifying game…');
    job.ui.identLine = n;
    return n;
  }
  var id = job.ident;
  if (!id) return null;
  if (id.error) return el('div', { class: 'note' + (id.readFail ? ' warn' : '') }, id.readFail ? readFailHint(id.error) : 'Could not identify this game (' + id.error + ').');
  // a compressed ISO or ECM image whose checksum step found it damaged: converting it will stop too
  var damage = id.damaged ? id.damaged + ' Converting it stops with this error.' : '';
  var qs = quirks(job).filter(function (q) { return q.text; });
  var busyQ = job.state === 'running' || job.state === 'queued';
  var qnote = function (q) {
    return el('div', { class: 'small compat-note', 'data-quirk': q.id, style: 'margin-top:4px' + (q.warn ? ';color:var(--warn)' : '') }, q.text);
  };
  var appendQ = function (parent, q) {
    parent.append(qnote(q));
    if (q.repair && REPAIR_INFO[q.repair] && job.kind === 'create') {
      var ri = REPAIR_INFO[q.repair], on = repairEnabled(job, q.repair);
      var bar = el('div', { class: 'repair-bar', 'data-repair': q.repair });
      bar.append(el('button', { type: 'button', class: 'btn sm' + (on ? '' : ' primary'), disabled: busyQ, onclick: function () {
        job.repairs = job.repairs || {};
        job.repairs[q.repair] = !on;
        refreshJob(job, true);
      } }, on ? 'Undo ' + ri.short : ri.label));
      if (on) {
        bar.append(el('span', { class: 'tier-badge warn' }, 'Tier X: Emulator-Fixed'));
        if (ri.raOk) bar.append(el('span', { class: 'tier-badge ok' }, '\u2713 RetroAchievements OK'));
        if (ri.rev) bar.append(el('span', { class: 'tier-badge ok' }, '\u2713 Reversible on Extract'));
      }
      parent.append(bar);
    }
  };
  if (!id.sys) {
    if (id.method === 'dat' && !qs.length) return null;
    var un = el('div', { class: 'note' + (damage ? ' warn' : '') });
    if (id.method !== 'dat') un.append(damage || 'Not a game Discpress recognizes, so the CHD keeps the file\u2019s name.');
    qs.forEach(function (q) { appendQ(un, q); });
    return un;
  }
  // (how it was matched, and what the disc's header says, for tests and bug reports)
  var det = id.detected || {}, discAttr = det.disc || job.pbpDisc;
  var box = el('div', { class: 'note ident' + (id.name ? ' ok' : ''), 'data-method': id.method || null, 'data-how': id.how || null,
    'data-disc': discAttr ? discAttr.n + '/' + discAttr.of : null, 'data-region': det.area || null });
  var sc = sysColor(id.sys);
  var head = el('div', { class: 'ident-head' }, el('span', { class: 'sysbadge', style: sc ? '--sys:' + sc[0] + ';--sys-fg:' + sc[1] : null }, sysShort(id.sys)), el('b', null, sysName(id.sys)));
  if (id.serial) head.append(el('span', { class: 'mono small' }, id.serial));
  box.append(head);
  if (id.name) {
    // (the game's title is the card's heading)
    var how = { dat: '\u2713 Every track matches your DAT file', hash: 'Exact match in the Redump database (checksum verified)', 'serial+size': 'Matched by serial number and size', serial: 'Matched by serial number', 'serial-ambiguous': 'Matched by serial number; several versions share it', size: 'Matched by size' }[id.method] || '';
    // (Verify compares every track where the database has the whole disc)
    var part = id.method !== 'hash' || (job.redump && job.redump.fullDisc) ? null : job.redump && job.redump.trackOnly ? { track: job.redump.track, of: job.redump.of } : id.checked;
    if (part) how = 'Track ' + part.track + ' matches the Redump database (checksum verified); the other ' + (part.of === 2 ? 'track wasn\u2019t' : (part.of - 1) + ' tracks weren\u2019t') + ' compared';
    head.append(el('span', { class: 'small ident-how' }, (id.method === 'hash' ? '✓ ' : '') + how));
    if (id.entry && id.entry.alternatives && id.entry.alternatives.length > 1) {
      // a running job keeps its name until it finishes, then its results are renamed (renameOutputs)
      var sel = el('select', { onchange: function () {
        id.name = job.versionPicked = sel.value;
        if (job.state === 'done') renameOutputs(job);
        // until chdman's output name is snapshotted (queued, or started but still waiting), the name is still to be used
        else if (!job.run && !job.runBase && !job.outEdited && renameWanted(job)) job.opts.out = id.name;
        refreshJob(job, true);
      } });
      id.entry.alternatives.forEach(function (n) { sel.append(el('option', { value: n, selected: n === id.name }, n)); });
      box.append(el('label', { class: 'field', style: 'margin-top:6px' }, el('span', null, 'Which version?'), sel));
    }
    // the output's name is in Options; only when it isn't the title, offer to use the title
    var canRename = job.state !== 'running' && job.state !== 'queued' && (job.state !== 'done' || !job.outputs.some(function (o) { return o.downloaded || o.kind === 'disk'; }));
    if (canRename && outBase(job) !== safeName(id.name)) {
      box.append(el('div', { class: 'row', style: 'margin-top:4px' },
        el('span', { class: 'small muted' }, 'Saved as \u201c' + outBase(job) + '\u201d.'),
        el('button', { class: 'btn sm', onclick: function () {
          if (job.state === 'done') {
            var from = outBase(job);
            job.opts.out = id.name;
            job.outEdited = false;
            var to = outBase(job);
            if (from !== to && !job.outputs.some(function (o) { return o.downloaded || o.kind === 'disk'; })) {
              job.outputs.forEach(function (o) { if (o.name.indexOf(from + '.') === 0) o.name = to + o.name.slice(from.length); });
              Recovery.finished(job);
              refreshDiscSets(job, true);
            }
          } else {
            job.opts.out = id.name;
            job.outEdited = false;
          }
          refreshJob(job, true);
        } }, 'Use this name')));
    }
  } else if (id.related) {
    // a release whose serial is the disc's without its suffix (or its base) but whose name isn't the
    // header's title: maybe another game (Sega reused serials), so only offered
    box.append(el('div', { class: 'small ident-related' }, (id.headerTitle ? 'Disc title: ' + id.headerTitle + '. ' : '') +
      'Not in the Redump database under its own serial number, so the CHD keeps the file\u2019s name. A release with a related serial number: ' + id.related.join('; ') + '.'));
    if (id.related.length === 1 && !/^(running|queued|done)$/.test(job.state) && outBase(job) !== safeName(id.related[0])) {
      box.append(el('div', { class: 'row', style: 'margin-top:4px' },
        el('button', { class: 'btn sm', onclick: function () { job.opts.out = id.related[0]; job.outEdited = true; refreshJob(job, true); } }, 'Use this name')));
    }
  } else {
    box.append(el('div', { class: 'small' }, (id.headerTitle ? 'Disc title: ' + id.headerTitle + '. ' : '') + 'Not in the Redump database, so the CHD keeps the file\u2019s name.'));
  }
  if (job.identState === 'checking') {
    var chk = el('div', { class: 'small ident-check' }, job.identStatus || 'Checking against the game database…');
    job.ui.identLine = chk;
    box.append(chk);
  }
  if (damage) box.append(el('div', { class: 'small ident-damaged', style: 'margin-top:4px;color:var(--warn)' }, damage));
  if (profile(id.sys).note) box.append(el('div', { class: 'small ident-note', style: 'margin-top:4px' }, profile(id.sys).note));
  // what emulators make of this disc (quirks.js): warnings shown, notes grouped when there are more than 2
  var notes = qs.filter(function (q) { return !q.warn; });
  qs.filter(function (q) { return q.warn; }).forEach(function (q) { appendQ(box, q); });
  if (notes.length > 2) {
    var grp = el('details', { class: 'compat-notes', style: 'margin-top:4px' }, el('summary', { class: 'small' }, 'Emulator notes (' + notes.length + ')'));
    notes.forEach(function (q) { appendQ(grp, q); });
    box.append(grp);
  } else notes.forEach(function (q) { appendQ(box, q); });
  return box;
}
function safeName(s) { return String(s || '').replace(/[\/\\:*?"<>|]+/g, '_').trim(); }

/* ============================================================
   job model
   ============================================================ */
var jobs = [];
var looseFiles = [];      // files not claimed by any job yet
var looseSbi = [];        // .sbi and .lsd files (PS1 LibCrypt data) waiting for their game's job
var seen = new Set();     // dedupe (name+size+mtime)
// the path counts: generic track names (every GDI has track01.bin) can match in name, size and date,
// on FAT/exFAT cards especially, across the games of one folder
function fileKey(f, path) { return (path || f.name) + '|' + f.size + '|' + f.lastModified; }
var seenKeys = new WeakMap(); // file -> its key in seen
function forgetFile(f) { seen.delete(seenKeys.get(f) || fileKey(f)); }
var KIND = {
  cd: { badge: 'CD', cmd: 'createcd', label: 'CD' },
  gdrom: { badge: 'GD', cmd: 'createcd', label: 'GD-ROM' },
  dvd: { badge: 'DVD', cmd: 'createdvd', label: 'DVD' },
  hd: { badge: 'HD', cmd: 'createhd', label: 'Hard disk' },
  raw: { badge: 'RAW', cmd: 'createraw', label: 'Raw' },
  ld: { badge: 'LD', cmd: 'createld', label: 'LaserDisc' }
};
// [value, label, codecs (-c), hint, other options]
var PRESETS = {
  cd: [['default', 'Universal (MAME default)', null, 'Standard MAME settings for CD tracks. Uses LZMA, Deflate and FLAC.'], ['plan', 'Nearly as small, faster', null, 'About 1.7 times as fast to create, at most 0.3% bigger, same checksums. Works in every emulator. (The same codecs, but each track tries only the one that suits it: LZMA for data, FLAC for audio.)', ['--codecplan', '--libdeflate']], ['fast', 'Faster to create', 'cdzl,cdfl', 'Several times faster to create, a little bigger, same checksums. (Deflate by libdeflate, and FLAC.)', ['--codecplan', '--libdeflate']], ['zstd', 'Faster to load (Zstd)', 'cdzs,cdfl', 'Quicker to load on weak devices. Needs a recent emulator. (Zstandard level 19 and FLAC.)', ['--codecplan', '--zstd-level', '19']], ['mister', 'For MiSTer FPGA', 'cdzs,cdfl', 'Zstandard level 19 and FLAC in 4-sector hunks, which MiSTer\u2019s CD cores decompress fast enough for 8\u00d7 CD speed. Other emulators read it too, if they read Zstd.', ['--codecplan', '-hs', '9792', '--zstd-level', '19']], ['none', 'No compression', 'none', 'Full size: the data is stored as it is.']],
  other: [['default', 'Universal (MAME default)', null, 'Standard MAME settings. Uses LZMA, Deflate, Huffman and FLAC.'], ['plan', 'Nearly as small, faster', null, 'About 1.5 times as fast to create, just as small, same checksums. Works in every emulator. (The same codecs but FLAC, which almost never wins on data.)', ['--codecplan', '--libdeflate']], ['fast', 'Faster to create', 'zlib', 'Several times faster to create, a little bigger, same checksums. Also loads in NetherSX2 and AetherSX2. (Deflate by libdeflate.)', ['--libdeflate']], ['zstd', 'Faster to load (Zstd)', 'zstd', 'Quicker to load on weak devices. Needs a recent emulator. (Zstandard level 19.)', ['--zstd-level', '19']], ['none', 'No compression', 'none', 'Full size: the data is stored as it is.']],
  ld: [['default', 'Default (A/V Huffman)', null, 'chdman\u2019s own setting for LaserDisc video.'], ['none', 'No compression', 'none', 'Full size: the data is stored as it is.']]
};
var HUNKS = {
  cd: [['', 'Automatic (19,584 bytes = 8 sectors)']],
  gdrom: [['', 'Automatic (19,584 bytes = 8 sectors)']],
  dvd: [['', '4,096 bytes (MAME)'], ['2048', '2,048 bytes (PSP)'], ['8192', '8,192 bytes'], ['16384', '16,384 bytes'], ['32768', '32,768 bytes']],
  hd: [['', 'Automatic (4,096 bytes)'], ['8192', '8,192 bytes'], ['16384', '16,384 bytes'], ['32768', '32,768 bytes'], ['65536', '65,536 bytes']],
  raw: [['4096', '4,096 bytes'], ['2048', '2,048 bytes'], ['8192', '8,192 bytes'], ['16384', '16,384 bytes']],
  ld: [['', 'Automatic']]
};
// what the emulators of each system need (docs/chd/ecosystem-*.md). The type and hunk size are set
// from it when a game is identified (applyIdent). balanced lists media eligible for
// Automatic's faster standard codecs. Never infer an emulator, repair or output format from it.
// disc/hunk: the CHD to make from an .iso; why: its reason, shown under "Create as"; noZstd: its readers that
// can't decode Zstandard (the presets that use it warn); noMister: MiSTer has no core for its CHDs (the
// MiSTer preset warns); hint: added to the compression hint; note: shown with the game (emulators that
// won't load it). Rules for particular discs are in quirks.js
var PROFILES = {
  psp: { balanced: ['dvd'], disc: 'dvd', hunk: '2048', why: 'with 2,048-byte hunks, as PPSSPP recommends' },
  ps2: { balanced: ['cd', 'dvd'], noZstd: 'AetherSX2 and NetherSX2', noMister: true },
  dc: { noZstd: 'Redream and Flycast before 2.3', noMister: true },
  naomi: { noZstd: 'Demul and Flycast before 2.3', noMister: true },
  naomi2: { noZstd: 'Demul and Flycast before 2.3', noMister: true },
  triforce: { noZstd: 'Demul and Flycast before 2.3', noMister: true },
  chihiro: { noZstd: 'Demul and Flycast before 2.3', noMister: true },
  pcfx: { balanced: ['cd'], noZstd: 'Beetle PC-FX before August 2026', noMister: true },
  pc98: { noMister: true, note: 'Neko Project II (NP2kai, NP21/W) doesn\u2019t load CHDs; only MAME (pc9821) does. Keep the original files for Neko Project.' },
  ps1: { balanced: ['cd'], noZstd: 'Gamma (iOS) and SwanStation builds from before April 2026' },
  saturn: { balanced: ['cd'], noZstd: 'Kronos, Yabause and Yaba Sanshiro 2' },
  segacd: { balanced: ['cd'], noZstd: 'BlastEm (RetroArch)' },
  pcecd: { balanced: ['cd'], noZstd: 'Beetle SuperGrafx (builds before October 2026)' },
  '3do': { balanced: ['cd'], noZstd: 'Opera (builds before October 2026)' },
  cd32: { balanced: ['cd'], noZstd: 'WinUAE' },
  cdtv: { balanced: ['cd'], noZstd: 'WinUAE' },
  amigacd: { balanced: ['cd'], noZstd: 'WinUAE' },
  ngcd: { balanced: ['cd'] },
  cdi: { balanced: ['cd'] },
  jagcd: { noMister: true },
  fmtowns: { noMister: true, note: 'Tsugaru doesn\u2019t load CHDs (use .cue/.bin or .iso); MAME (fmtowns) reads CHDs.' },
  x68k: { noMister: true, note: 'XM6 and PX68k don\u2019t load CHDs; MAME (x68000) does.' },
  pippin: { noMister: true },
  playdia: { noMister: true },
  ks573: { noMister: true },
  ns246: { noMister: true, note: 'Namco System 246 / 256 CHDs load in Play! (arcade mode) and MAME.' },
  nuon: { keep: true, note: 'Nuance does not load CHDs. Keep the original ISO.' },
  vcd: { keep: true, note: 'This is a Video CD, not a game: video players don\u2019t open CHDs, so keep the original files to watch it.' },
  video: { keep: true, note: 'This is a video disc, not a game: video players don\u2019t open CHDs, so keep the original files to watch it.' },
  pc: { keep: true, hint: 'DOSBox Pure opens .zip files directly, or uncompressed CD CHDs (choose No compression). DOSBox-X, 86Box and MiSTer ao486 open compressed CD CHDs; DOSBox Staging needs .cue/.bin or .iso.' },
  gc: { keep: true, note: 'Emulators do not load GameCube/Wii games from CHD. In Dolphin, right-click the game \u2192 Convert File \u2192 RVZ.' },
  wii: { keep: true, note: 'Emulators do not load GameCube/Wii games from CHD. In Dolphin, right-click the game \u2192 Convert File \u2192 RVZ.' },
  xbox: { keep: true, xiso: true, note: 'xemu does not load CHDs or raw 7.28 GB Redump Xbox ISOs. Create a scrubbed XISO (.xiso.iso) below to play in xemu.' },
  xbox360: { keep: true, note: 'Xenia does not load CHDs. It uses ISO or ZAR (ZArchive) images.' },
  ps3: { keep: true, note: 'RPCS3 does not load CHDs. It uses the ISO or the game\u2019s folder.' }
};
function profile(sys) { return PROFILES[sys] || {}; }
// the compatibility mode (Settings): CHDs that older emulators read too (docs/chd/ecosystem-sony-dreamcast.md
// §0 findings 2 and 3, §8.1, §8.4). A PS2 DVD becomes a CD CHD, which PCSX2 builds from before April 2023,
// AetherSX2 and NetherSX2 need (createdvd needs MAME 0.255); the Zstd presets warn for every console
var COMPAT_NAME = 'Compatibility mode for older emulators';
var PS2_OLD = 'Older emulators (AetherSX2, NetherSX2, PCSX2 builds from before April 2023)';
var ZSTD_OLD = 'Older emulators can\u2019t open Zstd CHDs at all (RetroArch 1.21 and earlier, and most emulators from before 2024).';
function presetsFor(disc) { return PRESETS[disc === 'cd' || disc === 'gdrom' ? 'cd' : disc === 'ld' ? 'ld' : 'other']; }

function newJob(props) {
  var job = Object.assign({
    id: 'j' + uid(), state: 'ready', files: [], log: [], outputs: [], warnings: [], missing: [],
    opts: { preset: 'default', hunk: '', unit: '512', format: '', out: '', verbose: false },
    action: null, progress: null, run: null
  }, props);
  applyPreset(job);
  if (!job.opts.out) job.opts.out = job.title;
  jobs.push(job);
  return job;
}
function jobInputBytes(job) {
  var seenBlobs = new Set(), sum = 0;
  job.files.forEach(function (f) {
    if (f.stride) {
      if (!seenBlobs.has(f.file)) { seenBlobs.add(f.file); sum += f.file.size; }
    } else sum += f.file.size;
  });
  return sum;
}
// the size of the image a job's files hold: an ECM/audio/strided/PBP disc's unpacked size, a compressed ISO's ISO
function jobImageBytes(job) {
  if (job.src === 'cso' && job.isoSize) return job.isoSize;
  return job.files.reduce(function (s, f) {
    if (f.stride) return s + (f.imageSize || f.stride.count * f.stride.dataSize);
    return s + ((f.ecm || f.audio) && f.imageSize ? f.imageSize : f.pbp ? f.pbp.sectors * 2352 : f.file.size);
  }, 0);
}
var AUDIO_EXT = /^(flac|aif|aiff|aifc|ogg|mp3)$/i;
async function wavNeedsAudioStore(file) {
  try {
    var b = new Uint8Array(await file.slice(0, Math.min(file.size, 4096)).arrayBuffer());
    if (b.length < 36) return true;
    var tag = String.fromCharCode(b[0], b[1], b[2], b[3]);
    if (tag !== 'RIFF' || String.fromCharCode(b[8], b[9], b[10], b[11]) !== 'WAVE') return true;
    for (var pos = 12; pos + 8 <= b.length;) {
      var id = String.fromCharCode(b[pos], b[pos + 1], b[pos + 2], b[pos + 3]);
      var sz = le32(b, pos + 4);
      if (id === 'fmt ' && pos + 24 <= b.length) {
        var fmt = le16(b, pos + 8), ch = le16(b, pos + 10), rate = le32(b, pos + 12), bits = le16(b, pos + 22);
        return !(fmt === 1 && ch === 2 && rate === 44100 && bits === 16);
      }
      pos += 8 + sz + (sz & 1);
    }
    return true;
  } catch (e) { return false; }
}
// a job's file for a descriptor's reference: an ECM image stands for the file it holds (Game.bin.ecm
// for Game.bin), and audio tracks (FLAC/AIFF/OGG/MP3 or extended WAV) decode on demand via AudioStore
function trackFile(file, path, ref) {
  var name = base(path);
  if (/\.ecm$/i.test(file.name || name)) {
    if (/\.ecm$/i.test(name) && !/\.ecm$/i.test(ref)) name = name.slice(0, -4);
    return { file: file, name: name, ref: ref, ecm: true };
  }
  var x = ext(name);
  if (AUDIO_EXT.test(x)) return { file: file, name: name, ref: ref, audio: true };
  if (x === 'wav') return { file: file, name: name, ref: ref, maybeWav: true };
  return { file: file, name: name, ref: ref };
}
// the file a descriptor in folder `dir` names as `ref`, among candidates in order of preference: one in
// the same folder, or in the subfolder the reference names, or picked on its own (no folder); never a
// same-named file from another folder (another game's track01.bin) or one already claimed. A descriptor
// picked on its own (no folder) may take a file from a folder only when that folder holds no descriptor
// of its own (`descDirs`) and no other folder offers the same name: a .cue, then the folder of its .bins
function pickTrack(cands, dir, ref, claimed, descDirs) {
  var free = cands.filter(function (e) { return !claimed.has(e); });
  var rel = ref.replace(/\\/g, '/').replace(/^\.\//, ''), sub = rel.indexOf('/') >= 0 ? dirOf(rel) : null;
  // (the subfolder a reference names, composed and case-insensitive as on Windows/macOS)
  var want = sub === null ? null : nameKey(dir ? dir + '/' + sub : sub);
  var hit = free.find(function (e) { return dirOf(e.path) === dir; }) ||
    (want === null ? undefined : free.find(function (e) { return nameKey(dirOf(e.path)) === want; })) ||
    free.find(function (e) { return dirOf(e.path) === ''; });
  if (hit || dir) return hit;
  var orphans = free.filter(function (e) { return !(descDirs && descDirs.has(dirOf(e.path))); });
  return orphans.length === 1 ? orphans[0] : undefined;
}
// the folders that hold a descriptor: their files belong to it, not to a descriptor picked on its own
function descriptorDirs(entries) {
  var dirs = new Set();
  entries.forEach(function (e) { if (/^(cue|gdi|toc|ccd|ins|mds)$/.test(ext(e.path))) dirs.add(dirOf(e.path)); });
  jobs.forEach(function (j) { if (j.descDir) dirs.add(j.descDir); });
  return dirs;
}
// a file name to compare with another: in lower case, and composed (NFC): macOS gives decomposed names
// (an é as e and an accent), which a cue sheet written elsewhere doesn't; and without the double quotes that a
// descriptor can't write (engineName)
function nameKey(s) { s = engineName(String(s || '')); return (s.normalize ? s.normalize('NFC') : s).toLowerCase(); }
function refMatches(e, ref) {
  var n = nameKey(base(e.path)), want = nameKey(base(ref));
  return n === want || n === want + '.ecm';
}
// entries by their file name (nameKey), so that thousands of files are grouped in linear time
function nameIndex(entries) {
  var m = new Map();
  entries.forEach(function (e) { var k = nameKey(base(e.path)); var l = m.get(k); if (l) l.push(e); else m.set(k, [e]); });
  return m;
}
// the type the file shows on a job's card (bin.ecm for an ECM image of a .bin)
function fileKind(f) { return f.ecm ? (ext(f.name) ? ext(f.name) + '.' : '') + 'ecm' : ext(f.name); }

/* ---------- grouping new files into jobs ---------- */
var IGNORE = /^(txt|nfo|sub|subcode|m3u|dat|md5|sfv|sha1|jpg|jpeg|png|gif|webp|pdf|url|ini|cfg|xml|json|html|htm|db|ds_store)$/;
// disc images and archives Discpress can't read: a card says why and what to do, rather than ignoring them
var UNSUPPORTED = {
  mdx: 'Daemon Tools v2 (.mdx) images can\u2019t be read here. Convert them to .cue/.bin or .iso first.',
  isz: 'UltraISO compressed images (.isz) can\u2019t be read here. Convert them to .iso with UltraISO first.',
  hdi: 'Anex86 PC-98 hard disk images (.hdi) have a 4,096-byte header before the disk data, so chdman createhd would misalign the disk. Use .hdi directly in Neko Project II (NP2kai / NP21/W), or strip the 4,096-byte header into a raw .img first.',
  nhd: 'T98-Next PC-98 hard disk images (.nhd) have a 512-byte header before the disk data, so chdman createhd would misalign the disk. Use .nhd directly in Neko Project II, or strip the 512-byte header into a raw .img first.',
  vhd: 'Virtual hard disk images (.vhd) carry metadata headers or footers that chdman createhd doesn\u2019t strip. Use .vhd directly in MiSTer ao486 or 86Box, or convert it to a raw .img first.',
  rar: 'RAR archives can\u2019t be opened here. Extract the files from it first.'
};

// adds run one after another: a second pick or drop while the first still reads its files (slow
// cloud files) would otherwise work from a list of jobs that is about to change
var addChain = Promise.resolve();
/* ============================================================
   zip archives
   A zip's files join the list as if picked one by one (their paths inside the zip, under its name).
   Stored files are read in place, as slices of the zip; deflated ones are unpacked first, into private
   storage (chdman-unzip/<visit>, like results, cleared once the visit is over), else into memory up to
   UNZIP_MEM_MAX, and their CRC-32 must be the zip's. Other methods and encrypted files are refused.
   ============================================================ */
var UNZIP_MEM_MAX = Math.min(1024, device.budget) * 1048576;
var ZIP_METHODS = { 1: 'Shrink', 6: 'Implode', 9: 'Deflate64', 12: 'BZIP2', 14: 'LZMA', 93: 'Zstandard', 95: 'XZ', 98: 'PPMd' };
function le16(b, o) { return b[o] | (b[o + 1] << 8); }
function le32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }
function le64(b, o) { return le32(b, o) + le32(b, o + 4) * 4294967296; }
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

// Clean-room Alcohol 120% .mds/.mdf v1.x binary descriptor parser
async function parseMds(mdsFile, mdfFile) {
  if (mdsFile.size < 0x58 || mdsFile.size > (4 << 20)) return { problem: 'This .mds file is damaged or not an Alcohol 120% v1 descriptor.' };
  var buf;
  try { buf = new Uint8Array(await mdsFile.arrayBuffer()); }
  catch (e) { return { problem: 'This .mds file could not be read.' }; }
  if (asc(buf, 0, 16) !== 'MEDIA DESCRIPTOR') return { problem: 'This .mds file is not an Alcohol 120% image descriptor.' };
  var verMajor = buf[0x10];
  if (verMajor >= 2) return { problem: 'Alcohol 120% v2 (.mds/.mdx) is not supported here. Convert it to .cue/.bin or .iso first.' };
  if (verMajor !== 1) return { problem: 'Unsupported Alcohol 120% .mds version ' + verMajor + '.' };
  var mediaType = le16(buf, 0x12), numSessions = le16(buf, 0x14), sessOff = le32(buf, 0x50);
  if (!numSessions || numSessions > 99 || sessOff + numSessions * 24 > buf.length) return { problem: 'This .mds file has a damaged session table.' };
  var isDvd = mediaType >= 0x10;
  var tracks = [];
  for (var s = 0; s < numSessions; s++) {
    var so = sessOff + s * 24;
    var numAll = buf[so + 10], tracksOff = le32(buf, so + 20);
    if (tracksOff + numAll * 80 > buf.length) return { problem: 'This .mds file has a damaged track table.' };
    for (var b = 0; b < numAll; b++) {
      var to = tracksOff + b * 80;
      var point = buf[to + 4];
      if (point < 1 || point > 99) continue;
      var modeB = buf[to], subB = buf[to + 1], adrCtl = buf[to + 2];
      var extraOff = le32(buf, to + 12), secSize = le16(buf, to + 16);
      var startLba = le32(buf, to + 36), mdfOff = le64(buf, to + 40);
      var hasSub = subB >= 8 || secSize === 2448 || secSize === 2432 || secSize === 2144;
      var stride = secSize || (isDvd ? 2048 : 2352);
      var dataSize = hasSub ? (stride - 96) : stride;
      var pregap = 0, lenSec = 0;
      if (isDvd) {
        lenSec = extraOff || 0;
      } else if (extraOff > 0 && extraOff + 8 <= buf.length) {
        pregap = le32(buf, extraOff);
        lenSec = le32(buf, extraOff + 4);
      }
      var modeStr = isDvd ? 'MODE1/2048'
        : (modeB === 0xA9 || !(adrCtl & 0x40)) ? 'AUDIO'
        : (modeB === 0xAB || modeB === 0xAC || modeB === 0xAD || modeB === 0xEC) ? ('MODE2/' + dataSize)
        : ('MODE1/' + dataSize);
      tracks.push({ no: point, session: s + 1, mode: modeStr, hasSub: hasSub, stride: stride, dataSize: dataSize, pregap: pregap, length: lenSec, startLba: startLba, offset: mdfOff });
    }
  }
  if (!tracks.length) return { problem: 'This .mds file lists no tracks.' };
  var cut = 0;
  if (mdfFile) {
    // An .mdf without all the sectors its .mds lists is damaged, or one part of an image Alcohol split into
    // several files. A track can end up to 2 seconds early: its run-out holds no data.
    tracks.forEach(function (tr) {
      if (tr.length) cut = Math.max(cut, Math.ceil((tr.offset + tr.length * tr.stride - mdfFile.size) / tr.stride));
    });
    if (cut > 150) return { problem: 'The .mdf file is incomplete: ' + cut.toLocaleString('en-US') + ' sectors that the .mds file lists are missing. Copy it again, or join its parts first if the image was split into several files.' };
    // Fill missing track lengths from adjacent offsets or .mdf file size
    for (var i = 0; i < tracks.length; i++) {
      var tr = tracks[i];
      var nextOff = i + 1 < tracks.length ? tracks[i + 1].offset : mdfFile.size;
      var avail = nextOff > tr.offset ? Math.floor((nextOff - tr.offset) / tr.stride) : 0;
      if (!tr.length || tr.length > avail) tr.length = avail;
    }
  }
  return { isDvd: isDvd, sessions: numSessions, tracks: tracks, cut: cut };
}

// Clean-room DiscJuggler .cdi (v2.0 / v3.0 / v3.5) binary header parser
async function parseCdi(file) {
  if (file.size < 64) return { problem: 'This file is too small to be a DiscJuggler (.cdi) image.' };
  var tail;
  try { tail = new Uint8Array(await file.slice(file.size - 8, file.size).arrayBuffer()); }
  catch (e) { return { problem: 'This .cdi file could not be read.' }; }
  var ver = le32(tail, 0), hdrOff = le32(tail, 4);
  if (ver !== 0x80000004 && ver !== 0x80000005 && ver !== 0x80000006) {
    return { problem: 'This file is not a valid DiscJuggler (.cdi) image.' };
  }
  var hdrPos = ver === 0x80000006 ? (file.size - hdrOff) : hdrOff;
  if (!(hdrPos >= 0 && hdrPos < file.size - 8 && (file.size - hdrPos) <= (16 << 20))) {
    return { problem: 'This .cdi file has an invalid header offset.' };
  }
  var buf = new Uint8Array(await file.slice(hdrPos, file.size - 8).arrayBuffer());
  var p = 0;
  var sessions = le16(buf, p); p += 2;
  if (!sessions || sessions > 99) return { problem: 'This .cdi file lists no valid sessions.' };
  var MARK = [0, 0, 1, 0, 0, 0, 255, 255, 255, 255];
  function isMark(pos) {
    if (pos + 20 > buf.length) return false;
    for (var k = 0; k < 20; k++) if (buf[pos + k] !== MARK[k % 10]) return false;
    return true;
  }
  var tracks = [], dataPos = 0, trackNo = 0;
  var secSizes = [2048, 2336, 2352, 2368, 2448];
  var dataSizes = [2048, 2336, 2352, 2352, 2352];
  for (var s = 0; s < sessions; s++) {
    if (p + 2 > buf.length) return { problem: 'This .cdi file is truncated in its session table.' };
    var ntrks = le16(buf, p); p += 2;
    for (var t = 0; t < ntrks; t++) {
      if (p + 24 > buf.length) return { problem: 'This .cdi file is truncated in its track table.' };
      if (!isMark(p)) {
        if (p + 8 <= buf.length && le32(buf, p) !== 0 && isMark(p + 8)) p += 8;
        else {
          var found = -1;
          for (var scan = p; scan < Math.min(buf.length - 20, p + 128); scan++) {
            if (isMark(scan)) { found = scan; break; }
          }
          if (found < 0) return { problem: 'This .cdi file has an unrecognized track marker.' };
          p = found;
        }
      }
      p += 24; // 20-byte double marker + 4 unknown
      if (p >= buf.length) return { problem: 'This .cdi file is truncated.' };
      var fnLen = buf[p]; p += 1 + fnLen;
      p += 19; // 11 pad + 4 + 4
      if (p + 4 <= buf.length && le32(buf, p) === 0x80000000) p += 8;
      p += 2;
      if (p + 87 > buf.length) return { problem: 'This .cdi file is truncated in track metadata.' };
      var pregap = le32(buf, p); p += 4;
      var length = le32(buf, p); p += 4;
      p += 6;
      var modeCode = le32(buf, p); p += 4;
      p += 12;
      var startLba = le32(buf, p); p += 4;
      var totalLen = le32(buf, p); p += 4;
      p += 16;
      var secCode = le32(buf, p); p += 4;
      p += 29;
      if (ver !== 0x80000004) {
        var extraFlag = p + 5 <= buf.length ? le32(buf, p + 1) : 0;
        p += 5;
        if (ver === 0x80000006 && extraFlag === 0xFFFFFFFF) p += 78;
      }
      var stride = secSizes[secCode] || 2352;
      var dataSize = dataSizes[secCode] || 2352;
      var modeStr = modeCode === 0 ? 'AUDIO' : modeCode === 1 ? ('MODE1/' + dataSize) : ('MODE2/' + dataSize);
      var stored = totalLen || (pregap + length);
      var count = length || stored;
      var off = dataPos + (stored > count ? (stored - count) * stride : 0);
      if (off + count * stride > file.size) return { problem: 'This .cdi file ends before track ' + (trackNo + 1) + ' finishes.' };
      tracks.push({ no: ++trackNo, session: s + 1, mode: modeStr, modeCode: modeCode, dataSize: dataSize, stride: stride, pregap: pregap, length: count, totalLen: stored, startLba: startLba, offset: off });
      dataPos += stored * stride;
    }
    p += (ver === 0x80000004 ? 12 : 13);
  }
  if (!tracks.length) return { problem: 'This .cdi file lists no tracks.' };
  return { version: ver, sessions: sessions, tracks: tracks };
}

function addEntries(entries) {
  var p = addChain.then(function () { return addEntriesNow(entries); }).catch(function (e) {
    toast('Could not add files: ' + (e && e.message || e), 'err');
  });
  addChain = p;
  return p;
}
async function addEntriesNow(entries) {
  // zips & 7z archives: their files join the list, unpacked if they need it (once per archive)
  var zipCards = [], zipSkipped = [], zipSeen = 0, zipSeen7z = 0, addedZips = [];
  if (entries.some(function (e) { return /^(zip|7z)$/.test(ext(e.path)); })) {
    var flat = [];
    for (var zi = 0; zi < entries.length; zi++) {
      var ze = entries[zi], zext = ext(ze.path);
      if (zext !== 'zip' && zext !== '7z') { flat.push(ze); continue; }
      var zkey = fileKey(ze.file, ze.path);
      if (seen.has(zkey)) { zipSeen++; if (zext === '7z') zipSeen7z++; continue; }
      seen.add(zkey);
      seenKeys.set(ze.file, zkey);
      addedZips.push(ze.file);
      var zr = zext === '7z' ? await un7zEntries(ze) : await zipEntries(ze);
      zr.entries.forEach(function (x) { x.file.fromZip = ze.file; });
      flat = flat.concat(zr.entries);
      zipSkipped = zipSkipped.concat(zr.skipped);
      if (zr.problems.length) {
        // a card for what couldn't be read; the rest goes on
        zipCards.push(newJob({ kind: 'create', src: zext, title: stem(ze.path), files: [{ file: ze.file, name: base(ze.path) }], disc: 'cd', state: 'error', invalid: true,
          errorText: (zr.entries.length ? plural(zr.problems.length, 'file') + ' in this ' + (zext === '7z' ? '7z archive' : 'zip') + ' can\u2019t be converted. ' : '') + zr.problems.join(' ') }));
      }
    }
    entries = flat;
    if (!entries.length && !zipCards.length) {
      addedZips.forEach(forgetFile);
      var seenWord = zipSeen7z ? (zipSeen > 1 ? 'archives' : 'archive') : (zipSeen > 1 ? 'zips' : 'zip');
      if (zipSeen && !zipSkipped.length) toast((zipSeen > 1 ? 'Those ' : 'That ') + seenWord + (zipSeen > 1 ? ' are' : ' is') + ' already in the list.');
      else toast('Nothing to convert in ' + plural(zipSkipped.length, 'file') + ' of the ' + (zipSeen7z ? 'archive' : 'zip') + '.', 'err');
      return;
    }
  }
  // macOS keeps metadata in "._name" companion files (on FAT and exFAT drives, and in zips' __MACOSX
  // folders): they share the game files' extensions but aren't games
  var junk = zipSkipped.slice();
  entries = entries.filter(function (e) {
    if (/^\._/.test(base(e.path)) || /(^|\/)__MACOSX\//.test(e.path)) { junk.push(base(e.path)); return false; }
    return true;
  });
  // DAT files (Redump, No-Intro): kept, and every job checked against them again (never persisted in seen,
  // so removing a DAT in Settings allows re-adding it or its .zip without reloading)
  var datAdded = [];
  var datCands = entries.filter(function (e) { return /^(dat|xml)$/.test(ext(e.path)); });
  if (datCands.length) {
    entries = entries.filter(function (e) { return datCands.indexOf(e) < 0; });
    for (var di = 0; di < datCands.length; di++) {
      var dm = await loadDat(datCands[di].file);
      if (dm) datAdded.push(dm); else if (dm !== false) junk.push(base(datCands[di].path));
    }
    if (datAdded.length) {
      toast('Added ' + datAdded.map(function (d) { return '\u201c' + d.name + '\u201d (' + d.games.toLocaleString('en-US') + ' games)'; }).join(', ') + '. Discs are checked against it now.');
      renderDatList();
      datRecheck();
    }
  }
  var fresh = [];
  entries.forEach(function (e) {
    var key = fileKey(e.file, e.path);
    if (seen.has(key)) return;
    seen.add(key);
    seenKeys.set(e.file, key);
    fresh.push(e);
  });
  // forget any newly unpacked zip whose only contents were DATs or ignored files
  addedZips.forEach(function (zf) {
    var kept = fresh.some(function (e) { return e.file.fromZip === zf; }) ||
      zipCards.some(function (j) { return j.files[0] && j.files[0].file === zf; });
    if (!kept) forgetFile(zf);
  });
  if (!fresh.length && !zipCards.length) {
    if (datAdded.length) return;
    toast(entries.length ? 'Those files are already in the list.' : 'Nothing to convert in ' + plural(junk.length, 'file') + '. Add .cue/.bin, .gdi, .iso or .chd files.', entries.length ? null : 'err');
    return;
  }

  var created = zipCards.slice(), ignored = junk.slice();
  var claimed = new Set(), descDirs = descriptorDirs(fresh.concat(looseFiles)), freshByName = nameIndex(fresh);

  // 1) new files may complete jobs that were waiting for missing tracks (or .mdf for .mds)
  for (var ji = 0; ji < jobs.length; ji++) {
    var job = jobs[ji];
    if (!job.missing.length || job.state !== 'blocked') continue;
    var still = [];
    for (var mi = 0; mi < job.missing.length; mi++) {
      var ref = job.missing[mi];
      var want = nameKey(base(ref));
      var cands = (freshByName.get(want) || []).concat(freshByName.get(want + '.ecm') || []);
      var hit = pickTrack(cands, job.descDir || '', ref, claimed, descDirs);
      if (!hit) { still.push(ref); continue; }
      claimed.add(hit);
      if (job.mdsPending) {
        await completeMdsJob(job, hit.file, base(hit.path));
      } else {
        var tf = trackFile(hit.file, hit.path, ref);
        if (tf.maybeWav) { if (await wavNeedsAudioStore(tf.file)) tf.audio = true; delete tf.maybeWav; }
        job.files.push(tf);
      }
    }
    job.missing = still;
    if (!job.missing.length && !job.invalid) finalizeDescriptorJob(job);
  }

  // 2) descriptor files (.cue/.gdi/.toc/.ins, CloneCD .ccd, Alcohol .mds) claim their tracks
  var pool = looseFiles.concat(fresh), poolByName = nameIndex(pool);
  var descs = fresh.filter(function (e) { return /^(cue|gdi|toc|ccd|ins|mds)$/.test(ext(e.path)); });
  for (var i = 0; i < descs.length; i++) {
    if (i > 0 && i % 40 === 0) await yieldMain();
    var d = descs[i], dx = ext(d.path);
    if (dx === 'mds') {
      var mStem = stem(d.path).toLowerCase();
      var hasMdf = pool.some(function (o) { return ext(o.path) === 'mdf' && stem(o.path).toLowerCase() === mStem; });
      // ImgBurn DVD-9 layer-break sidecar (<stem>.mds next to <stem>.iso, no <stem>.mdf): skip cleanly
      if (!hasMdf && d.file.size <= 65536 &&
          (fresh.some(function (o) { return ext(o.path) === 'iso' && stem(o.path).toLowerCase() === mStem; }) ||
           jobs.some(function (o) { return o.src === 'iso' && o.title.toLowerCase() === mStem; }))) {
        claimed.add(d);
        ignored.push(base(d.path));
        continue;
      }
      claimed.add(d);
      var mjob = await mdsJob(d, poolByName, claimed, descDirs);
      if (mjob) created.push(mjob);
      continue;
    }
    claimed.add(d);
    var job = await descriptorJob(d, poolByName, claimed, descDirs);
    if (job) created.push(job);
    else ignored.push(base(d.path));
  }
  // what they claimed of the files no job had yet
  if (claimed.size) looseFiles = looseFiles.filter(function (e) { return !claimed.has(e); });

  // 3) everything else
  var already = 0; // (files whose jobs are all listed: a PBP's discs)
  for (var j = 0; j < fresh.length; j++) {
    if (j > 0 && j % 40 === 0) await yieldMain();
    var e = fresh[j];
    if (claimed.has(e)) continue;
    var x = ext(e.path), name = base(e.path), t = stem(e.path), file = e.file;
    var job2 = null;
    if (x === 'chd') {
      job2 = newJob({ kind: 'chd', title: t, files: [{ file: file, name: name }], state: 'probing', action: 'extract' });
    } else if (x === 'iso' || x === 'cdr' || x === 'toast') {
      var sync = await sniffSync(file);
      // raw sectors get a generated cue with their own mode: given the .iso itself, chdman types the
      // track by file size alone (Mode 2 for any raw image, 2,048-byte sectors when the size allows)
      job2 = newJob({ kind: 'create', src: 'iso', title: t, files: [{ file: file, name: name }], disc: sync ? 'cd' : (x === 'iso' ? 'dvd' : 'cd'), choices: ['dvd', 'cd'], syncMode: sync, autoCue: sync ? (sync === 2 ? 'MODE2/2352' : 'MODE1/2352') : '' });
      if (sync) job2.warnings.push('This .' + x + ' file contains raw 2,352-byte CD sectors, so it will be converted as a CD.');
    } else if (x === 'cso' || x === 'zso') {
      // a compressed ISO (maxcso's CSO or ZSO, for PSP and PS2): chdman is given the ISO inside it
      var ciso = await sniffCiso(file);
      job2 = newJob({ kind: 'create', src: 'cso', title: t, files: [{ file: file, name: name }], disc: 'dvd', choices: ['dvd', 'cd'], isoSize: ciso ? ciso.size : 0 });
      if (!ciso) {
        job2.invalid = true;
        job2.state = 'error';
        job2.errorText = 'This is not a CSO or ZSO compressed ISO that Discpress can read.';
      }
    } else if (x === 'ecm') {
      // an ECM image (usually a .bin): chdman reads the image it holds, under its name without .ecm
      var inner = name.slice(0, -4), ecm = await sniffEcm(file), tn = /\(track\s*0*(\d+)\)/i.exec(inner);
      var fe = { file: file, name: inner, ecm: true }, sync = ecm ? ecm.sync : 0;
      t = stem(inner);
      if (ecm && !ecm.unread && tn && +tn[1] > 1) {
        job2 = newJob({ kind: 'create', src: 'bin', lone: true, title: t, files: [fe], disc: 'cd', autoCue: sync ? (sync === 2 ? 'MODE2/2352' : 'MODE1/2352') : 'AUDIO', state: 'blocked', needCue: true });
      } else {
        job2 = newJob({ kind: 'create', src: 'bin', lone: true, title: t, files: [fe], disc: 'cd', autoCue: sync === 2 ? 'MODE2/2352' : 'MODE1/2352' });
        if (!ecm || ecm.unread || !sync) {
          job2.invalid = true;
          job2.state = 'error';
          job2.errorText = !ecm ? 'This is not an ECM image that Discpress can read.' : ecm.unread ? 'This file could not be read.' :
            'This ECM image doesn\u2019t start with a CD data track, so its tracks are unknown. Add the .cue file that lists it.';
        } else {
          job2.warnings.push('No .cue file was added, so one is generated (a single ' + (sync === 2 ? 'MODE2' : 'MODE1') + ' data track). If the disc has music tracks, add the original .cue and all its files instead.');
        }
      }
    } else if (x === 'pbp') {
      // a PS1 EBOOT.PBP: a job per disc, chdman given the disc's image and a cue sheet from its TOC
      var pb = await sniffPbp(file);
      if (!pb || pb.problem) {
        job2 = newJob({ kind: 'create', src: 'pbp', title: t, files: [{ file: file, name: name }], disc: 'cd', invalid: true, state: 'error', errorText: pb ? pb.problem : 'This is not a PBP file Discpress can read.' });
      } else {
        var pt = /^eboot$/i.test(t) && safeName(pb.title) || t;
        // the file added again after one of its discs was removed: the discs still listed aren't added twice
        var pkey = fileKey(file, e.path), listed = new Set(), pjs = [];
        jobs.forEach(function (o) { var f0 = o.files[0]; if (o.src === 'pbp' && f0 && f0.pbp && seenKeys.get(f0.file) === pkey) listed.add(f0.pbp.at); });
        for (var pd = 0; pd < pb.discs.length; pd++) {
          var disc_ = pb.discs[pd], dt = pt + (pb.discs.length > 1 ? ' (Disc ' + (pd + 1) + ')' : ''), bin = dt + '.bin';
          if (listed.has(disc_.at)) continue;
          var pj = newJob({ kind: 'create', src: 'pbp', title: dt, files: [{ file: file, name: bin, pbp: { at: disc_.at, sectors: disc_.sectors }, path: e.path }], disc: 'cd', pbpCue: disc_.cue(bin), pbpTracks: disc_.tracks, pbpDisc: pb.discs.length > 1 ? { n: pd + 1, of: pb.discs.length } : null });
          pjs.push(pj);
        }
        if (!pjs.length) { already++; continue; }
        job2 = pjs.pop();
        pjs.forEach(function (j) { created.push(j); });
      }
    } else if (x === 'nrg') {
      job2 = newJob({ kind: 'create', src: 'nrg', title: t, files: [{ file: file, name: name }], disc: 'cd' });
    } else if (x === 'cdi') {
      job2 = await cdiJob(e);
    } else if (x === 'mdf') {
      job2 = newJob({ kind: 'create', src: 'mdf', title: t, files: [{ file: file, name: name }], disc: 'cd', state: 'blocked', missing: [t + '.mds'], descName: t + '.mds', descDir: dirOf(e.path) });
      job2.warnings.push('Add the matching ' + t + '.mds file to read this Alcohol 120% .mdf image.');
    } else if (x === 'avi') {
      job2 = newJob({ kind: 'create', src: 'avi', title: t, files: [{ file: file, name: name }], disc: 'ld' });
    } else if (/^(bin|img|ima|hdd|hd|raw)$/.test(x)) {
      // a data file without its .cue: if the .cue arrives later, it takes the file back
      var mode = await sniffSync(file);
      var trackNo = /\(track\s*0*(\d+)\)/i.exec(name);
      if (trackNo && +trackNo[1] > 1) {
        job2 = newJob({ kind: 'create', src: 'bin', lone: true, title: t, files: [{ file: file, name: name }], disc: 'cd', autoCue: mode ? (mode === 2 ? 'MODE2/2352' : 'MODE1/2352') : 'AUDIO', state: 'blocked', needCue: true });
      } else if (mode) {
        job2 = newJob({ kind: 'create', src: 'bin', lone: true, title: t, files: [{ file: file, name: name }], disc: 'cd', autoCue: mode === 2 ? 'MODE2/2352' : 'MODE1/2352' });
        job2.warnings.push('No .cue file was added, so one is generated (a single ' + (mode === 2 ? 'MODE2' : 'MODE1') + ' data track). If the disc has music tracks, add the original .cue and all its .bin files instead.');
        if (file.size % 2352) job2.warnings.push('The file size is not a multiple of 2,352 bytes; the image may be incomplete.');
      } else if (x === 'bin' && file.size % 2048 === 0) {
        job2 = newJob({ kind: 'create', src: 'bin', lone: true, title: t, files: [{ file: file, name: name }], disc: file.size > 900 * 1048576 ? 'dvd' : 'cd', autoCue: 'MODE1/2048', choices: ['cd', 'dvd', 'hd', 'raw'] });
        job2.warnings.push('No .cue file was added and no CD sync header was found; the file is treated as 2,048-byte data sectors.');
      } else if (x === 'bin' && file.size % 2352 === 0) {
        job2 = newJob({ kind: 'create', src: 'bin', lone: true, title: t, files: [{ file: file, name: name }], disc: 'cd', autoCue: 'AUDIO', choices: ['cd', 'raw'] });
        job2.warnings.push('No .cue file was added and no CD sync header was found; the file is treated as a single audio track. Add the original .cue if you have it.');
      } else {
        job2 = newJob({ kind: 'create', src: 'img', lone: true, title: t, files: [{ file: file, name: name }], disc: x === 'raw' || x === 'bin' ? 'raw' : 'hd', choices: ['hd', 'raw', 'dvd'] });
      }
    } else if (x === 'sbi' || x === 'lsd') {
      looseSbi.push(e); // paired with its game below (an .lsd: the same data, DuckStation's other format)
      continue;
    } else if (UNSUPPORTED[x]) {
      job2 = newJob({ kind: 'create', src: x, title: t, files: [{ file: file, name: name }], disc: 'cd', invalid: true, state: 'error', errorText: UNSUPPORTED[x] });
    } else if (IGNORE.test(x) || name.charAt(0) === '.') {
      ignored.push(name);
      continue;
    } else {
      looseFiles.push(e);
      ignored.push(name);
      continue;
    }
    // where the file came from (its folder): a cue sheet taking it over later needs it (pickTrack)
    if (job2.files.length === 1 && !job2.files[0].path) job2.files[0].path = e.path;
    created.push(job2);
  }

  // a PS1 disc's LibCrypt data (.sbi) goes next to its CHD, named after it: emulators look for
  // it by name (DuckStation, Beetle PSX, SwanStation, PCSX ReARMed, MiSTer)
  updateTabCount();
  var made = new Set(created), freshSet = new Set(fresh);
  pairLooseSbi(created.concat(jobs), made, freshSet, ignored);
  // Pair files before exposing any row. A bulk action can only claim rows
  // already attached and scheduled, never a half-initialized job.
  var deadline = performance.now() + 7;
  var reading = el('div', { class: 'small muted', role: 'status' });
  try {
    for (var ri = 0; ri < created.length; ri++) {
      var row = created[ri];
      if (row.kind === 'create' && !row.missing.length) finalizeCreateJob(row);
      if (row.kind !== 'chd') scheduleIdentify(row);
      renderJob(row, true);
      if (row.kind === 'chd') probeChd(row);
      if (ri + 1 < created.length && performance.now() >= deadline) {
        reading.textContent = 'Reading ' + (ri + 1) + ' of ' + created.length + '…';
        if (!reading.parentNode) $('#jobs').before(reading);
        await yieldMain();
        deadline = performance.now() + 7;
      }
    }
  } finally { reading.remove(); }
  // (the new ones were drawn just now)
  jobs.forEach(function (job) { if (job.el && !made.has(job)) refreshJob(job); });
  linkParents();
  updateDock();
  if (created.length) {
    var nChd = created.filter(function (j) { return j.kind === 'chd'; }).length, nDisc = created.length - nChd;
    var m = 'Added ' + [nDisc ? plural(nDisc, 'disc') : '', nChd ? plural(nChd, 'CHD') : ''].filter(Boolean).join(' and ');
    if (ignored.length) m += ' · ignored ' + plural(ignored.length, 'file') + ' (' + ignored.slice(0, 3).join(', ') + (ignored.length > 3 ? '…' : '') + ')';
    if (ignored.length) toast(m);
    else announce(m);
    var first = created[0].el;
    if (created.length < jobs.length && first && first.scrollIntoView) setTimeout(function () { first.scrollIntoView({ behavior: scrollBehavior(), block: 'nearest' }); }, 60);
  } else if (ignored.length) {
    toast('Nothing to convert in ' + plural(ignored.length, 'file') + '. Add .cue/.bin, .gdi, .iso or .chd files.', 'err');
  } else if (already) {
    toast('Those files are already in the list.');
  }
}

// jobs by the names (and PS1 serials) an .sbi/.lsd file may have: title, descriptor, files, identified title, or PS1 serial
function jobNameIndex(list) {
  var m = new Map();
  var put = function (k, j) {
    if (!k) return;
    var l = m.get(k);
    if (!l) m.set(k, [j]); else if (l.indexOf(j) < 0) l.push(j);
  };
  list.forEach(function (j) {
    var names = [j.title, j.descName ? stem(j.descName) : ''].concat(j.files.map(function (f) { return stem(f.name); }));
    if (j.ident && j.ident.name) names.push(j.ident.name, safeName(j.ident.name));
    if (j.opts && j.opts.out) names.push(outBase(j));
    names.forEach(function (n) { if (n) put(nameKey(n), j); });
    if (j.ident && j.ident.sys === 'ps1') {
      var serList = [j.ident.serial, j.ident.detected && j.ident.detected.serial].concat(j.ident.entry && j.ident.entry.serials || []);
      serList.forEach(function (s) {
        serialKeys('ps1', s).forEach(function (sk) { put('ps1:' + sk, j); });
      });
    }
  });
  return m;
}
function pairLooseSbi(list, made, freshSet, ignored) {
  if (!looseSbi.length) return;
  var byName = jobNameIndex(list);
  looseSbi = looseSbi.filter(function (e) {
    var st = stem(e.path), cands = byName.get(nameKey(st)) || [];
    if (!cands.length) {
      var sk = canonKey('ps1', st);
      if (sk) cands = byName.get('ps1:' + sk) || [];
    }
    var job = sbiJob(e, cands);
    if (job) {
      job.sbi = { file: e.file, name: base(e.path), ext: ext(e.path), entry: e };
      if (job.el && (!made || !made.has(job))) refreshJob(job, true);
      return false;
    }
    if (freshSet && ignored && freshSet.has(e)) ignored.push(base(e.path));
    return true;
  });
}
// the job an .sbi file belongs to, among those of its name (jobNameIndex): a CD job not started yet
// whose cue sheet, image or title has its name ("Game (Europe).sbi" beside "Game (Europe).cue"), in the
// same folder if one is
function sbiJob(e, list) {
  var dir = dirOf(e.path);
  var cands = list.filter(function (j) {
    if (j.sbi && !j.sbi.fromSub) return false;
    if (j.state !== 'ready' && j.state !== 'blocked' && j.state !== 'probing') return false;
    if (j.kind === 'create') return j.disc !== 'dvd';
    return j.kind === 'chd' && (!j.info || j.info.type === 'cd');
  });
  var same = cands.filter(function (j) {
    return (j.descDir != null ? j.descDir : dirOf((j.files[0] && j.files[0].path) || '')) === dir;
  });
  return (same.length ? same : cands)[0] || null;
}

// Alcohol 120% .mds + .mdf v1.x job builder (DVD direct pass-through; CD via StrideSliceStore + synthetic cue)
async function completeMdsJob(job, mdfFile, mdfName) {
  var parsed = await parseMds(job.descFile, mdfFile);
  job.mdsPending = null;
  if (parsed.problem) {
    job.invalid = true; job.state = 'error'; job.errorText = parsed.problem;
    return;
  }
  job.fromMds = true;
  if (parsed.cut) job.warnings.push('The .mdf file ends ' + plural(parsed.cut, 'sector') + ' before the end its .mds file gives. That is usually only the empty run-out after the last track.');
  if (parsed.isDvd) {
    var tr0 = parsed.tracks[0];
    var cnt = tr0.length || Math.floor((mdfFile.size - tr0.offset) / tr0.stride);
    job.src = 'iso';
    job.disc = 'dvd';
    job.choices = ['dvd', 'cd'];
    job.descName = '';
    job.descText = '';
    job.descFile = null;
    if (tr0.offset === 0 && tr0.stride === 2048) {
      job.files = [{ name: mdfName, file: mdfFile }];
    } else {
      job.files = [{ name: stem(mdfName) + '.iso', file: mdfFile, stride: { offset: tr0.offset, count: cnt, dataSize: 2048, stride: tr0.stride }, imageSize: cnt * 2048 }];
    }
    return;
  }
  var lines = [], tfiles = [], lastSess = 0, subTrack = null;
  parsed.tracks.forEach(function (tr, idx) {
    if (parsed.sessions > 1 && tr.session !== lastSess) {
      lines.push('REM SESSION ' + (tr.session < 10 ? '0' : '') + tr.session);
      lastSess = tr.session;
    }
    var tn = ('0' + (idx + 1)).slice(-2), vname = 'track' + tn + '.bin';
    lines.push('FILE "' + vname + '" BINARY');
    lines.push('  TRACK ' + tn + ' ' + tr.mode);
    if (idx > 0 && tr.pregap > 0) lines.push('    PREGAP ' + cueMsf(tr.pregap));
    lines.push('    INDEX 01 00:00:00');
    tfiles.push({
      name: vname, ref: vname, file: mdfFile,
      stride: { offset: tr.offset, count: tr.length, dataSize: tr.dataSize, stride: tr.stride },
      imageSize: tr.length * tr.dataSize
    });
    if (!subTrack && tr.hasSub && tr.stride >= tr.dataSize + 96) subTrack = tr;
  });
  job.src = 'cue';
  job.disc = 'cd';
  job.descName = job.title + '.cue';
  job.descText = lines.join('\n') + '\n';
  job.descDirty = true;
  job.files = tfiles;
  if (subTrack) job.mdfSub = { file: mdfFile, offset: subTrack.offset, count: subTrack.length, dataSize: subTrack.dataSize, stride: subTrack.stride };
}
async function mdsJob(d, index, claimed, descDirs) {
  var dir = dirOf(d.path), t = stem(d.path), mdfName = t + '.mdf';
  var mdfHit = pickTrack((index.get(nameKey(mdfName)) || []).filter(function (e) { return e !== d; }), dir, mdfName, claimed, descDirs);
  if (!mdfHit) {
    // steal from a waiting lone .mdf job
    var mdfJob = jobs.find(function (o) { return o.src === 'mdf' && o.state === 'blocked' && nameKey(o.files[0] && o.files[0].name) === nameKey(mdfName); });
    if (mdfJob) { mdfHit = { file: mdfJob.files[0].file, path: mdfJob.files[0].path || mdfName, fromJob: mdfJob }; }
  }
  if (mdfHit) {
    if (mdfHit.fromJob) removeJob(mdfHit.fromJob, true, true);
    else claimed.add(mdfHit);
  }
  var parsed = await parseMds(d.file, mdfHit ? mdfHit.file : null);
  if (parsed.problem) {
    return newJob({ kind: 'create', src: 'mds', title: t, descFile: d.file, descName: base(d.path), descText: '', fromMds: true, files: [{ file: d.file, name: base(d.path) }], disc: 'cd', invalid: true, state: 'error', errorText: parsed.problem });
  }
  var job = newJob({ kind: 'create', src: 'cue', title: t, descFile: d.file, descName: base(d.path), descDir: dir, files: [], disc: parsed.isDvd ? 'dvd' : 'cd', fromMds: true });
  if (!mdfHit) {
    job.mdsPending = true;
    job.missing = [mdfName];
    job.state = 'blocked';
    return job;
  }
  await completeMdsJob(job, mdfHit.file, base(mdfHit.path));
  return job;
}

// DiscJuggler .cdi job builder (1-session -> CHD; multi-session -> Keep .cdi guidance + .cue/.bin extract + optional Flycast 2.8+ MIL-CD)
async function cdiJob(e) {
  var file = e.file, name = base(e.path), t = stem(e.path);
  var parsed = await parseCdi(file);
  if (parsed.problem) {
    return newJob({ kind: 'create', src: 'cdi', title: t, files: [{ file: file, name: name }], disc: 'cd', invalid: true, state: 'error', errorText: parsed.problem });
  }
  var lines = [], tfiles = [], lastSess = 0;
  parsed.tracks.forEach(function (tr, idx) {
    if (parsed.sessions > 1 && tr.session !== lastSess) {
      lines.push('REM SESSION ' + (tr.session < 10 ? '0' : '') + tr.session);
      lastSess = tr.session;
    }
    var tn = ('0' + (idx + 1)).slice(-2), vname = engineName(t) + ' (Track ' + tn + ').bin';
    lines.push('FILE "' + vname + '" BINARY');
    lines.push('  TRACK ' + tn + ' ' + tr.mode);
    if (idx > 0 && tr.pregap > 0) lines.push('    PREGAP ' + cueMsf(tr.pregap));
    lines.push('    INDEX 01 00:00:00');
    tfiles.push({
      name: vname, ref: vname, file: file,
      stride: { offset: tr.offset, count: tr.length, dataSize: tr.dataSize, stride: tr.stride },
      imageSize: tr.length * tr.dataSize
    });
  });
  var multi = parsed.sessions > 1;
  var flycastOk = false;
  if (parsed.sessions === 2 && parsed.tracks.length >= 2) {
    var tLast = parsed.tracks[parsed.tracks.length - 1], tPrev = parsed.tracks[parsed.tracks.length - 2];
    if (tPrev.modeCode === 0 && tLast.modeCode !== 0 && tLast.session === 2) {
      var s1Frames = parsed.tracks.filter(function (x) { return x.session === 1; }).reduce(function (a, x) { return a + x.totalLen; }, 0);
      var wantLba = s1Frames + 11400 - Math.min(tLast.pregap, 150);
      if (tLast.startLba < 40000 && Math.abs(tLast.startLba - wantLba) <= 450) flycastOk = true;
    }
  }
  var job = newJob({
    kind: 'create', src: 'cue', fromCdi: true, cdiMulti: multi, cdiFlycastOk: flycastOk, cdiParsed: parsed,
    title: t, disc: 'cd', descName: t + '.cue', descText: lines.join('\n') + '\n', descDirty: true, files: tfiles
  });
  if (multi) {
    job.opts.outFmt = 'cdi-extract';
    job.warnings.push('This DiscJuggler (.cdi) image has ' + parsed.sessions + ' sessions. Flycast and Redream load .cdi files directly, so keeping the original .cdi is recommended; you can extract its tracks to .cue + .bin below' +
      (flycastOk ? ', or switch to Create CHD (Flycast 2.8+ Tier X).' : '.'));
  }
  return job;
}

// index: the files to take tracks from, by name (nameIndex)
async function descriptorJob(d, index, claimed, descDirs) {
  var kind = ext(d.path), dec = null;
  try { dec = decodeText(new Uint8Array(await d.file.slice(0, 1 << 20).arrayBuffer())); } catch (e) { /* unreadable */ }
  // not a text file, e.g. a drive's raw table of contents that some dumping tools save as .toc: not a job
  if (dec && (d.file.size > 1 << 20 || dec.text.indexOf('\0') >= 0)) return null;
  // GOG .ins files are CUE sheets only when they contain FILE and TRACK lines (ignore InstallShield .ins)
  var isIns = kind === 'ins';
  if (isIns) {
    if (!dec || !(/^\s*FILE\s+/im.test(dec.text) && /^\s*TRACK\s+/im.test(dec.text))) return null;
    kind = 'cue';
  }
  var fix = !dec ? { text: '', changed: false, problem: 'This file could not be read.' } : kind === 'ccd' ? ccdToCue(dec.text, stem(d.path) + '.img') : fixDescriptor(kind, dec.text);
  var ccd = kind === 'ccd';
  if (ccd) kind = 'cue'; // CloneCD: chdman gets a cue sheet for the .img instead
  var text = fix.text, refs = parseRefs(kind, text);
  var job = newJob({ kind: 'create', src: kind, title: stem(d.path), disc: kind === 'gdi' ? 'gdrom' : 'cd', descFile: d.file, descName: (ccd || isIns) ? stem(d.path) + '.cue' : base(d.path), descText: text, descDirty: isIns || (!!dec && (dec.recoded || fix.changed)), files: [] });
  var dir = job.descDir = dirOf(d.path);
  if (ccd) job.fromCcd = true;
  if (ccd || kind === 'cue' || kind === 'toc') {
    var subHit = null, subStem = stem(d.path);
    var subExts = ['.sub', '.subcode'];
    for (var si = 0; si < subExts.length && !subHit; si++) {
      var subName = subStem + subExts[si];
      subHit = pickTrack((index.get(nameKey(subName)) || []).filter(function (e) { return e !== d; }), dir, subName, claimed, descDirs);
    }
    if (subHit) {
      claimed.add(subHit);
      // a PS1 disc's LibCrypt sectors are in it: once the console is known, they become an .sbi (sbiFromSub)
      job.subFile = subHit.file;
      if (ccd && !fix.problem) job.warnings.push('The .sub file (subchannel data) isn\u2019t kept in the CHD by default: CHDs store the disc\u2019s data and audio (enable CD+G subchannels in Options only for CD+G discs).');
    }
  }
  if (fix.problem) {
    job.invalid = true;
    job.state = 'error';
    // the reason, then what to do about it
    var next = fix.problem.indexOf(NO_TRACKS_NEXT) > 0 ? NO_TRACKS_NEXT : '', why = fix.problem.replace(NO_TRACKS_NEXT, '');
    job.errorText = (dec ? why + ' chdman can\u2019t convert it as it is.' : why) + next;
  }
  for (var ri = 0; ri < refs.length; ri++) {
    var ref = refs[ri];
    var want = nameKey(base(ref)), notD = function (e) { return e !== d; };
    var hit = pickTrack((index.get(want) || []).filter(notD), dir, ref, claimed, descDirs) ||
      pickTrack((index.get(want + '.ecm') || []).filter(notD), dir, ref, claimed, descDirs);
    if (!hit) {
      // also steal files from not-yet-started jobs of a lone image (a .bin with a generated cue, an .iso)
      var loneCands = [];
      jobs.forEach(function (other) {
        if ((other.lone || (other.src === 'iso' && other.files.length === 1)) && other.state !== 'running' && other.state !== 'queued' && other.state !== 'done' && other.files[0] && nameKey(other.files[0].name) === want) {
          loneCands.push({ file: other.files[0].file, path: other.files[0].path || other.files[0].name, fromJob: other });
        }
      });
      hit = pickTrack(loneCands, dir, ref, claimed, descDirs);
    }
    if (!hit) { job.missing.push(ref); continue; }
    if (hit.fromJob) {
      // the lone image's .sbi (paired with it by name) comes along, or waits for its job again
      var other = hit.fromJob;
      if (other.sbi && !other.sbi.fromSub) {
        if (!job.sbi) job.sbi = other.sbi;
        else if (other.sbi.entry) looseSbi.push(other.sbi.entry);
        other.sbi = null;
      }
      removeJob(other, true, true);
    }
    claimed.add(hit); // (taken out of looseFiles by the caller)
    var tf = trackFile(hit.file, hit.path, ref);
    if (tf.maybeWav) { if (await wavNeedsAudioStore(tf.file)) tf.audio = true; delete tf.maybeWav; }
    job.files.push(tf);
  }
  if (!refs.length && !job.invalid) job.warnings.push('No track files are listed in this ' + kind.toUpperCase() + ' file.');
  if (job.missing.length && !job.invalid) job.state = 'blocked';
  return job;
}

function finalizeDescriptorJob(job) {
  job.state = 'ready';
  finalizeCreateJob(job);
  refreshJob(job, true);
  scheduleIdentify(job);
}

function rewriteAudioDescriptor(kind, text, job) {
  var audioNames = Object.create(null);
  job.files.forEach(function (f) {
    if (f.audio) audioNames[engineName(f.name).toLowerCase()] = f;
  });
  if (!Object.keys(audioNames).length) return text;
  return text.split(/\r?\n/).map(function (ln) {
    var w = refWord(kind, ln);
    if (!w) return ln;
    var af = audioNames[w.text.toLowerCase()];
    if (!af) return ln;
    if (kind === 'cue') {
      // Rewrite FILE "track.flac" WAVE|FLAC|OGG|MP3|AIFF -> FILE "track.flac" BINARY so chdman reads raw LE PCM from AudioStore
      return ln.slice(0, w.end) + ln.slice(w.end).replace(/^(\s+)(\S+)/, '$1BINARY');
    }
    if (kind === 'toc') {
      var nm = /\.wav$/i.test(af.name) ? (af.name + '.pcm') : af.name;
      var rest = ln.slice(w.end);
      if (!/^\s+SWAP\b/i.test(rest)) rest = ' SWAP' + rest;
      return ln.slice(0, w.start) + '"' + engineName(nm) + '"' + rest;
    }
    return ln;
  }).join('\n');
}

function finalizeCreateJob(job) {
  if (job.descFile && job.descText && !job.fromMds && !job.fromCdi) {
    // make every track reference match the real file names exactly
    var map = {}, changed = false;
    job.files.forEach(function (f) { if (f.ref) map[refKey(f.ref)] = f.name; });
    parseRefs(job.src, job.descText, true).forEach(function (r) { var n = map[refKey(r)]; if (n && n !== r) changed = true; });
    var rewritten = rewriteRefs(job.src, job.descText, map);
    var hasAudio = job.files.some(function (f) { return f.audio; });
    if (hasAudio) { rewritten = rewriteAudioDescriptor(job.src, rewritten, job); changed = true; }
    job.descBlob = changed || job.descDirty ? new Blob([rewritten], { type: 'text/plain' }) : job.descFile;
  }
  if (!job.action) job.action = KIND[job.disc].cmd;
  matchResumable(job);
}

async function matchResumable(job) {
  if (!job || job.kind !== 'create' || job.state !== 'ready' || job.resumeFrom || !Recovery.resumable.length) return;
  var spec;
  try { spec = buildJob(job); } catch (e) { return; }
  var realInputs = (spec && spec.inputs || []).filter(function (x) { return !!x.blob; });
  if (!realInputs.length) return;
  for (var ci = 0; ci < Recovery.resumable.length; ci++) {
    var ck = Recovery.resumable[ci];
    if (!ck.inputs || ck.inputs.length !== realInputs.length) continue;
    var sizesOk = true;
    for (var i = 0; i < realInputs.length; i++) {
      if (realInputs[i].name !== ck.inputs[i].name || realInputs[i].blob.size !== ck.inputs[i].size) { sizesOk = false; break; }
    }
    if (!sizesOk) continue;
    var fpOk = true;
    for (var j = 0; j < realInputs.length; j++) {
      var fp;
      try { fp = await sourceFingerprint(realInputs[j].blob); } catch (e) { return; }
      if (fp !== ck.inputs[j].fp) { fpOk = false; break; }
    }
    if (!fpOk) {
      toast('The source differs from the interrupted conversion. Starting this job will create a new CHD.');
      continue;
    }
    if (job.resumeFrom || job.state !== 'ready' || Recovery.resumable.indexOf(ck) < 0) return;
    job.resumeFrom = ck;
    Recovery.resumable = Recovery.resumable.filter(function (x) { return x !== ck; });
    refreshJob(job, true);
    renderEarlier();
    return;
  }
}

/* ---------- CHD probing ---------- */
var probeQueue = [], probing = 0;
function probeChd(job) {
  probeQueue.push(job);
  pumpProbes();
}
function pumpProbes() {
  while (probing < 2 && probeQueue.length) {
    var job = probeQueue.shift();
    if (jobs.indexOf(job) < 0) continue;
    probing++;
    doProbe(job).finally(function () { probing--; pumpProbes(); });
  }
}
// reads a CHD's header and identifies the game, with one worker
async function doProbe(job) {
  var chd = null, known = null;
  try {
    await Engine.ready();
    if (Tuning.running) await Tuning.running.catch(function () {});
    if (jobs.indexOf(job) < 0) return;
    chd = await chdReader(job.files[0].file);
    if (jobs.indexOf(job) < 0) return;
    if (!chd.inspect) throw new Error('Error opening CHD file (' + job.files[0].name + '): ' + (chd.error || 'This file could not be read as a CHD.'));
    job.info = chdInfo(chd, job.files[0].file.size);
    job.state = 'ready';
    job.opts.format = defaultFormat(job.info.type);
    if (!job.info.parent && !job.identPromise) { // (a child CHD: once its parent is here, linkParents)
      scheduleIdentify(job, chd);
      known = job.identPromise;
    }
  } catch (e) {
    if (jobs.indexOf(job) < 0) return;
    job.state = 'error';
    job.errorText = e.message;
  } finally {
    if (chd && !known) chd.close(); // (else identifyNext does)
  }
  linkParents();
  // (it mostly takes a few milliseconds, and then draws the card)
  if (known) await Promise.race([known, sleep(100)]);
  if (jobs.indexOf(job) < 0) return;
  if (job.identState !== 'done') refreshJob(job, true);
  renderChdAudit();
  updateDock();
  await known;
}
// what chdman's info says about a CHD, from its reader
function chdInfo(chd, size) {
  var c = chd.inspect, tags = c.tags.join(',');
  return {
    tags: c.tags, tracks: c.tags.filter(function (t) { return /^(CHT2|CHTR|CHGT|CHGD)$/.test(t); }).length,
    type: chdType(tags), logical: chd.logical, chdSize: size, hunkBytes: c.hunkbytes, unitBytes: c.unitbytes,
    sha1: c.sha1, parent: c.parentSha1, version: String(c.version), compression: c.comps.join(', ') || 'none'
  };
}
function chdType(tags) {
  return /CHGD|CHGT/.test(tags) ? 'gdrom' : /CHT2|CHTR|CHCD/.test(tags) ? 'cd' : /GDDD/.test(tags) ? 'hd' : /DVD /.test(tags) ? 'dvd' : /AVAV|AVLD/.test(tags) ? 'ld' : 'raw';
}
// the Info action's lines
function parseInfo(lines) {
  var info = { kv: {} };
  lines.forEach(function (ln) {
    var m = /^([A-Za-z][A-Za-z0-9 ]*?):\s+(.*)$/.exec(ln);
    if (m && m[1] !== 'Metadata') info.kv[m[1]] = m[2].trim();
  });
  return info;
}
function defaultFormat(type) {
  return { cd: 'redump', gdrom: 'gdi', dvd: 'iso', hd: 'img', ld: 'avi', raw: 'raw' }[type] || 'raw';
}
function linkParents() {
  jobs.forEach(function (job) {
    if (job.kind !== 'chd' || !job.info || !job.info.parent) return;
    // never the job itself: a child whose data equals its parent's has the parent's SHA-1
    var p = jobs.find(function (o) { return o !== job && o.kind === 'chd' && o.info && o.info.sha1 === job.info.parent; });
    var had = job.parentJob;
    job.parentJob = p || null;
    // identified through its parent, which holds the data it shares
    if (job.parentJob && !job.identPromise && job.state !== 'error') scheduleIdentify(job);
    if (had !== job.parentJob && job.el) refreshJob(job, true);
  });
}

/* ---------- building the chdman command for a job ---------- */
var FORMATS = {
  cd: [['redump', 'CUE + BIN, as Redump'], ['cue', 'CUE + BIN (one .bin)'], ['cue-split', 'CUE + BIN (one .bin per track)'], ['gdi', 'GDI + tracks'], ['toc', 'TOC + BIN (cdrdao)']],
  gdrom: [['gdi', 'GDI + tracks'], ['redump', 'CUE + BIN, as Redump']],
  dvd: [['iso', 'ISO image'], ['zso', 'ZSO (--block=2048, PS2 OPL / PSP ARK-4)'], ['cso1', 'CSO v1 (--block=2048, PSP / Vita Adrenaline)'], ['cso2', 'CSO v2 (--block=2048, LZ4 + Deflate)']],
  hd: [['img', 'Raw disk image (.img)']], ld: [['avi', 'AVI video']], raw: [['raw', 'Raw data (.raw)']]
};
function outBase(job) {
  var s = (job.opts.out || job.title || 'output').replace(/[\/\\:*?"<>|]+/g, '_').trim();
  return s || 'output';
}
// a CHD job's inputs for chdman, with its parent CHD if it has one
function chdInputs(job) {
  var name = job.files[0].name, r = { name: name, inputs: [{ name: name, blob: job.files[0].file }], parentArgs: [], parentDisp: [] };
  if (job.parentJob) {
    var pn = job.parentJob.files[0].name;
    if (pn === name) pn = 'parent-' + pn;
    r.inputs.push({ name: pn, blob: job.parentJob.files[0].file });
    r.parentArgs = ['-ip', '/in/' + pn];
    r.parentDisp = ['-ip', job.parentJob.files[0].name];
  }
  return r;
}
// The level for a CSO (libdeflate's) or a ZSO (LZ4's). On blocks of 2 KB the higher ones gain next to nothing: with
// level 9 a CSO would be 0.1% smaller and a ZSO 0.4%, for a third more time
function cisoLevel(fmt, fast) { return fmt === 'zso' ? (fast ? 2 : 4) : fast ? 6 : 7; }
function buildJob(job) {
  var args = [], inputs = [], writable = [], slots = 3, helpers = 0, expected = 0, display = [];
  var o = job.opts, ob = outBase(job);
  function presetFor(disc) {
    var list = presetsFor(disc);
    return list.find(function (x) { return x[0] === o.preset; }) || list[0];
  }
  if (job.kind === 'create') {
    var outMode0 = settings.storage === 'memory' || !Store.available ? 'mem' : 'opfs';
    if (settings.storage === 'folder' && outDir) outMode0 = 'stream';
    if (o.outFmt === 'xiso') {
      var xName = ob + '.xiso.iso';
      return {
        args: ['-o', '/out/' + xName], inputs: [], writable: [], slots: outMode0 === 'stream' ? 0 : 2, helpers: 0, outMode: outMode0,
        expected: jobImageBytes(job), xisoRepack: { outName: xName },
        cmdline: '(scrub XDVDFS \u2192 ' + xName + ')'
      };
    }
    if (o.outFmt === 'cso1' || o.outFmt === 'cso2' || o.outFmt === 'zso') {
      var cExt = o.outFmt === 'zso' ? '.zso' : '.cso';
      var cName = ob + cExt;
      var ntC = threadCount();
      return {
        args: ['-o', '/out/' + cName], inputs: [], writable: [], slots: outMode0 === 'stream' ? 0 : 2, helpers: ntC > 1 ? ntC : 0, outMode: outMode0,
        expected: jobImageBytes(job),
        cisoWrite: { fmt: o.outFmt, sourceKind: job.src === 'cso' ? 'ciso' : 'iso', outName: cName, level: cisoLevel(o.outFmt, o.preset === 'fast') },
        cmdline: '(' + o.outFmt.toUpperCase() + ' --block=2048 \u2192 ' + cName + ')'
      };
    }
    if (o.outFmt === 'cdi-extract' && job.fromCdi) {
      var cueName = ob + '.cue';
      var cdiTracks = job.files.map(function (f, i) {
        var tn = ('0' + (i + 1)).slice(-2);
        return { name: ob + ' (Track ' + tn + ').bin', offset: f.stride.offset, count: f.stride.count, dataSize: f.stride.dataSize, stride: f.stride.stride };
      });
      var cdiMap = {};
      job.files.forEach(function (f, i) { cdiMap[refKey(f.ref || f.name)] = cdiTracks[i].name; });
      var cdiCue = rewriteRefs('cue', job.descText, cdiMap);
      return {
        args: ['-o', '/out/' + cueName], inputs: [], writable: [], slots: outMode0 === 'stream' ? 0 : (cdiTracks.length + 2), helpers: 0, outMode: outMode0,
        expected: jobImageBytes(job),
        cdiExtract: { cueName: cueName, cueText: cdiCue, tracks: cdiTracks },
        cmdline: '(extract .cdi \u2192 ' + cueName + ' + ' + plural(cdiTracks.length, 'track') + ')'
      };
    }
    var disc = job.disc, cmd = KIND[disc].cmd, inName;
    var rep = cmd === 'createcd' && typeof buildRepairedCueJob === 'function' ? buildRepairedCueJob(job) : null;
    if (rep && rep.inputs) {
      inName = job.descName;
      inputs = rep.inputs;
    } else if (job.fromCcd && job.includeSub && job.subFile && job.files.length === 1 && cmd === 'createcd') {
      // Guarded Tier-X CD+G: interleave planar CloneCD .sub into 2,448-byte RW_RAW sectors
      inName = job.descName;
      var subCue = job.descText.replace(/^(\s*TRACK\s+\d+\s+\S+)(\s*)$/gm, '$1 RW_RAW$2');
      inputs.push({ name: job.descName, blob: new Blob([subCue], { type: 'text/plain' }) });
      inputs.push({ name: '__ccd_img', blob: job.files[0].file, hidden: true });
      inputs.push({ name: '__ccd_sub', blob: job.subFile, hidden: true });
      inputs.push({ name: job.files[0].name, stride: { ref: '__ccd_img', offset: 0, count: Math.floor(job.files[0].file.size / 2352), dataSize: 2352, stride: 2352, subRef: '__ccd_sub', subOffset: 0 } });
    } else if (job.files.some(function (f) { return !!f.stride; })) {
      var strSources = new Map();
      var addStrSrc = function (blob) {
        var r = strSources.get(blob);
        if (!r) { r = '__strsrc_' + strSources.size; strSources.set(blob, r); inputs.push({ name: r, blob: blob, hidden: true }); }
        return r;
      };
      if (job.src === 'cue' && job.descText) {
        inName = job.descName;
        var sCue = job.descText;
        if (job.fromCdi && job.cdiMulti && job.cdiFlycastOk) sCue = sCue.replace(/\bMODE2\/2048\b/g, 'MODE1/2048');
        inputs.push({ name: job.descName, blob: new Blob([sCue], { type: 'text/plain' }) });
      } else {
        inName = job.files[0].name;
      }
      job.files.forEach(function (f) {
        if (f.stride) {
          var sref = addStrSrc(f.file);
          inputs.push({ name: f.name, stride: { ref: sref, offset: f.stride.offset, count: f.stride.count, dataSize: f.stride.dataSize, stride: f.stride.stride } });
        } else {
          inputs.push({ name: f.name, blob: f.file, ecm: f.ecm, audio: f.audio });
        }
      });
    } else if (job.descFile) {
      inName = job.descName;
      inputs.push({ name: job.descName, blob: job.descBlob || job.descFile });
      job.files.forEach(function (f) {
        var vname = (job.src === 'toc' && f.audio && /\.wav$/i.test(f.name)) ? (f.name + '.pcm') : f.name;
        inputs.push({ name: vname, blob: f.file, ecm: f.ecm, audio: f.audio });
      });
    } else if (job.src === 'pbp') {
      // a PS1 PBP's disc: the job worker unpacks its image as chdman reads it, with a cue sheet from its TOC
      inName = stem(job.files[0].name) + '.cue';
      inputs.push({ name: inName, blob: new Blob([job.pbpCue], { type: 'text/plain' }) });
      inputs.push({ name: job.files[0].name, blob: job.files[0].file, pbp: job.files[0].pbp });
    } else if (job.src === 'cso') {
      // the job worker decompresses the image as chdman reads it
      inName = stem(job.files[0].name) + '.iso';
      inputs.push({ name: inName, blob: job.files[0].file, ciso: true });
    } else if (job.autoCue && disc === 'cd') {
      inName = stem(job.files[0].name) + '.cue';
      var cue = 'FILE "' + engineName(job.files[0].name) + '" BINARY\n  TRACK 01 ' + job.autoCue + '\n    INDEX 01 00:00:00\n';
      inputs.push({ name: inName, blob: new Blob([cue], { type: 'text/plain' }) });
      inputs.push({ name: job.files[0].name, blob: job.files[0].file, ecm: job.files[0].ecm });
    } else {
      inName = job.files[0].name;
      inputs.push({ name: inName, blob: job.files[0].file });
    }
    inName = engineName(inName);
    inputs.forEach(function (x) { x.name = engineName(x.name); });
    args = [cmd, '-i', '/in/' + inName, '-o', '/out/' + ob + '.chd'];
    display = [cmd, '-i', inName, '-o', ob + '.chd'];
    var preset = presetFor(disc), c = preset[2];
    if (c) { args.push('-c', c); display.push('-c', c); }
    (preset[4] || []).forEach(function (a) { args.push(a); display.push(a); });
    // a hunk size picked for another disc type (identification can turn an ISO's DVD into a CD) doesn't carry over
    var hs = (HUNKS[disc] || []).some(function (h) { return h[0] === o.hunk; }) ? o.hunk : '';
    if (disc === 'raw') hs = hs || '4096';
    if (hs) { args.push('-hs', hs); display.push('-hs', hs); }
    if (rep && rep.extraArgs && rep.extraArgs.length) {
      rep.extraArgs.forEach(function (a) { args.push(a); });
      rep.extraDisp.forEach(function (a) { display.push(a); });
    }
    // the setting: keep a real cue sheet in the CHD (the engine's --keepcue), unless its emulators reject that or DPR1 trailer already keeps it
    if (keepCueWanted(job) && !quirkAct(job, 'nokeepcue') && !(rep && rep.ops && rep.ops.length)) { args.push('--keepcue'); display.push('--keepcue'); }
    if (disc === 'raw') { args.push('-us', o.unit || '512'); display.push('-us', o.unit || '512'); }
    slots = 2;
    var nt = threadCount();
    helpers = nt > 1 && c !== 'none' ? nt : 0;
    expected = jobImageBytes(job); // (what an ECM, PBP or compressed ISO holds, not its packed size)
  } else {
    var info = job.info || {}, ci = chdInputs(job), name = ci.name;
    inputs = ci.inputs;
    var parentArgs = ci.parentArgs, parentDisp = ci.parentDisp;
    if (job.action === 'rename') {
      return { args: [], inputs: [], writable: [], slots: 0, helpers: 0, outMode: 'mem', expected: 0, cmdline: '(no processing: the CHD is saved again as "' + outBase(job) + '.chd")', rename: true };
    }
    if (job.action === 'repair' && job.repairFix) {
      var fix = job.repairFix;
      if (fix.kind === 'rebuild') {
        var rOutMode = settings.storage === 'folder' && outDir ? 'stream' : (settings.storage === 'memory' || !Store.available ? 'mem' : 'opfs');
        var stepDesc = fix.mode === 'gdi-to-cd' ? 'extractcd (.gdi) \u2192 createcd' : fix.mode === 'dvd-to-cd' ? 'extractdvd (.iso) \u2192 createcd' : fix.mode === 'cd-to-dvd-2048' ? 'extractcd \u2192 createdvd -hs 2048' : 'extractcd \u2192 createdvd';
        return { args: ['-o', '/out/' + ob + '.chd'], inputs: inputs, writable: [], slots: 2, helpers: threadCount() > 1 ? threadCount() : 0, outMode: rOutMode, expected: info.logical || job.files[0].file.size, rebuild: fix, cmdline: '(2-step repair: ' + stepDesc + ' \u2192 ' + ob + '.chd)' };
      }
      args = ['copy', '-i', '/in/' + name, '-o', '/out/' + ob + '.chd'].concat(fix.extra || [], parentArgs);
      display = ['copy', '-i', name, '-o', ob + '.chd'].concat(fix.extra || [], parentDisp);
      slots = 2;
      var noComp = fix.extra && fix.extra.indexOf('none') >= 0;
      helpers = !noComp && threadCount() > 1 ? threadCount() : 0;
      expected = Math.max(info.logical || 0, job.files[0].file.size);
    } else if (job.action === 'info') {
      args = ['info', '-i', '/in/' + name];
      display = ['info', '-i', name];
      if (o.verbose) { args.push('-v'); display.push('-v'); }
      slots = 0;
    } else if (job.action === 'verify') {
      var wantRedump = /^(cd|gdrom|dvd)$/.test(info.type || '');
      args = ['verify', '-i', '/in/' + name].concat(wantRedump ? ['--redump'] : [], parentArgs);
      display = ['verify', '-i', name].concat(parentDisp);
      slots = 0;
      helpers = readHelpers();
    } else {
      var fmt = o.format || defaultFormat(info.type), cmdx, oname, extra = [];
      if (info.type === 'dvd' && (fmt === 'zso' || fmt === 'cso1' || fmt === 'cso2')) {
        var outModeD = settings.storage === 'memory' || !Store.available ? 'mem' : 'opfs';
        if (settings.storage === 'folder' && outDir) outModeD = 'stream';
        var cExt2 = fmt === 'zso' ? '.zso' : '.cso';
        var cName2 = ob + cExt2;
        var ntD = threadCount();
        return {
          args: ['-o', '/out/' + cName2], inputs: [], writable: [], slots: outModeD === 'stream' ? 0 : 2, helpers: ntD > 1 ? ntD : 0, outMode: outModeD,
          expected: info.logical || 0,
          cisoWrite: { fmt: fmt, sourceKind: 'chd', outName: cName2, level: cisoLevel(fmt, false), parent: job.parentJob ? job.parentJob.files[0].file : null },
          cmdline: '(DVD CHD \u2192 ' + fmt.toUpperCase() + ' --block=2048 \u2192 ' + cName2 + ')'
        };
      }
      if (info.type === 'cd' || info.type === 'gdrom') {
        cmdx = 'extractcd';
        oname = ob + (fmt === 'gdi' ? '.gdi' : fmt === 'toc' ? '.toc' : '.cue');
        if (fmt === 'cue-split') extra = ['-sb'];
        else if (fmt === 'redump') extra = ['--redump']; // the engine's: Redump's CRLF cue sheet, a .bin per track
        slots = (info.tracks || 99) + 3;
      } else {
        cmdx = { dvd: 'extractdvd', hd: 'extracthd', ld: 'extractld', raw: 'extractraw' }[info.type] || 'extractraw';
        oname = ob + '.' + fmt;
        slots = 2;
      }
      args = [cmdx, '-i', '/in/' + name, '-o', '/out/' + oname].concat(extra, parentArgs);
      display = [cmdx, '-i', name, '-o', oname].concat(extra, parentDisp);
      expected = info.logical || 0;
      if (cmdx !== 'extractld') helpers = readHelpers();
    }
  }
  var outMode = settings.storage === 'memory' || !Store.available ? 'mem' : 'opfs';
  if (settings.storage === 'folder' && outDir) { outMode = 'stream'; slots = 0; }
  if (!slots && outMode !== 'stream') outMode = 'mem';
  return {
    args: args, inputs: inputs, writable: writable, slots: slots, helpers: helpers, outMode: outMode,
    expected: expected, cmdline: 'chdman ' + display.map(quoteArg).join(' ')
  };
}

/* ============================================================
   rendering
   ============================================================ */
var jobsBox = null;
function renderJob(job, append) {
  jobsBox = jobsBox || $('#jobs');
  // data-title: the files' name, whatever the heading shows (the game once it's identified)
  var card = el('article', { class: 'job', 'data-state': job.state, 'data-title': job.title });
  job.el = card;
  job.ui = {};
  var badge = el('div', { class: 'badge' });
  var h3 = el('h3');
  var sub = el('p', { class: 'sub' });
  var rm = el('button', { class: 'icon-btn', 'aria-label': 'Remove ' + job.title, title: 'Remove', onclick: function () { removeJob(job); } }, icon('i-x'));
  var expand = el('button', { class: 'btn sm row-options', hidden: true, onclick: function () {
    job.expanded = !job.expanded;
    job.ui.optsOpen = job.expanded;
    job.ui.disclosure = null;
    refreshJob(job, true);
  } }, 'Options');
  card.append(el('div', { class: 'job-head' }, badge, el('div', { class: 'job-title' }, h3, sub), expand, rm));
  var body = el('div', { class: 'job-body' });
  var controls = el('div', { class: 'controls' });
  var notes = el('div', { class: 'job-notes' });
  var prog = el('div', { class: 'prog', hidden: true }, el('div', { class: 'bar', role: 'progressbar', 'aria-label': 'Progress', 'aria-valuemin': '0', 'aria-valuemax': '100' }, el('i')), el('div', { class: 'ptext' }));
  var result = el('div', { class: 'result', hidden: true });
  var logPre = el('pre', { class: 'logtext' });
  var cmd = el('code', { class: 'cmd' });
  var log = el('details', { class: 'log' }, el('summary', null, 'Details'), el('div', { style: 'margin-top:8px' }, cmd, logPre));
  // what the disc is (identification, missing files, errors) before how to convert it
  body.append(notes, controls, prog, result);
  // Keep the disclosure mounted when a status update replaces the action buttons.
  var foot = el('div', { class: 'job-actions' });
  card.append(body, el('div', { class: 'job-foot' }, log, foot));
  job.ui = { expand: expand, body: body, badge: badge, h3: h3, sub: sub, rm: rm, controls: controls, notes: notes, prog: prog, bar: prog.querySelector('i'), ptext: prog.querySelector('.ptext'), result: result, logPre: logPre, cmd: cmd, foot: foot, log: log };
  if (append) jobsBox.appendChild(card);
  refreshJob(job, true);
}

function discLabel(job) {
  if (job.ident && job.ident.sys && job.ident.sys !== 'pc') return sysShort(job.ident.sys);
  if (job.kind === 'chd') {
    if (!job.info) return 'CHD';
    return { cd: 'CD', gdrom: 'GD', dvd: 'DVD', hd: 'HD', ld: 'LD', raw: 'RAW' }[job.info.type];
  }
  return KIND[job.disc].badge;
}

function refreshJob(job, full) {
  if (job.state !== 'queued' && job.state !== 'running') returnChecksums(job);
  var ui = job.ui;
  if (!ui) return;
  job.el.setAttribute('data-state', job.state);
  ui.badge.className = 'badge' + (job.kind === 'chd' ? ' chd' : '');
  var small = job.kind === 'chd' ? 'CHD' : 'image';
  var col = job.ident && sysColor(job.ident.sys);
  if (col) { ui.badge.style.setProperty('--sys', col[0]); ui.badge.style.setProperty('--sys-fg', col[1]); }
  else { ui.badge.style.removeProperty('--sys'); ui.badge.style.removeProperty('--sys-fg'); }
  if (job.ident && job.ident.sys && job.ident.sys !== 'pc') small = job.kind === 'chd' ? 'CHD' : KIND[job.disc].badge;
  ui.badge.replaceChildren(document.createTextNode(discLabel(job)), el('small', null, small));
  // the card becomes the game once it's identified: its title leads, the files' name goes below
  var game = job.ident && job.ident.name;
  ui.h3.textContent = game || job.title;
  ui.h3.className = game ? 'ident-name' : '';
  ui.sub.textContent = (game && game !== job.title ? job.title + ' \u00b7 ' : '') + subtitle(job);
  ui.rm.setAttribute('aria-label', 'Remove ' + (game || job.title));
  if (job.state !== ui.said && (job.state === 'done' || job.state === 'error')) {
    var outBytes = (job.outputs || []).reduce(function (a, o) { return a + (o.size || 0); }, 0);
    announce((game || job.title) + (job.state === 'done' ? ': finished' + (outBytes ? ', ' + fmtBytes(outBytes) : '') + '.' : ': failed.'));
  }
  ui.said = job.state;
  var busy = job.state === 'running' || job.state === 'queued';
  // The browser queues toggle events. A change can rebuild the panel first.
  if (ui.disclosure) ui.optsOpen = ui.disclosure.open;
  // Keep warnings, identification, state and actions mounted. Only the editor
  // and log are lazy. Never collapse a user-edited or ambiguous conversion.
  var simple = jobs.length >= 3 && job.kind === 'create' && (job.state === 'ready' || job.state === 'queued') &&
    !job.resumeFrom && !job.invalid && !job.sbi && !job.sbiDetached && !job.subNote && !job.subFile &&
    !job.fromMds && !job.fromCdi && !iosHomeApp && !job.opts.outFmt &&
    (!job.choices || job.choices.length < 2 || job.discBySystem || job.identState === 'pending' || job.identState === 'running') &&
    !job.presetEdited && !job.discEdited && !job.outEdited && !job.hunkEdited && !job.outFmtEdited &&
    job.opts.preset !== 'mister' && (!ui.optsOpen || job.expanded) && !ui.log.open && !ui.body.contains(document.activeElement);
  var compact = simple && !job.expanded;
  ui.expand.hidden = !simple;
  ui.expand.textContent = compact ? 'Options' : 'Collapse';
  ui.expand.setAttribute('aria-expanded', String(!compact));
  ui.expand.setAttribute('aria-label', (compact ? 'Show options for ' : 'Collapse options for ') + (game || job.title));
  job.el.classList.toggle('compact-job', compact);
  if (compact) {
    ui.controls.remove();
    ui.log.remove();
    ui.result.remove();
    ui.prog.remove();
    renderNotes(job);
    ui.compact = true;
    renderFoot(job);
    return;
  }
  if (ui.compact) {
    ui.body.append(ui.controls, ui.prog, ui.result);
    ui.foot.before(ui.log);
    ui.compact = false;
    full = true;
  }
  var preview = null;
  if (job.state !== 'probing' && job.state !== 'blocked' && !job.invalid) {
    try { preview = buildJob(job); } catch (e) { /* incomplete input */ }
  }
  if (full) renderControls(job, preview);
  else $$('input,select,button', ui.controls).forEach(function (x) { x.disabled = busy; });
  renderNotes(job);
  ui.cmd.textContent = preview ? preview.cmdline : '';
  ui.prog.hidden = job.state !== 'running';
  renderResult(job);
  renderFoot(job);
}
function safeCmd(job) {
  try { return buildJob(job).cmdline; } catch (e) { return ''; }
}
function subtitle(job) {
  var n = jobInputBytes(job);
  if (job.kind === 'chd') {
    if (job.state === 'probing') return 'Reading CHD header…';
    if (!job.info) return fmtBytes(n);
    var i = job.info, typeName = { cd: 'CD-ROM', gdrom: 'GD-ROM (Dreamcast)', dvd: 'DVD-ROM', hd: 'Hard disk', ld: 'LaserDisc', raw: 'Raw data' }[i.type];
    var parts = [typeName];
    if (i.tracks) parts.push(plural(i.tracks, 'track'));
    parts.push(fmtBytes(n) + ' → ' + fmtBytes(i.logical) + ' unpacked');
    if (i.version && i.version !== '5') parts.push('CHD v' + i.version);
    return parts.join(' · ');
  }
  if (job.src === 'cso') return (ext(job.files[0].name) === 'zso' ? 'ZSO' : 'CSO') + ' compressed ISO · ' + fmtBytes(n) + (job.isoSize ? ' → ' + fmtBytes(job.isoSize) + ' unpacked' : '');
  if (job.src === 'pbp' && job.files[0].pbp) return 'PS1 PBP file · ' + plural(job.pbpTracks, 'track') + ' · ' + fmtBytes(job.files[0].pbp.sectors * 2352) + ' unpacked';
  // a descriptor that can't be converted: only the file itself, not the tracks it doesn't list
  if (job.invalid) {
    var f0 = job.descFile || (job.files[0] && job.files[0].file);
    return f0 ? '.' + ext(f0.name) + ' file · ' + fmtBytes(f0.size) : fmtBytes(n);
  }
  var what;
  var ecms = job.files.filter(function (f) { return f.ecm; }).length;
  var auds = job.files.filter(function (f) { return f.audio; }).length;
  if (job.fromMds) what = 'Alcohol 120% image (.mds + .mdf \u00b7 ' + (job.disc === 'dvd' ? 'DVD' : plural(job.files.length, 'track')) + ')';
  else if (job.fromCdi) what = 'DiscJuggler .cdi (' + plural(job.cdiParsed ? job.cdiParsed.sessions : 1, 'session') + ', ' + plural(job.files.length, 'track') + ')';
  else if (job.fromCcd) what = 'CloneCD image (.ccd + .' + (job.files[0] ? fileKind(job.files[0]) : 'img') + ')';
  else if (job.descFile) {
    var tags = [];
    if (ecms) tags.push(ecms === job.files.length ? 'ECM' : ecms + ' ECM');
    if (auds) tags.push(auds + ' audio');
    what = job.src.toUpperCase() + ' + ' + plural(job.files.length, 'track file') + (tags.length ? ' (' + tags.join(', ') + ')' : '');
  }
  else if (job.autoCue && job.src !== 'iso') what = '.' + fileKind(job.files[0]) + ' image (no cue)';
  else what = '.' + fileKind(job.files[0]) + ' image';
  var total = n + (job.descFile ? job.descFile.size : 0);
  return what + ' · ' + fmtBytes(total);
}

function preserveFocus(box, fn) {
  var a = document.activeElement, saved = null;
  if (a && box.contains(a)) {
    var fld = a.closest && a.closest('label.field');
    var segBox = a.closest && a.closest('.seg');
    saved = {
      tag: a.tagName,
      field: fld && fld.firstElementChild ? fld.firstElementChild.textContent : null,
      segLabel: segBox ? segBox.getAttribute('aria-label') : null,
      btnText: a.tagName === 'BUTTON' ? a.textContent : null,
      selStart: a.tagName === 'INPUT' && typeof a.selectionStart === 'number' ? a.selectionStart : null,
      selEnd: a.tagName === 'INPUT' && typeof a.selectionEnd === 'number' ? a.selectionEnd : null
    };
  }
  fn();
  if (!saved) return;
  var target = null;
  if (saved.field) {
    var fl = $$('label.field', box).find(function (l) { return l.firstElementChild && l.firstElementChild.textContent === saved.field; });
    if (fl) target = fl.querySelector(saved.tag.toLowerCase());
  } else if (saved.btnText != null) {
    var scope = saved.segLabel ? box.querySelector('.seg[aria-label="' + saved.segLabel.replace(/"/g, '\\"') + '"]') || box : box;
    target = $$('button', scope).find(function (b) { return b.textContent === saved.btnText; });
  }
  if (target && !target.disabled) {
    try { target.focus({ preventScroll: true }); } catch (e) { target.focus(); }
    if (saved.selStart != null && target.setSelectionRange) {
      try { target.setSelectionRange(saved.selStart, saved.selEnd); } catch (e) { /* ignore */ }
    }
  }
}
function seg(options, value, onpick, disabled, label) {
  var box = el('div', { class: 'seg', role: 'group', 'aria-label': label || null });
  options.forEach(function (o) {
    box.append(el('button', { type: 'button', 'aria-pressed': String(o[0] === value), disabled: disabled, onclick: function () { if (o[0] !== value) onpick(o[0]); } }, o[1]));
  });
  return box;
}
function selectField(label, options, value, onchange, hint, disabled) {
  var s = el('select', { disabled: disabled, onchange: function () { onchange(s.value); } });
  options.forEach(function (o) { s.append(el('option', { value: o[0], selected: o[0] === value }, o[1])); });
  if (!options.some(function (o) { return o[0] === value; }) && options.length) s.value = options[0][0];
  return el('label', { class: 'field' }, el('span', null, label), s, hint ? el('span', { class: 'hint' }, hint) : null);
}
function textField(label, value, onchange, opts) {
  opts = opts || {};
  var i = el('input', { type: opts.type || 'text', value: value || '', placeholder: opts.placeholder || '', inputmode: opts.inputmode, disabled: opts.disabled, autocomplete: 'off', spellcheck: 'false' });
  // (a hint given as a function follows what is typed: "Saved as …")
  var live = typeof opts.hint === 'function', hint = opts.hint ? el('span', { class: 'hint' }, live ? opts.hint() : opts.hint) : null;
  i.addEventListener('input', function () { onchange(i.value); if (live) hint.textContent = opts.hint(); });
  return el('label', { class: 'field' + (opts.wide ? ' wide' : '') }, el('span', null, label), i, hint);
}

function renderControls(job, preview) {
  var ui = job.ui, box = ui.controls, o = job.opts;
  var busy = job.state === 'running' || job.state === 'queued';
  preserveFocus(box, function () {
    box.replaceChildren();
    if (job.state === 'probing' || job.invalid || (job.kind === 'chd' && !job.info)) return;
    var refresh = function () { refreshJob(job, true); };
    var soft = function () { ui.cmd.textContent = safeCmd(job); if (job.resumeFrom) renderFoot(job); };

    if (job.kind === 'create') {
      if (!job.resumeFrom && job.state === 'ready') {
        var eligible = preview && canCheckpoint(job, preview);
        box.append(el('div', { class: 'small muted recovery-mode' }, eligible
          ? 'Recovery available after the first checkpoint. Keep all original files unchanged.'
          : 'This output cannot resume after a reload. Keep this page open.'));
      }
      if (job.resumeFrom && job.state === 'ready') {
        box.append(el('div', { class: 'note ok resume-note' },
          el('span', { class: 'resume-status' }),
          el('button', { class: 'btn sm', style: 'margin-left:6px', onclick: async function () {
            var ck = job.resumeFrom;
            job.resumeFrom = null;
            await Store.removeJob(ck.jobId, ck.session);
            refreshJob(job, true);
          } }, 'Start over')));
      }
      if (iosHomeApp && job.state === 'ready' && !job.resumeFrom) {
        var totalIn = job.files.reduce(function (a, f) { return a + (f.file ? f.file.size : 0); }, 0);
        if (totalIn > SHARE_MAX * 1.4) {
          box.append(el('div', { class: 'note warn' },
            el('b', null, 'Large game in a Home Screen app. '),
            'iOS Home Screen apps may not download results over ' + fmtBytes(SHARE_MAX) + '. For best results on large discs, open ' + HOSTED_URL.replace(/^https:\/\//, '') + ' directly in Safari.'));
        }
      }
      var pickDisc = function (v) {
        var restart = job.state === 'done' || job.state === 'error' || job.state === 'canceled';
        if (restart) {
          var pending = job.outputs.some(function (x) { return !x.downloaded && x.kind !== 'disk'; });
          if (pending && !confirm('Discard the results of the previous run? Download them first if you need them.')) return;
        }
        job.disc = v; job.action = KIND[v].cmd; job.discEdited = true;
        o.hunk = ''; job.hunkEdited = false;
        if (isPsp(job)) o.hunk = profile('psp').hunk;
        applyPreset(job);
        if (restart) resetJob(job);
        else refresh();
      };
      var pickOutFmt = function (v) {
        if (job.state === 'done' || job.state === 'error' || job.state === 'canceled') {
          var pending = job.outputs.some(function (x) { return !x.downloaded && x.kind !== 'disk'; });
          if (pending && !confirm('Discard the results of the previous run? Download them first if you need them.')) return;
          o.outFmt = v; job.outFmtEdited = true;
          resetJob(job);
          return;
        }
        o.outFmt = v; job.outFmtEdited = true; refresh();
      };
      var isXboxIso = job.ident && job.ident.sys === 'xbox' && job.src === 'iso';
      if (isXboxIso) {
        box.append(el('div', { class: 'row' }, el('span', { class: 'small muted', style: 'font-weight:600' }, 'Output'), seg([['xiso', 'Scrubbed XISO (.xiso.iso)'], ['', 'DVD CHD']], o.outFmt === 'xiso' ? 'xiso' : '', pickOutFmt, busy, 'Output format')));
      } else if (job.fromCdi && job.cdiMulti && job.cdiFlycastOk) {
        box.append(el('div', { class: 'row' }, el('span', { class: 'small muted', style: 'font-weight:600' }, 'Action'), seg([['cdi-extract', 'Extract .cue + .bin'], ['', 'Create CHD (Flycast 2.8+)']], o.outFmt === 'cdi-extract' ? 'cdi-extract' : '', pickOutFmt, busy, 'DiscJuggler action')));
      }
      var siblingFmt = o.outFmt === 'xiso' || o.outFmt === 'cso1' || o.outFmt === 'cso2' || o.outFmt === 'zso' || o.outFmt === 'cdi-extract';
      var discChoices = !siblingFmt && !isXboxIso && job.choices && job.choices.length > 1 ? job.choices.map(function (k) { return [k, KIND[k].label + ' CHD']; }) : null;
      // an identified game's system settles the type: the choice is in Options instead of up front
      if (discChoices && !job.discBySystem) {
        box.append(el('div', { class: 'row' }, el('span', { class: 'small muted', style: 'font-weight:600' }, 'Create as'), seg(discChoices, job.disc, pickDisc, busy, 'Create as')));
      }
      var disc = job.disc;
      var presets = presetsFor(disc);
      var fields = el('div', { class: 'fields' });
      if (discChoices && job.discBySystem) {
        var sys = job.ident.sys, why;
        if (sys === 'ps2' && job.ps2dvd && job.disc === 'cd' && settings.compat) why = 'This ' + sysName('ps2') + ' game is on a DVD. It becomes a CD CHD, which older emulators need (Settings \u2192 ' + COMPAT_NAME + ').';
        else if (sys === 'ps2' && job.ps2dvd && job.disc === 'cd' && targetProfile().ps2cd) why = 'This ' + sysName('ps2') + ' game is on a DVD. It becomes a CD CHD for NetherSX2/AetherSX2 (Target: ' + targetProfile().short + ').';
        else if (sys === 'ps2' && job.ps2dvd && job.disc === 'dvd') why = 'This ' + sysName('ps2') + ' game is on a DVD, so it becomes a DVD CHD. ' + PS2_OLD + ' read only CD CHDs: pick CD for them' + (settings.compat ? '.' : ', or turn on ' + COMPAT_NAME + ' in Settings.');
        else if (sys === 'ps2') why = 'This ' + sysName('ps2') + ' game is on a ' + KIND[job.ps2dvd ? 'dvd' : 'cd'].label + ', so it becomes a ' + KIND[job.disc].label + ' CHD.';
        else why = sysName(sys) + ' games become ' + KIND[job.disc].label + ' CHDs' + (profile(sys).why && job.disc === profile(sys).disc ? ' ' + profile(sys).why : '') + '.';
        // (a PS2 DVD made as a DVD CHD already says when to change it)
        if (!(sys === 'ps2' && job.ps2dvd && job.disc === 'dvd')) why += ' Change this only if you know you need the other type.';
        fields.append(selectField('Create as', discChoices, job.disc, pickDisc, why, busy));
      }
      if (!isXboxIso && disc === 'dvd' && (job.src === 'iso' || job.src === 'cso')) {
        var fmtOpts = [['', 'CHD (recommended)'], ['zso', 'ZSO (OPL / ARK-4)'], ['cso1', 'CSO v1 (PSP / Vita)'], ['cso2', 'CSO v2 (LZ4 + Deflate)']];
        fields.append(selectField('Output format', fmtOpts, o.outFmt || '', pickOutFmt,
          o.outFmt ? 'Uses 2,048-byte blocks (--block=2048) with automatic 4-byte alignment above 1.9 GB so PS2 OPL, real PSP CFW, and PS Vita Adrenaline stream smoothly.' : 'Use CHD for PPSSPP or PCSX2. Choose ZSO or CSO for compatible PSP, Vita and PS2 hardware.', busy));
      }
      if (!siblingFmt) {
        var cur = presets.find(function (p) { return p[0] === o.preset; }) || presets[0];
        var pfc = profile(job.ident && job.ident.sys), chint = cur[3];
        // the presets that use Zstandard (Zstd, MiSTer): what can't read them; MiSTer's: where it has no core
        var zwarn = /(^|,)(cdzs|zstd)(,|$)/.test(cur[2] || '') && pfc.noZstd;
        if (zwarn) chint += ' ' + pfc.noZstd + ' can\u2019t read Zstd CHDs of ' + sysName(job.ident.sys) + ' games.';
        // the compatibility mode: Zstd is what older emulators can't open, whatever the console
        if (settings.compat && /(^|,)(cdzs|zstd)(,|$)/.test(cur[2] || '')) { chint += ' ' + ZSTD_OLD; zwarn = true; }
        var is32x = job.ident && job.ident.sys === 'segacd' && ((job.ident.detected && job.ident.detected.cd32x) || /\b32X\b/i.test(job.ident.name || ''));
        if (cur[0] === 'mister' && (pfc.noMister || is32x)) { chint += ' MiSTer has no core that plays ' + (is32x ? 'Sega CD 32X' : sysName(job.ident.sys)) + ' games from CHDs.'; zwarn = true; }
        var suggested = defaultPresetFor(job);
        var labels = { default: disc === 'ld' ? 'A/V Huffman' : 'Universal', plan: 'Balanced', mister: 'MiSTer', none: 'Uncompressed' };
        var choices = [['auto', 'Automatic · ' + labels[suggested]]].concat(presets.map(function (p) { return [p[0], p[1]]; }));
        if (!job.presetEdited && cur[0] === 'plan') {
          chint = 'Uses “Nearly as small, faster” to save time while preserving the disc data.';
        }
        if (pfc.hint && cur[0] !== 'none') chint += ' ' + pfc.hint;
        var cfield = selectField('Compression', choices, job.presetEdited ? o.preset : 'auto', function (v) {
          job.presetEdited = v !== 'auto';
          if (job.presetEdited) o.preset = v;
          else applyPreset(job);
          refresh();
        }, chint, busy);
        if (zwarn) cfield.lastChild.style.color = 'var(--warn)';
        fields.prepend(cfield);
        var hunks = HUNKS[disc] || [['', 'Automatic']];
        if (hunks.length > 1) fields.append(selectField('Hunk size', hunks, o.hunk || hunks[0][0], function (v) { o.hunk = v; job.hunkEdited = true; soft(); }, disc === 'dvd' ? 'Use 2,048 for PSP and MAME arcade DVDs.' : null, busy));
        if (disc === 'raw') fields.append(textField('Unit size (bytes)', o.unit, function (v) { o.unit = v.replace(/[^0-9]/g, ''); soft(); }, { inputmode: 'numeric', disabled: busy }));
        if (job.fromCcd && job.subFile) {
          fields.append(el('label', { class: 'check wide' },
            el('input', { type: 'checkbox', checked: !!job.includeSub, disabled: busy, onchange: function (e) { job.includeSub = e.target.checked; refresh(); } }),
            'Include subchannel data (CD+G / RW_RAW) — Tier X; off by default because Beetle PCE/Saturn/PC-FX and Flycast \u2264 2.7 reject subchannel CHDs'));
        }
      }
      var outSuffix = o.outFmt === 'xiso' ? '.xiso.iso' : o.outFmt === 'zso' ? '.zso' : (o.outFmt === 'cso1' || o.outFmt === 'cso2') ? '.cso' : o.outFmt === 'cdi-extract' ? '.cue + .bin' : '.chd';
      fields.append(textField('Output name', o.out, function (v) { o.out = v; job.outEdited = true; soft(); }, { hint: function () { return 'Saved as ' + outBase(job) + outSuffix; }, disabled: busy, wide: true }));
      var summary = el('summary', null, 'Options');
      if (job.state === 'ready' && !o.outFmt && jobImageBytes(job) >= 16 * 1048576) {
        summary.append(el('span', { class: 'estimate' }, formatEstimate(estimateJobOut(job), estimateJobSec(job))));
      }
      var det = el('details', { class: 'opts' }, summary, fields);
      if (job.ui.optsOpen) det.open = true;
      job.ui.disclosure = det;
      box.append(det);
      if (job.sbiDetached && !job.sbi) box.append(el('p', { class: 'small muted sbi-note', style: 'margin:0' }, job.sbiDetached + ' isn\u2019t saved with this CHD: it holds LibCrypt data for PlayStation discs, and this is a ' + sysName(job.ident.sys) + ' disc.'));
      if (job.sbi) box.append(el('p', { class: 'small muted sbi-note', style: 'margin:0' }, job.sbi.fromSub
        ? 'Its LibCrypt data (' + plural(job.sbi.count, 'protected sector') + ', read from the .sub file) is saved with the CHD as an .sbi file, under the CHD\u2019s name.'
        : 'Its LibCrypt data (' + job.sbi.name + ') is saved with the CHD, under the CHD\u2019s name.' + (job.sbi.ext === 'lsd' ? ' (DuckStation reads .lsd; other emulators need .sbi.)' : '')));
      if (job.subNote) box.append(el('p', { class: 'small muted sub-note', style: 'margin:0' }, job.subNote));
      if (job.disc === 'dvd' && (job.src === 'iso' || job.src === 'cso') && !(job.ident && job.ident.sys && job.ident.sys !== 'pc')) {
        box.append(el('p', { class: 'small muted', style: 'margin:0' }, 'The console isn\u2019t known, so check the type: DVD for PSP games and PS2 games on DVD, CD for games that came on a CD.'));
      }
    } else {
      var info = job.info;
      var auditFixes = typeof auditChd === 'function' ? auditChd(job).filter(function (f) { return !!f.fix; }) : [];
      var acts = [['extract', 'Extract'], ['verify', 'Verify'], ['info', 'Info']];
      if (job.ident && job.ident.name) acts.push(['rename', 'Rename']);
      if (auditFixes.length || job.action === 'repair') acts.push(['repair', 'Repair']);
      box.append(el('div', { class: 'row' }, seg(acts, job.action, function (v) {
        if (v === 'repair' && !job.repairFix && auditFixes.length) job.repairFix = auditFixes[0].fix;
        if (job.state === 'done' || job.state === 'error' || job.state === 'canceled') {
          var pending = job.outputs.some(function (x) { return !x.downloaded && x.kind !== 'disk'; });
          if (pending && !confirm('Discard the results of the previous run? Download them first if you need them.')) return;
          job.action = v;
          resetJob(job);
          return;
        }
        job.action = v;
        refresh();
      }, busy, 'Action')));
      var f2 = el('div', { class: 'fields' });
      if (job.action === 'extract') {
        var fmt = o.format || defaultFormat(info.type);
        f2.append(selectField('Save as', FORMATS[info.type] || FORMATS.raw, fmt, function (v) { o.format = v; refresh(); },
          fmt === 'redump' ? (info.tags && info.tags.indexOf('CUES') >= 0 ? 'The files of a Redump dump: the cue sheet kept in this CHD, and one .bin per track.' :
            'The files of a Redump dump: its cue sheet, and one .bin per track, so they match Redump\u2019s checksums.') : null, busy));
        f2.append(textField('Output name', o.out, function (v) { o.out = v; job.outEdited = true; soft(); }, { disabled: busy }));
      } else if (job.action === 'rename') {
        f2.append(textField('New name', o.out, function (v) { o.out = v; job.outEdited = true; soft(); }, { hint: function () { return 'Saved as ' + outBase(job) + '.chd (the CHD itself is not changed)'; }, disabled: busy }));
      } else if (job.action === 'repair') {
        if (!job.repairFix && auditFixes.length) job.repairFix = auditFixes[0].fix;
        if (auditFixes.length > 1) {
          var curIdx = Math.max(0, auditFixes.findIndex(function (f) { return f.fix === job.repairFix || (job.repairFix && f.fix.label === job.repairFix.label); }));
          f2.append(selectField('Repair action', auditFixes.map(function (f, i) { return [String(i), f.fix.label]; }), String(curIdx), function (v) { job.repairFix = auditFixes[+v].fix; refresh(); }, null, busy));
        }
        f2.append(textField('Output name', o.out, function (v) { o.out = v; job.outEdited = true; soft(); }, { hint: function () { return 'Saved as ' + outBase(job) + '.chd'; }, disabled: busy }));
      } else if (job.action === 'info') {
        f2.append(el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: o.verbose, disabled: busy, onchange: function (e) { o.verbose = e.target.checked; soft(); } }), 'Show hunk statistics (verbose)'));
      }
      if (f2.childNodes.length) box.append(f2);
    }
  });
}

function renderNotes(job) {
  var box = job.ui.notes;
  box.replaceChildren();
  job.ui.identLine = null;
  var idn = identNote(job);
  if (idn) box.append(idn);
  var dn = datNote(job);
  if (dn) box.append(dn);
  if (job.missing.length) {
    box.append(el('div', { class: 'note warn' }, el('b', null, 'Missing ' + plural(job.missing.length, 'file') + ' listed in ' + (job.fromCcd ? stem(job.descName) + '.ccd' : job.descName) + ':'),
      el('ul', null, job.missing.map(function (m) { return el('li', null, base(m)); })),
      el('div', { style: 'margin-top:6px' }, el('button', { class: 'btn sm', onclick: function () { pickFiles('fileInput', function (l) { addEntries(filesFromList(l)); }); } }, 'Add missing files'))));
  }
  if (job.needCue) box.append(el('div', { class: 'note warn' }, el('b', null, 'This is one track of a multi-track disc. '), 'Add its .cue file (and the other track files) to convert the whole disc.'));
  var cut = job.kind === 'create' && job.ident && job.ident.cut;
  if (cut) {
    box.append(el('div', { class: 'note warn cut-note' }, el('b', null, 'This image may be incomplete. '),
      'Its disc header lists ' + cut.want.toLocaleString('en-US') + ' sectors, but the file holds ' + cut.have.toLocaleString('en-US') + '. Compare its size with the original before you delete anything.'));
  }
  job.warnings.forEach(function (w) { box.append(el('div', { class: 'note' }, w)); });
  if (job.kind === 'chd' && job.info) {
    if (job.info.parent) {
      if (job.parentJob) box.append(el('div', { class: 'note' }, 'Uses parent CHD ', el('b', null, job.parentJob.files[0].name), '.'));
      else box.append(el('div', { class: 'note warn' }, 'This CHD depends on a parent CHD (SHA-1 ' + job.info.parent.slice(0, 12) + '…). Add the parent .chd file too.'));
    }
    var findings = typeof auditChd === 'function' ? auditChd(job) : [];
    if (job.action === 'repair' && job.state === 'done' && findings.length) box.append(el('b', null, 'Original CHD'));
    var busyA = job.state === 'running' || job.state === 'queued';
    findings.forEach(function (f) {
      var row = el('div', { class: 'note audit-note ' + (f.sev === 'err' ? 'err' : 'warn'), 'data-audit': f.id },
        el('div', { class: 'audit-item' },
          el('div', { class: 'audit-msg' }, el('b', null, f.sev === 'err' ? '\u2715 Broken: ' : '\u26a0\ufe0f Compatibility issue: '), f.text),
          f.fix ? el('button', { type: 'button', class: 'btn sm' + (f.sev === 'err' ? ' primary' : ''), disabled: busyA, onclick: function () { startChdRepair(job, f.fix); } }, f.fix.label) : null));
      box.append(row);
    });
  }
  if (job.state === 'error' && job.errorText) box.append(el('div', { class: 'note err' }, job.errorText));
  if (job.state === 'canceled') box.append(el('div', { class: 'note' }, 'Canceled.'));
  box.hidden = !box.childNodes.length;
}

function renderResult(job) {
  var box = job.ui.result;
  box.replaceChildren();
  box.hidden = true;
  if (job.state !== 'done') return;
  box.hidden = false;
  if (job.kind === 'chd' && job.action === 'verify') {
    if (job.unverified) box.append(el('div', { class: 'note warn' }, job.unverified));
    else box.append(el('div', { class: 'note ok' }, el('b', null, 'Verified. '), 'The data matches the SHA-1 checksums stored in the CHD.'));
    var rd = job.redump, what = rd && (rd.track ? 'Track ' + rd.track : 'The disc');
    if (rd && rd.match) {
      var okMsg = rd.fullDisc
        ? 'All ' + rd.total + ' tracks match the sizes and CRC-32s that Redump lists for ' + rd.entry.name + '.'
        : what + ' has the size and CRC-32 that Redump lists for ' + rd.entry.name + (rd.track ? ', the track the built-in database has' : '') + '.';
      box.append(el('div', { class: 'note ok' }, el('b', null, rd.trackOnly ? '\u2713 Data track match. ' : '\u2713 The Redump dump. '), okMsg));
    } else if (rd) {
      var badMsg = rd.trackMismatch
        ? what + ' matches, but this CHD has ' + rd.haveTracks + ' tracks instead of the ' + rd.wantTracks + ' Redump lists for ' + rd.entry.name + '.'
        : rd.audioMismatch
          ? what + ' matches ' + rd.entry.name + ', but one or more other tracks differ from Redump.'
          : what + (rd.otherSize ? ' has another size than' : ' differs from') + ' what Redump lists for ' + rd.entry.name + '. It may be another release or a modified copy.';
      box.append(el('div', { class: 'note warn' }, el('b', null, 'Not the Redump dump. '), badMsg));
    }
  } else if (job.kind === 'chd' && job.action === 'info' && job.lastInfo) {
    var kv = el('dl', { class: 'kv' });
    var skip = { 'Input file': 1 };
    Object.keys(job.lastInfo.kv).forEach(function (k) { if (!skip[k]) kv.append(el('dt', null, k), el('dd', null, job.lastInfo.kv[k])); });
    box.append(kv);
    var mi = job.log.findIndex(function (l) { return /^Metadata:/.test(l); });
    if (mi >= 0) box.append(el('pre', { class: 'logtext' }, job.log.slice(mi).join('\n')));
  }
  if (job.outputs.length) {
    if (job.recoveryWarning && job.outputs.some(function (o) { return o.kind === 'opfs' && !o.downloaded; })) box.append(el('div', { class: 'note warn', role: 'alert' }, job.recoveryWarning));
    var outs = el('div', { class: 'outs' });
    job.outputs.forEach(function (out) { outs.append(outputRow(job, out)); });
    if (job.kind === 'create' && job.outputs[0]) {
      var inBytes = jobImageBytes(job);
      var pct = inBytes ? Math.round(100 * job.outputs[0].size / inBytes) : 0;
      if (job.xisoMeta) {
        var xp = job.xisoMeta.origBytes ? Math.round(100 * job.xisoMeta.outBytes / job.xisoMeta.origBytes) : 0;
        box.append(el('div', { class: 'note ok' }, el('b', null, 'Done. '), fmtBytes(job.xisoMeta.outBytes) + ' scrubbed XISO — ' + xp + '% of the original ' + fmtBytes(job.xisoMeta.origBytes) + ' (' + plural(job.xisoMeta.fileCount, 'file') + ' repacked for xemu' + (job.elapsed ? ', in ' + fmtDur(job.elapsed / 1000) : '') + ').'));
      } else if (job.opts.outFmt === 'cdi-extract') {
        box.append(el('div', { class: 'note ok' }, el('b', null, 'Extracted ' + plural(job.outputs.length, 'file') + ' from .cdi. '), 'Keep the .cue and track .bin files together in one folder.'));
      } else {
        box.append(el('div', { class: 'completion' }, el('b', null, 'Done. '), pct + '% of the original' + (job.elapsed ? ' · ' + fmtDur(job.elapsed / 1000) : '')));
      }
    } else if (job.kind === 'chd' && job.action === 'rename') {
      box.append(el('div', { class: 'note ok' }, el('b', null, 'Renamed copy ready. '), 'Delete the old file after saving this one.'));
    } else if (job.kind === 'chd' && job.action === 'repair') {
      box.append(el('div', { class: 'note ok' }, el('b', null, 'Repaired CHD ready. '), (job.repairFix ? job.repairFix.label + ' finished' : 'Finished') + (job.elapsed ? ' in ' + fmtDur(job.elapsed / 1000) : '') + '.'));
    } else if (job.kind === 'chd' && job.action === 'extract') {
      box.append(el('div', { class: 'note ok' }, el('b', null, 'Extracted ' + plural(job.outputs.length, 'file') + '. '), job.outputs.length > 1 ? 'Keep them together in one folder.' : ''));
    }
    box.append(outs);
    if ((job.kind === 'create' || job.action === 'repair') && job.outputs.some(function (o) { return /\.chd$/i.test(o.name); })) box.append(verifyRow(job));
    if (job.outputs.length > 1 && job.outputs[0].kind !== 'disk') {
      var row = el('div', { class: 'row end' });
      row.append(saveButton(job.outputs, function () { downloadMany([job]); }, true));
      if (window.showDirectoryPicker) row.append(el('button', { class: 'btn sm', onclick: function () { saveToFolder([job]); } }, icon('i-folder'), 'Save to folder'));
      box.append(row);
    }
    var set = discSet(job), me = discOf(job);
    var noM3u = !!(me && NO_M3U_SYS[me.sys]);
    if (set && set.discs[0].job === job) {
      if (noM3u) box.append(noPlaylistNote(set));
      else box.append(playlistRow(set));
    }
    // a disc of a set whose other discs aren't here yet (the database knows how many there are)
    var total = me && job.ident && job.ident.sys ? GameDB.discCount(job.ident.sys, job.outputs[0].name.replace(/\.chd$/i, '')) : 0;
    if (me && total > (set ? set.discs.length : 1) && (!set || set.discs[0].job === job)) {
      box.append(el('div', { class: 'note set-note', 'data-quirk': 'set-incomplete' }, noM3u
        ? (set ? set.discs.length + ' of this game\u2019s ' + total + ' discs are finished.' : 'Disc ' + me.n + ' of ' + total + ' of this game.')
        : set
          ? 'The playlist has ' + set.discs.length + ' of this game\u2019s ' + total + ' discs: convert the others to add them.'
          : 'Disc ' + me.n + ' of ' + total + ' of this game: convert the other discs too, and a playlist (.m3u) for them is offered here.'));
    }
  }
}

/* ---------- playlists for multi-disc games ---------- */
// Redump names a game's discs "Name (Region) (Disc 1)": when two or more of them are converted, the
// first disc's card offers an .m3u listing the CHDs, which RetroArch, DuckStation, ES-DE and
// Batocera use to swap discs. It is made when saved, from the names the CHDs have then.
// ("(Disc A)", "(Disc B)": a few sets are lettered)
// Systems whose emulators do NOT use .m3u playlists (PCSX2/NetherSX2/ARMSX2/Play! fail on .m3u; PPSSPP has no .m3u)
var NO_M3U_SYS = { psp: 1, ps2: 1, '3do': 1, ngcd: 1 };
var DISC_RE = /^(.*?) \((?:Disc|Disk) (\d+|[A-Z])(?: of \d+)?\)(.*)\.chd$/i;
function discOf(job) {
  if ((job.kind !== 'create' && !(job.kind === 'chd' && (job.action === 'rename' || job.action === 'repair'))) || job.state !== 'done' || !job.outputs[0]) return null;
  var m = DISC_RE.exec(job.outputs[0].name);
  // the same name on another console (or one identified and one not) is another game
  var sys = job.ident && job.ident.sys || '';
  return m ? { key: sys + '|' + (m[1] + m[3]).toLowerCase(), sys: sys, name: (m[1] + m[3]).trim(), n: /\d/.test(m[2]) ? +m[2] : m[2].toUpperCase().charCodeAt(0) - 64, job: job } : null;
}
function discSet(job) {
  var me = discOf(job);
  if (!me) return null;
  var discs = [], nums = new Set();
  jobs.forEach(function (j) {
    var d = discOf(j);
    if (d && d.key === me.key && !nums.has(d.n)) { nums.add(d.n); discs.push(d); }
  });
  if (discs.length < 2) return null;
  discs.sort(function (a, b) { return a.n - b.n; });
  return { name: me.name, sys: me.sys, discs: discs };
}
function noPlaylistNote(set) {
  var tip = set.sys === 'psp'
    ? 'PPSSPP does not use .m3u playlists: open Disc 1 directly and use Pause Menu \u2192 Switch UMD when prompted.'
    : set.sys === 'ps2'
      ? 'PCSX2, NetherSX2, ARMSX2 and Play! do not open .m3u playlists: open Disc 1 directly and use Change Disc in the emulator menu.'
      : 'Keep all ' + set.discs.length + ' CHDs in the same folder and open Disc 1 directly.';
  return el('div', { class: 'note set-note' }, el('b', null, 'A game on ' + set.discs.length + ' discs. '), tip);
}
function discInfoName(job) {
  var nm = job.state === 'done' && job.outputs[0] ? job.outputs[0].name : outBase(job) + '.chd';
  var m = DISC_RE.exec(nm);
  var sys = job.ident && job.ident.sys || '';
  return m ? { key: sys + '|' + (m[1] + m[3]).toLowerCase(), sys: sys, name: (m[1] + m[3]).trim(), n: /\d/.test(m[2]) ? +m[2] : m[2].toUpperCase().charCodeAt(0) - 64 } : null;
}
function isMultiDiscCandidate(job) {
  var info = discInfoName(job);
  if (!info || NO_M3U_SYS[info.sys]) return null;
  var count = 0;
  jobs.forEach(function (j) {
    if (j.kind !== 'create' && !(j.kind === 'chd' && (j.action === 'rename' || j.action === 'repair'))) return;
    var d = discInfoName(j);
    if (d && d.key === info.key) count++;
  });
  return count >= 2 ? info : null;
}
function jobBaseFolderSegs(job) {
  if (settings.folderLayout === 'console') {
    var sys = job.ident && job.ident.sys;
    return sys && CONSOLE_DIRS[sys] ? [CONSOLE_DIRS[sys]] : [];
  }
  if (settings.folderLayout === 'tree') {
    var rawDir = job.descDir != null ? job.descDir : dirOf((job.files[0] && job.files[0].path) || '');
    if (!rawDir) return [];
    var segs = rawDir.replace(/\\/g, '/').split('/').filter(Boolean);
    // strip common single-root folder picked via #addFolder (when >1 jobs share first segment and have deeper paths)
    if (segs.length > 1 && jobs.length > 1) {
      var top0 = segs[0];
      var allShare = jobs.every(function (j) {
        var rd = j.descDir != null ? j.descDir : dirOf((j.files[0] && j.files[0].path) || '');
        var p = rd.replace(/\\/g, '/').split('/').filter(Boolean);
        return p.length > 1 && p[0] === top0;
      });
      if (allShare) segs.shift();
    }
    // smart leaf-folder collapse on create: e.g. PS1/Twine/twine.cue -> PS1/
    if (job.kind === 'create' && segs.length > 0) {
      var last = segs[segs.length - 1].toLowerCase();
      if (last === (job.title || '').toLowerCase() || (job.descName && last === stem(job.descName).toLowerCase())) segs.pop();
    }
    return segs.map(function (s) { return safeName(s).replace(/^\.+/, ''); }).filter(Boolean);
  }
  return [];
}
function jobOutSegs(job) {
  var baseSegs = jobBaseFolderSegs(job);
  if (job.kind === 'chd' && job.action === 'extract' && settings.folderLayout !== 'flat' && job.info && (job.info.tracks > 1 || job.info.type === 'cd' || job.info.type === 'gdrom')) {
    return baseSegs.concat([safeName(outBase(job))]);
  }
  var md = isMultiDiscCandidate(job);
  if (md) {
    var mode = effectiveM3uLayout();
    if (mode === 'esde') return baseSegs.concat([safeName(md.name) + '.m3u']);
    if (mode === 'discs') return baseSegs.concat(['_discs']);
    if (mode === 'minui') return baseSegs.concat([safeName(md.name)]);
  }
  return baseSegs;
}
function playlistPlan(set) {
  var mode = effectiveM3uLayout(), baseSegs = jobBaseFolderSegs(set.discs[0].job), gname = safeName(set.name);
  var m3uName = gname + '.m3u';
  if (mode === 'esde') return { mode: mode, segs: baseSegs.concat([gname + '.m3u']), name: m3uName, prefix: '' };
  if (mode === 'discs') return { mode: mode, segs: baseSegs, name: m3uName, prefix: '_discs/' };
  if (mode === 'minui') return { mode: mode, segs: baseSegs.concat([gname]), name: m3uName, prefix: '' };
  return { mode: 'flat', segs: baseSegs, name: m3uName, prefix: '' };
}
async function ensureSubdir(rootDir, segs) {
  if (!rootDir || !segs || !segs.length || typeof rootDir.getDirectoryHandle !== 'function') return rootDir;
  var cur = rootDir;
  for (var i = 0; i < segs.length; i++) {
    var s = safeName(segs[i]).replace(/^\.+/, '');
    if (!s) continue;
    cur = await cur.getDirectoryHandle(s, { create: true });
  }
  return cur;
}
async function findSubdir(rootDir, segs) {
  if (!rootDir || !segs || !segs.length || typeof rootDir.getDirectoryHandle !== 'function') return rootDir;
  var cur = rootDir;
  for (var i = 0; i < segs.length; i++) {
    var s = safeName(segs[i]).replace(/^\.+/, '');
    if (!s) continue;
    try { cur = await cur.getDirectoryHandle(s, { create: false }); } catch (e) { if (e.name === 'NotFoundError') return null; throw e; }
  }
  return cur;
}
function playlistText(set, prefix) {
  return set.discs.map(function (d) { return (prefix || '') + d.job.outputs[0].name; }).join('\n') + '\n';
}
// Resolve each line from a completed write. Different root handles cannot
// safely be joined even if the two folders have the same display name.
async function writePlaylist(set, root, saved) {
  var plan = playlistPlan(set), lines = [], paths = new Set();
  for (var i = 0; i < set.discs.length; i++) {
    var job = set.discs[i].job, o = saved ? saved.get(job) : job.outputs[0];
    if (!o || o.rootDir !== root || !o.segs || !await fileExists(o.dir, o.name)) return false;
    var same = 0;
    while (same < plan.segs.length && plan.segs[same] === o.segs[same]) same++;
    var line = '../'.repeat(plan.segs.length - same) + o.segs.slice(same).concat(o.name).join('/');
    if (paths.has(line.toLowerCase())) return false;
    paths.add(line.toLowerCase());
    lines.push(line);
  }
  var dir = await ensureSubdir(root, plan.segs);
  if (!(await confirmReplace(dir, [plan.name]))) return false;
  var w = await (await dir.getFileHandle(plan.name, { create: true })).createWritable();
  try {
    await w.write(new Blob([lines.join('\n') + '\n'], { type: 'audio/x-mpegurl' }));
    await w.close();
  } catch (e) { try { await w.abort(); } catch (x) {} throw e; }
  return true;
}
async function autoWriteM3u(job, rootDir) {
  if (!rootDir) return;
  var set = discSet(job);
  if (!set || NO_M3U_SYS[set.sys]) return;
  if (!set.discs.every(function (d) { return d.job.outputs[0] && d.job.outputs[0].kind === 'disk'; })) return;
  // only auto-write when no other disc of this set is still queued or running
  var pending = jobs.some(function (j) {
    if (j.state !== 'queued' && j.state !== 'running') return false;
    var di = discInfoName(j);
    return di && di.key === discOf(job).key;
  });
  if (pending) return;
  try {
    if (await writePlaylist(set, rootDir)) toast('Saved playlist ' + playlistPlan(set).name + '.');
    else toast('Playlist skipped. Check the destination and disc files.');
  } catch (e) { toast('Could not save the playlist. ' + e.message, 'err'); }
}
function playlistRow(set) {
  var plan = playlistPlan(set), name = plan.name;
  var inFolder = set.discs.every(function (d) { return d.job.outputs[0].kind === 'disk'; });
  var folderRoot = set.discs[0].job.outputs[0].rootDir || set.discs[0].job.outputs[0].dir || outDir;
  var text = function () { return playlistText(set, ''); };
  var btn = el('button', { type: 'button', class: 'btn sm', onclick: async function () {
    var blob = new Blob([text()], { type: 'audio/x-mpegurl' });
    if (inFolder && folderRoot) {
      try {
        if (await writePlaylist(set, folderRoot)) toast('Saved ' + name + '.');
        else toast('Playlist skipped. Check the destination and disc files.');
      } catch (e) { toast('Could not save the playlist: ' + e.message, 'err'); }
      return;
    }
    var f = new File([blob], name, { type: blob.type });
    if (useShareSheet && navigator.canShare({ files: [f] })) {
      try { await navigator.share({ files: [f] }); } catch (e) { /* closed */ }
      return;
    }
    var url = URL.createObjectURL(f), a = el('a', { href: url, download: name, style: 'display:none' });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  } }, icon(useShareSheet ? 'i-share' : inFolder ? 'i-folder' : 'i-download'), 'Playlist (.m3u)');
  var layoutHint = plan.mode === 'esde' ? ' (ES-DE folder layout: ' + plan.segs.join('/') + '/' + name + ')'
    : plan.mode === 'discs' ? ' (Handheld layout: discs in _discs/)'
    : plan.mode === 'minui' ? ' (MinUI folder layout: ' + plan.segs.join('/') + '/)' : '';
  return el('div', { class: 'note playlist' }, el('div', null, el('b', null, 'A game on ' + set.discs.length + ' discs. '),
    'Emulators swap discs through a playlist: keep ' + name + ' in the same folder as the CHDs, and open it instead of Disc 1.' + layoutHint +
    (set.sys === 'ps1' ? ' (On MiSTer PSX, put the CHDs together in one game folder instead.)' : '')),
    el('div', { class: 'row end', style: 'margin-top:6px' }, btn));
}
// A disc finishing, renamed or removed changes its game's playlist, shown on the first disc's card. Draws that
// job's result again, and those of its game's other discs, not the whole list: a queue of hundreds would redraw
// every finished card each time one more finishes. After a new name the game may be another one: then, and without
// a job (a setting), every card of a disc of several.
function refreshDiscSets(job, renamed) {
  var me = job && discOf(job);
  if (job && job.ui && jobs.indexOf(job) >= 0) renderResult(job);
  if (job && !me && !renamed) return;
  jobs.forEach(function (j) {
    var d = j !== job && j.ui && discOf(j);
    if (d && (!me || renamed || d.key === me.key)) renderResult(j);
  });
}

/* ---------- CHD Library Health Auditor summary banner ---------- */
var auditFilter = 'all';
// (with many CHDs, only a few times a second while they are read)
var auditTimer = 0;
function renderChdAudit() {
  if (auditTimer) return;
  if (jobs.length < 30) { drawChdAudit(); return; }
  auditTimer = setTimeout(function () { auditTimer = 0; drawChdAudit(); }, 250);
}
function drawChdAudit() {
  var box = $('#chdAudit');
  if (!box) return;
  var chds = jobs.filter(function (j) { return j.kind === 'chd' && j.info; });
  if (chds.length < 2) {
    box.hidden = true;
    jobs.forEach(function (j) { if (j.el) j.el.hidden = false; });
    return;
  }
  var ok = 0, warn = 0, err = 0, repairable = [];
  chds.forEach(function (j) {
    var st = auditState(j);
    if (st === 'err') err++;
    else if (st === 'warn') warn++;
    else if (st === 'ok') ok++;
    if (j.state === 'ready') {
      var f = auditChd(j).find(function (x) { return !!x.fix; });
      if (f) repairable.push({ job: j, fix: f.fix });
    }
    if (j.el) j.el.hidden = auditFilter !== 'all' && st !== auditFilter;
  });
  box.hidden = false;
  var filters = [['all', 'All (' + chds.length + ')'], ['ok', '\u2713 Healthy (' + ok + ')'], ['warn', '\u26a0\ufe0f Warnings (' + warn + ')'], ['err', '\u2715 Broken (' + err + ')']];
  var bar = el('div', { class: 'card audit-bar' },
    el('b', { style: 'margin-right:4px' }, 'CHD Health Audit'),
    seg(filters, auditFilter, function (v) { auditFilter = v; drawChdAudit(); }, false, 'Filter CHDs by health'),
    repairable.length ? el('button', { type: 'button', class: 'btn sm primary', style: 'margin-left:auto', onclick: async function () {
      if (!(await ensureFolder())) { toast('Choose an output folder first (Settings).', 'err'); return; }
      repairable.forEach(function (it) {
        it.job.action = 'repair';
        it.job.repairFix = it.fix;
        enqueue(it.job);
      });
    } }, 'Fix ' + plural(repairable.length, 'repairable CHD')) : null);
  box.replaceChildren(bar);
}
function startChdRepair(job, fix) {
  if (job.state === 'running' || job.state === 'queued') return;
  if (job.state === 'done' || job.state === 'error' || job.state === 'canceled') {
    if (unsaved(job) && !confirm('Discard the results of the previous run? Download them first if you need them.')) return;
    resetJob(job);
  }
  job.action = 'repair';
  job.repairFix = fix;
  refreshJob(job, true);
  enqueueChecked(job);
}

function outputRow(job, out) {
  if (out.kind === 'disk') {
    return el('div', { class: 'out' }, el('div', { class: 'nm' }, out.name, el('small', null, fmtBytes(out.size) + ' · saved in ' + (job.folderName || 'your folder'))), el('span', { class: 'small', style: 'color:var(--ok);display:inline-flex;align-items:center;gap:4px;padding-right:6px' }, icon('i-check'), 'Saved'));
  }
  var btns = el('div', { class: 'row' });
  btns.append(saveButton([out], function () { saveOutput(job, out); }));
  var tooBig = useShareSheet && !viaShare([out]);
  var host = HOSTED_URL.replace(/^https:\/\//, '');
  var note = out.savedTo ? ' · ' + out.savedTo : out.downloadStartedAt ? ' · Download started' : out.downloaded ? ' · Shared' : !tooBig ? '' : iosWebView ? ' · too large for the share sheet; if this app can\u2019t download it, use Discpress online in Safari: ' + host
    : iosHomeApp ? ' · too large for the share sheet, so it downloads; if nothing happens, open ' + host + ' in Safari itself' : ' · too large for the share sheet, so it downloads';
  return el('div', { class: 'out' }, el('div', { class: 'nm' }, out.name, el('small', null, fmtBytes(out.size) + note)), btns);
}

// A card redraws when its game is identified, or its job goes on. Then a button pressed at that moment is gone, or
// has moved, when the mouse is let go, and the browser drops the click. So give it to the button that took its place:
// the same one, in the same card. (A touch needs no help, as its click goes to what is there at the end.)
function keepClicks() {
  var press = null;
  function alike(b) {
    var text = b.textContent + (b.getAttribute('aria-label') || '');
    return $$('button', press.card).filter(function (x) { return x.textContent + (x.getAttribute('aria-label') || '') === text; });
  }
  document.addEventListener('pointerdown', function (e) {
    press = null;
    var b = e.pointerType === 'mouse' && e.button === 0 && e.target.closest && e.target.closest('button'), card = b && b.closest('#jobs article.job, #dock');
    if (!card || b.disabled) return;
    press = { button: b, card: card, x: e.clientX, y: e.clientY };
    var same = alike(b);
    press.count = same.length; press.at = same.indexOf(b);
  }, true);
  document.addEventListener('pointerup', function (e) {
    if (!press || (press.button.isConnected && press.button.contains(e.target))) return;
    var same = alike(press.button), b = same[press.at];
    if (same.length === press.count && b && !b.disabled && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 10) b.click();
    press = null;
  }, true);
}
function renderFoot(job) {
  var f = job.ui.foot;
  f.replaceChildren();
  var st = { ready: ['', 'Ready'], blocked: ['warn', 'Waiting for files'], probing: ['run', 'Reading…'], queued: ['run', 'Queued'], running: ['run', 'Working…'], done: ['ok', 'Finished'], error: ['err', 'Failed'], canceled: ['warn', 'Canceled'] }[job.state];
  if (unsaved(job)) st = ['ok', 'Ready to save'];
  else if (job.state === 'done' && job.outputs.length && job.outputs.every(function (o) { return o.kind === 'disk' || o.savedTo === 'Saved to folder'; })) st = ['ok', 'Saved to folder'];
  if (job.invalid) st = ['err', 'Can\u2019t convert'];
  if (job.invalid || job.ui.compact || (job.state !== 'ready' && job.state !== 'running')) f.append(el('span', { class: 'state' }, el('span', { class: 'dot ' + st[0] }), st[1]));
  if (job.state === 'ready') {
    var resumeReady = false;
    if (job.resumeFrom) {
      try {
        var current = buildJob(job);
        resumeReady = canCheckpoint(job, current) && checkpointSignature(current) === job.resumeFrom.argsSig;
      } catch (e) { /* incomplete input */ }
      var note = job.ui.controls.querySelector('.resume-note');
      if (note) {
        note.className = 'note resume-note ' + (resumeReady ? 'ok' : 'warn');
        note.querySelector('.resume-status').textContent = resumeReady
          ? 'Resumable from ' + job.resumeFrom.pct.toFixed(1) + '%. '
          : 'These settings differ from the checkpoint. Conversion will start from the beginning. ';
      }
    }
    var ofmt = job.opts && job.opts.outFmt;
    var label = job.kind === 'create'
      ? (ofmt === 'xiso' ? 'Create scrubbed XISO' : ofmt === 'zso' ? 'Create ZSO' : (ofmt === 'cso1' || ofmt === 'cso2') ? 'Create CSO' : ofmt === 'cdi-extract' ? 'Extract .cue + .bin' : resumeReady ? 'Resume CHD' : 'Create CHD')
      : job.action === 'extract' ? 'Extract' : job.action === 'verify' ? 'Verify' : job.action === 'rename' ? 'Save renamed copy' : job.action === 'repair' ? 'Repair CHD' : 'Show info';
    f.append(el('button', { class: 'btn primary', onclick: function () { enqueueChecked(job); } }, icon('i-play'), label));
  } else if (job.state === 'queued' || job.state === 'running') {
    f.append(el('button', { class: 'btn danger sm fit', onclick: function () { cancelJob(job); } }, 'Cancel'));
  } else if (job.state === 'done' || job.state === 'error' || job.state === 'canceled') {
    if ((job.kind === 'chd' && job.info || job.kind === 'create' && !job.invalid) && !job.zipPruned) {
      f.append(el('button', { class: 'btn' + (job.state === 'done' ? ' sm fit' : ''), onclick: function () {
        if (unsaved(job) && !confirm('Discard the results of the previous run? Download them first if you need them.')) return;
        resetJob(job);
      } }, job.state === 'done' ? 'Run again' : 'Try again'));
    }
  }
}

function setProgress(job, pct, text, extra) {
  var ui = job.ui;
  if (!ui) return;
  var barBox = ui.bar.parentNode;
  if (pct == null) { barBox.classList.add('indet'); ui.bar.style.width = ''; barBox.removeAttribute('aria-valuenow'); }
  else {
    barBox.classList.remove('indet');
    ui.bar.style.width = Math.max(0, Math.min(100, pct)) + '%';
    barBox.setAttribute('aria-valuenow', Math.round(Math.max(0, Math.min(100, pct))));
  }
  barBox.setAttribute('aria-valuetext', text + (pct == null || text.indexOf('%') >= 0 ? '' : ', ' + Math.round(pct) + '%'));
  ui.ptext.replaceChildren(el('b', null, text));
  (extra || []).forEach(function (x) { if (x) ui.ptext.append(el('span', null, x)); });
}

function appendLog(job, text) {
  job.log.push(text);
  if (job.log.length > 800) job.log.splice(0, job.log.length - 800);
  if (job.ui) {
    job.ui.logPre.textContent = job.log.join('\n');
  }
}

function updateTabCount() {
  var c = $('#jobCount');
  if (!c) return;
  c.textContent = jobs.length;
  c.hidden = !jobs.length;
  var d = $('#drop');
  if (d) {
    d.classList.toggle('compact', jobs.length > 0);
    $('#tab-convert').classList.toggle('has-jobs', jobs.length > 0);
    // touch screens have nothing to drop from
    var touch = window.matchMedia && matchMedia('(hover: none) and (pointer: coarse)').matches;
    d.querySelector('h2').textContent = jobs.length ? 'Add more games' : touch ? 'Choose your games' : 'Drop your games here';
    $('#addFiles').classList.toggle('primary', !jobs.length);
    $('#addFiles').lastChild.textContent = jobs.length ? 'Add files' : 'Choose files';
    $('#addFolder').setAttribute('aria-label', jobs.length ? 'Add folder' : 'Choose folder');
    $('#addFolder').querySelector('span').textContent = jobs.length ? 'Add folder' : 'Choose folder';
  }
}

/* ============================================================
   queue
   ============================================================ */
var queue = [], current = null, wakeLock = null, wakeAsking = false, activeTab = 'convert';

async function ensureFolder() {
  if (settings.storage !== 'folder') return true;
  if (outDir) {
    if (typeof outDir.queryPermission === 'function') {
      try {
        var q = await outDir.queryPermission({ mode: 'readwrite' });
        if (q === 'granted') return true;
        if (typeof outDir.requestPermission === 'function') {
          var r = await outDir.requestPermission({ mode: 'readwrite' });
          if (r === 'granted') return true;
        }
      } catch (e) { /* re-pick */ }
      outDir = null;
    } else return true;
  }
  if (savedOutDir) {
    try {
      var perm = typeof savedOutDir.requestPermission === 'function' ? await savedOutDir.requestPermission({ mode: 'readwrite' }) : 'granted';
      if (perm === 'granted') {
        outDir = savedOutDir;
        savedOutDir = null;
        var lbl = $('#folderName');
        if (lbl) lbl.textContent = outDir.name;
        updateChips();
        return true;
      }
    } catch (e) { /* fall through to picker */ }
    savedOutDir = null;
  }
  return await pickFolder();
}
async function pickFolder() {
  if (!window.showDirectoryPicker) return false;
  try {
    outDir = await window.showDirectoryPicker({ mode: 'readwrite', id: 'chdman-out' });
    savedOutDir = null;
    HandleStore.put(outDir, 'outDir');
    updateChips();
    var lbl = $('#folderName');
    if (lbl) lbl.textContent = outDir.name;
    return true;
  } catch (e) { return false; }
}
async function enqueueChecked(job) {
  if (!(await ensureFolder())) { toast('Choose an output folder first (Settings).', 'err'); return; }
  enqueue(job);
}
function enqueue(job, approval, defer) {
  if (job.state !== 'ready' || (!defer && jobs.indexOf(job) < 0)) return false;
  job.approval = approval || null;
  job.runTarget = targetProfile();
  job.state = 'queued';
  job.errorText = '';
  queue.push(job);
  if (job.ui.compact && !job.ui.notes.querySelector('input, select, button')) {
    job.el.setAttribute('data-state', job.state);
    renderFoot(job);
  } else refreshJob(job);
  if (!defer) pump();
  return true;
}
function showCollisionDialog(existingNames, folderName) {
  var dlg = $('#collisionDlg');
  if (!dlg || typeof dlg.showModal !== 'function') {
    return Promise.resolve(confirm('These files are already in “' + folderName + '”: ' + existingNames.slice(0, 5).join(', ') + (existingNames.length > 5 ? '…' : '') + '. Replace them?') ? 'replace' : 'cancel');
  }
  return new Promise(function (resolve) {
    $('#collisionMsg').textContent = existingNames.length === 1
      ? '“' + existingNames[0] + '” is already in “' + folderName + '”. What should Discpress do?'
      : plural(existingNames.length, 'output file') + ' already exist in “' + folderName + '”. What should Discpress do?';
    var ul = $('#collisionList');
    ul.replaceChildren();
    existingNames.slice(0, 20).forEach(function (nm) { ul.append(el('li', null, el('span', null, nm))); });
    if (existingNames.length > 20) ul.append(el('li', null, el('span', null, '… and ' + (existingNames.length - 20) + ' more')));
    function done() {
      dlg.removeEventListener('close', done);
      var rv = dlg.returnValue || 'cancel';
      dlg.returnValue = '';
      resolve(rv);
    }
    dlg.addEventListener('close', done);
    dlg.returnValue = '';
    dlg.showModal();
  });
}
async function fileExists(dir, name) {
  try { await dir.getFileHandle(name); return true; }
  catch (e) { if (e.name === 'NotFoundError') return false; throw e; }
}
function folderNames(job, spec, base) {
  var oi = spec.args.indexOf('-o');
  var main = spec.rename ? base + '.chd' : oi >= 0 ? spec.args[oi + 1].replace(/^.*\//, '') : '';
  if (!main) return [];
  var names = [main];
  if ((job.kind === 'create' || spec.rename || job.action === 'repair') && job.sbi) names.push(base + '.' + (job.sbi.ext || 'sbi'));
  return names;
}
async function startAll() {
  if (!(await ensureFolder())) { toast('Choose an output folder first (Settings).', 'err'); return; }
  var ready = jobs.filter(function (j) { return j.el && j.state === 'ready'; });
  if (!ready.length) { toast('Nothing ready to start.'); return; }
  // Pre-flight batch collision check when 2+ jobs write straight to a folder
  var skipSet = new Set(), approvals = new Map(), root = outDir;
  if (settings.storage === 'folder' && outDir && ready.length >= 2) {
    var existing = [], hitJobs = [];
    for (var ri = 0; ri < ready.length; ri++) {
      var rj = ready[ri], sp;
      try { sp = buildJob(rj); } catch (e) { continue; }
      if (!(sp.rename || sp.outMode === 'stream')) continue;
      var names = folderNames(rj, sp, outBase(rj)), segs = jobOutSegs(rj);
      var sub = await findSubdir(root, segs);
      if (!sub) continue;
      var hits = [];
      for (var ni = 0; ni < names.length; ni++) {
        if (await fileExists(sub, names[ni])) {
          existing.push(segs.concat(names[ni]).join('/'));
          hits.push(names[ni]);
        }
      }
      if (hits.length) {
        hitJobs.push(rj);
        approvals.set(rj, { root: root, path: segs.join('/'), names: hits });
      }
    }
    if (existing.length) {
      var choice = await showCollisionDialog(existing, root.name);
      if (choice === 'cancel') return;
      if (choice === 'skip') hitJobs.forEach(function (j) { skipSet.add(j); });
      else if (choice !== 'replace') return;
    }
  }
  var n = 0;
  var present = new Set(jobs);
  ready.forEach(function (j) {
    if (present.has(j) && !skipSet.has(j) && enqueue(j, approvals.get(j), true)) n++;
  });
  if (n) pump();
  if (skipSet.size) toast('Skipped ' + plural(skipSet.size, 'existing file') + '.');
  else if (!n) toast('Nothing ready to start.');
}
// a Verify still reading the job's results stops, and its verdict, if any, goes with them
function stopVerify(job) {
  if (job.verify && job.verify.run) job.verify.run.cancel();
  job.verify = null;
}
function resetJob(job) {
  stopVerify(job);
  if (job.restoreName && !job.outEdited) job.opts.out = desiredOutName(job) || job.title;
  job.restoreName = false;
  if (!job.resumeFrom) {
    if (job.storeId) {
      Store.removeJob(job.storeId, job.storeSession && job.storeSession !== Store.session ? job.storeSession : undefined);
      job.storeId = null; job.storeSession = null;
    } else Store.removeJob(job.id);
  }
  job.outputs = [];
  job.log = [];
  job.ui.logPre.textContent = '';
  job.state = job.missing.length ? 'blocked' : 'ready';
  if (job.kind === 'create') refreshTarget(job);
  job.errorText = '';
  refreshJob(job, true);
  updateDock();
}
function cancelJob(job) {
  if (job.state === 'queued') {
    queue = queue.filter(function (j) { return j !== job; });
    job.approval = null;
    job.state = 'ready';
    if (job.kind === 'create') refreshTarget(job);
    refreshJob(job, true);
    updateDock();
    return;
  }
  // its results are there and being recorded, the card just doesn't say so yet: too late, they stay
  if (job.state === 'done') return;
  abortStart(job);
  if (job.run) job.cleanupPromise = job.run.cancel();
}
// a job started but still loading the engine, waiting for identification or measuring the device:
// there is no chdman run to cancel yet, so runJobNow's waits are cut short (see waitUnlessAborted)
function abortStart(job) {
  job.aborted = true;
  if (job.abortResolve) job.abortResolve();
}
// results not saved anywhere yet (downloaded, shared or written into a folder)
function unsaved(job) {
  return job.state === 'done' && job.outputs.some(function (o) { return !o.downloaded && o.kind !== 'disk' && !o.input; });
}
// silent: don't ask; keepFiles: its files moved to another job, so they stay known (no re-adding them)
function removeJob(job, silent, keepFiles, defer) {
  if (!silent && job.state === 'running' && !confirm('Stop and remove "' + job.title + '"?')) return;
  if (!silent && unsaved(job) && !confirm('Remove "' + job.title + '"? Its results haven\u2019t been saved and will be deleted.')) return;
  abortStart(job);
  if (job.run) job.cleanupPromise = job.run.cancel();
  stopVerify(job);
  queue = queue.filter(function (j) { return j !== job; });
  jobs = jobs.filter(function (j) { return j !== job; });
  // a checksum still running for it stops (unless another card uses the file too)
  if (/^(running|checking)$/.test(job.identState || '') || job.datState === 'checking') {
    abortChecksums(job.files.map(function (f) { return f.file; }).filter(function (file) {
      return !jobs.some(function (o) { return o.files.some(function (x) { return x.file === file; }); });
    }));
  }
  if (job.el) job.el.remove();
  // if this card had an unstarted resumable checkpoint attached, return it to #earlier rather than deleting it
  if (job.resumeFrom && job.state !== 'done' && job.state !== 'running') {
    Recovery.resumable.push(job.resumeFrom);
    job.resumeFrom = null;
    renderEarlier();
  } else {
    // if a large browser <a download> just started from OPFS, keep the backing file alive for up to 30s
    // while still clearing Recovery immediately so a reload does not resurrect the removed job
    var rmId = job.storeId || job.id;
    var rmSess = job.storeSession && job.storeSession !== Store.session ? job.storeSession : undefined;
    var dlWait = 0, nowMs = Date.now();
    (job.outputs || []).forEach(function (o) {
      if (o.kind === 'opfs' && o.downloadStartedAt && (o.size || 0) >= 16 * 1048576) {
        dlWait = Math.max(dlWait, 30000 - (nowMs - o.downloadStartedAt));
      }
    });
    if (dlWait > 0) {
      job.outputs.forEach(function (o) {
        if (o.kind === 'opfs' && o.generation) Store.acknowledge(rmSess, rmId, o);
      });
      Recovery.forget(rmId, rmSess);
      setTimeout(function () { Store.removeJob(rmId, rmSess); }, dlWait);
    } else Store.removeJob(rmId, rmSess);
  }
  if (!keepFiles) {
    job.files.forEach(function (f) { forgetFile(f.file); });
    if (job.descFile) forgetFile(job.descFile);
    if (job.sbi) forgetFile(job.sbi.file);
    if (job.subFile) forgetFile(job.subFile); // a CloneCD image's .sub, added again with it
    // a zip whose files are all gone can be added again; what was unpacked from it is deleted
    var zips = new Set();
    job.files.concat(job.descFile ? [{ file: job.descFile }] : [], job.subFile ? [{ file: job.subFile }] : [], job.sbi ? [{ file: job.sbi.file }] : []).forEach(function (f) { if (f.file.fromZip) zips.add(f.file.fromZip); });
    if (job.src === 'zip' || job.src === '7z') zips.add(job.files[0].file);
    zips.forEach(function (z) {
      var inUse = jobs.some(function (o) {
        return o.files.some(function (f) { return f.file.fromZip === z || f.file === z; }) ||
          (o.descFile && o.descFile.fromZip === z) ||
          (o.subFile && o.subFile.fromZip === z) ||
          (o.sbi && o.sbi.file.fromZip === z);
      });
      if (!inUse) forgetFile(z);
    });
    if (zips.size) Unzip.prune();
  }
  jobs.forEach(function (o) { if (o.parentJob === job) { o.parentJob = null; refreshJob(o); } });
  if (defer) return;
  if (jobs.length < 3) jobs.forEach(function (j) { if (j.ui && (j.ui.compact || !j.ui.expand.hidden)) refreshJob(j, true); });
  if (job.state === 'done') refreshDiscSets(job);
  renderChdAudit();
  updateDock();
  updateTabCount();
}

async function pump() {
  if (current || !queue.length) { updateDock(); return; }
  var job = queue.shift();
  current = job;
  acquireWake();
  try { await runJobNow(job); }
  catch (e) {
    // (a bug: the card says so, rather than run for ever with a Cancel that does nothing)
    if (job.state === 'running' || job.state === 'queued') {
      job.state = 'error';
      job.errorText = 'Something went wrong in Discpress: ' + (e && e.message || e);
      if (jobs.indexOf(job) >= 0) refreshJob(job, true);
    }
  }
  finally {
    current = null;
    job.run = null;
    if (job.state === 'done') refreshDiscSets(job);
    if (!queue.length) {
      releaseWake();
      document.title = 'Discpress';
      if (document.hidden) notifyDone();
    }
    pump();
  }
}

// chdman never finishes when it finds no data: its progress then reads "nan% complete" (0 of 0)
var STALLED = 'chdman found no data to convert in these files and would never have finished, so it was stopped. Check that the .cue, .gdi or .toc file lists the disc\u2019s tracks.';
function stalledProgress(t) { return /\bnan% complete/i.test(t); }

async function publishOutputs(job, result) {
  var ok = !result.flushFailed && await Store.publish(job);
  if (job.aborted) return false;
  job.publishing = false;
  if (ok) Recovery.finished(job);
  else {
    job.recoveryWarning = 'This result may not survive a reload. Save it now before leaving the page.';
    if (job.log) appendLog(job, job.recoveryWarning);
    toast(job.recoveryWarning, 'err');
  }
  return ok;
}

var lastConversion = null;
/* ---------- a run of a job ----------
   prepareRun waits for what it depends on and settles names, threads and questions to the user. Then one of
   renameChd, rebuildChd and convert does the work. convert plans the recovery, starts chdman, and ends in
   keepResults (which also checks them), chdmanFailed or runBroke. r holds what these share:
     from prepareRun: spec (buildJob), tune, agreed (names in the folder that may be replaced), base (the
       results' name), rootDir, segs and dir (where they go), aborted and stopped (Cancel)
     from planRecovery: ckpt, inputs, resume (the checkpoint to go on from), storeId, session, path
     while it runs: clock, writer (a format chdman doesn't write), saved (the last checkpoint), suspect (a
       helper went wrong, so don't trust it), workerError, redump (verify's checksums), startOver */
async function runJobNow(job) {
  var r = await prepareRun(job);
  if (!r) return;
  if (r.spec.rename) return renameChd(job, r);
  if (r.spec.rebuild) return rebuildChd(job, r);
  if (await convert(job, r)) return runJobNow(job);
}
function endCanceled(job) {
  job.runBase = '';
  job.state = 'canceled';
  if (jobs.indexOf(job) >= 0) refreshJob(job, true);
}
// null: the job ended here (canceled, or it can't run)
async function prepareRun(job) {
  var earlier = job.engineRetried && job.phases;
  var phases = job.phases = { setupAt: performance.now(), workload: 'general', retry: !!job.engineRetried };
  if (earlier) { phases.retryReason = earlier.retryReason; phases.retryMs = earlier.retryMs; }
  var approval = job.approval;
  job.approval = null;
  var identifying = job.identPromise && job.identState !== 'done';
  job.state = 'running';
  job.starting = true; // (until chdman runs)
  job.aborted = false;
  updateDock();
  var aborted = new Promise(function (resolve) { job.abortResolve = resolve; });
  // wait for p, or until the job is canceled or removed; true when it was
  async function stopped(p) {
    await Promise.race([p, aborted]);
    if (!job.aborted) return false;
    endCanceled(job);
    return true;
  }
  job.stalled = false;
  job.ckptPct = 0;
  job.recoveryWarning = '';
  job.publishing = true;
  job.log = job.retryLog || []; // a run again after the engine failed keeps the first run's log
  job.retryLog = null;
  job.outputs = [];
  job.redump = null;
  stopVerify(job);
  job.helperStopped = false;
  refreshJob(job, false);
  setProgress(job, null, 'Starting…');
  try { if (await stopped(Engine.ready())) return null; }
  catch (e) { job.state = 'error'; job.errorText = e.message; refreshJob(job, true); return null; }
  if (identifying) {
    setProgress(job, null, 'Identifying game…');
    // start as soon as the game is known; the checksum confirming the exact release can finish
    // meanwhile (results are renamed if needed). Files written straight into a folder are named
    // when created, so that mode waits for the checksum.
    if (folderRun()) returnChecksums(job);
    if (await stopped(folderRun() ? job.identPromise : job.identKnown)) return null;
    if (job.state !== 'running') return null;
    applyIdent(job, true);
  }
  if (job.cleanupPromise) {
    try { await job.cleanupPromise; } catch (e) { /* ignore */ }
    job.cleanupPromise = null;
    if (job.aborted) { endCanceled(job); return null; }
  }
  // wait for any already-running speed test so conversions never race Tuning.measure()
  if (Tuning.running) {
    setProgress(job, null, 'Measuring this device\u2019s speed\u2026');
    if (await stopped(Tuning.running.catch(function () {}))) return null;
    if (job.state !== 'running') return null;
  }
  phases.workload = job.kind === 'create' ? tuningClass(job) : 'general';
  Tuning.select(phases.workload);
  if (job.subScan && await stopped(job.subScan)) return null;
  if (await stopped(Store.ready)) return null;
  var runRootDir = outDir, runSegs = settings.storage === 'folder' && runRootDir ? jobOutSegs(job) : [];
  var runDir = runRootDir;
  if (settings.storage === 'folder' && runRootDir && runSegs.length) {
    try { runDir = await ensureSubdir(runRootDir, runSegs); }
    catch (e) { job.state = 'error'; job.errorText = 'Could not create subfolder in “' + runRootDir.name + '”: ' + e.message; refreshJob(job, true); return null; }
  }
  var runBase = outBase(job); // snapshot folder & output base before prompts and chdman run
  job.runBase = runBase;
  var spec = buildJob(job);
  if (job.engineRetried && spec.helpers > 0) spec.helpers = spec.helpers > 2 ? Math.floor(spec.helpers / 2) : 0;
  // a long conversion on a device that wasn't measured yet finds its thread count as it goes
  var tune = !job.engineRetried && /^create/.test(spec.args[0] || '') && job.opts.preset !== 'none' && job.disc !== 'ld' ? Tuning.plan(queuedImageBytes(job)) : null;
  if (tune) spec.helpers = tune.counts[tune.counts.length - 1];
  var agreed = approval && approval.root === runRootDir && approval.path === runSegs.join('/') ? approval.names.slice() : [];
  if (settings.storage === 'folder' && runDir && (spec.rename || spec.outMode === 'stream')) {
    var names = folderNames(job, spec, runBase);
    if (!(await confirmReplace(runDir, names, agreed))) { endCanceled(job); return null; }
    if (job.aborted) { endCanceled(job); return null; }
  }
  var tempInMemory = spec.rebuild && !Store.available ? spec.expected : 0;
  if (!confirmMemory(memoryNeed(spec) + tempInMemory)) { endCanceled(job); return null; }
  return { spec: spec, tune: tune, agreed: agreed, base: runBase, rootDir: runRootDir, segs: runSegs, dir: runDir, aborted: aborted, stopped: stopped };
}

// A CHD that only gets another name: copied into the folder, or offered as it is
async function renameChd(job, r) {
  var runRootDir = r.rootDir, runSegs = r.segs, runDir = r.dir, agreed = r.agreed;
  var nm = r.base + '.chd', src = job.files[0].file;
  try {
    if (settings.storage === 'folder' && runDir) {
      setProgress(job, null, 'Copying to folder…');
      var had = agreed.indexOf(nm) >= 0;
      var fh = await runDir.getFileHandle(nm, { create: true });
      var w = await fh.createWritable();
      // Cancel or Remove stop the copy (the writable is aborted: a file that was there stays as it was)
      var ac = new AbortController();
      r.aborted.then(function () { ac.abort(); });
      try { await src.stream().pipeTo(w, { signal: ac.signal }); }
      catch (e) {
        if (!job.aborted) throw e;
        if (!had) await runDir.removeEntry(nm).catch(function () {});
        endCanceled(job);
        return;
      }
      job.folderName = runSegs.length ? runRootDir.name + '/' + runSegs.join('/') : runDir.name;
      job.outputs = [{ name: nm, size: src.size, kind: 'disk', dir: runDir, rootDir: runRootDir, segs: runSegs }];
    } else {
      job.outputs = [{ name: nm, size: src.size, kind: 'blob', blob: src, input: true }]; // the user's own file, renamed
    }
    if (job.sbi) await addSbi(job, { outMode: settings.storage === 'folder' && runDir ? 'stream' : 'mem' }, runDir, r.base, agreed);
    job.state = 'done';
    if (settings.storage === 'folder' && runRootDir) await autoWriteM3u(job, runRootDir);
  } catch (e) { job.state = 'error'; job.errorText = e.message; }
  job.runBase = '';
  refreshJob(job, true);
}

// asks before a run whose results end up in memory after all, and stops it on a no
function storageGuard(job, planned, bytes) {
  return function (mode, reason) {
    job.storage = mode;
    if (planned !== 'opfs' || mode !== 'mem') return;
    if (!confirmMemory(bytes)) { job.storageRefused = true; job.run.cancel(); return; }
    if (reason !== 'NoModificationAllowedError' && reason !== 'InvalidStateError') { Store.available = false; updateChips(); }
  };
}

// Whether a GD-ROM made again has every track of its source, where that has it
async function sameTracks(job, file) {
  var made = await chdReader(file), was = job.chdTracks || [];
  made.close();
  var length = function (t) { return t.frames - (t.pgdatasize ? t.pregap : 0); };
  return made.tracks.length === was.length && made.tracks.every(function (t, i) {
    var s = was[i];
    // (a gap may have moved to the end of the track before it, so only the last track's length is compared)
    return (t.type === 7) === (s.type === 7) && t.datasize === s.datasize && t.logframeofs === s.logframeofs &&
      (i + 1 < was.length || length(t) === length(s));
  });
}

// A CHD's layout repaired in two steps: extracted to temporary files, then created again from them
async function rebuildChd(job, r) {
  var spec = r.spec, runRootDir = r.rootDir, runSegs = r.segs, runDir = r.dir, runBase = r.base, agreed = r.agreed;
  function repairNotice(m) {
    if (m.level !== 'debug') appendLog(job, m.message);
    if (/^A helper thread stopped/.test(m.message)) job.helperStopped = true;
  }
  function stalled(text) { setProgress(job, null, text); }
  job.storageRefused = false;
  // 2-step CHD container/layout repair (extract to temp store -> re-create CHD -> clean temp store)
  var rfix = spec.rebuild, rMode = rfix.mode, tmpId = job.id + '-rtmp', tmpMode = Store.available ? 'opfs' : 'mem';
  Recovery.running(job);
  var t0r = performance.now();
  appendLog(job, '$ ' + spec.cmdline);
  try {
    var extCmd = rMode === 'dvd-to-cd' ? 'extractdvd' : 'extractcd';
    var extOut = rMode === 'gdi-to-cd' ? 'tmp.gdi' : rMode === 'dvd-to-cd' ? 'tmp.iso' : 'tmp.cue';
    var extArgs = [extCmd, '-i', '/in/' + job.files[0].name, '-o', '/out/' + extOut].concat(chdInputs(job).parentArgs);
    setProgress(job, null, 'Step 1 of 2: Extracting…');
    job.run = Engine.run({
      jobId: tmpId, dirPath: Store.claim(tmpId), args: extArgs, inputs: spec.inputs, writable: [],
      slots: rMode === 'dvd-to-cd' ? 2 : ((job.info && job.info.tracks) || 99) + 3, helpers: readHelpers(), outMode: tmpMode,
      onStorage: storageGuard(job, tmpMode, spec.expected + memoryNeed(spec)), onNotice: repairNotice, onStall: stalled,
      onLine: function (s, t) { appendLog(job, t); },
      onProgress: function (t) { var m = /([\d.]+)% complete/.exec(t); if (m) setProgress(job, parseFloat(m[1]) * 0.4, 'Step 1 of 2: Extracting ' + parseFloat(m[1]).toFixed(1) + '%'); }
    });
    var r1 = await job.run.promise;
    if (r1.code !== 0) throw new Error(r1.error || 'Step 1 extract failed (code ' + r1.code + ').');
    var step2Inputs = [], heldBytes = 0;
    for (var ri2 = 0; ri2 < (r1.outputs || []).length; ri2++) {
      var ro = r1.outputs[ri2];
      var rf = ro.kind === 'blob' ? ro.blob : await Store.file(tmpId, ro.slot);
      if (ro.kind === 'blob') heldBytes += rf.size;
      step2Inputs.push({ name: ro.name, blob: rf });
    }
    if (job.aborted) throw { canceled: true };
    var crCmd = (rMode === 'cd-to-dvd' || rMode === 'cd-to-dvd-2048') ? 'createdvd' : 'createcd';
    var crIn = crCmd === 'createdvd'
      ? ((step2Inputs.find(function (x) { return /\.(bin|iso)$/i.test(x.name); }) || step2Inputs[0]).name)
      : extOut;
    var crArgs = [crCmd, '-i', '/in/' + crIn, '-o', '/out/' + runBase + '.chd', '--codecplan', '--libdeflate'];
    if (rMode === 'cd-to-dvd-2048') crArgs.push('-hs', '2048');
    setProgress(job, 40, 'Step 2 of 2: Creating repaired CHD…');
    job.run = Engine.run({
      onStorage: storageGuard(job, spec.outMode, heldBytes + spec.expected), onNotice: repairNotice, onStall: stalled,
      jobId: job.id, dirPath: Store.claim(job.id), args: crArgs, inputs: step2Inputs, writable: [],
      slots: 2, helpers: threadCount() > 1 ? threadCount() : 0, outMode: spec.outMode, outDir: runDir, agreed: agreed,
      onLine: function (s, t) { appendLog(job, t); },
      onProgress: function (t) { var m = /([\d.]+)% complete/.exec(t); if (m) setProgress(job, 40 + parseFloat(m[1]) * 0.6, 'Step 2 of 2: Compressing ' + parseFloat(m[1]).toFixed(1) + '%'); }
    });
    var r2 = await job.run.promise;
    if (r2.code !== 0) throw new Error(r2.error || 'Step 2 create failed (code ' + r2.code + ').');
    if (job.aborted) throw { canceled: true };
    var made = (r2.outputs || []).filter(function (o) { return o.name; });
    if (rMode === 'gdi-to-cd' && made.length) {
      var onDisk = made[0].kind === 'disk';
      var newFile = onDisk ? await (await runDir.getFileHandle(made[0].name)).getFile() : made[0].kind === 'blob' ? made[0].blob : await Store.file(job.id, made[0].slot);
      if (!await sameTracks(job, newFile).catch(function () { return false; })) {
        if (onDisk) await runDir.removeEntry(made[0].name);
        throw new Error('The rebuilt CHD doesn\u2019t have every track where this one has it, so it was not kept. Make the CHD again from the original disc image.');
      }
    }
    job.elapsed = performance.now() - t0r;
    job.state = 'done';
    job.folderName = spec.outMode === 'stream' && runDir ? (runSegs.length ? runRootDir.name + '/' + runSegs.join('/') : runDir.name) : '';
    job.outputs = made;
    job.outputs.forEach(function (o) { if (o.kind === 'disk') { o.dir = runDir; o.rootDir = runRootDir; o.segs = runSegs; } });
    if (job.sbi) await addSbi(job, spec, runDir, runBase, agreed);
    if (spec.outMode === 'stream') await autoWriteM3u(job, runRootDir);
    if (!job.aborted) await publishOutputs(job, r2);
  } catch (e) {
    job.state = e && e.canceled && !job.storageRefused ? 'canceled' : 'error';
    if (job.storageRefused) job.errorText = 'Repair stopped because storage was unavailable and the memory fallback was declined.';
    else if (!e || !e.canceled) job.errorText = e && e.message || String(e);
    await Store.removeJob(job.id);
  } finally {
    Recovery.running(null);
    await Store.removeJob(tmpId);
    job.runBase = '';
  }
  if (job.aborted && jobs.indexOf(job) < 0) return;
  if (job.state === 'done') await verifyNewOutput(job);
  refreshJob(job, true);
}

// The checkpoints of this run, and the one it goes on from
async function planRecovery(job, r) {
  var spec = r.spec, at = performance.now();
  r.ckpt = null; r.inputs = []; r.resume = job.resumeFrom;
  if (canCheckpoint(job, spec)) {
    try {
      for (var mi = 0; mi < spec.inputs.length; mi++) {
        var input = spec.inputs[mi];
        if (input.blob) r.inputs.push({ name: input.name, size: input.blob.size, fp: await sourceFingerprint(input.blob) });
      }
      r.ckpt = {
        enabled: true, stride: DEBUG.ckptStride || 0, short: lowBattery,
        meta: { title: job.title, outName: r.base + '.chd', cmd: spec.args[0], argsSig: checkpointSignature(spec), inputs: r.inputs }
      };
    } catch (e) { appendLog(job, 'Recovery unavailable. Could not fingerprint all inputs.'); }
    if (job.aborted) return;
  }
  job.phases.fingerprintMs = performance.now() - at;
  if (r.resume && (!r.ckpt || r.resume.argsSig !== r.ckpt.meta.argsSig ||
      JSON.stringify(r.resume.inputs) !== JSON.stringify(r.inputs))) dropCheckpoint(job, r);
  r.storeId = job.storeId = r.resume ? r.resume.jobId : job.id;
  r.session = job.storeSession = r.resume ? r.resume.session : Store.session;
  r.path = r.resume ? Store.dirPath(r.storeId, r.session) : Store.claim(job.id);
}
// the checkpoint stays listed, for the conversion that it belongs to
function dropCheckpoint(job, r) {
  Recovery.resumable.push(r.resume);
  r.resume = job.resumeFrom = null;
  renderEarlier();
  appendLog(job, 'Source or conversion settings changed. Starting from the beginning.');
  toast('The checkpoint does not match this conversion. Starting from the beginning.');
}
function forgetStore(r) { return Store.removeJob(r.storeId, r.session !== Store.session ? r.session : undefined); }

// Time, speed and progress of a run
function runClock(job) {
  var t0 = performance.now(), lastPhase = '', rates = [];
  var hiddenAt = document.hidden ? t0 : 0, hiddenMs = 0;
  function onRunVis() {
    var now = performance.now();
    rates = [];
    if (document.hidden) { if (!hiddenAt) hiddenAt = now; }
    else if (hiddenAt) { hiddenMs += now - hiddenAt; hiddenAt = 0; }
  }
  function progress(phase, pct, ratio) {
    var now = performance.now();
    if (phase !== lastPhase || (rates.length && pct < rates[rates.length - 1].pct)) rates = [];
    lastPhase = phase;
    if (!document.hidden) rates.push({ at: now, pct: pct });
    while (rates.length > 48 || (rates.length > 2 && now - rates[0].at > 8000)) rates.shift();
    var bits = [], first = rates[0];
    if (ratio) bits.push(ratio + '% of the original');
    if (first && pct < 100 && pct > first.pct && now - first.at >= 1500) {
      bits.push(fmtDur((now - first.at) * (100 - pct) / (pct - first.pct) / 1000) + ' left');
    }
    setProgress(job, pct, phase + ' ' + pct.toFixed(1) + '%', bits);
    if (job === current) document.title = Math.floor(pct) + '% · ' + job.title + ' · Discpress';
  }
  document.addEventListener('visibilitychange', onRunVis);
  return {
    progress: progress,
    restart: function () { rates = []; },
    ms: function () { return performance.now() - t0; },
    hiddenMs: function () { return hiddenMs + (hiddenAt ? performance.now() - hiddenAt : 0); },
    stop: function () { document.removeEventListener('visibilitychange', onRunVis); }
  };
}

// Runs chdman (or the writer of another format) and keeps what it makes. True: run the job again
async function convert(job, r) {
  var spec = r.spec, phases = job.phases;
  appendLog(job, '$ ' + spec.cmdline);
  Recovery.running(job);
  if (spec.outMode === 'opfs' && spec.expected) {
    var est = await Store.estimate();
    var free = est && est.quota ? Math.max(0, est.quota - est.usage) : 0;
    if (est && est.quota && free < spec.expected * 1.05) {
      appendLog(job, 'Warning: browser storage may be too small (' + fmtBytes(free) + ' free, about ' + fmtBytes(spec.expected) + ' needed).');
      toast('Browser storage may be too small for this job (' + fmtBytes(free) + ' free).', 'err');
    }
  }
  if (job.aborted) { Recovery.running(null); endCanceled(job); return false; }
  await planRecovery(job, r);
  if (job.aborted) { Recovery.running(null); endCanceled(job); return false; }
  r.writer = spec.cisoWrite ? 'ciso-write' : spec.xisoRepack ? 'xiso-repack' : spec.cdiExtract ? 'cdi-extract' : '';
  r.saved = null; r.suspect = false; r.workerError = ''; r.redump = []; r.startOver = false;
  r.clock = runClock(job);
  phases.setupMs = performance.now() - phases.setupAt;
  delete phases.setupAt;
  startEngine(job, r);
  try {
    var res = await job.run.promise;
    recordRun(job, r, res);
    if (!(res.code === 0 ? await keepResults(job, r, res) : chdmanFailed(job, r, res))) return false;
  } catch (e) {
    runBroke(job, r, e);
  } finally {
    if (r.tuneOver) r.tuneOver();
    r.clock.stop();
    job.runBase = '';
  }
  if (r.startOver) {
    job.retryLog = job.log.slice();
    return true;
  }
  if (job.state === 'error' && engineFailure(job.errorText)) {
    // Retry once at reduced concurrency. An engine trap always starts fresh.
    if (!job.engineRetried && !job.aborted && jobs.indexOf(job) >= 0) {
      job.engineRetried = true;
      job.phases.retryReason = job.resumeFrom ? 'helper deadline, checkpoint' : 'engine failure, restart';
      job.phases.retryMs = r.clock.ms();
      appendLog(job, 'The browser\u2019s WebAssembly engine failed (' + job.errorText.split('\n')[0] + '). Converting again\u2026');
      job.retryLog = job.log.slice();
      if (!job.resumeFrom && await r.stopped(forgetStore(r))) return false;
      if (!job.aborted && jobs.indexOf(job) >= 0) return true;
    }
    if (!job.resumeFrom) forgetStore(r);
    job.errorText += '\n' + ENGINE_HINT;
  }
  job.engineRetried = false;
  refreshJob(job, true);
  return false;
}

function startEngine(job, r) {
  var spec = r.spec, phases = job.phases, customWorker = r.writer;
  var extraMsg = spec.cisoWrite ? Object.assign({ blob: job.files[0].file }, spec.cisoWrite)
    : spec.xisoRepack ? Object.assign({ blob: job.files[0].file }, spec.xisoRepack)
    : spec.cdiExtract ? Object.assign({ blob: job.files[0].file }, spec.cdiExtract)
    : null;
  job.xisoMeta = null;
  var tuneOver = r.tuneOver = r.tune ? Tuning.during() : null, binary = false, sums = customWorker ? [] : lendSums(job, spec);
  job.starting = false;
  job.run = Engine.run({
    tune: r.tune,
    onTuned: function (m) {
      phases.tuningMs = r.clock.ms();
      Tuning.adopt(Object.assign({ cap: spec.helpers }, m), phases.workload === 'general' ? presetSpeed(job) : 1);
      tuneOver();
    },
    workerType: customWorker || 'run', extraMsg: extraMsg,
    jobId: r.storeId, dirPath: r.path, args: spec.args, inputs: spec.inputs, writable: spec.writable,
    slots: spec.slots, helpers: spec.helpers, outMode: spec.outMode, outDir: r.dir, agreed: r.agreed,
    ckpt: r.ckpt, resume: !!r.resume,
    sums: sums.map(function (s) { return { file: s.file, start: s.start, end: s.end }; }),
    onSums: function (crcs) { sums.forEach(function (s, i) { giveChecksum(s.sum, crcs && crcs[i]); }); },
    outputBudget: memoryNeed(Object.assign({}, spec, { outMode: 'mem' })),
    // tests: 'one' or 'all' helpers fail on the first run, 'always' (all) on every run
    debugFail: DEBUG.failHelpers === 'hash' ? null : DEBUG.failHelpers === 'always' ? 'all' : job.engineRetried ? null : DEBUG.failHelpers,
    // a second try after an engine failure does everything the plain way, in as few places as it can
    plain: !!job.engineRetried,
    onLine: function (s, t) {
      var rm = job.kind === 'chd' && job.action === 'verify' && /^Redump:\s+(\d+)\s+([0-9a-fA-F]{8})\s+(.+)$/.exec(t);
      if (rm) { r.redump.push({ size: +rm[1], crc: rm[2].toUpperCase(), name: rm[3].trim() }); return; }
      appendLog(job, t);
      var fm = /final ratio = ([\d.]+)%/.exec(t);
      if (fm) setProgress(job, 100, 'Finishing…', [fm[1] + '% of the original']);
    },
    onBinProgress: function (m) {
      var pct = Math.max(0, Math.min(100, m.done || 0));
      binary = true;
      if (!customWorker && m.phase === 5) { setProgress(job, 100, 'Finishing…'); return; }
      var phase = spec.xisoRepack ? 'Repacking XISO' : spec.cdiExtract ? 'Extracting .cdi' :
        !customWorker && m.phase === 2 ? 'Examining parent' : 'Compressing';
      r.clock.progress(phase, pct, m.ratio > 0 && !spec.cdiExtract ? m.ratio.toFixed(1) : '');
    },
    onCkpt: function (m) {
      job.ckptPct = m.pct;
      r.saved = {
        jobId: r.storeId, session: r.session, title: job.title, outName: r.base + '.chd',
        pct: m.pct, nextHunk: m.nextHunk, hunkCount: m.hunkCount, inputs: r.inputs,
        argsSig: r.ckpt ? r.ckpt.meta.argsSig : '', ts: Date.now()
      };
      Recovery.checkpoint(r.saved, r.session);
    },
    onResumed: function (m) {
      job.resumedAt = m.pct;
      r.saved = r.resume;
      r.clock.restart();
      appendLog(job, 'Resumed from checkpoint at ' + m.pct.toFixed(1) + '% (hunk ' + m.nextHunk + ' of ' + m.hunkCount + ').');
      setProgress(job, m.pct, 'Resuming ' + m.pct.toFixed(1) + '%');
    },
    onProgress: function (t) {
      if (stalledProgress(t)) { if (!job.stalled) { job.stalled = true; job.run.cancel(); } return; }
      var m = /^\s*([A-Za-z][A-Za-z ]*?),\s*([\d.]+)% complete(?:.*ratio=([\d.]+)%)?/.exec(t);
      if (!m) return;
      if (!binary || !/^(Compressing|Examining parent)$/i.test(m[1])) r.clock.progress(m[1], parseFloat(m[2]), m[3]);
    },
    onNotice: function (m) {
      if (m.level !== 'debug') appendLog(job, m.message);
      if (m.level === 'error') { toast(m.message, 'err'); r.workerError = r.workerError || m.message; }
      if (/^A helper thread stopped/.test(m.message)) {
        job.helperStopped = true;
        if (!/no result after a second deadline/.test(m.message)) r.suspect = true;
      }
    },
    onStall: function (text) { setProgress(job, null, text); },
    onScan: function (f) { setProgress(job, null, 'Reading the ECM image\u2026 ' + Math.floor(f * 100) + '%'); },
    onStorage: storageGuard(job, spec.outMode, memoryNeed(Object.assign({}, spec, { outMode: 'mem' })))
  });
}
function recordRun(job, r, res) {
  var phases = job.phases;
  job.elapsed = r.clock.ms();
  phases.hiddenMs = r.clock.hiddenMs();
  phases.identQueueMs = job.selectionMs;
  phases.identMs = job.identMs;
  phases.worker = res.metrics;
  phases.heapBytes = res.memBytes;
  phases.warmBytes = Engine.pooledBytes();
  phases.storage = job.storage;
  phases.helpers = r.spec.helpers;
  phases.cap = Tuning.cap;
  phases.selection = settings.threads !== 'auto' ? 'manual' : Tuning.result ? 'measured' : 'provisional'; // (measured: maybe by this run)
  phases.helperReplay = !!job.helperStopped;
  lastConversion = phases;
  if (res.error) appendLog(job, res.error);
}
// chdman is done: checks and names the results, stores them, and verifies the CHD if asked to. False: the
// job was canceled or removed meanwhile
async function keepResults(job, r, res) {
  var spec = r.spec, runDir = r.dir, runRootDir = r.rootDir, runSegs = r.segs;
  if (job.kind === 'chd' && job.action === 'verify') {
    job.unverified = verificationGap(job.log);
    if (r.redump.length) await applyRedumpOutputs(job, r.redump);
    else await redumpCheck(job);
  }
  if (job.aborted || jobs.indexOf(job) < 0) { Recovery.running(null); job.resumeFrom = null; forgetStore(r); endCanceled(job); return false; }
  job.state = 'done'; // (from here on it's too late for Cancel, see cancelJob: only removing the job ends it)
  job.resumeFrom = null;
  job.folderName = spec.outMode === 'stream' && runDir ? (runSegs.length ? runRootDir.name + '/' + runSegs.join('/') : runDir.name) : '';
  job.outputs = (res.outputs || []).filter(function (o) { return o.name; }).sort(function (a, b) {
    var ea = /\.(cue|gdi|toc)$/i.test(a.name) ? 0 : 1, eb = /\.(cue|gdi|toc)$/i.test(b.name) ? 0 : 1;
    return ea - eb || a.name.localeCompare(b.name, undefined, { numeric: true });
  });
  job.outputs.forEach(function (o) {
    if (o.kind === 'disk') { o.dir = runDir; o.rootDir = runRootDir; o.segs = runSegs; }
    if (o.kind === 'opfs') {
      o.storeJobId = r.storeId;
      if (r.session !== Store.session) o.session = r.session;
    }
  });
  job.xisoMeta = res.xisoMeta || null;
  if (job.kind === 'chd' && job.action === 'info') job.lastInfo = parseInfo(job.log);
  if (!r.writer && (job.kind === 'create' || job.action === 'repair') && job.sbi) await addSbi(job, spec, runDir, r.base, r.agreed);
  if (job.aborted || jobs.indexOf(job) < 0) { Recovery.running(null); return false; }
  if (job.identState === 'done') renameOutputs(job); // the checksum finished while converting
  if (spec.outMode === 'stream' && runRootDir) await autoWriteM3u(job, runRootDir);
  // done (a reload from now on loses nothing that ran: the results are recorded instead)
  Recovery.running(null);
  var published = await publishOutputs(job, res);
  if (job.aborted || jobs.indexOf(job) < 0) return false;
  if (published && r.ckpt) await Store.clearCheckpoint(r.storeId, r.session);
  if (job.kind === 'create' || job.action === 'repair') await verifyNewOutput(job);
  // During multi-job batches, prune finished zip OPFS staging if free space gets tight (< 2 GiB)
  if (queue.length > 0 && job.files.some(function (f) { return f.file && f.file.unzipDir; })) {
    var est2 = await Store.estimate();
    if (est2 && est2.quota && (est2.quota - est2.usage) < 2 * 1073741824) {
      job.files.forEach(function (f) { if (f.file && f.file.unzipDir) delete f.file.unzipDir; });
      if (job.descFile && job.descFile.unzipDir) delete job.descFile.unzipDir;
      if (job.subFile && job.subFile.unzipDir) delete job.subFile.unzipDir;
      job.zipPruned = true;
      Unzip.prune();
    }
  }
  return true;
}
// chdman ended with an error: what to tell the user. False: nothing more to do
function chdmanFailed(job, r, res) {
  job.state = 'error';
  if (res.readFail) { job.resumeFrom = null; job.errorText = readFailHint(res.error); Recovery.failed(r, true); refreshJob(job, true); return false; }
  // (a helper that stopped, whose work the others did, isn't why)
  var errs = job.log.filter(function (l) { return /error|failed|invalid|unsupported|missing|not /i.test(l) && !/^\$ |^A helper thread stopped/.test(l); });
  job.errorText = errs.slice(-3).join('\n') || res.error || 'chdman exited with code ' + res.code;
  if (engineFailure(res.error)) job.errorText = res.error; // the job worker's WebAssembly trapped
  // the worker's own report (a damaged compressed ISO, an unreadable input, full storage) explains chdman's error best
  if (r.workerError && job.errorText.indexOf(r.workerError) < 0) job.errorText = r.workerError + '\n' + job.errorText;
  if (job.kind === 'chd' && job.action === 'verify') job.errorText = 'Verification failed. ' + job.errorText;
  if (res.prefixKept && r.saved) {
    job.resumeFrom = r.saved;
    job.errorText += ' The previous checkpoint is still available. Free some space before retrying.';
    Recovery.failed(r, false);
  } else {
    job.resumeFrom = null;
    Recovery.failed(r, !engineFailure(job.errorText));
  }
  return true;
}
// the run was canceled, or its worker or storage failed
function runBroke(job, r, e) {
  if (e.canceled || e.changed) Recovery.running(null);
  r.startOver = !!(e.changed && !Recovery.leaving && r.resume && !job.aborted && jobs.indexOf(job) >= 0);
  if (r.startOver) dropCheckpoint(job, r);
  else if (e.canceled && job.stalled) { job.state = 'error'; job.errorText = STALLED; }
  else if (e.canceled && job.storageRefused) { job.state = 'error'; job.errorText = 'The browser\u2019s storage wasn\u2019t available for this job, so it stopped rather than keep its results in memory. Try again in a moment.'; }
  else if (e.canceled) { job.state = 'canceled'; }
  else { job.state = 'error'; job.errorText = readFailHint(e.message); appendLog(job, e.message); }
  // Only a missed deadline leaves the coordinator's last flushed prefix trusted.
  if (r.startOver) { /* the checkpoint keeps its files */ }
  else if (!e.canceled && !r.suspect && r.saved && /^Multi-core compression failed \(no result/.test(e.message)) {
    job.resumeFrom = r.saved;
    Recovery.failed(r, false);
  } else {
    r.saved = job.resumeFrom = null;
    if (e.canceled) forgetStore(r);
    else Recovery.failed(r, !engineFailure(job.errorText));
  }
}

// Results kept in memory (no private storage: a page opened as a file in Chrome or Edge, an older
// browser, or the setting) can be more than a page can hold, and a page that runs out of memory is
// closed with everything in it. A job whose results could be that large asks first.
// memoryNeed: about how much a run keeps in memory (its results, at most the size of what it reads,
// and copies of inputs chdman changes in place); confirmMemory: true to go on
function memoryNeed(spec) {
  if (spec.outMode !== 'mem' || spec.rename) return 0;
  var n = spec.slots ? spec.expected || 0 : 0;
  (spec.writable || []).forEach(function (w) { n += w.blob.size; });
  return n;
}
// Reserve the coordinator, codec heaps, reorder buffers and recovery log.
function memoryReserve(helpers, bytes, mode) {
  var held = (jobs || []).reduce(function (sum, job) {
    return sum + (job.outputs || []).reduce(function (n, o) { return n + (o.kind === 'blob' && !o.input ? o.size : 0); }, 0);
  }, 0);
  return held + ((64 + 24 * helpers + Math.min(16, 2 * helpers) + (mode === 'stream' ? 64 : 0)) * 1048576) +
    Math.ceil(bytes / 2048) * 32;
}
function memoryLimit() { return DEBUG.memMax || device.budget * 1048576; }
function confirmMemory(bytes) {
  if (!bytes) return true;
  bytes += memoryReserve(threadCount(), bytes, 'mem');
  if (bytes + Engine.pooledBytes() > memoryLimit()) Engine.reapPools();
  if (bytes <= memoryLimit()) return true;
  return confirm('This browser keeps results in memory here, and this one could take about ' + fmtBytes(bytes) +
    ': more than the page may be able to hold. If the browser closes the page, the work is lost.\n\n' +
    keepResultsAdvice() + '\n\nConvert anyway?');
}

// Verify for a finished CHD: chdman verify reads it back (helper workers decompress, as for Verify on a
// .chd) and checks the data's SHA-1 against the one recorded from the input while it was made.
// Runs from the card's button, after every conversion with the setting, and by itself after a conversion
// during which a helper failed. job.verify: {state: 'running' | 'ok' | 'failed', pct, text}
async function verifyNewOutput(job) {
  if (!settings.verifyAfter && !job.helperStopped && !job.engineRetried) return;
  if (!job.outputs.some(function (o) { return /\.chd$/i.test(o.name); })) return;
  job.verifyWhy = settings.verifyAfter ? '' : 'A helper thread failed during the conversion, so the CHD was checked.';
  var start = performance.now();
  await verifyResult(job);
  if (job.phases) job.phases.verifyMs = performance.now() - start;
}
function verificationGap(lines) {
  if (lines.some(function (l) { return /Raw SHA1 verification successful/i.test(l); })) return '';
  return 'Verification unavailable. ' + (lines.some(function (l) { return /CHD is uncompressed/i.test(l); })
    ? 'Uncompressed CHDs have no stored data checksum.' : 'No stored SHA-1 comparison was completed.');
}
async function checkedOutput(out, file) {
  if (!/\.chd$/i.test(out.name)) return file;
  if (!out.header) throw new Error('The original CHD header is unavailable.');
  var now = new Uint8Array(await file.slice(0, out.header.length).arrayBuffer());
  if (file.size !== out.size || now.length !== out.header.length || out.header.some(function (b, i) { return b !== now[i]; })) {
    throw new Error('The saved file changed since conversion. Add it again to check it separately.');
  }
  return file;
}
async function verifyResult(job) {
  var out = job.outputs.find(function (o) { return /\.chd$/i.test(o.name); });
  if (!out || (job.verify && job.verify.state === 'running')) return;
  // (the job may be reset, removed or run again meanwhile: the verdict is then this one's no more)
  var v = job.verify = { state: 'running', pct: 0 }, verdict;
  refreshJob(job, true);
  var lines = [], vRedump = [], file;
  try {
    // (in the folder it was written to, or saved handle after OPFS reclaim, even if another folder was picked since)
    file = out.kind === 'disk' ? await checkedOutput(out, await (await (out.dir || outDir).getFileHandle(out.name)).getFile())
      : await outputFile(job, out, true);
    if (job.verify !== v) return;
    var vArgs = ['verify', '-i', '/in/' + out.name].concat(/^(cd|gdrom|dvd)$/.test(job.disc || '') ? ['--redump'] : []);
    v.run = Engine.run({
      jobId: job.id + '-verify', args: vArgs, inputs: [{ name: out.name, blob: file }], writable: [],
      slots: 0, helpers: readHelpers(), outMode: 'mem',
      onLine: function (s, t) {
        var rm = /^Redump:\s+(\d+)\s+([0-9a-fA-F]{8})\s+(.+)$/.exec(t);
        if (rm) { vRedump.push({ size: +rm[1], crc: rm[2].toUpperCase(), name: rm[3].trim() }); return; }
        lines.push(t);
      },
      onProgress: function (t) {
        var m = /([\d.]+)% complete/.exec(t);
        if (!m || job.verify !== v) return;
        v.pct = parseFloat(m[1]);
        var n = job.ui && job.ui.verifyText;
        if (n) n.textContent = 'Verifying\u2026 ' + Math.floor(v.pct) + '%';
      },
      onNotice: function (m) { if (m.level === 'error') lines.push(m.message); }
    });
    var res = await v.run.promise;
    var why = lines.filter(function (l) { return /error|failed|mismatch|invalid|incorrect/i.test(l); }).slice(-2).join(' ');
    var gap = verificationGap(lines);
    verdict = res.code !== 0 ? { state: 'failed', text: why || res.error || 'chdman exited with code ' + res.code }
      : gap ? { state: 'unavailable', text: gap } : { state: 'ok' };
    if (res.code === 0 && vRedump.length && job.verify === v) await applyRedumpOutputs(job, vRedump);
  } catch (e) {
    verdict = e.canceled ? null : { state: 'unavailable', text: 'Verification unavailable. ' + e.message };
  }
  if (job.verify !== v) return;
  job.verify = verdict;
  appendLog(job, verdict && verdict.state === 'unavailable' ? verdict.text : job.verify ? (job.verify.state === 'ok' ? 'Verified: ' + VERIFIED_TEXT.charAt(0).toLowerCase() + VERIFIED_TEXT.slice(1) : 'Verification failed: ' + job.verify.text) : 'Verification canceled.');
  if (jobs.indexOf(job) >= 0) refreshJob(job, true);
}
// what Verify checks. Not that the files it was made from were good: only Redump's or a DAT's checksums say so
var VERIFIED_TEXT = 'The CHD is intact: its contents match the checksum recorded during the conversion.';
function verifyRow(job) {
  var v = job.verify, row = el('div', { class: 'row verify-row' });
  if (!v) {
    row.append(el('button', { class: 'btn sm', onclick: function () { verifyResult(job); } }, icon('i-check'), 'Verify'),
      el('span', { class: 'small muted' }, 'Read the CHD back to check for errors.'));
    return row;
  }
  if (v.state === 'running') {
    job.ui.verifyText = el('span', { class: 'small muted', role: 'status' }, 'Verifying\u2026 ' + Math.floor(v.pct || 0) + '%');
    row.append(job.ui.verifyText, el('button', { class: 'btn sm', onclick: function () { if (v.run) v.run.cancel(); } }, 'Stop'));
    return row;
  }
  if (v.state === 'unavailable') return el('div', { class: 'note warn verify-note' }, v.text);
  if (v.state === 'ok') return el('div', { class: 'note ok verify-note' }, el('b', null, '\u2713 Verified. '), VERIFIED_TEXT + (job.verifyWhy ? ' ' + job.verifyWhy : ''));
  return el('div', { class: 'note err verify-note' }, el('b', null, 'Verification failed. '), v.text + ' Don\u2019t keep this CHD: convert the disc again' + (job.helperStopped || job.verifyWhy ? ', in an up-to-date browser.' : '.'));
}

// WebAssembly traps, which the conversion itself can't cause: some browsers' compilers (the optimizing tier
// of some Safari versions) miscompile now and then (docs/ios/README.md)
function engineFailure(text) { return /out of bounds memory access|memory access out of bounds|Multi-core compression failed/i.test(text || ''); }
var ENGINE_HINT = isIOS ? 'This is a fault in the browser engine of this iOS version, not in your files. Update iOS (Settings \u2192 General \u2192 Software Update), then try again.'
  : isWebKit ? 'This is a fault in this version of Safari, not in your files. Update Safari (or macOS), or convert in Chrome, Edge or Firefox.'
  : 'This is a fault in the browser, not in your files. Update the browser, or convert in another one.';

// the job's .sbi file, as a result named after its CHD: written into the folder with the CHD, or
// given as the user's own file (nothing to store)
/* ---------- LibCrypt data from a CloneCD .sub ----------
   A CloneCD .sub holds 96 bytes of subchannel per sector of the .img, P to W in 12-byte blocks. A PS1
   disc's LibCrypt sectors carry Q subchannel with a deliberately wrong CRC; an .sbi lists them for
   emulators: "SBI\0", then per sector its absolute time (BCD minutes, seconds, frames: the .img's
   sector n is at n + 150), type 1 and the 10 bytes of Q without the CRC (DuckStation's LoadSBI). */
var SUB_MAX_BAD = 200; // more than LibCrypt ever uses: a damaged .sub, not a protection
// an .sbi or .lsd paired by name with a disc that turns out not to be a PlayStation one: LibCrypt data
// belongs to PS1 discs only, so it isn't saved with this CHD, and waits for another disc of its name
function detachSbi(job) {
  if (!job.sbi || job.sbi.fromSub || !job.ident || !job.ident.sys || job.ident.sys === 'ps1' || job.ident.sys === 'pc') return;
  if (job.state === 'running' || job.state === 'done') return;
  job.sbiDetached = job.sbi.name;
  if (job.sbi.entry) looseSbi.push(job.sbi.entry);
  job.sbi = null;
}
function scanSub(job) {
  if ((!job.subFile && !job.mdfSub) || job.subScan || (job.sbi && !job.sbi.fromSub) || !job.ident || job.ident.sys !== 'ps1') return;
  job.subScanning = true;
  var srcLabel = job.mdfSub ? '.mdf subchannel' : '.sub file';
  var scanP = job.mdfSub ? sbiFromMdf(job.mdfSub) : sbiFromSub(job.subFile);
  job.subScan = scanP.then(function (r) {
    job.subScanning = false;
    if (jobs.indexOf(job) < 0) return;
    if (r.bad > SUB_MAX_BAD) job.subNote = 'The ' + srcLabel + ' has ' + r.bad.toLocaleString('en-US') + ' sectors whose subchannel data is damaged, far more than LibCrypt protection uses, so no .sbi file is made from it.';
    else if (r.sbi && !job.sbi) job.sbi = { file: new File([r.sbi], stem(job.descName || job.title) + '.sbi'), name: stem(job.descName || job.title) + '.sbi', fromSub: true, count: r.bad };
    if (job.ui && job.state !== 'running') refreshJob(job, true);
  }, function (e) {
    job.subScanning = false;
    appendLog(job, 'The ' + srcLabel + ' could not be read: ' + e.message);
    if (job.ui && job.state !== 'running') refreshJob(job, true);
  });
}
async function sbiFromMdf(m) {
  var entries = [], bad = 0, bcd = function (v) { return ((v / 10) | 0) * 16 + v % 10; };
  var qbuf = new Uint8Array(12), chunkSecs = 2048;
  for (var s0 = 0; s0 < m.count; s0 += chunkSecs) {
    var cnt = Math.min(chunkSecs, m.count - s0);
    var b = await readBytes(m.file, m.offset + s0 * m.stride, m.offset + (s0 + cnt) * m.stride);
    for (var i = 0; i < cnt; i++) {
      var o = i * m.stride + m.dataSize;
      if (o + 96 > b.length) break;
      var any = 0;
      for (var byteIdx = 0; byteIdx < 12; byteIdx++) {
        var val = 0, baseO = o + byteIdx * 8;
        for (var bit = 0; bit < 8; bit++) val = (val << 1) | ((b[baseO + bit] >> 6) & 1);
        qbuf[byteIdx] = val;
        any |= val;
      }
      if (!any || subCrc(qbuf, 0) === ((qbuf[10] << 8) | qbuf[11])) continue;
      bad++;
      if (bad > SUB_MAX_BAD) return { bad: bad };
      var lba = s0 + i + 150, e = new Uint8Array(14);
      e[0] = bcd(Math.floor(lba / 4500)); e[1] = bcd(Math.floor(lba / 75) % 60); e[2] = bcd(lba % 75); e[3] = 1;
      e.set(qbuf.subarray(0, 10), 4);
      entries.push(e);
    }
  }
  if (!entries.length) return { bad: 0 };
  var out = new Uint8Array(4 + 14 * entries.length);
  out.set([83, 66, 73, 0]);
  entries.forEach(function (e, i) { out.set(e, 4 + 14 * i); });
  return { bad: bad, sbi: out };
}
function subCrc(b, o) {
  var c = 0;
  for (var i = 0; i < 10; i++) {
    c ^= b[o + i] << 8;
    for (var k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
  }
  return ~c & 0xffff;
}
async function sbiFromSub(file) {
  var n = Math.floor(file.size / 96), step = 96 * 43690, entries = [], bad = 0, bcd = function (v) { return ((v / 10) | 0) * 16 + v % 10; };
  var qbuf = new Uint8Array(12);
  // auto-detect CloneCD/DIC planar layout (Q at bytes 12..23) vs redumper/MMC bit-interleaved layout (Q in bit 6 of all 96 bytes)
  function extractQInterleaved(b, o, dst) {
    var any = 0;
    for (var byteIdx = 0; byteIdx < 12; byteIdx++) {
      var val = 0, base = o + byteIdx * 8;
      for (var bit = 0; bit < 8; bit++) val = (val << 1) | ((b[base + bit] >> 6) & 1);
      dst[byteIdx] = val;
      any |= val;
    }
    return any;
  }
  var interleaved = false;
  if (n > 0) {
    var probe = new Uint8Array(await file.slice(0, Math.min(n, 64) * 96).arrayBuffer());
    var planarOk = 0, interOk = 0;
    for (var po = 0; po + 96 <= probe.length; po += 96) {
      var pq = po + 12, pAny = 0;
      for (var pz = 0; pz < 12; pz++) pAny |= probe[pq + pz];
      if (pAny && subCrc(probe, pq) === ((probe[pq + 10] << 8) | probe[pq + 11])) planarOk++;
      if (extractQInterleaved(probe, po, qbuf) && subCrc(qbuf, 0) === ((qbuf[10] << 8) | qbuf[11])) interOk++;
    }
    interleaved = interOk > planarOk || (interOk === 0 && planarOk === 0 && /\.subcode$/i.test(file.name || ''));
  }
  for (var pos = 0; pos < n * 96; pos += step) {
    var b = await readBytes(file, pos, Math.min(n * 96, pos + step));
    for (var o = 0; o + 96 <= b.length; o += 96) {
      var src, q;
      if (interleaved) {
        if (!extractQInterleaved(b, o, qbuf)) continue;
        src = qbuf; q = 0;
      } else {
        src = b; q = o + 12;
        var any = 0;
        for (var z = 0; z < 12; z++) any |= b[q + z];
        if (!any) continue; // no subchannel read for this sector
      }
      if (subCrc(src, q) === ((src[q + 10] << 8) | src[q + 11])) continue;
      bad++;
      if (bad > SUB_MAX_BAD) return { bad: bad };
      var lba = (pos + o) / 96 + 150, e = new Uint8Array(14);
      e[0] = bcd(Math.floor(lba / 4500)); e[1] = bcd(Math.floor(lba / 75) % 60); e[2] = bcd(lba % 75); e[3] = 1;
      e.set(src.subarray(q, q + 10), 4);
      entries.push(e);
    }
  }
  if (!entries.length) return { bad: 0 };
  var out = new Uint8Array(4 + 14 * entries.length);
  out.set([83, 66, 73, 0]);
  entries.forEach(function (e, i) { out.set(e, 4 + 14 * i); });
  return { bad: bad, sbi: out };
}

async function addSbi(job, spec, runDir, runBase, agreed) {
  var dir = runDir || outDir;
  var nm = (runBase || outBase(job)) + '.' + (job.sbi.ext || 'sbi'), f = job.sbi.file;
  if (spec.outMode === 'stream' && dir) {
    try {
      if (!(await confirmReplace(dir, [nm], agreed))) return;
      var w = await (await dir.getFileHandle(nm, { create: true })).createWritable();
      await f.stream().pipeTo(w);
      job.outputs.push({ name: nm, size: f.size, kind: 'disk', dir: dir });
    } catch (e) { appendLog(job, 'The .sbi file could not be written into the folder: ' + e.message); toast('The .sbi file could not be written into the folder.', 'err'); }
  } else {
    job.outputs.push({ name: nm, size: f.size, kind: 'blob', blob: f, input: true });
  }
}

/* ---------- DAT files ----------
   Kept in private storage (chdman-dats/<id>.json), else for this visit. A disc being converted is
   checked once identified (its files, by size and CRC-32; checksums already computed are reused); a
   CHD after Verify, from the files Redump's layout gives back (redumpCheck). Every track matching a
   game names the results after it, as identification does. */
async function loadDat(file) {
  if (file.size > 256 << 20) return null;
  var stop = false, canceled = function () { return stop; };
  var cancel = el('button', { class: 'btn sm', onclick: function () { stop = true; cancel.disabled = true; } }, 'Cancel import');
  var status = el('div', { class: 'row note' }, el('span', { role: 'status' }, 'Reading ' + file.name), cancel);
  if (file.size > 131072) {
    if ($('#settings').open) $('#datBox').append(status);
    else $('#jobs').before(status);
  }
  try {
    var text;
    try { text = await file.text(); } catch (e) { return null; }
    if (stop) return false;
    var dat = await parseDat(text, canceled);
    if (stop) return false;
    if (!dat) return null;
    if (!dat.meta.name) dat.meta.name = stem(file.name);
    var old = await Dats.add(dat, canceled);
    if (stop) return false;
    if (old) DatStore.remove(old.id);
    DatStore.save(dat);
    return dat.meta;
  } finally { status.remove(); }
}
var DatStore = {
  dir: async function () { return (await navigator.storage.getDirectory()).getDirectoryHandle('chdman-dats', { create: true }); },
  save: async function (dat) {
    await Store.ready;
    if (!Store.available) return;
    try {
      // Preserve the existing JSON format without a second catalog-sized object graph.
      var parts = ['{"meta":', JSON.stringify(dat.meta), ',"games":['];
      var deadline = performance.now() + 7;
      for (var i = 0; i < dat.games.length; i += 512) {
        var batch = dat.games.slice(i, i + 512).map(function (g) {
          return [g.name, g.roms.map(function (r) { return [r.name, r.size, r.crc]; })];
        });
        if (i) parts.push(',');
        parts.push(JSON.stringify(batch).slice(1, -1));
        if (performance.now() >= deadline) {
          await yieldMain();
          deadline = performance.now() + 7;
        }
      }
      parts.push(']}');
      if (!Dats.data.has(dat.meta.id)) return;
      var w = await (await (await this.dir()).getFileHandle(dat.meta.id + '.json', { create: true })).createWritable();
      await w.write(new Blob(parts));
      await w.close();
      if (!Dats.data.has(dat.meta.id)) { await this.remove(dat.meta.id); return; }
      dat.meta.kept = true;
    } catch (e) { /* kept for this visit */ }
  },
  remove: async function (id) {
    try { await (await this.dir()).removeEntry(id + '.json'); } catch (e) { /* not kept */ }
  },
  load: async function () {
    if (!Store.available) return;
    try {
      var dir = await this.dir();
      for await (var h of dir.values()) {
        try {
          var d = JSON.parse(await (await h.getFile()).text());
          d.meta.kept = true;
          var deadline = performance.now() + 7;
          for (var i = 0; i < d.games.length; i++) {
            var g = d.games[i];
            d.games[i] = { name: g[0], roms: g[1].map(function (r) { return { name: r[0], size: r[1], crc: r[2] }; }) };
            if (!(i % 256) && performance.now() >= deadline) {
              await yieldMain();
              deadline = performance.now() + 7;
            }
          }
          await Dats.add(d, null, true);
        } catch (e) { /* a damaged one is skipped */ }
      }
    } catch (e) { /* none */ }
    renderDatList();
    if (Dats.list.length) datRecheck();
  }
};
// a job's files with what to checksum: [{file, start, end, size, how}]
function datItems(job) {
  var items = [];
  if (job.src === 'cue' && job.descText && job.files.length === 1 && !job.files[0].ecm) {
    var m = discModel(job), f0 = job.files[0].file;
    if (m && m.tracks.length > 1) {
      trackRanges(m.tracks.map(function (t, idx) {
        return { mode: t.mode, at: idx === 0 ? 0 : (0 in t.index ? t.index[0] : (t.index[1] || 0)) };
      }), f0.size).forEach(function (r) {
        var st = r.start, en = r.end;
        if (en > st) items.push({ file: f0, start: st, end: en, size: en - st, how: '' });
      });
    }
  } else if (job.src === 'pbp' && job.files[0] && job.files[0].pbp && job.files[0].pbp.list && job.files[0].pbp.list.length > 1) {
    var pf = job.files[0], pm = pf.pbp, pl = pm.list, base0 = pm.base || 0, totB = pm.sectors * 2352;
    var pstarts = pl.map(function (t, idx) {
      var fr = idx === 0 ? 0 : Math.max(0, (t.pregap < t.start ? t.pregap : t.start) - base0);
      return fr * 2352;
    });
    pl.forEach(function (t, idx) {
      var st = pstarts[idx], en = idx + 1 < pstarts.length ? pstarts[idx + 1] : totB;
      if (en > st) items.push({ file: pf.file, start: st, end: en, size: en - st, how: 'pbp@' + pm.at + ':' + pm.sectors });
    });
  }
  var splitCount = items.length;
  job.files.forEach(function (f) {
    if (f.ecm) { if (f.imageSize) items.push({ file: f.file, start: 0, end: f.imageSize, size: f.imageSize, how: 'ecm' }); }
    else if (f.pbp) items.push({ file: f.file, start: 0, end: f.pbp.sectors * 2352, size: f.pbp.sectors * 2352, how: 'pbp@' + f.pbp.at + ':' + f.pbp.sectors });
    else if (job.src === 'cso') { if (job.isoSize) items.push({ file: f.file, start: 0, end: job.isoSize, size: job.isoSize, how: 'ciso' }); }
    else items.push({ file: f.file, start: 0, end: f.file.size, size: f.file.size, how: '' });
  });
  if (splitCount) items[splitCount].merged = true;
  if (job.descFile) items.push({ descriptor: true, file: job.descFile, start: 0, end: job.descFile.size, size: job.descFile.size, how: '' });
  return items;
}
// identifying: its checksums may come from the conversion
async function datCheck(job, identifying) {
  if (!Dats.list.length || job.kind !== 'create' || job.invalid || job.missing.length || job.needCue) return;
  var all = datItems(job), items = all.filter(function (it) { return Dats.size(it.size).length; });
  if (!items.length) {
    datApply(job, { none: true });
    return;
  }
  job.datState = 'checking';
  if (job.ui && job.state !== 'running') renderNotes(job);
  var total = items.reduce(function (n, it) { return n + it.size; }, 0), before = 0;
  try {
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      it.crc = await crcCached(it.file, it.start || 0, it.end != null ? it.end : it.size, function (p) {
        var n = job.ui && job.ui.datLine;
        if (n) n.textContent = 'Checking against your DAT files\u2026 ' + Math.round(100 * (before + p * it.size) / total) + '%';
      }, it.how, identifying && job);
      before += it.size;
    }
  } catch (e) {
    job.datState = null;
    appendLog(job, 'Could not check against the DAT files: ' + e.message);
    if (job.ui && job.state !== 'running') renderNotes(job);
    return;
  }
  job.datState = null;
  if (jobs.indexOf(job) < 0) return;
  // Sizes absent from the index still count. Whole-image and split layouts are alternatives.
  var match = datMatch(all.filter(function (it) { return !it.merged; }));
  if (!match.full && all.some(function (it) { return it.merged; })) {
    var merged = datMatch(all.filter(function (it) { return it.merged || it.descriptor; }));
    if (merged.full || match.none) match = merged;
  }
  datApply(job, match);
}
// the result of a DAT check: a full match names the disc after the DAT's game; removing DATs restores prior identification
function datApply(job, res) {
  job.dat = res;
  if (res && res.full) {
    job.restoreName = false;
    if (job.baseIdent === undefined) job.baseIdent = job.ident;
    var id = job.baseIdent || job.ident || {};
    job.ident = Object.assign({}, id, { name: res.game, method: 'dat', entry: id.entry ? Object.assign({}, id.entry, { alternatives: null, name: res.game }) : null });
    applyIdent(job, job.kind === 'chd' && job.action === 'verify');
    if (job.state === 'done') renameOutputs(job);
  } else if (job.baseIdent !== undefined) {
    job.ident = job.baseIdent;
    delete job.baseIdent;
    job.restoreName = job.state === 'done' || job.state === 'running';
    if (!job.outEdited && job.state !== 'running' && job.state !== 'done') {
      job.opts.out = desiredOutName(job) || job.title;
    }
  }
  if (job.ui) refreshJob(job, job.state !== 'running' && job.state !== 'queued');
}
// after DATs were added or removed: every job again
var datChain = Promise.resolve();
function datRecheck() {
  jobs.forEach(function (job) {
    if (job.kind === 'chd') {
      if (job.redumpFiles) datApply(job, Dats.list.length ? datMatch(job.redumpFiles) : null);
      return;
    }
    if (job.identState !== 'done') return; // checked when identified
    if (!Dats.list.length) { datApply(job, null); return; }
    job.dat = null;
    if (job.ui) renderNotes(job);
    // (one job's failure doesn't stop the others' checks)
    datChain = datChain.then(function () { return datCheck(job); }).catch(function (e) { appendLog(job, 'Could not check against the DAT files: ' + (e && e.message || e)); });
  });
}
function datNote(job) {
  job.ui.datLine = null;
  if (job.datState === 'checking') {
    var n = el('div', { class: 'note dat-note' }, 'Checking against your DAT files\u2026');
    job.ui.datLine = n;
    return n;
  }
  var d = job.dat;
  if (!d || !Dats.list.length) return null;
  if (d.none) return el('div', { class: 'note dat-note' }, 'Not in your DAT files.');
  var where = ' \u201c' + d.game + '\u201d in ' + d.dat.name;
  if (d.full) {
    return el('div', { class: 'note ok dat-note' }, el('b', null, '\u2713 Verified with your DAT file. '),
      (d.total === 1 ? 'It matches' : 'All ' + d.total + ' tracks match') + where + '.' + (d.descDiffers ? ' The cue sheet differs from the DAT\u2019s, which doesn\u2019t change the disc.' : ''));
  }
  return el('div', { class: 'note warn dat-note' }, el('b', null, 'Partly matches your DAT file. '),
    d.matched + ' of ' + d.total + ' tracks match' + where + (d.missing.length ? '. Not matched: ' + d.missing.slice(0, 3).join(', ') + (d.missing.length > 3 ? ' and ' + (d.missing.length - 3) + ' more' : '') : '. The track count or order differs') + '.');
}
function renderDatList() {
  var ul = $('#datList');
  if (!ul) return;
  ul.replaceChildren();
  Dats.list.forEach(function (d) {
    ul.append(el('li', null, el('span', null, d.name), el('small', null, d.games.toLocaleString('en-US') + ' games' + (d.version ? ' \u00b7 ' + d.version : '') + (d.kept ? '' : ' \u00b7 this visit only')),
      el('button', { class: 'icon-btn', 'aria-label': 'Remove ' + d.name, onclick: function () { Dats.remove(d.id); DatStore.remove(d.id); renderDatList(); datRecheck(); } }, icon('i-x'))));
  });
  $('#datEmpty').hidden = Dats.list.length > 0;
}

/* ---------- comparing a CHD with Redump ---------- */
// After a successful verify: extract with Redump's layout into checksums only (the worker's 'crc'
// output, no files), and look the files up in the database by size and CRC-32. The database lists
// one file per disc: the ISO, the only .bin, or the main data track's.
async function applyRedumpOutputs(job, outputs) {
  await GameDB.ready();
  if (job.aborted || jobs.indexOf(job) < 0) return;
  job.redumpFiles = (outputs || []).filter(function (o) { return o.crc; }).map(function (o) { return { name: o.name, size: o.size, crc: o.crc }; });
  var files = job.redumpFiles.filter(function (o) { return !/\.cue$/i.test(o.name); });
  redumpMatch(job, files);
  if (Dats.list.length) datApply(job, datMatch(job.redumpFiles));
}
async function redumpCheck(job) {
  job.redump = null;
  var type = job.info && job.info.type;
  if (!/^(cd|gdrom|dvd)$/.test(type)) return;
  var ci = chdInputs(job), cd = type !== 'dvd', res;
  var args = [cd ? 'extractcd' : 'extractdvd', '-i', '/in/' + ci.name, '-o', '/out/check' + (cd ? '.cue' : '.iso')].concat(cd ? ['--redump'] : [], ci.parentArgs);
  setProgress(job, null, 'Comparing with Redump…');
  try {
    await GameDB.ready();
    if (job.aborted || jobs.indexOf(job) < 0) return;
    job.run = Engine.run({
      jobId: job.id, args: args, inputs: ci.inputs, slots: 0, helpers: readHelpers(), outMode: 'crc',
      onLine: function () {},
      onProgress: function (t) {
        var m = /([\d.]+)% complete/.exec(t);
        if (m) setProgress(job, parseFloat(m[1]), 'Comparing with Redump ' + parseFloat(m[1]).toFixed(1) + '%');
      }
    });
    res = await job.run.promise;
  } catch (e) {
    if (e.canceled) throw e;
    appendLog(job, 'Could not compare with Redump: ' + e.message);
    return;
  }
  if (job.aborted || jobs.indexOf(job) < 0) return;
  if (res.code !== 0) { appendLog(job, 'Could not compare with Redump (chdman exited with code ' + res.code + ').'); return; }
  await applyRedumpOutputs(job, res.outputs || []);
}
// the files Redump's layout gave back, looked up in the built-in database (including full-disc discDigest when available)
function redumpMatch(job, files) {
  var whole = files.length === 1, id = job.ident || {};
  var trackOf = function (n) { var m = /\(Track 0*(\d+)\)\.\w+$/.exec(n); return m ? m[1] : ''; };
  var hits = [];
  files.forEach(function (f) { GameDB.size(f.size).forEach(function (e) { if (e.crc === f.crc) hits.push({ e: e, f: f }); }); });
  if (hits.length) {
    var dig = files.length >= 2 ? discDigest(files) : 0;
    // Prefer candidates whose full multi-track count + discDigest match (disambiguating audio-only revisions!)
    var fullHits = dig ? hits.filter(function (h) { return h.e.ntrk === files.length && h.e.digest && h.e.digest === dig; }) : [];
    var pool = fullHits.length ? fullHits : hits;
    var hit = pool.find(function (h) { return id.serial && hasSerial(h.e, id.serial); }) || pool[0];
    var names = pool.map(function (h) { return h.e.name; }).filter(function (n, i, a) { return a.indexOf(n) === i; });
    var trkStr = whole ? '' : trackOf(hit.f.name);
    if (hit.e.ntrk >= 2 && hit.e.digest) {
      if (files.length !== hit.e.ntrk) {
        job.redump = { match: false, entry: hit.e, track: trkStr, trackMismatch: true, haveTracks: files.length, wantTracks: hit.e.ntrk };
      } else if (dig !== hit.e.digest) {
        job.redump = { match: false, entry: hit.e, track: trkStr, audioMismatch: true };
      } else {
        job.redump = { match: true, entry: hit.e, track: trkStr, fullDisc: true, total: hit.e.ntrk };
      }
    } else {
      job.redump = { match: true, entry: hit.e, track: trkStr, trackOnly: !whole, of: files.length };
    }
    if (!job.redump.match) return;
    // the checksum settles which release it is
    var entry = names.length > 1 ? Object.assign({}, hit.e, { alternatives: names }) : hit.e;
    job.ident = Object.assign({}, id, { sys: hit.e.sys, entry: entry, name: hit.e.name, method: 'hash', serial: id.serial || hit.e.serial });
    if (job.baseIdent !== undefined) job.baseIdent = job.ident;
    // (a new CHD checked before its card's checksum was there: its files get the name, too)
    if (job.kind === 'create') renameOutputs(job); else applyIdent(job, true);
    return;
  }
  // not Redump's: the file Redump lists for the identified release differs
  var e = id.entry, f = e && (whole ? files[0] : files.find(function (x) { return trackOf(x.name) === String(e.track || 1); }));
  if (f) job.redump = { match: false, entry: e, track: whole ? '' : trackOf(f.name), otherSize: f.size !== e.size };
}

async function acquireWake() {
  if (!settings.wake || !('wakeLock' in navigator) || wakeLock || wakeAsking) return;
  wakeAsking = true;
  try {
    var lock = await navigator.wakeLock.request('screen');
    // the jobs ended while the browser was asking: no lock to keep
    if (!current && !cli.run) { lock.release().catch(function () {}); return; }
    wakeLock = lock;
    lock.addEventListener('release', function () { if (wakeLock === lock) wakeLock = null; });
  } catch (e) { wakeLock = null; }
  finally { wakeAsking = false; }
}
function releaseWake() {
  if (wakeLock) { try { wakeLock.release(); } catch (e) { /* ignore */ } wakeLock = null; }
}
document.addEventListener('visibilitychange', function () {
  if (document.visibilityState === 'visible' && (current || cli.run)) acquireWake();
});
// Settings: "Notify me when all jobs are done" (asks the browser's permission when turned on). Android's
// Chrome only shows notifications through a service worker: the online version's, when it has one
async function notifyDone() {
  if (!settings.notify || !window.Notification || Notification.permission !== 'granted') return;
  var body = 'All jobs are done.';
  try {
    var reg = navigator.serviceWorker && location.protocol === 'https:' ? await navigator.serviceWorker.getRegistration() : null;
    if (reg) await reg.showNotification('Discpress', { body: body });
    else new Notification('Discpress', { body: body });
  } catch (e) { /* not shown here: nothing to do */ }
}

// the hosted copy (https, web/README.md): an installable web app that works offline. The file stays the same
// bytes as the release, so it adds the manifest, the PNG touch icon and the service worker itself.
function initHosted() {
  if (!(location.protocol === 'https:' || DEBUG.hosted) || !('serviceWorker' in navigator)) return;
  // the manifest and icons are the online version's files: link them only where its service worker is
  // (a copy of the file on another site keeps its built-in icon); private windows may refuse workers
  navigator.serviceWorker.register('sw.js').then(function () {
    document.head.append(el('link', { rel: 'manifest', href: 'manifest.webmanifest' }));
    var icon = document.querySelector('link[rel="apple-touch-icon"]');
    if (icon) icon.setAttribute('href', 'apple-touch-icon.png');
  }, function () { /* not the online version */ });
}
// in an iPhone/iPad app's web view: big results can't leave it, so point to Safari
function initIosTip() {
  var tip = $('#iosTip');
  if (!tip || !iosWebView) return;
  try { if (localStorage.getItem('chdman-web-ios-tip')) return; } catch (e) { /* show it */ }
  tip.hidden = false;
  $('#copyHosted').addEventListener('click', async function () {
    try { await navigator.clipboard.writeText(HOSTED_URL); toast('Link copied. Paste it in Safari.'); }
    catch (e) { toast('Copy it from here: ' + HOSTED_URL, null, 8000); }
  });
  $('#iosTipOk').addEventListener('click', function () {
    tip.hidden = true;
    try { localStorage.setItem('chdman-web-ios-tip', '1'); } catch (e) { /* ignore */ }
  });
}

// results of an earlier visit that weren't saved, and the job that didn't finish (Recovery)
// what to do when results can only be kept in memory
function keepResultsAdvice() {
  var ways = ['save each result as soon as it is ready'];
  if (window.showDirectoryPicker) ways.push('have results written into a folder (Settings \u2192 Where to keep results)');
  if (location.protocol !== 'https:') ways.push('use Discpress online at ' + HOSTED_URL.replace(/^https:\/\//, '') + ', where results stay on disk until you save them');
  var last = ways.pop();
  return 'To keep them, ' + (ways.length ? ways.join(', ') + ', or ' : '') + last + '.';
}
function renderEarlier() {
  var box = $('#earlier');
  if (!box) return;
  box.replaceChildren();
  var items = Recovery.earlier, resumable = Recovery.resumable, stopped = Recovery.stopped, lost = Recovery.lost;
  box.hidden = !items.length && !resumable.length && !stopped.length && !lost.length;
  if (box.hidden) return;
  var card = el('div', { class: 'card earlier' });
  if (lost.length) {
    var names = lost.map(function (l) { return '\u201c' + l.name + '\u201d'; }).join(', ');
    card.append(el('div', { class: 'note warn' }, el('b', null, (lost.length > 1 ? 'Results lost when the page was closed or reloaded: ' : 'A result was lost when the page was closed or reloaded: ') + names + '. '),
      'This page keeps results in memory, since the browser gives it no storage of its own here (for example when it is opened as a file). ' + keepResultsAdvice(),
      el('button', { class: 'btn sm', style: 'margin-left:8px', onclick: function () { Recovery.lost = []; renderEarlier(); } }, 'OK')));
  }
  if (stopped.length) {
    var why = isIOS ? ' iOS does this to free memory, or when the screen was locked or another app was used for a while.' : '';
    card.append(el('div', { class: 'note warn' }, el('b', null, (stopped.length > 1 ? 'Conversions that didn\u2019t finish: ' : 'A conversion didn\u2019t finish: ') + stopped.map(function (t) { return '\u201c' + t + '\u201d'; }).join(', ') + '. '),
      'The page was closed or reloaded while it ran.' + why + ' Add its files again to start over.',
      el('button', { class: 'btn sm', style: 'margin-left:8px', onclick: function () { Recovery.stopped = []; renderEarlier(); } }, 'OK')));
  }
  if (resumable.length) {
    card.append(el('h2', null, 'Resume interrupted conversion'));
    card.append(el('p', { class: 'small muted', style: 'margin:0 0 8px' }, 'Progress was saved before the page closed or reloaded. Add the original source files again to continue where it left off.'));
    resumable.forEach(function (ck) {
      var btns = el('div', { class: 'row' });
      btns.append(el('button', { class: 'btn sm primary', onclick: function () { pickFiles('fileInput', function (l) { addEntries(filesFromList(l)); }); } }, icon('i-upload'), 'Choose files to resume'));
      btns.append(el('button', { class: 'btn sm', onclick: async function () {
        Recovery.resumable = Recovery.resumable.filter(function (x) { return x !== ck; });
        await Store.removeJob(ck.jobId, ck.session);
        renderEarlier();
        refreshStorageInfo();
      } }, 'Discard'));
      var filesStr = (ck.inputs || []).map(function (x) { return x.name; }).slice(0, 3).join(', ') + ((ck.inputs || []).length > 3 ? '\u2026' : '');
      card.append(el('div', { class: 'out resume-item' },
        el('div', { class: 'nm' }, ck.outName || ck.title, el('small', null, ck.pct.toFixed(1) + '% saved \u00b7 ' + (filesStr || ck.title))),
        btns));
    });
  }
  if (items.length) {
    card.append(el('h2', null, 'From your last visit'));
    card.append(el('p', { class: 'small muted', style: 'margin:0 0 8px' }, 'These results were finished but not saved when the page was closed or reloaded. Save them, or delete them to free space.'));
    items.forEach(function (it) {
      var job = { id: it.jobId, outputs: it.outputs };
      it.outputs.forEach(function (out, i) {
        var btns = el('div', { class: 'row' });
        // (once saved, it says so: the next visit no longer lists it)
        btns.append(saveButton([out], function () { Promise.resolve(saveOutput(job, out)).then(renderEarlier); }));
        if (out.downloaded) btns.prepend(el('span', { class: 'small muted' }, '\u2713 Saved'));
        // one Delete for the job's results together (they are stored together), on its first file
        var n = it.outputs.length;
        if (i === 0) btns.append(el('button', { class: 'btn sm', onclick: async function () {
          if (n > 1 && !confirm('Delete all ' + n + ' files of \u201c' + it.title + '\u201d?')) return;
          Recovery.earlier = Recovery.earlier.filter(function (e) { return e !== it; });
          await Store.removeJob(it.jobId, it.session);
          renderEarlier();
          refreshStorageInfo();
        } }, n > 1 ? 'Delete all ' + n : 'Delete'));
        card.append(el('div', { class: 'out' }, el('div', { class: 'nm' }, out.name, el('small', null, fmtBytes(out.size) + ' \u00b7 ' + it.title)), btns));
      });
    });
  }
  box.append(card);
}

/* ============================================================
   outputs: download / share / save to folder
   ============================================================ */
var saveFrame = 0;
function markSaved(job, out) {
  out.downloaded = true;
  if (out.kind === 'opfs' || out.kind === 'blob') Recovery.saved(job, out);
  syncUnloadGuard();
  if (job.el && job.state === 'done') {
    renderFoot(job);
    if (!saveFrame) saveFrame = requestAnimationFrame(function () { saveFrame = 0; updateDock(); });
  }
}
async function outputFile(job, out, raw) {
  if (out.savedHandle && typeof out.savedHandle.getFile === 'function') {
    var sf = await checkedOutput(out, await out.savedHandle.getFile());
    return raw ? sf : new File([sf], out.name, { type: 'application/octet-stream' });
  }
  if (out.kind === 'blob') return raw ? out.blob : new File([out.blob], out.name, { type: 'application/octet-stream' });
  var f = await Store.file(out.storeJobId || job.storeId || job.id, out.slot, out.session);
  return raw ? f : new File([f], out.name, { type: 'application/octet-stream' });
}
function tryFreeSavedOpfs(job, out, handle) {
  if (out.kind !== 'opfs' || !handle || typeof handle.getFile !== 'function') return;
  out.savedHandle = handle;
  var allDone = (job.outputs || []).every(function (o) { return o.kind !== 'opfs' || (o.downloaded && o.savedHandle); });
  if (!allDone) return;
  var id = out.storeJobId || job.storeId || job.id;
  var sess = out.session || (job.storeSession && job.storeSession !== Store.session ? job.storeSession : undefined);
  (job.outputs || []).forEach(function (o) { if (o.kind === 'opfs') o.kind = 'saved'; });
  Store.removeJob(id, sess).then(refreshStorageInfo);
}
// Results of 1 GB or more are saved through the browser's save dialog where it has one (Chrome and Edge
// on desktop and Android 132+): the page then knows the file was saved, and a dialog closed without saving
// leaves the result unsaved, where a download it can't follow would count as saved. (DEBUG.savePickerMin: a lower size)
var SAVE_PICKER_MIN = DEBUG.savePickerMin || 1073741824;
async function savePicked(job, out) {
  if (out.saving) return;
  var handle;
  try { handle = await window.showSaveFilePicker({ suggestedName: out.name }); }
  catch (e) {
    if (e && e.name === 'AbortError') return; // closed: not saved
    return downloadOutput(job, out, true); // (a name the dialog refuses, say)
  }
  out.saving = true;
  refreshJob(job);
  try {
    var f = await outputFile(job, out, true), w = await handle.createWritable();
    await f.stream().pipeTo(w);
    out.savedTo = 'Saved to file';
    markSaved(job, out);
    tryFreeSavedOpfs(job, out, handle);
    toast('Saved \u201c' + handle.name + '\u201d.');
  } catch (e) {
    toast('Could not save the result: ' + (e && e.message || e), 'err');
  } finally {
    out.saving = false;
    refreshJob(job);
  }
}
async function downloadOutput(job, out, plain) {
  if (!plain && typeof window.showSaveFilePicker === 'function' && (out.size || 0) >= SAVE_PICKER_MIN) return savePicked(job, out);
  try {
    var f = await outputFile(job, out);
    var url = URL.createObjectURL(f);
    var a = el('a', { href: url, download: out.name, target: iosHomeApp ? 'dl-sink' : null, style: 'display:none' });
    document.body.appendChild(a);
    a.click();
    a.remove();
    out.downloadStartedAt = Date.now();
    setTimeout(function () { URL.revokeObjectURL(url); }, 60 * 1000);
    if (!isIOS) markSaved(job, out);
    refreshJob(job);
  } catch (e) {
    toast('Could not open the result: ' + e.message, 'err');
  }
}
// one save action per platform: iPhone/iPad use the share sheet ("Save to Files"),
// which also works inside apps that cannot download; everything else downloads
var useShareSheet = isIOS && !!navigator.canShare;
// but not for large files: WebKit's share sheet reads each file whole into memory and hands it to the
// app showing the page, and iOS closes that app when memory runs out (a 1 GB PSP CHD did, in Sitecase).
// Home Screen web apps have tighter Jetsam budgets (256 MiB); Safari streams larger downloads to Files.
var SHARE_MAX = DEBUG.shareMax || (iosHomeApp ? 256 : 512) * 1048576;
function viaShare(outs) {
  return useShareSheet && outs.reduce(function (n, o) { return n + (o.size || 0); }, 0) <= SHARE_MAX;
}
function saveButton(outs, onclick, many) {
  var share = viaShare(outs);
  var busy = !many && outs.length === 1 && !!outs[0].saving;
  return el('button', { class: 'btn sm' + (many ? '' : ' primary'), disabled: busy, onclick: onclick }, icon(share ? 'i-share' : 'i-download'),
    busy ? 'Saving\u2026' : many ? (share ? 'Save all ' + outs.length + ' to Files' : 'Download all ' + outs.length) : (share ? 'Save to Files' : 'Download'));
}
async function saveOutput(job, out) {
  var start = performance.now();
  try { return await saveOne(job, out); }
  finally { if (job.phases && out.downloaded) job.phases.exportMs = performance.now() - start; }
}
async function saveOne(job, out) {
  if (!viaShare([out])) return downloadOutput(job, out);
  var f;
  try { f = await outputFile(job, out); }
  catch (e) { toast('Could not open the result: ' + e.message, 'err'); return; }
  if (!navigator.canShare({ files: [f] })) return downloadOutput(job, out);
  try {
    await navigator.share({ files: [f] });
    markSaved(job, out);
    refreshJob(job);
  } catch (e) {
    // closed by the user; WebKit reports a file it could not read as an AbortError too, with its own message
    if (e && e.name === 'AbortError' && !/error while reading/i.test(e.message || '')) return;
    // the share sheet can fail on very large files: download it instead (Safari saves it to Downloads in Files)
    toast('The share sheet could not take this file (' + (e && e.message || e) + '). Downloading it instead.', 'err');
    return downloadOutput(job, out);
  }
}
async function downloadMany(list) {
  var outs = [];
  list.forEach(function (job) { job.outputs.forEach(function (o) { if (o.kind !== 'disk') outs.push([job, o]); }); });
  var share = outs.length && viaShare(outs.map(function (x) { return x[1]; }));
  if (share) {
    // one share sheet for all files
    try {
      var files = [];
      for (var j = 0; j < outs.length; j++) files.push(await outputFile(outs[j][0], outs[j][1]));
      if (navigator.canShare({ files: files })) {
        await navigator.share({ files: files });
        outs.forEach(function (x) { markSaved(x[0], x[1]); });
        list.forEach(function (job) { refreshJob(job); });
        return;
      }
    } catch (e) {
      // closed by the user, unless it is WebKit's AbortError for files it could not read (saveOutput):
      // then they are downloaded, as below
      if (e && e.name === 'AbortError') {
        if (!/error while reading/i.test(e.message || '')) return;
        toast('The share sheet could not take these files (' + e.message + '). Downloading them instead.', 'err');
        share = false;
      }
    }
    if (share && outs.length === 1) {
      await saveOutput(outs[0][0], outs[0][1]);
      return;
    }
  }
  for (var i = 0; i < outs.length; i++) {
    // multi-file downloads use plain <a download> so file 2+ isn't blocked by expired save-picker activation
    await downloadOutput(outs[i][0], outs[i][1], outs.length > 1);
    if (i + 1 < outs.length) await sleep(700);
  }
  // browsers ask before a page downloads several files, and a "Block" there can't be seen from here
  if (outs.length > 1) toast('If your browser asks whether to allow several downloads, allow them. A file that didn\u2019t arrive can be downloaded again from its card.', null, 8000);
}
// never replace a file already in the folder without asking: an earlier run's result, another game's
// that got the same name, or anything else the user keeps there
async function confirmReplace(dir, names, agreed) {
  var there = [];
  for (var i = 0; i < names.length; i++) {
    if ((!agreed || agreed.indexOf(names[i]) < 0) && await fileExists(dir, names[i])) there.push(names[i]);
  }
  if (!there.length) return true;
  var ok = confirm(there.length === 1
    ? '\u201c' + there[0] + '\u201d is already in the folder \u201c' + dir.name + '\u201d. Replace it?'
    : 'These files are already in the folder \u201c' + dir.name + '\u201d: ' + there.join(', ') + '. Replace them?');
  if (ok && agreed) agreed.push.apply(agreed, there);
  return ok;
}
async function saveToFolder(list) {
  try { await writeFolder(list); }
  catch (e) { toast('Could not check the destination folder. ' + e.message, 'err'); }
}
async function writeFolder(list) {
  var dir;
  try { dir = await window.showDirectoryPicker({ mode: 'readwrite', id: 'chdman-out' }); }
  catch (e) { return; }
  // two results of the same path would replace each other in the folder: the first job's are saved, a later
  // job with a path already taken is left for the user to save on its own
  var entries = [], taken = new Set(), clash = [];
  list = list.filter(function (job) {
    var segs = jobOutSegs(job), prefix = segs.length ? segs.join('/').toLowerCase() + '/' : '';
    var own = job.outputs.filter(function (o) { return o.kind !== 'disk'; }).map(function (o) { return prefix + o.name.toLowerCase(); });
    if (own.some(function (nm) { return taken.has(nm); })) { clash.push(job); return false; }
    own.forEach(function (nm) { taken.add(nm); });
    job.outputs.forEach(function (o) { if (o.kind !== 'disk') entries.push({ segs: segs, name: o.name }); });
    return true;
  });
  var existing = [];
  for (var ei = 0; ei < entries.length; ei++) {
    var sub = await findSubdir(dir, entries[ei].segs);
    if (!sub) continue;
    var okEx = await fileExists(sub, entries[ei].name);
    if (okEx) existing.push((entries[ei].segs.length ? entries[ei].segs.join('/') + '/' : '') + entries[ei].name);
  }
  if (existing.length) {
    var okRep = confirm(existing.length === 1
      ? '\u201c' + existing[0] + '\u201d is already in the folder \u201c' + dir.name + '\u201d. Replace it?'
      : 'These files are already in the folder \u201c' + dir.name + '\u201d: ' + existing.join(', ') + '. Replace them?');
    if (!okRep) return;
  }
  var n = 0, saved = new Map();
  for (var i = 0; i < list.length; i++) {
    var job = list[i], segs = jobOutSegs(job), targetDir = dir;
    try { targetDir = await ensureSubdir(dir, segs); }
    catch (e) { toast('Could not create subfolder for ' + job.title + ': ' + e.message, 'err'); continue; }
    for (var k = 0; k < job.outputs.length; k++) {
      var out = job.outputs[k];
      if (out.kind === 'disk') continue;
      var had = false, made = false, w = null;
      try {
        toast('Saving ' + out.name + '…', null, 2000);
        had = await fileExists(targetDir, out.name);
        if (had && existing.indexOf(segs.concat(out.name).join('/')) < 0 && !(await confirmReplace(targetDir, [out.name]))) continue;
        var f = await outputFile(job, out, true);
        var fh = await targetDir.getFileHandle(out.name, { create: true });
        made = true;
        w = await fh.createWritable();
        await f.stream().pipeTo(w);
        w = null;
        out.savedTo = 'Saved to folder';
        markSaved(job, out);
        if (k === 0) saved.set(job, { rootDir: dir, dir: targetDir, segs: segs, name: out.name });
        tryFreeSavedOpfs(job, out, fh);
        n++;
      } catch (e) {
        if (w) try { await w.abort(); } catch (x) { /* ignore */ }
        if (made && !had) try { await targetDir.removeEntry(out.name); } catch (x) { /* ignore */ }
        toast('Could not save ' + out.name + ': ' + e.message, 'err');
      }
    }
    refreshJob(job);
  }
  // Write .m3u playlists for completed multi-disc sets saved into this folder
  var doneSets = new Set();
  for (var si = 0; si < list.length; si++) {
    var set = discSet(list[si]);
    if (!set || NO_M3U_SYS[set.sys]) continue;
    var skey = discOf(list[si]).key;
    if (doneSets.has(skey)) continue;
    if (!set.discs.every(function (d) { return list.indexOf(d.job) >= 0; })) continue;
    doneSets.add(skey);
    try {
      if (await writePlaylist(set, dir, saved)) n++;
    } catch (e) { toast('Could not save the playlist. ' + e.message, 'err'); }
  }
  if (n) toast('Saved ' + plural(n, 'file') + ' to ' + dir.name + '.');
  if (clash.length) toast('Not saved, since another result has the same name: ' + clash.map(function (j) { return j.outputs[0] ? j.outputs[0].name : j.title; }).join(', ') + '. Save ' + (clash.length === 1 ? 'it' : 'them') + ' on ' + (clash.length === 1 ? 'its' : 'their') + ' own, or give ' + (clash.length === 1 ? 'it' : 'them') + ' another name and run ' + (clash.length === 1 ? 'it' : 'them') + ' again.', 'err');
}

/* ============================================================
   queue summary & conditional beforeunload (BFCache-safe)
   ============================================================ */
var unloadGuarded = false;
function onBeforeUnload(e) {
  var busy = jobs.some(function (j) { return j.state === 'running' || j.state === 'queued'; }) || !!cli.run;
  var left = jobs.some(unsaved) || (cli.last && unsaved(cli.last));
  if (busy || left) { e.preventDefault(); e.returnValue = ''; }
  Recovery.leave();
}
function syncUnloadGuard() {
  var need = jobs.some(function (j) { return j.state === 'running' || j.state === 'queued' || unsaved(j); }) || !!cli.run || (cli.last && unsaved(cli.last));
  if (need && !unloadGuarded) { window.addEventListener('beforeunload', onBeforeUnload); unloadGuarded = true; }
  else if (!need && unloadGuarded) { window.removeEventListener('beforeunload', onBeforeUnload); unloadGuarded = false; }
}
var cachedQuota = { at: 0, free: 0, quota: 0 };
function estimateJobOut(job) {
  if (job.kind === 'create') {
    var sz = jobImageBytes(job);
    if (!sz) return 0;
    var p = job.opts.preset || 'default';
    var dm = typeof discModel === 'function' ? discModel(job) : null;
    var ratio = p === 'none' ? 1.01 : p === 'fast' ? 0.62 : (p === 'zstd' || p === 'mister') ? 0.58 : (dm && dm.audio) ? 0.58 : job.disc === 'dvd' ? 0.56 : 0.52;
    return Math.round(sz * ratio);
  }
  if (job.kind === 'chd' && job.action === 'extract' && job.info) return job.info.logical || 0;
  if (job.kind === 'chd' && job.action === 'repair' && job.files[0]) return job.files[0].file.size;
  return 0;
}
// how much faster a job's compression is than chdman's defaults, roughly
function presetSpeed(job) {
  var p = job.opts.preset || 'default';
  return job.kind === 'chd' ? 3.0 : p === 'none' ? 6.0 : (p === 'fast' || p === 'zstd' || p === 'mister') ? 2.2 : p === 'plan' ? 1.5 : 1.0;
}
function estimateJobSec(job) {
  var sz = job.kind === 'create' ? jobImageBytes(job) : (job.info && job.info.logical) || 0;
  if (!sz) return 0;
  var sample = Tuning.result;
  if (!sample || sample.workload !== tuningClass(job) || sample.threads !== threadCount()) return 0;
  if (sample.workload !== 'general') return sz / (1048576 * sample.rate);
  return sz / (1048576 * sample.rate * presetSpeed(job));
}
function formatEstimate(bytes, seconds) {
  return '~' + fmtBytes(bytes) + ' CHD' + (seconds >= 5 ? ' · ~' + fmtDur(seconds) : '');
}
function updateDock() {
  var dock = $('#dock');
  if (!dock) return;
  var counts = { ready: 0, queued: 0, running: 0, done: 0, error: 0, cant: 0, blocked: 0, probing: 0, canceled: 0 };
  var allOut = [], pending = 0, clearable = false;
  var readyCreateIn = 0, readyOutEst = 0, readySecEst = 0;
  // a job whose files can't be converted never ran: not "failed"
  jobs.forEach(function (j) {
    if (!j.el) return;
    if (j.state === 'done') {
      if (unsaved(j)) pending++;
      j.outputs.forEach(function (o) { if (o.kind !== 'disk') allOut.push(o); });
    }
    if (j.state === 'done' || j.state === 'error' || j.state === 'canceled') clearable = true;
    if (j.invalid) counts.cant++;
    else if (counts[j.state] != null) counts[j.state]++;
    if (j.state === 'ready' && !j.invalid) {
      if (j.kind === 'create') readyCreateIn += jobImageBytes(j);
      readyOutEst += estimateJobOut(j);
      readySecEst += estimateJobSec(j);
    }
  });
  var single = jobs.length === 1, parts = [];
  if (counts.running) parts.push(counts.running + ' running');
  if (counts.queued) parts.push(counts.queued + ' queued');
  if (counts.ready) {
    parts.push(counts.ready + ' ready');
    if (readyCreateIn >= 16 * 1048576 && readyOutEst > 0) parts.push(formatEstimate(readyOutEst, readySecEst));
  }
  var missing = $('#queueMissing');
  missing.hidden = !counts.blocked || jobs.length < 2;
  if (!missing.hidden) {
    var blocked = jobs.find(function (j) { return j.el && !j.invalid && j.state === 'blocked'; });
    missing.textContent = blocked.missing.length ? 'Missing ' + base(blocked.missing[0]) : 'Find missing files';
  }
  updateQueueTools();
  if (counts.blocked) parts.push(counts.blocked + ' need' + (counts.blocked === 1 ? 's' : '') + ' files');
  if (counts.probing) parts.push(counts.probing + ' reading');
  if (counts.canceled) parts.push(counts.canceled + ' canceled');
  if (counts.done > pending) parts.push((counts.done - pending) + ' done');
  if (pending) parts.push(pending + ' to save');
  if (counts.error) parts.push(counts.error + ' failed');
  if (counts.cant) parts.push(counts.cant + ' can\u2019t convert');
  // A single card already shows its state, estimate and multi-output actions.
  if (single) parts = [];
  // Warn if summed ready output exceeds cached OPFS free quota
  if (readyOutEst > 0 && settings.storage !== 'folder' && Store.available) {
    var now = Date.now();
    if (now - cachedQuota.at > 10000) {
      cachedQuota.at = now;
      Store.estimate().then(function (est) {
        if (est && est.quota) {
          cachedQuota.quota = est.quota;
          cachedQuota.free = Math.max(0, est.quota - est.usage);
          if (readyOutEst > cachedQuota.free * 0.95) updateDock();
        }
      }).catch(function () {});
    }
    if (cachedQuota.quota && readyOutEst > cachedQuota.free * 0.95) {
      parts.push(el('span', { style: 'color:var(--warn)' }, '\u26a0\ufe0f Batch (~' + fmtBytes(readyOutEst) + ') may exceed ' + fmtBytes(cachedQuota.free) + ' free storage'));
    }
  }
  var t = $('#dockText');
  t.replaceChildren();
  parts.forEach(function (p, i) { if (i) t.append(' · '); t.append(p); });
  var nOut = allOut.length;
  dock.hidden = !jobs.length || activeTab !== 'convert' || (single && !parts.length && !clearable);
  dock.classList.toggle('single', single);
  // Keep the same reading and focus order as the visual layout. Finishing
  // one game must not insert a new row above it and shift the save button.
  var list = $('#jobs');
  if (single && clearable) {
    if (list.nextElementSibling !== dock) list.after(dock);
  } else if (list.previousElementSibling !== dock) list.before(dock);
  $('#startAll').hidden = single || !counts.ready;
  $('#startAll').lastChild.textContent = counts.ready === 1 ? 'Start 1 game' : 'Start all (' + counts.ready + ')';
  $('#dlAll').hidden = single || !nOut || (nOut === 1 && (!pending || counts.ready > 0));
  $('#dlAll').lastChild.textContent = nOut === 1 ? (viaShare(allOut) ? 'Save to Files' : 'Download') : (viaShare(allOut) ? 'Save all to Files' : 'Download all') + ' (' + nOut + ')';
  $('#saveAll').hidden = single || !window.showDirectoryPicker || nOut < 2;
  // one primary action at a time: start what's ready, then, once nothing is left to do, save the results
  var settledAll = !counts.ready && !counts.queued && !counts.running;
  $('#dlAll').className = 'btn' + (settledAll ? ' primary' : ' sm');
  $('#saveAll').className = 'btn' + (settledAll ? '' : ' sm');
  $('#clearDone').hidden = !clearable;
  syncUnloadGuard();
}

/* ============================================================
   command-line tab
   ============================================================ */
var OPT = {
  input: ['i', 'Input file', 'file'], inputparent: ['ip', 'Input parent CHD', 'file'], output: ['o', 'Output file name', 'out'],
  outputbin: ['ob', 'Output .bin name', 'out'], outputparent: ['op', 'Output parent CHD', 'file'], splitbin: ['sb', 'One .bin file per track', 'bool'],
  redump: ['rd', 'As Redump: CRLF cue sheet, a .bin per track (Discpress)', 'bool'],
  keepcue: ['kc', 'Keep the .cue in the CHD for extractcd --redump; checksums unchanged (Discpress)', 'bool'],
  sessions: ['ss', 'Write CHSE session metadata on multi-session CDs (for Jaguar CD in Virtual Jaguar)', 'bool'],
  stripmeta: ['sm', 'Drop non-standard metadata tags (such as CUES or CHSE) when copying', 'bool'],
  codecplan: ['cp', 'Try each hunk only with the codecs meant for it (audio: FLAC, CD data: LZMA, other data: all but FLAC); checksums unchanged (Discpress)', 'bool'],
  libdeflate: ['ld', 'Deflate with libdeflate: about 3× faster, about the same size; checksums unchanged (Discpress)', 'bool'],
  ultra: ['ul', 'Smallest file (LZMA level 9, exhaustive FLAC): 6–15× slower to save under 1%. Add -ld too; checksums unchanged (Discpress)', 'bool'],
  verbose: ['v', 'Verbose output', 'bool'], fix: ['f', 'Fix the SHA-1 if it is incorrect', 'bool'],
  inputstartbyte: ['isb', 'Input start byte', 'num'], inputstarthunk: ['ish', 'Input start hunk', 'num'], inputbytes: ['ib', 'Input length (bytes)', 'num'],
  inputhunks: ['ih', 'Input length (hunks)', 'num'], inputstartframe: ['isf', 'Input start frame', 'num'], inputframes: ['if', 'Input length (frames)', 'num'],
  hunksize: ['hs', 'Hunk size (bytes)', 'num'], unitsize: ['us', 'Unit size (bytes)', 'num'], compression: ['c', 'Compression codecs', 'codecs'],
  template: ['tp', 'Hard disk template', 'template'], ident: ['id', 'Ident file (CHS info)', 'file'], chs: ['chs', 'CHS geometry (cyl,heads,sectors)', 'text'],
  size: ['s', 'Size (bytes)', 'num'], sectorsize: ['ss', 'Sector size (bytes)', 'num'], tag: ['t', 'Metadata tag (4 characters)', 'text'],
  index: ['ix', 'Metadata index', 'num'], valuetext: ['vt', 'Text value', 'text'], valuefile: ['vf', 'Value from file', 'file'],
  nochecksum: ['nocs', 'Exclude from the overall SHA-1', 'bool']
};
var SLICE = ['inputstartbyte', 'inputstarthunk', 'inputbytes', 'inputhunks'];
var CMDS = [
  ['createcd', 'Create a CD CHD from a .cue, .gdi, .toc, .nrg or .iso', ['*input', '*output', 'compression', 'codecplan', 'libdeflate', 'ultra', 'hunksize', 'outputparent', 'keepcue', 'sessions'], 'Create'],
  ['createdvd', 'Create a DVD CHD from an .iso', ['*input', '*output', 'compression', 'codecplan', 'libdeflate', 'ultra', 'hunksize', 'outputparent'].concat(SLICE), 'Create'],
  ['createhd', 'Create a hard disk CHD from a raw image (or a blank one)', ['input', '*output', 'compression', 'codecplan', 'libdeflate', 'ultra', 'hunksize', 'template', 'chs', 'size', 'sectorsize', 'ident', 'outputparent'].concat(SLICE), 'Create'],
  ['createraw', 'Create a raw CHD from any file', ['*input', '*output', '*hunksize', '*unitsize', 'compression', 'codecplan', 'libdeflate', 'ultra', 'outputparent'].concat(SLICE), 'Create'],
  ['createld', 'Create a LaserDisc CHD from an .avi', ['*input', '*output', 'compression', 'hunksize', 'inputstartframe', 'inputframes', 'outputparent'], 'Create'],
  ['extractcd', 'Extract a CD CHD to .cue/.bin, .gdi or .toc', ['*input', '*output', 'outputbin', 'splitbin', 'redump', 'inputparent'], 'Extract'],
  ['extractdvd', 'Extract a DVD CHD to an .iso', ['*input', '*output', 'inputparent'].concat(SLICE), 'Extract'],
  ['extracthd', 'Extract a hard disk CHD to a raw image', ['*input', '*output', 'inputparent'].concat(SLICE), 'Extract'],
  ['extractraw', 'Extract raw data from a CHD', ['*input', '*output', 'inputparent'].concat(SLICE), 'Extract'],
  ['extractld', 'Extract a LaserDisc CHD to an .avi', ['*input', '*output', 'inputparent', 'inputstartframe', 'inputframes'], 'Extract'],
  ['info', 'Show information about a CHD', ['*input', 'verbose'], 'Inspect'],
  ['verify', 'Verify the integrity of a CHD', ['*input', 'inputparent', 'fix'], 'Inspect'],
  ['copy', 'Copy a CHD to a new CHD (re-compress, change hunk size, strip metadata)', ['*input', '*output', 'compression', 'codecplan', 'libdeflate', 'ultra', 'hunksize', 'stripmeta', 'inputparent', 'outputparent'].concat(SLICE), 'Other'],
  ['addmeta', 'Add metadata to a CHD (uncompressed CHDs only)', ['*input', '*tag', 'index', 'valuetext', 'valuefile', 'nochecksum'], 'Metadata'],
  ['delmeta', 'Remove metadata from a CHD (uncompressed CHDs only)', ['*input', '*tag', 'index'], 'Metadata'],
  ['dumpmeta', 'Dump metadata from a CHD', ['*input', '*tag', 'index', 'output'], 'Metadata'],
  ['listtemplates', 'List the built-in hard disk templates', [], 'Other']
];
var FILE_FLAGS = { '-i': 1, '--input': 1, '-ip': 1, '--inputparent': 1, '-op': 1, '--outputparent': 1, '-vf': 1, '--valuefile': 1, '-id': 1, '--ident': 1 };
var OUT_FLAGS = { '-o': 1, '--output': 1, '-ob': 1, '--outputbin': 1 };
var cli = { cmd: 'createcd', files: [], vals: {}, textMode: false, run: null, last: null, templates: null, outAuto: true };

function cliSpec() { return CMDS.find(function (c) { return c[0] === cli.cmd; }); }
// files for the Advanced tab (picked or dropped): one of a name already listed replaces it, and says so
function cliAddFiles(list) {
  var replaced = [];
  list.forEach(function (f) {
    if (cli.files.some(function (x) { return x.name === f.name && x !== f; })) replaced.push(f.name);
    cli.files = cli.files.filter(function (x) { return x.name !== f.name; });
    cli.files.push(f);
  });
  if (replaced.length) toast(replaced.length > 1 ? 'Replaced ' + replaced.length + ' files of the same names in the list.' : 'Replaced \u201c' + replaced[0] + '\u201d in the list with the file of the same name just added.');
  cliAutofill();
  cliRender();
}
function cliWritable() { return cli.cmd === 'addmeta' || cli.cmd === 'delmeta' || (cli.cmd === 'verify' && cli.vals.fix); }

function cliInit() {
  var sel = $('#cliCmd'), groups = {};
  CMDS.forEach(function (c) {
    if (!groups[c[3]]) { groups[c[3]] = el('optgroup', { label: c[3] }); sel.append(groups[c[3]]); }
    groups[c[3]].append(el('option', { value: c[0] }, c[0] + ' — ' + c[1]));
  });
  sel.value = cli.cmd;
  sel.addEventListener('change', function () { cli.cmd = sel.value; cli.vals = {}; cli.outAuto = true; cliAutofill(); cliRender(); });
  $('#cliAdd').addEventListener('click', function () { pickFiles('cliFileInput', cliAddFiles); });
  $('#cliEditToggle').addEventListener('click', function () {
    cli.textMode = !cli.textMode;
    if (cli.textMode) $('#cliText').value = cliCommand().display;
    cliRender();
  });
  $('#cliText').addEventListener('input', function () {});
  $('#cliRun').addEventListener('click', cliRun);
  $('#cliCancel').addEventListener('click', function () {
    cli.canceled = true;
    if (cli.abortResolve) cli.abortResolve();
    if (cli.run) cli.run.cancel();
  });
  cliRender();
}
function cliAutofill() {
  var spec = cliSpec();
  if (!spec) return;
  var names = cli.files.map(function (f) { return f.name; });
  if (!cli.vals.input && names.length) {
    var pref = /^create(cd)$/.test(cli.cmd) ? /\.(cue|gdi|toc|nrg|iso)$/i : /^create(dvd)$/.test(cli.cmd) ? /\.iso$/i : /^createld$/.test(cli.cmd) ? /\.avi$/i : /^create/.test(cli.cmd) ? /./ : /\.chd$/i;
    cli.vals.input = names.find(function (n) { return pref.test(n); }) || '';
  }
}
function cliDefaultOut() {
  var inName = cli.vals.input ? stem(cli.vals.input) : 'output';
  var e = { createcd: 'chd', createdvd: 'chd', createhd: 'chd', createraw: 'chd', createld: 'chd', copy: 'chd', extractcd: 'cue', extractdvd: 'iso', extracthd: 'img', extractraw: 'raw', extractld: 'avi', dumpmeta: 'bin' }[cli.cmd];
  if (cli.cmd === 'copy') return inName + '-copy.chd';
  return e ? inName + '.' + e : '';
}
function cliRender() {
  var spec = cliSpec();
  var list = $('#cliFiles');
  list.replaceChildren();
  cli.files.forEach(function (f) {
    list.append(el('li', null, el('span', null, f.name), el('small', null, fmtBytes(f.size)),
      el('button', { class: 'icon-btn', 'aria-label': 'Remove ' + f.name, onclick: function () { cli.files = cli.files.filter(function (x) { return x !== f; }); Object.keys(cli.vals).forEach(function (k) { if (cli.vals[k] === f.name) cli.vals[k] = ''; }); cliRender(); } }, icon('i-x'))));
  });
  $('#cliFilesEmpty').hidden = !!cli.files.length;
  var box = $('#cliOpts');
  preserveFocus(box, function () {
    box.replaceChildren();
    var fileOpts = [['', '— none —']].concat(cli.files.map(function (f) { return [f.name, f.name]; }));
    spec[2].forEach(function (o) {
      var req = o.charAt(0) === '*', key = req ? o.slice(1) : o, d = OPT[key], label = d[1] + (req ? ' *' : ''), type = d[2];
      var set = function (v) { cli.vals[key] = v; cliPreview(); };
      var fld;
      if (type === 'file') {
        fld = selectField(label + '  (-' + d[0] + ')', fileOpts, cli.vals[key] || '', function (v) { set(v); if (key === 'input') cliRender(); });
      } else if (type === 'bool') {
        fld = el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: !!cli.vals[key], onchange: function (e) { set(e.target.checked); if (key === 'fix') cliPreview(); } }), el('span', null, d[1] + '  ', el('span', { class: 'flag' }, '(-' + d[0] + ')')));
      } else if (type === 'out') {
        var def = key === 'output' ? cliDefaultOut() : '';
        if (key === 'output' && cli.outAuto) cli.vals.output = def;
        fld = textField(label + '  (-' + d[0] + ')', cli.vals[key] != null ? cli.vals[key] : '', function (v) { if (key === 'output') cli.outAuto = false; set(v); }, { placeholder: def || 'optional' });
      } else if (type === 'codecs') {
        fld = textField(label + '  (-' + d[0] + ')', cli.vals[key] || '', set, { placeholder: 'default', hint: 'Up to 4 of: lzma, zlib, zstd, huff, flac, cdlz, cdzl, cdzs, cdfl, avhu — or none' });
      } else if (type === 'template') {
        var opts = [['', '— none —']].concat((cli.templates || []).map(function (t) { return [t.id, t.label]; }));
        fld = selectField(label + '  (-' + d[0] + ')', opts, cli.vals[key] || '', set);
        if (!cli.templates) loadTemplates();
      } else {
        fld = textField(label + '  (-' + d[0] + ')', cli.vals[key] || '', set, { inputmode: type === 'num' ? 'numeric' : null });
      }
      box.append(fld);
    });
    if (!spec[2].length) box.append(el('p', { class: 'small muted', style: 'margin:0' }, 'This command has no options.'));
  });
  box.hidden = cli.textMode;
  $('#cliOptsTitle').textContent = cli.textMode ? 'Command' : 'Options';
  $('#cliPreview').hidden = cli.textMode;
  $('#cliText').hidden = !cli.textMode;
  $('#cliTextHint').hidden = !cli.textMode;
  $('#cliEditToggle').textContent = cli.textMode ? 'Use the form' : 'Edit as text';
  cliPreview();
}
async function loadTemplates() {
  cli.templates = [];
  try {
    await Engine.ready();
    var lines = [];
    await Engine.run({ jobId: 'tpl' + uid(), args: ['listtemplates'], onLine: function (s, t) { lines.push(t); } }).promise;
    lines.forEach(function (l) {
      var m = /^\s*(\d+)\s+(.+?)\s{2,}(.+?)\s{2,}\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(l);
      if (m) cli.templates.push({ id: m[1], label: m[1] + ': ' + m[2] + ' ' + m[3] + ' (' + m[8].trim() + ')' });
    });
    if (cli.cmd === 'createhd') cliRender();
  } catch (e) { /* ignore */ }
}
function cliCommand() {
  var spec = cliSpec(), args = [cli.cmd], display = [cli.cmd], missing = [];
  var writable = cliWritable();
  spec[2].forEach(function (o) {
    var req = o.charAt(0) === '*', key = req ? o.slice(1) : o, d = OPT[key], v = cli.vals[key], type = d[2];
    if (type === 'bool') { if (v) { args.push('-' + d[0]); display.push('-' + d[0]); } return; }
    if (v == null || v === '') { if (req) missing.push(d[1]); return; }
    var real = v;
    if (type === 'file') real = (key === 'input' && writable ? '/out/' : '/in/') + v;
    else if (type === 'out') real = '/out/' + base(v);
    args.push('-' + d[0], String(real));
    display.push('-' + d[0], String(v));
  });
  return { args: args, display: 'chdman ' + display.map(quoteArg).join(' '), missing: missing };
}
function cliPreview() {
  var c = cliCommand();
  $('#cliPreview').textContent = c.display + (c.missing.length ? '\n# still needed: ' + c.missing.join(', ') : '');
}
// a typed command's words as a shell splits them: "…" (where \" and \\ stand for " and \), '…' as
// it is, and \ before a space or a quote outside quotes (a name with a space: my\ game.cue)
function shellWords(line) {
  var out = [], cur = null, q = null;
  for (var i = 0; i < line.length; i++) {
    var c = line[i];
    if (q === "'") { if (c === "'") q = null; else cur += c; continue; }
    if (q === '"') {
      if (c === '"') q = null;
      else if (c === '\\' && (line[i + 1] === '"' || line[i + 1] === '\\')) cur += line[++i];
      else cur += c;
      continue;
    }
    if (/\s/.test(c)) { if (cur !== null) { out.push(cur); cur = null; } continue; }
    if (cur === null) cur = '';
    if (c === '"' || c === "'") q = c;
    // \ escapes a space, a quote or itself; before anything else it stays (a Windows path: C:\games\x.cue)
    else if (c === '\\' && i + 1 < line.length && /[\s"'\\]/.test(line[i + 1])) cur += line[++i];
    else cur += c;
  }
  if (cur !== null) out.push(cur);
  return out;
}
function cliParseText(text) {
  // quotes as phones type them (iOS smart punctuation) count as plain ones where they open or close a
  // word; inside one (Tony Hawk\u2019s.iso) they are part of the name
  var plain = text.trim()
    .replace(/(^|\s)[\u201c\u201d\u201e]/g, '$1"').replace(/[\u201c\u201d](?=\s|$)/g, '"')
    .replace(/(^|\s)[\u2018\u2019]/g, "$1'").replace(/[\u2018\u2019](?=\s|$)/g, "'");
  var toks = shellWords(plain), args = [];
  if (toks[0] && /^chdman(\.exe)?$/i.test(toks[0])) toks.shift();
  var cmd = toks[0];
  var writable = cmd === 'addmeta' || cmd === 'delmeta' || (cmd === 'verify' && toks.some(function (t) { return t === '-f' || t === '--fix'; }));
  for (var i = 0; i < toks.length; i++) {
    var t = toks[i], prev = toks[i - 1];
    if (i > 0 && FILE_FLAGS[prev]) {
      var name = base(t);
      // (apostrophes typed either way: ' or \u2019)
      var loose = function (n) { return n.toLowerCase().replace(/[\u2018\u2019]/g, "'"); };
      var f = cli.files.find(function (x) { return x.name === name; }) || cli.files.find(function (x) { return loose(x.name) === loose(name); });
      if (!f) throw new Error('"' + t + '" is not in the file list. Add it with "Add files" first.');
      args.push((writable && (prev === '-i' || prev === '--input') ? '/out/' : '/in/') + f.name);
    } else if (i > 0 && OUT_FLAGS[prev]) args.push('/out/' + base(t));
    else args.push(t);
  }
  return args;
}

async function cliRun() {
  var args, c;
  if (!(await ensureFolder())) { toast('Choose an output folder first (Settings).', 'err'); return; }
  await Store.ready;
  try {
    if (cli.textMode) args = cliParseText($('#cliText').value);
    else {
      c = cliCommand();
      if (c.missing.length) { toast('Please fill in: ' + c.missing.join(', '), 'err'); return; }
      args = c.args;
    }
  } catch (e) { toast(e.message, 'err'); return; }
  if (!args.length) return;
  var writable = [], inputs = [];
  var cmd0 = args[0];
  var isInPlace = cmd0 === 'addmeta' || cmd0 === 'delmeta' || (cmd0 === 'verify' && (args.indexOf('-f') >= 0 || args.indexOf('--fix') >= 0));
  var writeTarget = null;
  if (isInPlace) {
    for (var ai = 1; ai < args.length; ai++) {
      if ((args[ai - 1] === '-i' || args[ai - 1] === '--input') && /^\/out\//.test(args[ai])) {
        writeTarget = args[ai];
        break;
      }
    }
  }
  cli.files.forEach(function (f) {
    if (writeTarget === '/out/' + f.name) writable.push({ name: f.name, blob: f });
    else inputs.push({ name: f.name, blob: f });
  });
  var runDir = outDir;
  // results kept in memory, as for a conversion: ask first when they could be too large (what it reads,
  // twice that for an extraction, and the copies of inputs chdman changes); never stream in-place writes
  var cliOut = /^(info|listtemplates|verify|addmeta|delmeta|dumpmeta)$/.test(cmd0) ? 0 : (/^extract/.test(cmd0) ? 2 : 1) * inputs.reduce(function (n, i) { return n + i.blob.size; }, 0);
  var cliMode = settings.storage === 'folder' && runDir && !writable.length ? 'stream'
    : settings.storage === 'memory' || !Store.available ? 'mem' : 'opfs';
  if (!confirmMemory(memoryNeed({ outMode: cliMode, slots: cliOut ? 1 : 0, expected: cliOut, writable: writable }))) return;
  // the last command's results give way to this one's (only one command's results are shown)
  if (cli.last) {
    if (unsaved(cli.last) && !confirm('The last command\u2019s results haven\u2019t been saved. Run this one and delete them?')) return;
    Store.removeJob(cli.last.id);
    cli.last = null;
  }
  var res = $('#cliResult'), con = $('#cliConsole'), outs = $('#cliOuts'), prog = $('#cliProg');
  res.hidden = false;
  con.textContent = '$ ' + (c ? c.display : $('#cliText').value.trim()) + '\n';
  outs.replaceChildren();
  prog.hidden = false;
  var barBox = prog.querySelector('.bar'), barI = prog.querySelector('i'), ptext = prog.querySelector('.ptext');
  barBox.classList.add('indet');
  barBox.removeAttribute('aria-valuenow');
  barI.style.width = '';
  ptext.textContent = 'Running…';
  $('#cliRun').disabled = true;
  $('#cliCancel').hidden = false;
  cli.canceled = false;
  var cliAborted = new Promise(function (resolve) { cli.abortResolve = resolve; });
  var cjob = { id: 'cli' + uid(), state: 'done', outputs: [], el: null }, stalled = false, storageRefused = false, cliTuneOver = null;
  cli.last = cjob;
  acquireWake();
  try {
    await Promise.race([Engine.ready(), cliAborted]);
    if (cli.canceled) { var ce0 = new Error('Canceled'); ce0.canceled = true; throw ce0; }
    var isCreate = /^(create(cd|dvd|hd|raw)|copy)$/.test(cmd0);
    var ci = args.indexOf('-c');
    if (ci < 0) ci = args.indexOf('--compression');
    var comp = ci >= 0 ? args[ci + 1] : '';
    if (!Tuning.running) Tuning.select('general');
    if (Tuning.running) {
      ptext.textContent = 'Measuring this device\u2019s speed\u2026';
      await Promise.race([Tuning.running.catch(function () {}), cliAborted]);
      if (cli.canceled) { var ce1 = new Error('Canceled'); ce1.canceled = true; throw ce1; }
      ptext.textContent = 'Running\u2026';
    }
    var nt = threadCount();
    // (rates of codecs of the user's own say nothing about the presets')
    var cliTune = /^create(cd|dvd|hd|raw)$/.test(cmd0) && !comp ? Tuning.plan(inputs.reduce(function (n, f) { return n + (f.blob ? f.blob.size : 0); }, 0)) : null;
    if (cliTune) { nt = cliTune.counts[cliTune.counts.length - 1]; cliTuneOver = Tuning.during(); }
    cli.run = Engine.run({
      tune: cliTune,
      onTuned: function (m) { Tuning.adopt(Object.assign({ cap: nt }, m), 1); cliTuneOver(); },
      jobId: cjob.id, dirPath: Store.claim(cjob.id), args: args, inputs: inputs, writable: writable,
      slots: /^(info|listtemplates)$/.test(cmd0) || (cmd0 === 'verify' && !writable.length) ? 0 : cmd0 === 'extractcd' ? 101 : 3,
      outMode: cliMode, outDir: cliMode === 'stream' ? runDir : null,
      helpers: isCreate && comp !== 'none' && nt > 1 ? nt : /^(verify|extract(cd|dvd|hd|raw))$/.test(cmd0) ? readHelpers() : 0,
      onLine: function (s, t) { con.textContent += t + '\n'; con.scrollTop = con.scrollHeight; },
      onProgress: function (t) {
        if (stalledProgress(t)) { if (!stalled) { stalled = true; cli.run.cancel(); } return; }
        var m = /([\d.]+)% complete/.exec(t);
        if (m) { barBox.classList.remove('indet'); barBox.setAttribute('aria-valuenow', Math.round(+m[1])); barI.style.width = m[1] + '%'; ptext.textContent = t.trim(); }
      },
      onNotice: function (m) { if (m.level !== 'debug') con.textContent += m.message + '\n'; },
      onStall: function (text) { con.textContent += '[' + text + ']\n'; },
      onStorage: function (mode, reason) {
        if (cliMode !== 'opfs' || mode !== 'mem') return;
        var need = memoryNeed({ outMode: 'mem', slots: cliOut ? 1 : 0, expected: cliOut, writable: writable });
        if (!confirmMemory(need)) { storageRefused = true; if (cli.run) cli.run.cancel(); return; }
        if (reason !== 'NoModificationAllowedError' && reason !== 'InvalidStateError') { Store.available = false; updateChips(); }
      }
    });
    syncUnloadGuard();
    var r = await cli.run.promise;
    con.textContent += '\n[exit code ' + r.code + (r.error ? ': ' + r.error : '') + ']\n';
    // chdman reads a descriptor here byte for byte, as the Convert tab doesn't (decodeText, fixDescriptor)
    var desc = cmd0 === 'createcd' && args.find(function (a) { return /\.(cue|toc|gdi)$/i.test(a); });
    if (r.code !== 0 && desc && /no tracks|parsing input file/i.test(con.textContent)) {
      con.textContent += 'Here chdman reads the ' + ext(desc).toUpperCase() + ' file as it is. The Convert tab corrects what chdman can\u2019t read (a byte order mark, UTF-16, lower-case keywords): convert this disc there.\n';
    }
    con.scrollTop = con.scrollHeight;
    prog.hidden = true;
    cjob.outputs = r.code === 0 ? (r.outputs || []) : [];
    if (cjob.outputs.some(function (o) { return o.kind === 'opfs'; })) {
      cjob.title = 'Advanced conversion';
      if (!await publishOutputs(cjob, r)) con.textContent += cjob.recoveryWarning + '\n';
    }
    cjob.outputs.forEach(function (o) {
      if (o.kind === 'disk') { outs.append(outputRow({ folderName: runDir && runDir.name }, o)); return; }
      outs.append(el('div', { class: 'out' }, el('div', { class: 'nm' }, o.name, el('small', null, fmtBytes(o.size))),
        el('div', { class: 'row' }, saveButton([o], function () { saveOutput({ id: cjob.id, outputs: cjob.outputs }, o); }))));
    });
  } catch (e) {
    con.textContent += '\n' + (e.canceled ? (stalled ? '[stopped] ' + STALLED : storageRefused ? '[stopped] Browser storage unavailable; stopped rather than keep results in memory.' : '[canceled]') : 'Error: ' + e.message) + '\n';
    prog.hidden = true;
  } finally {
    if (!cjob.outputs.some(function (o) { return o.kind !== 'disk'; })) { Store.removeJob(cjob.id); if (cli.last === cjob) cli.last = null; }
    if (cliTuneOver) cliTuneOver();
    cli.run = null;
    cli.abortResolve = null;
    if (!current) releaseWake();
    syncUnloadGuard();
    $('#cliRun').disabled = false;
    $('#cliCancel').hidden = true;
  }
}

/* ============================================================
   input: pickers and drag & drop
   ============================================================ */
// iOS Safari deletes its temporary copies of picked files when a file input is
// reset or reused, which makes later reads fail ("The I/O read operation failed").
// So every pick uses a brand-new <input>, and used ones are kept, untouched.
var pickerHold = null;
function pickFiles(id, onFiles) {
  var old = document.getElementById(id);
  if (!pickerHold) { pickerHold = el('div', { hidden: true, 'aria-hidden': 'true' }); document.body.appendChild(pickerHold); }
  var inp = old.cloneNode(false);
  inp.removeAttribute('id');
  inp.addEventListener('change', function () {
    var list = Array.prototype.slice.call(inp.files || []);
    if (list.length) onFiles(list);
  });
  pickerHold.appendChild(inp);
  inp.click();
}
function readFailHint(msg) {
  if (!/I\/O read|NotReadable|could not be read|not readable/i.test(msg || '')) return msg;
  return 'The browser could not read the file (' + msg + '). On iPhone and iPad, keep the page open while it works; if the file is in iCloud Drive or another cloud app, make sure it is downloaded (or copy it to "On My iPhone") and add it again.';
}
function filesFromList(list) {
  return Array.prototype.map.call(list, function (f) { return { file: f, path: f.webkitRelativePath || f.name }; });
}
async function entriesFromDrop(dt) {
  var items = dt.items ? Array.prototype.slice.call(dt.items) : [];
  var hasEntries = items.length && items[0].webkitGetAsEntry;
  if (!hasEntries) return filesFromList(dt.files);
  var out = [];
  async function walk(entry, path) {
    if (entry.isFile) {
      await new Promise(function (res) { entry.file(function (f) { out.push({ file: f, path: path + f.name }); res(); }, function () { res(); }); });
    } else if (entry.isDirectory) {
      var reader = entry.createReader();
      var batch;
      do {
        batch = await new Promise(function (res) { reader.readEntries(res, function () { res([]); }); });
        for (var i = 0; i < batch.length; i++) await walk(batch[i], path + entry.name + '/');
      } while (batch.length);
    }
  }
  var roots = items.map(function (it) { return it.webkitGetAsEntry && it.webkitGetAsEntry(); }).filter(Boolean);
  for (var i = 0; i < roots.length; i++) await walk(roots[i], '');
  return out;
}

/* ============================================================
   init
   ============================================================ */
/* ============================================================
   viewport, scrolling model and keyboard handling
   ============================================================ */
var rootEl = document.documentElement;
function scrollMode() { return rootEl.classList.contains('mode-shell') ? 'shell' : 'doc'; }
function scrollRoot() { return scrollMode() === 'shell' ? $('#scroller') : (document.scrollingElement || rootEl); }
var tabScroll = {};
var measureQueued = false, touchActive = false;
function shellTouching() { return touchActive; }
function measureViewport() {
  measureQueued = false;
  var vv = window.visualViewport, kb = rootEl.classList.contains('kb-open');
  // pinch-zoom only moves the visual viewport: keep the layout as it is; when the soft keyboard is
  // open in shell mode on iOS, use visualViewport.height so the scroller stays above the keyboard
  if (!(vv && vv.scale > 1.01)) {
    var h = Math.round(kb && scrollMode() === 'shell' && vv && vv.height > 120 ? vv.height : window.innerHeight);
    if (h > 120) rootEl.style.setProperty('--app-h', h + 'px');
  }
  if (!kb) detectHostInsets();
  var top = $('.top');
  if (top) rootEl.style.setProperty('--top-h-real', top.offsetHeight + 'px');
  // in the shell model the document must never stay scrolled (iOS can leave it
  // offset after the keyboard closes or after a rotation)
  if (scrollMode() === 'shell' && !kb && !shellTouching() && (window.scrollY || window.scrollX)) window.scrollTo(0, 0);
  if (kb) keepFocusedVisible();
  if (diagOpen) fillDiag();
}
// Some in-app viewers already place the page below the status bar (and above the
// home bar) yet still report safe-area insets, which would double the spacing.
// If the visible height is already short by at least that inset, don't add it again.
function safeInsets() {
  var p = document.querySelector('#probes [data-p="safe"]');
  if (!p) return { top: 0, bottom: 0 };
  var cs = getComputedStyle(p);
  return { top: parseFloat(cs.paddingTop) || 0, bottom: parseFloat(cs.paddingBottom) || 0 };
}
function detectHostInsets() {
  if (scrollMode() !== 'shell') { rootEl.classList.remove('host-top', 'host-bottom'); return; }
  var ins = safeInsets();
  var landscape = window.innerWidth > window.innerHeight;
  var sw = screen.width, sh = screen.height;
  var screenH = landscape ? Math.min(sw, sh) : Math.max(sw, sh);
  var slack = screenH - window.innerHeight;
  if (window.visualViewport && window.visualViewport.scale > 1.01) return;
  var hostTop = ins.top > 0 && slack >= ins.top - 4;
  var hostBottom = ins.bottom > 0 && slack >= ins.top * (hostTop ? 1 : 0) + ins.bottom - 4;
  rootEl.classList.toggle('host-top', hostTop);
  rootEl.classList.toggle('host-bottom', hostBottom);
}
function queueMeasure() {
  if (measureQueued) return;
  measureQueued = true;
  (window.requestAnimationFrame || setTimeout)(measureViewport);
}
function settleMeasure() {
  // WKWebView reports stale sizes right after rotation: measure again once things settle
  queueMeasure();
  setTimeout(queueMeasure, 120);
  setTimeout(queueMeasure, 450);
  setTimeout(queueMeasure, 1000);
}
function isTextField(n) {
  if (!n || !n.tagName) return false;
  if (n.tagName === 'TEXTAREA') return true;
  return n.tagName === 'INPUT' && /^(text|number|search|email|url|tel|password)$/i.test(n.type || 'text');
}
function keepFocusedVisible() {
  var a = document.activeElement;
  if (isTextField(a) && a.scrollIntoView) a.scrollIntoView({ block: 'center', inline: 'nearest' });
}
function setScrollMode(mode) {
  var want = mode === 'page' ? 'doc' : mode === 'app' ? 'shell' : rootEl.getAttribute('data-auto-mode') || 'doc';
  rootEl.classList.remove('mode-doc', 'mode-shell');
  rootEl.classList.add('mode-' + want);
  window.scrollTo(0, 0);
  var sc = $('#scroller');
  if (sc) sc.scrollTop = 0;
  detectHostInsets();
  settleMeasure();
  updateScrollHint();
}
function updateScrollHint() {
  var h = $('#scrollHint');
  if (!h) return;
  var auto = rootEl.getAttribute('data-auto-mode');
  h.textContent = 'Now using: ' + (scrollMode() === 'shell' ? 'fixed header' : 'page scrolling') +
    (settings.scroll === 'auto' ? ' (picked automatically' + (auto === 'shell' ? ': in-app viewer or installed app detected)' : ': regular browser)') : '') + '.';
}
function initViewport() {
  window.addEventListener('resize', queueMeasure);
  // the status line's own width: window resizes, and also a scrollbar appearing or fonts loading
  if (window.ResizeObserver) {
    new ResizeObserver(function () { fitChips(); }).observe($('#chips'));
  }
  else window.addEventListener('resize', fitChips);
  window.addEventListener('orientationchange', settleMeasure);
  window.addEventListener('pageshow', settleMeasure);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) settleMeasure(); });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', queueMeasure);
  }
  if (window.ResizeObserver) {
    var ro = new ResizeObserver(queueMeasure);
    ro.observe($('.top'));
    // iOS web views often report safe-area insets only some time after load (WebKit bug 191872):
    // the probe's padding is the inset, so its size changing means the insets changed
    var probe = document.querySelector('#probes [data-p="safe"]');
    if (probe) ro.observe(probe, { box: 'border-box' });
  }
  if (screen.orientation && screen.orientation.addEventListener) screen.orientation.addEventListener('change', settleMeasure);
  // Fixed-header layout: the page itself must never move under the finger, even
  // while the host is still settling its size. Only real scroll areas (the content
  // area, logs, the settings sheet, text boxes) may scroll, and they don't hand the
  // gesture over to the page when they reach their ends.
  var touchY = 0, touchX = 0, touching = false;
  function scrollableAncestor(n, dy) {
    for (; n && n !== document.body && n !== rootEl; n = n.parentElement) {
      if (n.nodeType !== 1) continue;
      var cs = getComputedStyle(n);
      var oy = cs.overflowY;
      if ((oy === 'auto' || oy === 'scroll' || n.tagName === 'TEXTAREA' || n.tagName === 'DIALOG') && n.scrollHeight > n.clientHeight + 1) {
        var atTop = n.scrollTop <= 0, atBottom = n.scrollTop + n.clientHeight >= n.scrollHeight - 1;
        if ((dy > 0 && !atTop) || (dy < 0 && !atBottom)) return n;
      }
    }
    return null;
  }
  document.addEventListener('touchstart', function (e) {
    touching = touchActive = true;
    if (e.touches.length === 1) { touchY = e.touches[0].clientY; touchX = e.touches[0].clientX; }
  }, { passive: true });
  document.addEventListener('touchend', function (e) { if (!e.touches.length) { touching = touchActive = false; queueMeasure(); } }, { passive: true });
  document.addEventListener('touchcancel', function () { touching = touchActive = false; queueMeasure(); }, { passive: true });
  document.addEventListener('touchmove', function (e) {
    if (scrollMode() !== 'shell' || e.touches.length !== 1) return; // leave pinch-zoom alone
    var t = e.touches[0], dy = t.clientY - touchY, dx = t.clientX - touchX;
    if (Math.abs(dx) > Math.abs(dy)) return; // horizontal swipes (code blocks, tables) are fine
    if (!scrollableAncestor(e.target, dy) && e.cancelable) e.preventDefault();
  }, { passive: false });
  window.addEventListener('scroll', function () {
    // if the host still managed to move the page, put it back once the finger is up
    if (scrollMode() === 'shell' && !touching && !rootEl.classList.contains('kb-open') && (window.scrollY || window.scrollX)) queueMeasure();
  }, { passive: true });

  // soft keyboard: hide the floating bar while typing on touch screens
  document.addEventListener('focusin', function (e) {
    if (isTextField(e.target) && window.matchMedia && matchMedia('(pointer: coarse)').matches) rootEl.classList.add('kb-open');
  });
  document.addEventListener('focusout', function () {
    setTimeout(function () {
      if (!isTextField(document.activeElement)) { rootEl.classList.remove('kb-open'); settleMeasure(); }
    }, 60);
  });
  settleMeasure();
}

var patchLoaded = false;
function loadPatch() {
  if (patchLoaded) return;
  var src = document.getElementById('patch-src'), pre = document.getElementById('patchPre');
  if (!src || !pre) return;
  patchLoaded = true;
  var txt = src.textContent;
  if (!txt || !txt.trim()) return;
  gunzip(b64bytes(txt), +src.getAttribute('data-size')).then(function (bytes) {
    src.textContent = '';
    pre.textContent = new TextDecoder().decode(bytes);
  }, function (e) {
    patchLoaded = false;
    pre.textContent = 'Could not unpack source changes (' + (e && e.message || e) + ').';
  });
}

function switchTab(name) {
  var root = scrollRoot();
  if (activeTab === name) {
    // tapping the current tab again jumps to the top, like native tab bars
    root.scrollTo({ top: 0, behavior: scrollBehavior() });
    return;
  }
  tabScroll[activeTab] = root.scrollTop;
  $$('.tab').forEach(function (t) {
    var on = t.getAttribute('data-tab') === name;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
  });
  $$('section.panel').forEach(function (p) { p.hidden = p.id !== 'tab-' + name; });
  activeTab = name;
  if (name === 'help') loadPatch();
  root.scrollTop = tabScroll[name] || 0;
  updateDock();
}

/* screen info for troubleshooting layouts on unusual devices */
var diagOpen = false;
function fillDiag() {
  var out = $('#diagText');
  if (!out) return;
  var probes = {};
  $$('#probes [data-p]').forEach(function (p) { probes[p.getAttribute('data-p')] = p; });
  var cs = getComputedStyle(probes.safe);
  var vv = window.visualViewport;
  var mm = function (q) { return window.matchMedia && matchMedia(q).matches; };
  var lines = [
    'Discpress ' + APP_VERSION + ' (engine ' + ENGINE_SHA + ')',
    'Discpress layout: ' + scrollMode() + ' (auto: ' + rootEl.getAttribute('data-auto-mode') + ', setting: ' + settings.scroll + ')',
    'window inner: ' + innerWidth + ' x ' + innerHeight + '   outer: ' + outerWidth + ' x ' + outerHeight,
    'screen: ' + screen.width + ' x ' + screen.height + '   dpr: ' + (window.devicePixelRatio || 1),
    'visual viewport: ' + (vv ? Math.round(vv.width) + ' x ' + Math.round(vv.height) + ' at ' + Math.round(vv.offsetLeft) + ',' + Math.round(vv.offsetTop) + ' scale ' + vv.scale.toFixed(2) : 'n/a'),
    'units: vh ' + probes.vh.offsetHeight + '  dvh ' + probes.dvh.offsetHeight + '  svh ' + probes.svh.offsetHeight + '  lvh ' + probes.lvh.offsetHeight,
    'safe area (t r b l): ' + [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map(function (v) { return parseFloat(v) || 0; }).join(' '),
    'host insets: ' + (rootEl.classList.contains('host-top') ? 'top ' : '') + (rootEl.classList.contains('host-bottom') ? 'bottom' : '') + '   ' +
    'app height: ' + getComputedStyle(rootEl).getPropertyValue('--app-h').trim() + '   header: ' + ($('.top') ? $('.top').offsetHeight : 0),
    'page scroll: ' + Math.round(window.scrollY) + ' / ' + (document.scrollingElement ? document.scrollingElement.scrollHeight : 0) + '   content scroll: ' + Math.round($('#scroller').scrollTop) + ' / ' + $('#scroller').scrollHeight,
    'display: ' + (mm('(display-mode: standalone)') ? 'standalone' : mm('(display-mode: fullscreen)') ? 'fullscreen' : 'browser') +
      '   pointer: ' + (mm('(pointer: coarse)') ? 'coarse' : 'fine') + '   hover: ' + (mm('(hover: hover)') ? 'yes' : 'no') +
      '   orientation: ' + (mm('(orientation: portrait)') ? 'portrait' : 'landscape'),
    'text scale: ' + getComputedStyle(rootEl).fontSize + '   theme: ' + (mm('(prefers-color-scheme: dark)') ? 'dark' : 'light'),
    'device: ' + device.browser + ' / ' + device.os + '   memory budget: ' + device.budget + ' MiB   idle workers: ' + device.pool + ' MiB',
    'cores reported: ' + (device.processors || '?') + '   threads: ' + (settings.threads === 'auto' ? 'auto, using ' : '') + threadCount() + '   SIMD: ' + (Engine.module ? (Engine.simd ? 'yes' : 'no') : '?'),
    'speed test: ' + (Tuning.result ? Tuning.result.steps.map(function (x) { return x[0] + ' → ' + x[1] + ' MB/s'; }).join(', ') + ' (' + new Date(Tuning.result.date).toISOString().slice(0, 10) + ')' : 'not run yet'),
    'agent: ' + navigator.userAgent
  ];
  if (lastConversion) lines.push('Last conversion (local counters) ' + JSON.stringify(lastConversion, function (_, v) {
    return typeof v === 'number' ? Math.round(v) : v;
  }));
  out.textContent = lines.join('\n');
}

function setChip(id, text, cls) {
  var c = document.getElementById(id);
  if (!c) {
    c = el('span', { class: 'chip', id: id }, el('i'));
    var tgtChip = document.getElementById('chipTarget');
    if (tgtChip && tgtChip.parentNode === $('#chips')) $('#chips').insertBefore(c, tgtChip);
    else $('#chips').append(c);
  }
  var nextCls = 'chip' + (cls ? ' ' + cls : '');
  var parts = Array.isArray(text) ? text : [text];
  var sig = nextCls + '\n' + parts.map(function (p) { return typeof p === 'string' ? p : (p && p.textContent || ''); }).join('');
  if (c._sig === sig) return;
  c._sig = sig;
  c.className = nextCls;
  // text: a string, or a list of strings and elements (a span.opt is left out on narrow screens)
  c.replaceChildren.apply(c, [el('i')].concat(parts));
  fitChips();
}
// the status line stays on one line: threads gives way first, then target on very narrow screens
function updateQueueTools() {
  var target = $('#queueTarget');
  target.hidden = !jobs.length || !$('#chipTarget').classList.contains('squeezed');
  target.textContent = 'Target · ' + targetProfile().short;
  $('#queueTools').hidden = !jobs.length || $('#queueMissing').hidden;
}
function fitChips() {
  var box = document.getElementById('chips');
  if (!box) return;
  var order = [document.getElementById('chipThreads'), document.getElementById('chipTarget')];
  order.forEach(function (el) { if (el) el.classList.remove('squeezed'); });
  var anyCut = function () {
    if (box.scrollWidth > box.clientWidth + 1) return true;
    for (var k = 0; k < box.children.length; k++) {
      var ch = box.children[k];
      if (!ch.classList.contains('squeezed') && ch.scrollWidth > ch.clientWidth + 1) return true;
    }
    return false;
  };
  for (var i = 0; i < order.length; i++) {
    var c = order[i];
    if (c && anyCut()) c.classList.add('squeezed');
  }
  updateQueueTools();
}

async function refreshStorageInfo() {
  var est = await Store.estimate(), s = $('#storageInfo'), pb = $('#persistStorage');
  if (!s) return;
  var persisted = false;
  if (navigator.storage && navigator.storage.persisted) {
    try { persisted = await navigator.storage.persisted(); } catch (e) { /* ignore */ }
  }
  if (!Store.available) {
    s.textContent = 'Private storage is not available in this browser; results are kept in memory.';
    if (pb) pb.hidden = true;
  } else if (est && est.quota) {
    var free = Math.max(0, est.quota - est.usage);
    var cap10g = est.quota <= 10.5 * 1073741824 && est.quota >= 8 * 1073741824;
    s.textContent = 'Available to this page: about ' + fmtBytes(free) + ' free' +
      (persisted ? ' (protected).' : '.') +
      (cap10g ? ' Browser storage is capped around 10 GB here; use “Straight into a folder” for large batches or DVD-9 libraries.' : '');
    if (pb) pb.hidden = !navigator.storage || !navigator.storage.persist || persisted;
  } else {
    s.textContent = '';
    if (pb) pb.hidden = true;
  }
}

function init() {
  // tabs
  $('#brandLink').addEventListener('click', function (e) { e.preventDefault(); if (activeTab !== 'convert') switchTab('convert'); scrollRoot().scrollTo({ top: 0, behavior: scrollBehavior() }); });
  var patchBox = $('#patchBox');
  if (patchBox) patchBox.addEventListener('toggle', function () { if (patchBox.open) loadPatch(); });
  initViewport();
  updateTabCount(); // the drop zone's wording for this device (touch screens choose, others drop)
  $$('.tab').forEach(function (t) { t.addEventListener('click', function () { switchTab(t.getAttribute('data-tab')); }); });
  // the tab list's keys: arrows, Home and End move to and open a tab
  $('.tabs').addEventListener('keydown', function (e) {
    var tabs = $$('.tab'), i = tabs.indexOf(document.activeElement);
    if (i < 0) return;
    var to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (to == null) return;
    e.preventDefault();
    var t = tabs[(to + tabs.length) % tabs.length];
    switchTab(t.getAttribute('data-tab'));
    t.focus();
  });

  // pickers
  var fi = $('#fileInput'), di = $('#dirInput');
  $('#addFiles').addEventListener('click', function () { pickFiles('fileInput', function (l) { addEntries(filesFromList(l)); }); });
  var canPickFolder = ('webkitdirectory' in di && !isTouchOS) || (typeof window.showDirectoryPicker === 'function' && !isIOS);
  if (canPickFolder) {
    $('#addFolder').hidden = false;
    $('#addFolder').addEventListener('click', async function () {
      if (isTouchOS && typeof window.showDirectoryPicker === 'function') {
        try {
          var root = await window.showDirectoryPicker({ mode: 'read' });
          var list = [];
          async function walkHandle(dir, prefix) {
            for await (var entry of dir.values()) {
              if (entry.kind === 'file') list.push({ file: await entry.getFile(), path: prefix + entry.name });
              else if (entry.kind === 'directory') await walkHandle(entry, prefix + entry.name + '/');
            }
          }
          await walkHandle(root, root.name + '/');
          if (list.length) addEntries(list);
        } catch (e) { /* canceled */ }
        return;
      }
      pickFiles('dirInput', function (l) { addEntries(filesFromList(l)); });
    });
  }


  // drag & drop anywhere
  var drop = $('#drop'), depth = 0;
  window.addEventListener('dragenter', function (e) { if (e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') >= 0) { depth++; drop.classList.add('over'); } });
  window.addEventListener('dragleave', function () { depth = Math.max(0, depth - 1); if (!depth) drop.classList.remove('over'); });
  window.addEventListener('dragover', function (e) { e.preventDefault(); });
  window.addEventListener('drop', async function (e) {
    e.preventDefault();
    depth = 0;
    drop.classList.remove('over');
    if (!e.dataTransfer) return;
    var entries = await entriesFromDrop(e.dataTransfer);
    if ($('#tab-cli').hidden === false) {
      cliAddFiles(entries.map(function (x) { return x.file; }));
    } else if (entries.length) addEntries(entries);
  });

  $('#queueTarget').addEventListener('click', function () {
    $('#settingsBtn').click();
    $('#setTarget').focus();
  });
  $('#queueMissing').addEventListener('click', function () {
    var blocked = jobs.find(function (j) { return j.el && !j.invalid && j.state === 'blocked'; });
    if (!blocked || !blocked.el) return;
    blocked.el.scrollIntoView({ block: 'center' });
    var action = blocked.ui.notes.querySelector('button') || $('#addFiles');
    action.focus({ preventScroll: true });
  });
  // dock
  $('#startAll').addEventListener('click', async function () {
    if (this.disabled) return;
    this.disabled = true;
    try { await startAll(); }
    catch (e) { toast('Could not check the destination folder. ' + e.message, 'err'); }
    finally { this.disabled = false; }
  });
  $('#clearDone').addEventListener('click', function () {
    var done = jobs.filter(function (j) { return j.state === 'done' || j.state === 'canceled' || j.state === 'error'; });
    var n = done.filter(unsaved).length;
    if (n && !confirm(plural(n, 'finished job') + ' ha' + (n > 1 ? 've' : 's') + ' results that haven\u2019t been saved. Remove ' + (n > 1 ? 'them' : 'it') + ' and delete the results?')) return;
    done.forEach(function (j) { removeJob(j, true, false, true); });
    if (jobs.length < 3) jobs.forEach(function (j) { refreshJob(j, true); });
    renderChdAudit();
    updateTabCount();
    updateDock();
  });
  $('#dlAll').addEventListener('click', function () { downloadMany(jobs.filter(function (j) { return j.state === 'done'; })); });
  $('#saveAll').addEventListener('click', function () { saveToFolder(jobs.filter(function (j) { return j.state === 'done' && j.outputs.length; })); });

  // settings
  var dlg = $('#settings'), thr = $('#setThreads');
  var beforeCompat = 'auto';
  function applyTargetChange(val) {
    if (!Object.prototype.hasOwnProperty.call(TARGETS, val)) val = 'auto';
    if (val === 'legacy' && settings.target !== 'legacy') beforeCompat = settings.target;
    settings.target = val;
    settings.compat = val === 'legacy';
    saveSettings();
    if ($('#targetSelect')) $('#targetSelect').value = settings.target;
    if ($('#setTarget')) $('#setTarget').value = settings.target;
    if ($('#setCompat')) $('#setCompat').checked = !!settings.compat;
    if ($('#targetInfo')) $('#targetInfo').textContent = targetProfile().desc;
    jobs.forEach(function (j) {
      if (j.kind === 'create' && (j.state === 'ready' || j.state === 'blocked')) {
        refreshTarget(j);
        refreshJob(j, true);
      } else if (j.kind === 'chd') {
        refreshJob(j, true);
      }
    });
    renderChdAudit();
    requestAnimationFrame(fitChips);
    updateDock();
  }
  if ($('#targetSelect')) {
    $('#targetSelect').value = settings.target;
    $('#targetSelect').addEventListener('change', function (e) { applyTargetChange(e.target.value); });
  }
  if ($('#setTarget')) {
    $('#setTarget').value = settings.target;
    if ($('#targetInfo')) $('#targetInfo').textContent = targetProfile().desc;
    $('#setTarget').addEventListener('change', function (e) { applyTargetChange(e.target.value); });
  }
  if ($('#folderLayoutRow') && window.showDirectoryPicker) $('#folderLayoutRow').hidden = false;
  if ($('#setFolderLayout')) {
    $('#setFolderLayout').value = settings.folderLayout || 'flat';
    $('#setFolderLayout').addEventListener('change', function (e) { settings.folderLayout = e.target.value; saveSettings(); });
  }
  if ($('#setM3uLayout')) {
    $('#setM3uLayout').value = settings.m3uLayout || 'auto';
    $('#setM3uLayout').addEventListener('change', function (e) { settings.m3uLayout = e.target.value; saveSettings(); refreshDiscSets(); });
  }
  thr.append(el('option', { value: 'auto' }, 'Automatic (recommended)'));
  for (var t = 1; t <= maxThreads; t++) thr.append(el('option', { value: t }, t === 1 ? '1 (single thread)' : t + ' threads' + (t === cores ? ' (all cores)' : '')));
  thr.value = settings.threads;
  thr.addEventListener('change', function () { settings.threads = thr.value === 'auto' ? 'auto' : +thr.value; saveSettings(); updateChips(); });
  $('#retune').addEventListener('click', async function () {
    var b = $('#retune'), info = $('#retuneInfo');
    if (Tuning.running) return;
    if (current || cli.run) { info.textContent = 'Wait for the running job to finish first.'; return; }
    b.disabled = true;
    try {
      var result = await Tuning.measure(function (n, rate) { info.textContent = plural(n, 'thread') + ': ' + rate.toFixed(1) + ' MB/s'; });
      info.textContent = result.skewed ? 'Measurement interrupted. Keep the page visible and try again.' : '';
    } catch (e) { info.textContent = 'Measuring failed: ' + e.message; }
    b.disabled = false;
    fillDiag();
  });
  if (!window.showDirectoryPicker) {
    var fo = $('#setStorage option[value="folder"]');
    if (fo) fo.remove();
    if (settings.storage === 'folder') settings.storage = 'auto';
  }
  $('#setStorage').value = settings.storage;
  $('#folderRow').hidden = settings.storage !== 'folder';
  if ($('#safHint') && device.android) $('#safHint').hidden = false;
  if (window.showDirectoryPicker) {
    HandleStore.get('outDir').then(async function (h) {
      if (!h || outDir) return;
      try {
        var perm = typeof h.queryPermission === 'function' ? await h.queryPermission({ mode: 'readwrite' }) : 'prompt';
        if (perm === 'granted') {
          outDir = h;
          if ($('#folderName')) $('#folderName').textContent = outDir.name;
          updateChips();
        } else {
          savedOutDir = h;
          if ($('#folderName')) $('#folderName').textContent = h.name + ' (click Choose folder or Start to reconnect)';
          updateChips();
        }
      } catch (e) { /* ignore */ }
    });
  }
  function refreshRecoveryOptions() {
    jobs.forEach(function (job) {
      if (job.kind === 'create' && job.state === 'ready') refreshJob(job, true);
    });
  }
  $('#setStorage').addEventListener('change', function (e) {
    settings.storage = e.target.value;
    saveSettings();
    $('#folderRow').hidden = settings.storage !== 'folder';
    if (settings.storage === 'folder' && !outDir) pickFolder();
    refreshRecoveryOptions();
    updateChips();
  });
  $('#useDeviceDefaults').addEventListener('click', function () {
    settings.threads = settings.storage = 'auto';
    thr.value = $('#setStorage').value = 'auto';
    $('#folderRow').hidden = true;
    $('#retuneInfo').textContent = '';
    saveSettings();
    refreshRecoveryOptions();
    updateChips();
    updateDock();
    $('#deviceProfile summary').focus();
    announce('Threads and storage set to Automatic.');
  });
  $('#pickFolder').addEventListener('click', function () { pickFolder(); });
  $('#memTipBtn').addEventListener('click', function () {
    settings.storage = 'folder'; saveSettings();
    $('#setStorage').value = 'folder'; $('#folderRow').hidden = false;
    refreshRecoveryOptions();
    pickFolder().then(updateChips);
  });
  if (!window.showDirectoryPicker) $('#memTipBtn').hidden = true;
  var ways = [];
  if (window.showDirectoryPicker) ways.push('have results written straight into a folder');
  if (location.protocol !== 'https:') ways.push('use Discpress online at ' + HOSTED_URL.replace(/^https:\/\//, '') + ', which keeps results on disk');
  $('#memTipWays').textContent = ways.length ? ways.join(', or ') + '.' : 'save each result as soon as it is ready.';
  $('#setRename').checked = settings.rename;
  $('#setRename').addEventListener('change', function (e) {
    settings.rename = e.target.checked; saveSettings();
    // (jobs waiting in the queue too: they haven't started)
    jobs.forEach(function (j) {
      if (j.state === 'running' || j.state === 'done' || j.outEdited || j.run) return;
      j.opts.out = desiredOutName(j) || j.title;
      refreshJob(j, true);
    });
  });
  $('#setCompat').checked = !!settings.compat;
  $('#setCompat').addEventListener('change', function (e) {
    applyTargetChange(e.target.checked ? 'legacy' : beforeCompat);
  });
  $('#setVerify').checked = !!settings.verifyAfter;
  $('#setVerify').addEventListener('change', function (e) { settings.verifyAfter = e.target.checked; saveSettings(); });
  $('#setKeepCue').checked = !!settings.keepCue;
  $('#setKeepCue').addEventListener('change', function (e) {
    settings.keepCue = e.target.checked; saveSettings();
    jobs.forEach(function (j) { if (j.el && j.kind === 'create') refreshJob(j); });
  });
  if (window.Notification) {
    $('#notifyRow').hidden = false;
    $('#setNotify').checked = !!settings.notify && Notification.permission === 'granted';
    $('#setNotify').addEventListener('change', async function (e) {
      var box = e.target;
      if (box.checked && Notification.permission !== 'granted') {
        var p = 'denied';
        try { p = await Notification.requestPermission(); } catch (x) { /* not allowed to ask */ }
        if (p !== 'granted') { box.checked = false; toast('The browser didn\u2019t allow notifications for this page. You can allow them in its site settings.', 'err'); }
      }
      settings.notify = box.checked; saveSettings();
    });
  }
  $('#setWake').checked = settings.wake;
  $('#setWake').addEventListener('change', function (e) { settings.wake = e.target.checked; saveSettings(); if (!settings.wake) releaseWake(); });
  $('#setScroll').value = settings.scroll || 'auto';
  $('#setScroll').addEventListener('change', function (e) { settings.scroll = e.target.value; saveSettings(); setScrollMode(settings.scroll); });
  updateScrollHint();
  $('#diagBox').addEventListener('toggle', function () { diagOpen = $('#diagBox').open; if (diagOpen) fillDiag(); });
  $('#diagCopy').addEventListener('click', function () {
    fillDiag();
    var t = $('#diagText').textContent;
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(function () { toast('Screen info copied.'); }, function () { toast('Copy failed; take a screenshot instead.', 'err'); });
    else toast('Copy is not available here; take a screenshot instead.', 'err');
  });
  $('#setTheme').value = settings.theme;
  $('#setTheme').addEventListener('change', function (e) { settings.theme = e.target.value; saveSettings(); applyTheme(); });
  $('#settingsBtn').addEventListener('click', function () { refreshStorageInfo(); if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', ''); });
  $('#settingsClose').addEventListener('click', function () { if (dlg.close) dlg.close(); else dlg.removeAttribute('open'); });
  keepClicks();
  // Light-dismiss for #settings: native closedBy='any' when supported, else pointerdown+pointerup bounds check
  if ('closedBy' in HTMLDialogElement.prototype) {
    dlg.closedBy = 'any';
  } else {
    var downOutside = false;
    var outsideDlg = function (e) {
      var r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    dlg.addEventListener('pointerdown', function (e) { downOutside = e.target === dlg && outsideDlg(e); });
    dlg.addEventListener('pointerup', function (e) { if (downOutside && e.target === dlg && outsideDlg(e) && dlg.close) dlg.close(); downOutside = false; });
  }
  dlg.addEventListener('close', function () { dlg.returnValue = ''; });
  var persistBtn = $('#persistStorage');
  if (persistBtn && navigator.storage && navigator.storage.persist) {
    persistBtn.addEventListener('click', async function () {
      try {
        var ok = await navigator.storage.persist();
        toast(ok ? 'Temporary storage is now protected from automatic eviction.' : 'The browser kept temporary storage as best-effort.');
      } catch (e) { toast('Could not protect storage in this browser.', 'err'); }
      refreshStorageInfo();
    });
  }
  $('#clearStorage').addEventListener('click', async function () {
    var busy = jobs.some(function (j) { return j.state === 'running'; });
    if (busy) { toast('Wait for the running job to finish first.', 'err'); return; }
    if (!confirm('Delete all finished results from browser storage? Download anything you need first.')) return;
    for (var i = 0; i < jobs.length; i++) if (jobs[i].state === 'done') {
      var finished = jobs[i];
      stopVerify(finished);
      await Store.removeJob(finished.storeId || finished.id, finished.storeSession && finished.storeSession !== Store.session ? finished.storeSession : undefined);
      finished.outputs = [];
      finished.state = 'ready';
      if (finished.kind === 'create') refreshTarget(finished);
      refreshJob(finished, true);
    }
    if (cli.last && !cli.run) { await Store.removeJob(cli.last.id); cli.last = null; $('#cliOuts').replaceChildren(); }
    var earlier = Recovery.earlier;
    Recovery.earlier = [];
    for (var j = 0; j < earlier.length; j++) await Store.removeJob(earlier[j].jobId, earlier[j].session);
    var res = Recovery.resumable;
    Recovery.resumable = [];
    for (var r = 0; r < res.length; r++) await Store.removeJob(res[r].jobId, res[r].session);
    renderEarlier();
    try {
      var root = await navigator.storage.getDirectory();
      var work = await root.getDirectoryHandle('chdman-work', { create: true });
      await Store.cleanupStale(work);
      await Unzip.prune();
      await Unzip.cleanup();
    } catch (e) { /* ignore */ }
    refreshStorageInfo();
    updateDock();
    toast('Temporary storage cleared.');
  });

  // Flush active OPFS buffers, request an urgent checkpoint, and reap idle pooled workers on pagehide
  window.addEventListener('pagehide', function () {
    Recovery.leave();
    if (current && current.run && current.run.postVisibility) current.run.postVisibility(true);
    Engine.reapPools();
  });
  // Phones and tablets with Chromium's PressureObserver ease off under lasting CPU load (pressureLimit)
  if (isMobile && typeof window.PressureObserver === 'function') {
    try {
      var po = new window.PressureObserver(function (records) {
        var last = records && records[records.length - 1];
        if (last) setCpuCritical(last.state === 'critical');
      });
      po.observe('cpu', { sampleInterval: 5000 }).catch(function () {});
    } catch (e) { /* unsupported */ }
  }
  // Shorten checkpoint interval when running unplugged on low battery (<25%)
  if (navigator.getBattery) {
    navigator.getBattery().then(function (bat) {
      var upd = function () { lowBattery = !bat.charging && bat.level < 0.25; };
      upd();
      bat.addEventListener('chargingchange', upd);
      bat.addEventListener('levelchange', upd);
    }).catch(function () {});
  }

  cliInit();
  updateDock();
  updateChips();

  Store.init().then(function () {
    updateChips();
    renderEarlier();
    jobs.forEach(function (j) { matchResumable(j); });
    DatStore.load();
  });
  $('#datAdd').addEventListener('click', function () { pickFiles('datInput', function (l) { addEntries(filesFromList(l)); }); });
  initHosted();
  initIosTip();
  Engine.ready().then(function () {
    setChip('chipEngine', ['Engine ready', Engine.simd ? '' : el('span', { class: 'opt' }, ' (without SIMD)')], 'ok');
    $('#deviceEngine').textContent = Engine.simd ? 'WebAssembly with SIMD' : 'Standard WebAssembly';
  }, function (e) {
    $('#deviceEngine').textContent = 'Unavailable';
    setChip('chipEngine', 'Engine unavailable', 'err');
    $('#fatal').append(el('div', { class: 'note err fatal', role: 'alert' }, el('b', null, 'This browser cannot run Discpress. '), e.message));
  });
}

function updateDeviceProfile(nt) {
  var auto = settings.threads === 'auto', store = settings.storage;
  var storage = store === 'folder' ? 'Output folder' : store === 'memory' ? 'Memory only' :
    !Store.checked ? 'Checking storage…' : Store.available ? 'Browser storage' : 'Memory only';
  $('#deviceName').textContent = device.browser + ' · ' + device.os;
  $('#deviceStatus').textContent = (auto ? 'Auto' : 'Manual') + ' · ' + plural(nt, 'thread') + ' · ' + storage;
  var hw = device.processors ? plural(device.processors, 'logical CPU') : 'CPU count hidden';
  $('#deviceHardware').textContent = hw + (device.ram ? ' · ~' + device.ram + ' GiB RAM' : ' · RAM hidden');
  $('#deviceLimit').textContent = plural(Tuning.cap, 'thread') + (device.constrained ? ' to limit memory use' : '');
  $('#deviceBudget').textContent = device.budget + ' MiB';
  $('#useDeviceDefaults').hidden = auto && store === 'auto';
}

function updateChips() {
  var nt = threadCount(), auto = settings.threads === 'auto';
  updateDeviceProfile(nt);
  setChip('chipThreads', [auto ? el('span', { class: 'opt' }, 'Auto \u00b7 ') : '', plural(nt, 'thread')], '');
  var ti = $('#threadsInfo'), rr = $('#retuneRow');
  if (ti) {
    var advice = !auto ? 'Your choice overrides automatic thread selection.' :
      Tuning.cap === 1 ? 'Auto uses one thread to limit memory use.' : Tuning.result
      ? 'Measured on this device: ' + plural(Tuning.result.threads, 'thread') + ' (about ' + Tuning.result.rate.toFixed(1) + ' MB/s of test data).'
      : 'Conversions start with ' + plural(nt, 'thread') + '. The first one' + (isMobile ? '' : ' of more than 128 MiB') + ' finds the best number while it runs, and later ones use that. You can also measure now.';
    if (pressureLimit(nt) < nt) advice += ' This device has been busy for a while. CHD compression is limited to ' + plural(pressureLimit(nt), 'thread') + ' for now.';
    ti.textContent = advice;
    rr.hidden = !auto || Tuning.cap === 1;
    $('#retune').textContent = Tuning.result ? 'Measure again' : 'Measure now';
  }
  if (settings.storage === 'folder') setChip('chipStore', outDir ? 'Saving to \u201c' + outDir.name + '\u201d' : savedOutDir ? 'Folder \u201c' + savedOutDir.name + '\u201d (reconnect)' : 'Output folder not chosen', outDir ? 'ok' : 'warn');
  else {
    var mem = settings.storage === 'memory' || !Store.available;
    setChip('chipStore', mem ? 'Results in memory' : 'Large files OK', mem ? 'warn' : 'ok');
  }
  var tip = $('#memTip');
  if (tip) tip.hidden = !(Store.checked && !Store.available && settings.storage !== 'folder');
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();

})();
