#!/usr/bin/env node
// Conversion benchmarks: times real conversions through the Discpress UI in headless
// Chromium or WebKit and compares them with native chdman on the same machine.
//
//   node bench/bench.js [options]
//     --fixtures bench-cd,bench-dvd   fixture keys (see fixtures/make_fixtures.py; --quick uses small ones;
//                                     bench-dvd-cso is bench-dvd as a CSO)
//     --quick                         small test fixtures instead of the large benchmark images
//     --ops create,extract,verify     which operations to time (default create,extract)
//     --browser webkit --phone        persistent WebKit with an emulated phone viewport
//     --adaptive                      one experimental helper reduction, with rollback (Auto only)
//     --threads 1,2,4                 compression thread counts or auto (default: 1, 2, 4 ... up to the CPU count)
//     --simd on,off                   WebAssembly SIMD build, baseline build, or both
//     --presets default,fast          compression presets: default, plan, fast, zstd, none (plan and fast use the
//                                     engine's own options and are checked against build/chdman-native)
//     --repeat 1                      runs per configuration; the median is reported
//     --no-native                     skip the native chdman baseline
//     --no-native-timing              still verify against native chdman, but don't time it
//     --no-verify                     skip checking outputs against native chdman
//     --html PATH                     page to test (default dist/discpress.html)
//     --label NAME                    name for this run (saved as .cache/bench/<time>-<label>.json)
//     --compare FILE|latest           show the change against an earlier run
//     --cd-mb 300 --dvd-mb 1024       size of the generated benchmark images
import { compatibleBaseline, latestRun, logicalBytes, roleCosts, sameExtraction } from './checks.js';
import { createRequire } from 'node:module';
import { chromium, webkit, devices } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { CACHE, FIXTURES, ROOT, TESTS, pythonBin } from '../support/paths.js';
import { engineChdman, nativeChdman, sameVersion } from '../support/native.js';

// ------------------------------------------------------------------ options
const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf('--' + name); return i < 0 ? def : argv[i + 1]; };
const flag = name => argv.includes('--' + name);
const list = (name, def) => String(opt(name, def)).split(',').map(s => s.trim()).filter(Boolean);
const cores = os.cpus().length;
const quick = flag('quick');
const cfg = {
  fixtures: list('fixtures', quick ? 'ps1-multitrack,ps2-dvd' : 'bench-cd,bench-dvd'),
  ops: list('ops', 'create,extract'),
  threads: list('threads', [1, 2, 4, 8, 16].filter(t => t <= cores).join(',')).map(t => t === 'auto' ? t : Number(t)),
  adaptive: flag('adaptive'),
  simd: list('simd', 'on'),
  presets: list('presets', 'default'),
  browser: opt('browser', 'chromium'), phone: flag('phone'),
  repeat: +opt('repeat', 1),
  native: !flag('no-native') && !!nativeChdman(),
  nativeTiming: !flag('no-native-timing'),
  verify: !flag('no-verify'),
  html: path.resolve(ROOT, opt('html', process.env.DISCPRESS_HTML || 'dist/discpress.html')),
  label: opt('label', 'run'),
  compare: opt('compare', null),
};
if (!Number.isSafeInteger(cfg.repeat) || cfg.repeat < 1) die('--repeat must be a positive integer');
if (cfg.ops.some(o => !['create', 'extract', 'verify'].includes(o))) die('--ops create,extract,verify');
if (cfg.threads.some(t => t !== 'auto' && (!Number.isInteger(t) || t < 1))) die('expected positive thread counts or auto');
if (cfg.adaptive && cfg.threads.some(t => t !== 'auto')) die('--adaptive requires --threads auto');
const browserType = { chromium, webkit }[cfg.browser];
if (!browserType?.launchPersistentContext) die('--browser chromium or webkit');
const CODECS = {
  cd: { default: [], plan: ['--codecplan', '--libdeflate'], fast: ['-c', 'cdzl,cdfl', '--codecplan', '--libdeflate'], zstd: ['-c', 'cdzs,cdfl', '--codecplan', '--zstd-level', '19'], none: ['-c', 'none'] },
  other: { default: [], plan: ['--codecplan', '--libdeflate'], fast: ['-c', 'zlib', '--libdeflate'], zstd: ['-c', 'zstd', '--zstd-level', '19'], none: ['-c', 'none'] },
};

// ------------------------------------------------------------------ fixtures
const umd = cfg.fixtures.filter(k => k.startsWith('bench-psp-'));
const needBench = cfg.fixtures.some(k => k.startsWith('bench-') && !umd.includes(k));
execFileSync(pythonBin(), [path.join(TESTS, 'fixtures', 'make_fixtures.py'), '--out', FIXTURES, ...umd.flatMap(k => ['--umd', k.slice(10)]),
  ...(needBench ? ['--bench', '--cd-mb', opt('cd-mb', '300'), '--dvd-mb', opt('dvd-mb', '1024')] : [])], { stdio: 'inherit' });
const manifest = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'manifest.json'), 'utf8'));
const fixtures = cfg.fixtures.map(k => manifest.find(f => f.key === k) || die(`unknown fixture ${k}`));
const mainInput = fx => fx.add.find(n => /\.(cue|gdi)$/i.test(n)) || fx.add[0];
// what native chdman is given: `ref` when the page makes chdman's input itself (the ISO inside a .cso)
const nativeInput = fx => fx.ref || mainInput(fx);
const inputBytes = fx => fx.add.reduce((s, n) => s + fs.statSync(path.join(FIXTURES, n)).size, 0);
for (const preset of cfg.presets) if (!Object.hasOwn(CODECS.other, preset)) die('unknown preset ' + preset);
const codecs = (fx, preset) => [...CODECS[fx.disc === 'cd' || fx.disc === 'gdrom' ? 'cd' : 'other'][preset], ...(fx.sys === 'psp' ? ['-hs', '2048'] : [])];

function die(msg) { throw new Error(msg); }
const sha1 = p => { const h = crypto.createHash('sha1'); const fd = fs.openSync(p, 'r'); const b = Buffer.alloc(8 << 20); let n; while ((n = fs.readSync(fd, b)) > 0) h.update(b.subarray(0, n)); fs.closeSync(fd); return h.digest('hex'); };
const describeFile = file => ({ bytes: fs.statSync(file).size, sha1: sha1(file) });
const inputs = {};
const tools = {
  node: process.version, platform: process.platform, arch: process.arch,
  playwright: createRequire(import.meta.url)('@playwright/test/package.json').version,
  python: execFileSync(pythonBin(), ['--version'], { encoding: 'utf8' }).trim(),
  pinnedEmscripten: fs.readFileSync(path.join(ROOT, 'build.sh'), 'utf8').match(/^EMSCRIPTEN_VERSION=(.+)$/m)?.[1],
  generators: ['make_fixtures.py', 'discgen.py'].map(name => sha1(path.join(TESTS, 'fixtures', name))),
  native: cfg.native ? nativeChdman().version : null,
  nativeSha1: cfg.native && fs.existsSync(nativeChdman().bin) ? sha1(nativeChdman().bin) : null,
  engineSha1: cfg.native && engineChdman() ? sha1(engineChdman()) : null,
};
const median = a => { const s = [...a].sort((x, y) => x - y); return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };

// ------------------------------------------------------------------ native baseline
const work = fs.mkdtempSync(path.join(CACHE, 'bench-work-'));
const engineOnly = args => ['--codecplan', '--libdeflate', '--zstd-level'].some(arg => args.includes(arg));
function nativeRun(args) {
  // the engine's own options need the engine's native build
  const bin = engineOnly(args) ? engineChdman() || die('the engine\'s own options need a current build/chdman-native (scripts/build-native.sh)') : nativeChdman().bin;
  const t0 = process.hrtime.bigint();
  const r = spawnSync(bin, args, { cwd: FIXTURES, encoding: 'utf8', maxBuffer: 64 << 20 });
  if (r.status !== 0) die(`native chdman failed: ${args.join(' ')}\n${r.stderr}`);
  return Number(process.hrtime.bigint() - t0) / 1e9;
}
const nativeRefs = {};
function nativeRef(fx, preset) {
  const key = `${fx.key}-${preset}`;
  if (!nativeRefs[key]) {
    const out = path.join(work, `${key}.chd`);
    nativeRun([fx.command, '-i', nativeInput(fx), '-o', out, '-f', ...codecs(fx, preset)]);
    nativeRefs[key] = out;
  }
  return nativeRefs[key];
}

// ------------------------------------------------------------------ memory sampling
// peak resident memory of the browser process tree (page + workers), via ps
function treeRss(rootPid) {
  try {
    const ps = execFileSync('ps', ['-e', '-o', 'pid=,ppid=,rss='], { encoding: 'utf8' });
    const rows = ps.trim().split('\n').map(l => l.trim().split(/\s+/).map(Number));
    const kids = new Map();
    for (const [pid, ppid] of rows) { if (!kids.has(ppid)) kids.set(ppid, []); kids.get(ppid).push(pid); }
    const rss = new Map(rows.map(([pid, , r]) => [pid, r]));
    let total = 0; const stack = [...(kids.get(rootPid) || [])]; // descendants only (the browser), not this script
    while (stack.length) { const p = stack.pop(); total += rss.get(p) || 0; stack.push(...(kids.get(p) || [])); }
    return total * 1024;
  } catch { return 0; }
}

// ------------------------------------------------------------------ browser runs
const server = http.createServer((q, r) => {
  if (q.url.startsWith('/discpress.html')) { r.writeHead(200, { 'content-type': 'text/html' }); r.end(fs.readFileSync(cfg.html)); }
  else { r.writeHead(404); r.end(); }
}).listen(0, '127.0.0.1');
await new Promise(r => server.once('listening', r));
const url = `http://127.0.0.1:${server.address().port}/discpress.html`;
// Each run gets a fresh persistent profile: like a normal browser window, and unlike an
// incognito-style context, whose storage quota (tied to free disk space) can be below 1 GB.
const browserPid = process.pid; // Chromium runs as a child of this process

async function appRun({ fx, op, threads, simd, preset, chdInput }) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'discpress-bench-'));
  const profileOptions = cfg.phone ? devices['iPhone 15 Pro'] : { viewport: { width: 1280, height: 900 } };
  let ctx, sampler;
  try {
    ctx = await browserType.launchPersistentContext(profile, { ...profileOptions, acceptDownloads: true });
    tools.adaptive = cfg.adaptive;
    tools.profile = cfg.phone ? 'phone' : 'desktop';
    tools.browserType = cfg.browser;
    tools.browser = ctx.browser().version();
    await ctx.addInitScript(o => {
      localStorage.setItem('chdman-web-settings', JSON.stringify({ threads: o.threads, target: 'universal' }));
      localStorage.setItem('chdman-web-debug', JSON.stringify({ shareMax: 1 }));
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (m, ...rest) {
        if (m.type === 'run') {
          const run = window.__run = { command: m.args[0], args: m.args.slice(5), startMs: performance.now(), helpers: m.ports.length, checkpoints: 0,
            quarters: [], tuning: JSON.parse(localStorage.getItem('chdman-web-tuning') || 'null')?.steps };
          let start = performance.now(), last = start, done = 0, reference, trial;
          const windows = [];
          // Benchmark-only experiment. Compare sustained foreground windows with
          // similar output ratios. Try one step and undo a loss, at most once.
          const observe = d => {
            const now = performance.now();
            if (d.phase !== 1 && d.phase !== 5) return;
            while (run.quarters.length < 4 && d.done >= 25 * (run.quarters.length + 1)) run.quarters.push(Math.round(now - start));
            if (!o.adaptive || run.helpers < 3 || run.decision) return;
            if (document.hidden || now - last > 8500 || d.done < done) {
              if (trial) { this.postMessage({ type: 'throttle', max: run.helpers }); run.decision = 'interrupted'; }
              windows.length = 0;
              reference = null;
              last = now;
              done = d.done;
              return;
            }
            if (now - last < 5000) return;
            const rate = (d.done - done) * 1000 / (now - last);
            done = d.done; last = now;
            if (trial) {
              const keep = rate >= trial.rate && Math.abs(trial.ratio - d.ratio) < 3;
              if (!keep) this.postMessage({ type: 'throttle', max: run.helpers });
              run.decision = keep ? 'reduced' : 'restored';
              return;
            }
            if (!reference || Math.abs(reference.ratio - d.ratio) >= 3) {
              windows.length = 0;
              reference = { rate, ratio: d.ratio };
            }
            if (rate < reference.rate * 0.8) windows.push(rate);
            else windows.length = 0;
            if (windows.length === 3 && d.done < 85) {
              trial = { rate: windows.reduce((a, b) => a + b, 0) / 3, ratio: d.ratio };
              this.postMessage({ type: 'throttle', max: run.helpers - 1 });
              run.decisionAt = d.done;
            }
          };
          this.addEventListener('message', ({ data: d }) => {
            if (d.type === 'storage') { run.storage = d.mode; run.fallback = d.reason || null; }
            if (d.type === 'prog-bin') observe(d);
            if (d.type === 'ckpt') run.checkpoints++;
            if (d.type === 'done') Object.assign(run, { ms: d.ms, heap: d.memBytes, metrics: d.metrics });
          });
        }
        return post.call(this, m, ...rest);
      };
      if (!o.simd) {
        const v = WebAssembly.validate;
        WebAssembly.validate = function (b) { const u = b instanceof Uint8Array ? b : new Uint8Array(b.buffer || b); return u.length < 64 && u.includes(0xfd) ? false : v.apply(this, arguments); };
      }
    }, { threads, simd, adaptive: cfg.adaptive });
    const page = ctx.pages()[0] || await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
    page.on('request', req => { if (req.url() !== url && !/^(blob|data):/.test(req.url())) errors.push(req.url()); });
    await page.goto(url);
    await page.waitForFunction(() => /ready/i.test(document.getElementById('chipEngine')?.textContent || ''), null, { timeout: 60_000 });
    const free = await page.evaluate(async () => {
      try { const { quota, usage } = await navigator.storage.estimate(); return quota - usage; } catch { return null; }
    });
    const files = op !== 'create' ? [chdInput] : fx.add.map(n => path.join(FIXTURES, n));
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#addFiles')]);
    const selected = Date.now();
    await chooser.setFiles(files);
    const card = page.locator('#jobs article.job').first();
    await page.waitForFunction(() => {
      const c = document.querySelector('#jobs article.job');
      return c && c.dataset.state === 'ready' && !/Identifying|Checking against|Reading CHD/.test(c.innerText);
    }, null, { timeout: 600_000 });
    const readyMs = Date.now() - selected;
    if (op === 'verify') await card.locator('.seg button', { hasText: 'Verify' }).click();
    if (op === 'create' && preset !== 'default') {
      await card.locator('details.opts summary').click();
      await card.locator('label.field', { hasText: 'Compression' }).locator('select').selectOption(preset);
    }
    if (op === 'extract') await card.locator('label.field', { hasText: 'Output name' }).locator('input').fill('bench-out');
    // record state changes with the page's own clock
    await page.evaluate(() => {
      const c = document.querySelector('#jobs article.job');
      window.__bench = { [c.dataset.state]: performance.now() };
      new MutationObserver(() => { window.__bench[c.dataset.state] ??= performance.now(); }).observe(c, { attributes: true, attributeFilter: ['data-state'] });
    });
    let peak = 0;
    sampler = browserPid ? setInterval(() => { peak = Math.max(peak, treeRss(browserPid)); }, 250) : null;
    await card.locator('.job-foot button.primary').click();
    await page.waitForFunction(() => /^(done|error|canceled)$/.test(document.querySelector('#jobs article.job').dataset.state), null, { timeout: 3_600_000 });
    if (sampler) clearInterval(sampler);
    const t = await page.evaluate(() => window.__bench);
    const state = await card.getAttribute('data-state');
    if (state !== 'done') die(`app ${op} ${fx.key} ended "${state}":\n${await card.innerText()}`);
    const seconds = (t.done - t.running) / 1000;
    // collect outputs (downloads) for size + verification
    const exportStart = Date.now();
    const outs = [];
    const buttons = card.locator('.result .out button');
    for (let i = 0; i < await buttons.count(); i++) {
      const [dl] = await Promise.all([page.waitForEvent('download'), buttons.nth(i).click()]);
      const p = path.join(work, `app-${dl.suggestedFilename()}`);
      await dl.saveAs(p);
      outs.push({ name: dl.suggestedFilename(), path: p, size: fs.statSync(p).size });
    }
    const run = await page.evaluate(() => window.__run);
    if (!run) throw new Error('Missing worker measurements');
    Object.assign(run, { readyMs, free, setupMs: run.startMs - t.running, exportMs: Date.now() - exportStart });
    delete run.startMs;
    if (op === 'verify' && (run.command !== 'verify' || !/Verified\./.test(await card.innerText()))) {
      throw new Error('Verification did not confirm the raw data checksum');
    }
    if (op === 'create' && (run.command !== fx.command || JSON.stringify(run.args) !== JSON.stringify(codecs(fx, preset)))) {
      die('Unexpected worker command ' + JSON.stringify(run) + ' for ' + fx.key + ' ' + preset);
    }
    if (errors.length) die(`page errors: ${errors.join('; ')}`);
    return { seconds, peakRss: peak, outs, run };
  } finally {
    clearInterval(sampler);
    await ctx?.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------------ run everything
const results = [];
const log = s => process.stderr.write(s + '\n');
log(`page ${path.relative(ROOT, cfg.html)} · ${cores} CPUs · native chdman ${cfg.native ? nativeChdman().version : 'off'}`);
try {
  for (const fx of fixtures) {
    const inBytes = inputBytes(fx);
    inputs[fx.key] = Object.fromEntries(fx.add.map(name => [name, describeFile(path.join(FIXTURES, name))]));
    for (const preset of cfg.presets) {
      for (const op of cfg.ops) {
        if (op === 'verify' && preset === 'none') { log('Skipped Verify for uncompressed CHD without a raw checksum'); continue; }
        const chdInput = op !== 'create' ? (cfg.native ? nativeRef(fx, preset) : null) : null;
        if (op !== 'create' && !chdInput) { log(op + ' needs native chdman to make the input CHD, skipped'); continue; }
        if (chdInput) inputs[fx.key + '/' + preset + '.chd'] = describeFile(chdInput);
        let extractBytes = null;
        for (const simd of cfg.simd.map(s => s === 'on')) {
          for (const threads of cfg.threads) {
            const runs = [];
            let verified = null;
            for (let r = 0; r < cfg.repeat; r++) {
              const res = await appRun({ fx, op, threads, simd, preset, chdInput });
              if (!res.run.storage) die('Storage mode was not reported');
              runs.push(res);
              log(`  ${fx.key} ${op} ${preset} simd=${simd ? 'on' : 'off'} threads=${threads} run ${r + 1}: ${res.seconds.toFixed(2)} s`);
              // Download paths are reused. Compare each run before the next one can replace its files.
              if (cfg.verify && cfg.native) {
                if (op === 'create') {
                  const ref = nativeRef(fx, preset);
                  if (res.outs.length !== 1) verified = false;
                  else if (sameVersion() || engineOnly(codecs(fx, preset))) {
                    res.run.outputSha1 = sha1(res.outs[0].path);
                    verified = res.run.outputSha1 === sha1(ref);
                  }
                } else if (op === 'verify') {
                  nativeRun(['verify', '-i', chdInput]);
                  verified = true;
                } else {
                  const refDir = fs.mkdtempSync(path.join(work, 'x-'));
                  const ext = { cd: '.cue', gdrom: '.gdi', dvd: '.iso', hd: '.img' }[fx.disc];
                  const main = path.join(refDir, 'bench-out' + ext);
                  const args = ['extract' + (fx.disc === 'gdrom' ? 'cd' : fx.disc), '-i', chdInput, '-o', main];
                  // Decide track layout independently of the files returned by the app.
                  if (fx.disc === 'cd' && /\.cue$/i.test(nativeInput(fx))) {
                    const cue = fs.readFileSync(path.join(FIXTURES, nativeInput(fx)), 'latin1');
                    if ((cue.match(/^\s*TRACK\s+\d+/gim) || []).length > 1) args.push('-sb');
                  }
                  try {
                    nativeRun(args);
                    verified = sameExtraction(res.outs, refDir, fx.disc, sha1);
                  } finally {
                    fs.rmSync(refDir, { recursive: true, force: true });
                  }
                }
                if (verified === false) die('output differs from native chdman: ' + [fx.key, op, preset, 'run', r + 1].join(' '));
              }
            }
            const last = runs[runs.length - 1];
            // (each run's own costs are kept too; the row shows the median run's)
            const imageBytes = logicalBytes(chdInput || last.outs[0].path);
            for (const x of runs) x.run.costs = roleCosts(x.run, imageBytes);
            const typical = [...runs].sort((a, b) => a.seconds - b.seconds)[runs.length >> 1].run.costs;
            const secs = median(runs.map(x => x.seconds));
            const outBytes = last.outs.reduce((s, o) => s + o.size, 0);
            if (op === 'extract') extractBytes = outBytes;
            results.push({
              fixture: fx.key, op, preset, simd, threads, seconds: +secs.toFixed(3), runs: runs.map(x => +x.seconds.toFixed(3)), details: runs.map(x => x.run),
              inputMB: +((op === 'create' ? inBytes : fs.statSync(chdInput).size) / 1048576).toFixed(1),
              outputMB: +(outBytes / 1048576).toFixed(1), ratio: op === 'create' ? +(outBytes / inBytes).toFixed(4) : null,
              mbps: +((op === 'verify' ? fs.statSync(chdInput).size : op === 'create' ? inBytes : outBytes) / 1048576 / secs).toFixed(1),
              peakRssMB: Math.round(Math.max(...runs.map(x => x.peakRss)) / 1048576) || null,
              costs: typical, verified,
            });
          }
        }
        // native baseline for the same work (native extract is single-threaded, so run once per fixture/preset)
        if (cfg.native && cfg.nativeTiming) {
          const threadsList = op === 'create' ? cfg.threads.filter(t => t !== 'auto') : [1];
          for (const threads of threadsList) {
            const times = [];
            let nativeOutBytes = extractBytes;
            for (let r = 0; r < cfg.repeat; r++) {
              if (op === 'create') {
                const outChd = path.join(work, 'n.chd');
                times.push(nativeRun([fx.command, '-i', nativeInput(fx), '-o', outChd, '-f', '-np', String(threads), ...codecs(fx, preset)]));
                nativeOutBytes = fs.statSync(outChd).size;
              } else if (op === 'verify') {
                times.push(nativeRun(['verify', '-i', chdInput]));
              } else {
                const d = fs.mkdtempSync(path.join(work, 'n-'));
                const ext = { cd: '.cue', gdrom: '.gdi', dvd: '.iso', hd: '.img' }[fx.disc];
                times.push(nativeRun([`extract${fx.disc === 'gdrom' ? 'cd' : fx.disc}`, '-i', chdInput, '-o', path.join(d, 'o' + ext)]));
                nativeOutBytes = fs.readdirSync(d).reduce((s, f) => s + fs.statSync(path.join(d, f)).size, 0);
                fs.rmSync(d, { recursive: true });
              }
            }
            const secs = median(times);
            const workBytes = op === 'verify' ? fs.statSync(chdInput).size : op === 'create' ? inBytes : (nativeOutBytes ?? inBytes);
            results.push({ fixture: fx.key, op, preset, simd: 'native', threads, seconds: +secs.toFixed(3), runs: times.map(x => +x.toFixed(3)),
              inputMB: +((op === 'create' ? inBytes : fs.statSync(chdInput).size) / 1048576).toFixed(1),
              outputMB: nativeOutBytes != null ? +(nativeOutBytes / 1048576).toFixed(1) : null,
              mbps: +(workBytes / 1048576 / secs).toFixed(1) });
            log(`  ${fx.key} ${op} ${preset} native threads=${threads}: ${secs.toFixed(2)} s`);
          }
        }
      }
    }
  }
} finally {
  server.close();
  fs.rmSync(work, { recursive: true, force: true });
}

// ------------------------------------------------------------------ report
const outDir = path.join(CACHE, 'bench');
fs.mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const meta = { tools, inputs, label: cfg.label, date: new Date().toISOString(), cpus: cores, cpuModel: os.cpus()[0]?.model, page: path.relative(ROOT, cfg.html),
  pageSha1: sha1(cfg.html).slice(0, 12), native: cfg.native ? nativeChdman().version : null, config: cfg };
let previous = null;
if (cfg.compare) {
  const f = cfg.compare === 'latest' ? latestRun(fs.readdirSync(outDir)) : cfg.compare;
  if (f) previous = JSON.parse(fs.readFileSync([path.resolve(f), path.join(outDir, f)].find(p => fs.existsSync(p)) || f, 'utf8'));
}
if (previous && !compatibleBaseline(meta, previous.meta)) {
  log('Comparison omitted because inputs, tools or CPU differ or the baseline lacks provenance.');
  previous = null;
}
const keyOf = r => [r.fixture, r.op, r.preset, r.simd, r.threads].join('|');
const prev = new Map((previous?.results || []).map(r => [keyOf(r), r]));
const nativeOf = r => results.find(n => n.simd === 'native' && n.fixture === r.fixture && n.op === r.op && n.preset === r.preset && (r.op !== 'create' || n.threads === r.threads));
const rows = results.map(r => {
  const n = r.simd !== 'native' ? nativeOf(r) : null, p = prev.get(keyOf(r));
  return `| ${r.fixture} | ${r.op} | ${r.preset} | ${r.simd === 'native' ? 'native' : r.simd ? 'SIMD' : 'baseline'} | ${r.threads} | ${r.seconds.toFixed(2)} | ${r.mbps} | ${r.ratio != null ? (100 * r.ratio).toFixed(1) + '%' : ''} | ${r.peakRssMB ?? ''} | ${r.costs?.jobMsPerMiB ?? ''} | ${r.costs?.helpersBusy != null ? Math.round(100 * r.costs.helpersBusy) + '%' : ''} | ${r.costs?.firstHunkMs != null ? (r.costs.firstHunkMs / 1000).toFixed(1) : ''} | ${n ? (r.seconds / n.seconds).toFixed(2) + '×' : ''} | ${p ? ((r.seconds / p.seconds - 1) * 100).toFixed(1) + '%' : ''} | ${r.verified == null ? '' : r.verified ? '✓' : '✗'} |`;
});
const md = [`# Discpress benchmark: ${cfg.label}`, '',
  `${meta.date} · ${cores} × ${meta.cpuModel} · page \`${meta.page}\` (${meta.pageSha1}) · native chdman ${meta.native || 'not used'}` + (previous ? ` · compared with "${previous.meta.label}" (${previous.meta.date})` : ''), '',
  '| fixture | op | preset | build | threads | seconds (median) | MiB/s | size | peak RSS MiB | job worker ms/MiB | helpers busy | first hunk (s) | vs native | vs previous | same as native |',
  '|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|:-:|', ...rows, '',
  'MiB/s uses input for create and verify, output for extract. "vs native" is app time ÷ native time (lower is better).',
  'Job worker: its own work per MiB of disc image, waits left out. Helpers busy: the share of the run they spent on hunks. First hunk: from Start to the first hunk done (create).',
  '"same as native": output byte-identical to native chdman (create) or complete extracted files with CD cue line endings normalized (extract), or both raw checksum checks passed (verify).'].join('\n');
const base = path.join(outDir, `${stamp}-${cfg.label}`);
fs.writeFileSync(base + '.json', JSON.stringify({ meta, results }, null, 1));
fs.writeFileSync(base + '.md', md + '\n');
console.log(md);
log(`\nsaved ${path.relative(TESTS, base)}.json / .md`);
