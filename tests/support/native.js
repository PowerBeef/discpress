// Native chdman as a reference ("oracle") for the browser build. Unless CHDMAN=... names one,
// prefers unmodified chdman 0.289 built from the MAME release (build/chdman-0.289, see
// scripts/build-upstream.sh), then the engine's own native build (build/chdman-native, see
// scripts/build-native.sh), then a chdman on PATH (e.g. the mame-tools package).
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CACHE, ROOT, FIXTURES } from './paths.js';

function probe(bin) {
  try {
    const out = execFileSync(bin, [], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return out;
  } catch (e) {
    const out = String(e.stdout || '') + String(e.stderr || '');
    return /CHD\) manager/.test(out) ? out : null;
  }
}

const binaryHashes = new Map();
function binaryHash(bin) {
  if (!binaryHashes.has(bin)) {
    let resolved = bin;
    if (!bin.includes('/')) {
      try { resolved = execFileSync('sh', ['-c', 'command -v "$0"', bin], { encoding: 'utf8' }).trim(); } catch { /* keep the name */ }
    }
    let h = bin;
    try { h = crypto.createHash('sha1').update(fs.readFileSync(resolved)).digest('hex'); } catch { /* unreadable: fall back to the name */ }
    binaryHashes.set(bin, h);
  }
  return binaryHashes.get(bin);
}

let cached;
export function nativeChdman() {
  if (cached !== undefined) return cached;
  for (const bin of [process.env.CHDMAN, path.join(ROOT, 'build', 'chdman-0.289'), path.join(ROOT, 'build', 'chdman-native'), 'chdman'].filter(Boolean)) {
    const out = probe(bin);
    const m = out && /manager ([\d.]+)/.exec(out);
    if (m) return (cached = { bin, version: m[1] });
  }
  return (cached = null);
}

/** The version the page ships, read from the MAME revision pinned for the build. */
export const APP_CHDMAN_VERSION = '0.289';

/** true when native output can be expected to match the app byte for byte */
export function sameVersion() {
  const n = nativeChdman();
  return !!n && n.version === APP_CHDMAN_VERSION;
}

export function chdman(args, opts = {}) {
  const n = nativeChdman();
  if (!n) throw new Error('native chdman not found (run scripts/build-upstream.sh or scripts/build-native.sh, or install mame-tools)');
  return execFileSync(n.bin, args, { encoding: 'utf8', maxBuffer: 64 << 20, cwd: opts.cwd || FIXTURES, stdio: ['ignore', 'pipe', 'pipe'] });
}

export function info(chd) {
  const out = chdman(['info', '-i', chd]);
  const kv = {};
  for (const line of out.split('\n')) {
    const m = /^([A-Za-z][A-Za-z0-9 ]*?):\s+(.*)$/.exec(line);
    if (m && !(m[1] in kv)) kv[m[1]] = m[2].trim();
  }
  return { raw: out, sha1: kv['SHA1'], dataSha1: kv['Data SHA1'], kv };
}

let sourcesNewest;
/**
 * When the engine's sources last changed: the newest of the files scripts/engine-sources.py lists (engine/
 * and wasm/, without documentation, engine/FILES and the diff), so a change to engine/libm or wasm/Makefile
 * marks a native build out of date too, and regenerating the diff doesn't.
 */
export function engineSourcesNewest() {
  if (sourcesNewest === undefined) {
    const list = execFileSync('python3', [path.join(ROOT, 'scripts', 'engine-sources.py'), '--list'], { encoding: 'utf8' });
    sourcesNewest = 0;
    for (const line of list.split('\n')) {
      const p = line.slice(66); // "<sha256>  <path>"
      if (p && p !== 'build.sh') sourcesNewest = Math.max(sourcesNewest, fs.statSync(path.join(ROOT, p)).mtimeMs);
    }
  }
  return sourcesNewest;
}

let engineCached;
/**
 * The engine's own native build (build/chdman-native, scripts/build-native.sh), the reference for
 * options unmodified chdman doesn't have (--codecplan); null if it is missing or older than engine/.
 */
export function engineChdman() {
  if (engineCached === undefined) {
    const bin = path.join(ROOT, 'build', 'chdman-native');
    engineCached = fs.existsSync(bin) && fs.statSync(bin).mtimeMs >= engineSourcesNewest() ? bin : null;
  }
  return engineCached;
}

function makeReference(bin, version, command, input, extra) {
  // keyed by the binary's content, fixtures dir, and input stat so modified inputs never hit stale cached CHDs
  let statKey = '';
  try {
    const st = fs.statSync(path.resolve(FIXTURES, input));
    statKey = `${st.size}:${Math.trunc(st.mtimeMs)}`;
  } catch { /* let chdman report missing input */ }
  const key = crypto.createHash('sha1').update([binaryHash(bin), version, FIXTURES, command, input, statKey, ...extra].join('\0')).digest('hex').slice(0, 16);
  const dir = path.join(CACHE, 'native');
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `${key}.chd`);
  if (!fs.existsSync(out)) {
    // test workers that need the same reference at once each write their own, then rename it
    const part = `${out}.${process.pid}.tmp`;
    execFileSync(bin, [command, '-i', input, '-o', part, '-f', ...extra], { cwd: FIXTURES, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 });
    fs.renameSync(part, out);
  }
  return out;
}

/**
 * Create (and cache) a reference CHD from fixture files with native chdman.
 * `command` is createcd/createdvd/createhd, `input` a file name in the fixtures dir.
 */
export function reference(command, input, extra = []) {
  const n = nativeChdman();
  return makeReference(n.bin, n.version, command, input, extra);
}

/** The same with the engine's native build (engineChdman), or null without one. */
export function engineReference(command, input, extra = []) {
  const bin = engineChdman();
  return bin && makeReference(bin, 'engine', command, input, extra);
}

/** Extract a CHD with native chdman into a fresh directory; returns {dir, files}. */
export function extract(command, chd, outName, extra = []) {
  const dir = fs.mkdtempSync(path.join(CACHE, 'native-x-'));
  chdman([command, '-i', chd, '-o', path.join(dir, outName), ...extra]);
  return { dir, files: fs.readdirSync(dir).sort() };
}

/** The same with the engine's native build, for output chdman 0.289 writes wrongly; null without it. */
export function engineExtract(command, chd, outName, extra = []) {
  const bin = engineChdman();
  if (!bin) return null;
  const dir = fs.mkdtempSync(path.join(CACHE, 'native-x-'));
  execFileSync(bin, [command, '-i', chd, '-o', path.join(dir, outName), ...extra], { cwd: FIXTURES, stdio: ['ignore', 'pipe', 'pipe'] });
  return { dir, files: fs.readdirSync(dir).sort() };
}

/**
 * Copy a file to a path that tests of other browsers may use at once (a CHD in the fixtures' chd/):
 * written aside, then renamed, so no test reads it half written. One that is there already stays: browsers
 * refuse to read on in a file that was replaced since it was picked.
 */
export function sharedCopy(src, dst) {
  if (fs.existsSync(dst) && fs.readFileSync(src).equals(fs.readFileSync(dst))) return;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const part = `${dst}.${process.pid}.tmp`;
  fs.copyFileSync(src, part);
  fs.renameSync(part, dst);
}

export function sha1File(p) {
  return crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex');
}
