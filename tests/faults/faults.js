// Random faults in random runs, thousands of them: a run must end with the right file or with a message that
// says what went wrong. A wrong file, or a run that never ends, fails. See README.md, "Fault tests".
// Usage: node faults/faults.js [--runs 200] [--seed 1] [--html path] [--only kill,full,…] [--keep-going]
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { deflateRawSync } from 'node:zlib';
import { chromium } from '@playwright/test';
import { FIXTURES, ROOT } from '../support/paths.js';
import { engineChdman, nativeChdman } from '../support/native.js';

const { values: opt } = parseArgs({ options: {
  runs: { type: 'string', default: '200' }, seed: { type: 'string', default: '1' }, html: { type: 'string', default: path.join(ROOT, 'dist/discpress.html') },
  only: { type: 'string', default: '' }, 'keep-going': { type: 'boolean', default: false },
} });
const upstream = nativeChdman(), engine = engineChdman();
if (!upstream || !engine) throw new Error('build both native chdmans first (scripts/build-upstream.sh, scripts/build-native.sh)');

// xorshift32: a seed gives the same runs again (their timing differs)
let state = (+opt.seed * 2654435761 >>> 0) || 1;
const rnd = n => { state ^= state << 13; state >>>= 0; state ^= state >>> 17; state ^= state << 5; state >>>= 0; return state % n; };
const pick = list => list[rnd(list.length)];

/* ---------- the images, and the files that a run must give ---------- */

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'discpress-faults-'));
const iso = fs.readFileSync(path.join(FIXTURES, 'agent.iso'));
const at = (from, len) => iso.subarray(from, from + len);
const noise = n => crypto.createHash('shake256', { outputLength: n }).update('faults').digest();
// data of every kind, repeats and a stretch of zeros: 10 MB, more than chdman's work buffer (8 MB)
fs.writeFileSync(path.join(dir, 'dvd.iso'), Buffer.concat([at(0, 3 << 20), noise(2 << 20), at(9 << 20, 4 << 20), Buffer.alloc(512 << 10), at(9 << 20, 512 << 10)]));
// and the same as a CSO (version 1: a header, where each 2 KB block is, the blocks)
{
  const image = fs.readFileSync(path.join(dir, 'dvd.iso')), n = image.length / 2048, head = Buffer.alloc(24 + 4 * (n + 1)), blocks = [];
  head.write('CISO', 0, 'latin1');
  head.writeUInt32LE(24, 4);
  head.writeUInt32LE(image.length, 8);
  head.writeUInt32LE(2048, 16);
  head[20] = 1;
  let end = head.length;
  for (let i = 0; i <= n; i++) {
    const block = image.subarray(i * 2048, i * 2048 + 2048), packed = deflateRawSync(block), plain = i < n && packed.length >= 2048;
    head.writeUInt32LE((end | (plain ? 0x80000000 : 0)) >>> 0, 24 + 4 * i);
    if (i < n) { blocks.push(plain ? block : packed); end += blocks.at(-1).length; }
  }
  fs.writeFileSync(path.join(dir, 'dvd.cso'), Buffer.concat([head, ...blocks]));
}
fs.writeFileSync(path.join(dir, 'cd 1.bin'), at(0, 6000 * 2048));
fs.writeFileSync(path.join(dir, 'cd 2.bin'), at(14 << 20, 900 * 2352));
fs.writeFileSync(path.join(dir, 'cd.cue'), 'FILE "cd 1.bin" BINARY\n  TRACK 01 MODE1/2048\n    INDEX 01 00:00:00\nFILE "cd 2.bin" BINARY\n  TRACK 02 AUDIO\n    INDEX 01 00:00:00\n');
const PRESETS = {
  default: { bin: upstream.bin, dvd: [], cd: [] },
  plan: { bin: engine, dvd: ['--codecplan', '--libdeflate'], cd: ['--codecplan', '--libdeflate'] },
  fast: { bin: engine, dvd: ['-c', 'zlib', '--libdeflate'], cd: ['-c', 'cdzl,cdfl', '--codecplan', '--libdeflate'] },
  mister: { bin: engine, cd: ['-c', 'cdzs,cdfl', '--codecplan', '-hs', '9792', '--zstd-level', '19'] }, // (a work buffer of 768 hunks)
};
const sha1 = file => crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex');
const chd = {}, want = {};
for (const disc of ['dvd', 'cd']) {
  for (const [name, p] of Object.entries(PRESETS)) {
    if (!p[disc]) continue;
    const out = path.join(dir, `${disc}-${name}.chd`);
    execFileSync(p.bin, ['create' + disc, '-i', path.join(dir, disc === 'dvd' ? 'dvd.iso' : 'cd.cue'), '-o', out, '-f', ...p[disc]], { stdio: 'pipe' });
    chd[`${disc}-${name}`] = out;
    want[`${disc}-${name}`] = sha1(out);
  }
}
/** The SHA-1s of a CHD that chdman 0.289 verifies, or '' */
function intact(file) {
  try { execFileSync(upstream.bin, ['verify', '-i', file], { stdio: 'pipe' }); } catch { return ''; }
  return execFileSync(upstream.bin, ['info', '-i', file], { encoding: 'utf8' }).match(/SHA1:.*$/gm).join(' ');
}
const damaged = fs.readFileSync(chd['dvd-default']);
for (let i = 0; i < 40; i++) damaged[(damaged.length >> 1) + i] ^= 0x5a;
chd.damaged = path.join(dir, 'damaged.chd');
fs.writeFileSync(chd.damaged, damaged);

/* ---------- the page ---------- */

const server = http.createServer((q, r) => { if (q.url !== '/') { r.writeHead(404); r.end(); return; } r.writeHead(200, { 'content-type': 'text/html' }); r.end(fs.readFileSync(opt.html)); });
await new Promise(done => server.listen(0, '127.0.0.1', done));
const context = await chromium.launchPersistentContext(path.join(dir, 'profile'), { acceptDownloads: true });
await context.addInitScript(() => {
  // (this runs each time the page opens: what settings() chose for the run stays)
  localStorage.setItem('chdman-web-debug', JSON.stringify({ helperDeadline: 400, shareMax: 1, savePickerMin: 1e15, ...JSON.parse(localStorage.getItem('chdman-web-debug') || '{}') }));
  Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 4 });
  window.confirm = () => true;
  // window.faults: what the next chdman run gets, once
  window.faults = null;
  window.starts = 0;
  let helpers = [];
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (m, transfer) {
    const f = window.faults;
    if (m.type === 'helper' || m.type === 'attach') {
      if (f && f.kind === 'spoil' && !helpers.length) m.spoil = true;
      if (f && f.kind === 'trap' && helpers.length === f.helper) m.fail = true;
      if (f && f.kind === 'unread') m.unread = helpers.length !== 0;
      helpers.push(this);
    }
    if (m.type === 'run' && m.args[0] !== 'info') {
      const mine = helpers, worker = this, begun = performance.now();
      helpers = [];
      if (m.args[0] !== 'verify' || f) window.starts++; // (not the check after a helper stopped)
      window.faults = null; // (a second try by the page runs without)
      if (f) {
        const hit = () => {
          // (too late: the job is done)
          if (f.kind !== 'kill' && document.querySelector('#jobs article.job')?.dataset.state !== 'running') return;
          if (f.kind === 'kill') { const w = mine[f.helper % mine.length]; if (w) w.terminate(); }
          if (f.kind === 'cancel') { const b = [...document.querySelectorAll('#jobs article.job .job-foot button')].find(x => /^(cancel|stop)$/i.test(x.textContent.trim())); if (b) b.click(); }
          if (f.kind === 'reload') location.reload();
          window.hitAt = performance.now() - begun;
        };
        if (f.kind === 'full') m.debugStorageFull = f.bytes;
        if (f.kind === 'spoil') m.selfCheck = true;
        if (f.kind === 'plain') m.noPlan = true;
        if ((f.kind === 'stall' || f.kind === 'garble') && m.ports.length) {
          // a helper whose answers get lost, or say something else, from the nth on
          const i = f.helper % m.ports.length, real = m.ports[i], ch = new MessageChannel();
          let n = 0;
          ch.port1.onmessage = e => real.postMessage(e.data);
          real.onmessage = e => {
            const d = e.data;
            if (/result$/.test(d.type) && ++n > f.after) {
              if (f.kind === 'stall') return;
              // (what the job worker can see: other hunks, or a length or codec that can't be. A plausible lie
              // is for the self-check and Verify to find)
              if (d.items && f.word % 3 === 0) d.items[0] ^= 64;
              else if (d.type === 'result') d.meta[f.word % 3 === 1 ? 1 : 0] ^= 1 << (4 + f.word % 20);
              else d.meta[0] ^= 1;
            }
            ch.port1.postMessage(d);
          };
          m.ports[i] = ch.port2;
          transfer = transfer.map(x => x === real ? ch.port2 : x);
        }
        if (['kill', 'cancel', 'reload'].includes(f.kind)) {
          if (f.atCheckpoint) this.addEventListener('message', function once(e) { if (e.data.type === 'ckpt' && --f.atCheckpoint === 0) { this.removeEventListener('message', once); hit(); } });
          else setTimeout(hit, f.ms);
        }
      }
    }
    return post.call(this, m, transfer);
  };
});
const page = context.pages()[0] || await context.newPage();
page.on('pageerror', e => { pageErrors.push(e.message); });
let pageErrors = [];
async function open() {
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => /ready/i.test(document.getElementById('chipEngine')?.textContent || ''), null, { timeout: 60_000 });
}
const card = page.locator('#jobs article.job').first();
const cardState = () => card.getAttribute('data-state');
async function add(files) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#addFiles')]);
  await chooser.setFiles(files);
  await page.waitForFunction(() => { const c = document.querySelector('#jobs article.job'); return c && c.dataset.state === 'ready' && !/Identifying|Checking against|Reading CHD/.test(c.innerText); }, null, { timeout: 60_000 });
}
async function settle() {
  await page.waitForFunction(() => /^(done|error|canceled)$/.test(document.querySelector('#jobs article.job')?.dataset.state || ''), null, { timeout: 60_000 });
  return cardState();
}
const start = () => card.locator('.job-foot button.primary').click();
async function results() {
  const out = [];
  for (const b of await card.locator('.result .out button').all()) {
    const [dl] = await Promise.all([page.waitForEvent('download'), b.click()]);
    const file = await dl.path();
    out.push([dl.suggestedFilename(), sha1(file), file]);
  }
  return out;
}
async function clear() {
  if (await card.count()) await card.locator('button[aria-label^="Remove"]').first().click();
  await page.waitForFunction(() => !document.querySelector('#jobs article.job'));
}

/* ---------- a run ---------- */

const KINDS = ['none', 'kill', 'stall', 'garble', 'trap', 'spoil', 'unread', 'plain', 'full', 'cancel', 'reload'];
const kinds = opt.only ? opt.only.split(',') : KINDS;
// these are the helpers' faults: whatever one does, the others or a second try finish the job
const MUST_FINISH = new Set(['none', 'kill', 'stall', 'garble', 'trap', 'spoil', 'unread', 'plain']);

function plan() {
  const kind = pick(kinds), op = kind === 'reload' || kind === 'spoil' || kind === 'plain' ? 'create' : pick(['create', 'create', 'create', 'verify', 'extract']);
  const f = { kind, helper: rnd(4), after: rnd(6), word: rnd(4096), ms: rnd(op === 'create' ? 900 : 120), bytes: 1 + rnd(5 << 20), atCheckpoint: 0 };
  if (op === 'create' && ['kill', 'cancel', 'reload'].includes(kind) && rnd(2)) f.atCheckpoint = 1 + rnd(3);
  const disc = pick(['dvd', 'dvd', 'cd']);
  return {
    op, disc, preset: pick(['default', 'plan', 'fast'].concat(disc === 'cd' ? ['mister', 'mister'] : [])), threads: 1 + rnd(4), hashWorker: !!rnd(2), bad: op === 'verify' && !rnd(3), fault: f,
    // checkpoints every so many hunks, which also decides how much is read at a time; and in the background, where
    // there is one every 256 hunks, between two reads too (not with a helper that dies: a page out of sight gives it
    // all the time it wants)
    stride: pick([256, 600, 1100, 1100]), hidden: op === 'create' && ['none', 'cancel', 'reload'].includes(kind) && !rnd(2),
    cso: op === 'create' && disc === 'dvd' && !rnd(2),
    jobReads: !rnd(3), // (the job worker reads the source, as it does for ECM images or files copied first)
  };
}
async function settings(run) {
  await page.evaluate(run => {
    localStorage.setItem('chdman-web-settings', JSON.stringify({ target: 'universal', rename: false, threads: run.threads }));
    localStorage.setItem('chdman-web-debug', JSON.stringify({ ...JSON.parse(localStorage.getItem('chdman-web-debug')), hashWorker: run.hashWorker, ckptStride: run.stride, sourcePlan: !run.jobReads }));
  }, run);
}
async function check(run, state) {
  const text = (await card.innerText()).replace(/\s+/g, ' ');
  if (state === 'done') {
    if (run.op === 'verify') return run.bad ? 'a damaged CHD was verified' : /Verified/.test(text) ? '' : 'no verdict: ' + text;
    const got = await results();
    if (run.op === 'create') {
      const name = `${run.disc}-${run.preset}`;
      if (got.length === 1 && got[0][1] === want[name]) return '';
      // (a spoiled bit can be one that no decoder looks at, such as the padding after a deflate stream: the self-check
      // compares what comes out. The CHD must then be as good as the right one to chdman 0.289)
      if (run.fault.kind === 'spoil' && got.length === 1 && intact(got[0][2]) && intact(got[0][2]) === intact(chd[name])) return '';
      return 'a wrong CHD: ' + JSON.stringify(got);
    }
    const files = run.disc === 'dvd' ? ['dvd.iso'] : ['cd 1.bin', 'cd 2.bin'], shas = files.map(f => sha1(path.join(dir, f)));
    return shas.every(s => got.some(g => g[1] === s)) ? '' : 'wrong files: ' + JSON.stringify(got);
  }
  if (state !== 'error') return 'ended as ' + state;
  if (run.bad) return /Decompression error|Error reading CHD/.test(text) ? '' : 'the wrong error for a damaged CHD: ' + text;
  if (MUST_FINISH.has(run.fault.kind)) return 'the fault should have cost time only: ' + text;
  if (run.fault.kind === 'full' && /storage is full|Storage full|Free some space/i.test(text)) return '';
  return 'an unclear error: ' + text;
}
async function once(run) {
  await settings(run);
  // (settings and debug switches are read when the page opens)
  await open();
  const files = run.op === 'create' ? (run.cso ? ['dvd.cso'] : run.disc === 'dvd' ? ['dvd.iso'] : ['cd.cue', 'cd 1.bin', 'cd 2.bin']).map(f => path.join(dir, f)) : [run.bad ? chd.damaged : chd[`${run.disc}-${run.preset}`]];
  await add(files);
  if (run.op === 'create' && run.preset !== 'default') {
    await card.locator('details.opts summary').click();
    await card.locator('label.field', { hasText: 'Compression' }).locator('select').selectOption(run.preset);
  }
  if (run.op === 'verify') await card.locator('.seg button', { hasText: 'Verify' }).click();
  await page.evaluate(run => {
    window.faults = run.fault;
    window.starts = 0;
    window.hitAt = 0;
    if (!run.hidden) return;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    setInterval(() => document.dispatchEvent(new Event('visibilitychange')), 20); // (each asks for a checkpoint)
  }, run);
  const navigated = run.fault.kind === 'reload' ? page.waitForEvent('framenavigated', { timeout: 15_000 }).catch(() => null) : null;
  await start();
  if (navigated) {
    const gone = await Promise.race([navigated, settle().then(() => null, () => null)]);
    if (gone) {
      // the next visit: the checkpoint is offered if there was one, and the conversion ends with the same CHD
      await page.waitForFunction(() => /ready/i.test(document.getElementById('chipEngine')?.textContent || ''), null, { timeout: 60_000 });
      await add(files);
      if (run.preset !== 'default') {
        await card.locator('details.opts summary').click();
        await card.locator('label.field', { hasText: 'Compression' }).locator('select').selectOption(run.preset);
      }
      await start();
    }
  }
  let state = await settle(), note = '';
  if (state === 'canceled' && run.fault.kind === 'cancel') {
    note = 'canceled, again: ';
    await card.locator('.job-foot button', { hasText: 'Try again' }).click();
    await page.waitForFunction(() => document.querySelector('#jobs article.job').dataset.state === 'ready');
    await start();
    state = await settle();
  }
  const bad = await check(run, state);
  const seen = await page.evaluate(() => ({ starts: window.starts, resumed: /Resumed from checkpoint/.test(document.querySelector('#jobs article.job pre.logtext')?.textContent || '') }));
  await clear();
  return { bad, how: note + state + (seen.resumed ? ', resumed' : '') + (seen.starts > 1 && !note ? ', second try' : '') };
}

await open();
const tally = {}, began = Date.now();
let failures = 0;
for (let i = 1; i <= +opt.runs; i++) {
  const run = plan(), key = run.fault.kind;
  pageErrors = [];
  let r;
  try { r = await once(run); } catch (e) { r = { bad: 'never ended: ' + e.message.split('\n')[0], how: 'stuck' }; await open().catch(() => {}); }
  if (pageErrors.length) r.bad = (r.bad ? r.bad + '; ' : '') + 'page error: ' + pageErrors[0];
  const t = tally[key] = tally[key] || {};
  t[r.how] = (t[r.how] || 0) + 1;
  if (r.bad) {
    failures++;
    console.log(`run ${i}: ${JSON.stringify(run)}\n  ${r.bad}`);
    if (!opt['keep-going']) break;
  }
  if (i % 50 === 0) console.log(`${i} runs, ${failures} failed, ${Math.round((Date.now() - began) / 1000)} s`);
}
for (const [kind, t] of Object.entries(tally)) console.log(kind.padEnd(8), Object.entries(t).map(([how, n]) => `${n} ${how}`).join(' · '));
await context.close();
server.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log(failures ? `${failures} failed (seed ${opt.seed})` : `all ${opt.runs} runs ended as they should (seed ${opt.seed})`);
process.exit(failures ? 1 : 0);
