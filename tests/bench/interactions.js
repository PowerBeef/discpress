// Local UI timings. Run separately from the throughput benchmark to avoid contention.
import { chromium, devices } from '@playwright/test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CACHE, FIXTURES, TESTS, pageUnderTest } from '../support/paths.js';

const repeats = Number(process.argv[2] || 3);
assert(Number.isInteger(repeats) && repeats > 0);
const port = Number(process.env.PORT || 4187);
const origin = 'http://127.0.0.1:' + port;
const source = path.join(FIXTURES, 'agent.iso');
const dvd = path.join(FIXTURES, 'bench-dvd.iso');
function hash(file) {
  const digest = crypto.createHash('sha256'), buffer = Buffer.alloc(4 << 20);
  const fd = fs.openSync(file, 'r');
  try {
    let n;
    while ((n = fs.readSync(fd, buffer)) > 0) digest.update(buffer.subarray(0, n));
    return digest.digest('hex');
  } finally { fs.closeSync(fd); }
}
const meta = { platform: process.platform, cpu: os.cpus()[0].model, page: hash(pageUnderTest()),
  iso: hash(source), dvd: hash(dvd), dvdBytes: fs.statSync(dvd).size };
fs.mkdirSync(CACHE, { recursive: true });
const dir = fs.mkdtempSync(path.join(CACHE, 'interactions-'));
const output = path.join(dir, 'measurements.jsonl');
const record = row => {
  fs.appendFileSync(output, JSON.stringify(row) + '\n');
  console.log(row.case || 'environment', row.n || '', row.ms || '');
};
const server = spawn(process.execPath, [path.join(TESTS, 'support/server.js'), String(port)]);
server.stderr.pipe(process.stderr);
let browser;

// Observers live only in the measurement page. Do not send any metrics off device.
function observe() {
  if (window.top !== window) return;
  const now = () => performance.now();
  const m = window.metrics = { long: [], gaps: [], dock: 0, phases: [], workers: 0, reuse: 0, workerBytes: [], modes: [] };
  const WorkerClass = window.Worker;
  window.Worker = class extends WorkerClass {
    constructor(...args) {
      super(...args);
      m.workers++;
      this.addEventListener('message', ({ data }) => {
        if (data?.memBytes) m.workerBytes.push(data.memBytes);
        if (data?.type === 'storage') m.modes.push(data.mode);
        if (data?.type === 'done') m.returned = now();
        if (data?.type === 'prog-bin') m.firstProgress ??= now();
      });
    }
    postMessage(msg, ...args) {
      if (msg?.type === 'attach') m.reuse++;
      return super.postMessage(msg, ...args);
    }
  };
  new PerformanceObserver(list => {
    for (const e of list.getEntries()) m.long.push([e.startTime, e.duration]);
  }).observe({ type: 'longtask', buffered: true });
  let previous = now();
  requestAnimationFrame(function frame() {
    const t = now();
    if (t - previous > 35) m.gaps.push([previous, t - previous]);
    previous = t;
    requestAnimationFrame(frame);
  });
  document.addEventListener('change', e => {
    if (e.target.type === 'file') m.selected = now();
  }, true);
  document.addEventListener('click', e => {
    if (e.target.closest('.job-foot .primary,#startAll')) m.start = now();
  }, true);
  document.addEventListener('DOMContentLoaded', () => {
    const watch = (sel, fn, options = { childList: true }) =>
      new MutationObserver(fn).observe(document.querySelector(sel), options);
    watch('#dockText', records => m.dock += records.filter(r => r.removedNodes.length).length);
    watch('#jobs', () => {
      if (!m.first) {
        m.first = now();
        requestAnimationFrame(() => requestAnimationFrame(() => { m.firstFrames = now(); }));
      }
      const job = document.querySelector('.job');
      if (job?.dataset.state === 'done') m.done ??= now();
      const phase = job?.querySelector('.ptext b')?.textContent.split(/[0-9]/)[0];
      if (phase && phase !== m.phases.at(-1)?.[1]) m.phases.push([now(), phase]);
    }, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-state'] });
    watch('#datList', () => { m.dat ??= now(); });
  });
}

async function run(slow, task, tuning) {
  const context = await browser.newContext(slow ? { ...devices['iPhone SE'], browserName: 'chromium' }
    : { viewport: { width: 1366, height: 768 } });
  try {
    const p = await context.newPage();
    const errors = [];
    p.on('pageerror', e => errors.push(e.message));
    p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    p.on('request', r => { if (![origin + '/', 'blob:', 'data:'].some(prefix => r.url().startsWith(prefix))) errors.push(r.url()); });
    if (slow) await (await context.newCDPSession(p)).send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await p.goto(origin + '/blank.html');
    await p.evaluate(t => {
      if (t) localStorage.setItem('chdman-web-tuning', t);
    }, tuning);
    await p.addInitScript(observe);
    await p.goto(origin + '/discpress.html');
    await p.waitForFunction(() => /ready/i.test(document.querySelector('#chipEngine').textContent));
    const result = await task(p);
    assert.deepEqual(errors, []);
    return result;
  } finally { await context.close(); }
}

async function choose(page, files) {
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), page.click('#addFiles')]);
  await picker.setFiles(files);
}

async function queue(page, files) {
  await choose(page, files);
  await page.waitForFunction(n => document.querySelectorAll('.ident-how').length === n, files.length);
  const labels = await page.evaluate(() => performance.now() - metrics.selected);
  await page.waitForTimeout(150);
  return page.evaluate(async labels => {
    const m = metrics;
    const measure = async action => {
      await new Promise(requestAnimationFrame);
      const t = performance.now(), dock = m.dock;
      action();
      const sync = performance.now() - t;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return { sync, frames: performance.now() - t, rewrites: m.dock - dock };
    };
    const select = document.querySelector('#targetSelect');
    const dom = document.querySelectorAll('#jobs *').length;
    const target = await measure(() => {
      select.value = 'fast-universal';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await measure(() => document.querySelector('[data-tab=cli]').click());
    const back = await measure(() => document.querySelector('[data-tab=convert]').click());
    const start = dom && document.querySelectorAll('.job').length > 1
      ? await measure(() => document.querySelector('#startAll').click()) : null;
    return { ...m, labels, dom, target, back, start, firstMs: m.first - m.selected,
      queued: document.querySelectorAll('[data-state=queued]').length };
  }, labels);
}

async function convert(page) {
  await choose(page, [dvd]);
  await page.waitForSelector('.ident-how');
  return runCard(page);
}

async function runCard(page) {
  await page.click('.job-foot .primary');
  await page.waitForSelector('.job[data-state=done]', { timeout: 600000 });
  return page.evaluate(() => ({ ...metrics, ms: metrics.done - metrics.start,
    tuning: localStorage.getItem('chdman-web-tuning') }));
}

try {
  await Promise.race([once(server.stdout, 'data'), once(server, 'exit').then(() => { throw Error('Test server exited'); })]);
  browser = await chromium.launch();
  console.log(output);
  record({ ...meta, browser: browser.version() });
  const files = Array.from({ length: 250 }, (_, i) => {
    const name = path.join(dir, 'Game' + i + '.iso');
    fs.linkSync(source, name);
    return name;
  });
  const xml = '<datafile><header><name>Sample</name></header>' +
    Array.from({ length: 30000 }, (_, k) => '<game name="Disc ' + k + '"><rom name="Track ' + k +
      '.iso" size="' + 2048 * (k + 1) + '" crc="' + k.toString(16).padStart(8, '0') + '"/></game>').join('') + '</datafile>';
  for (let i = 0; i < repeats; i++) {
    for (const slow of [false, true]) {
      for (const n of slow ? [1, 25, 100] : [1, 25, 100, 250]) {
        const row = await run(slow, p => queue(p, files.slice(0, n)));
        assert.equal(row.queued, n - 1);
        record({ case: 'queue', i, slow, n, ...row });
      }
      await run(slow, async p => {
        await choose(p, { name: 'sample.dat', mimeType: 'application/xml', buffer: Buffer.from(xml) });
        await p.waitForFunction(() => metrics.dat && document.querySelector('#datList').textContent.includes('Sample'));
        await p.waitForTimeout(200);
        record({ case: 'dat', slow, i, ...await p.evaluate(() => ({ ...metrics, ms: metrics.dat - metrics.selected })) });
      });
    }
    const cold = await run(false, convert);
    // The short-job policy deliberately leaves no record. Obtain a genuine
    // manual calibration in an isolated profile for the warm comparison.
    const tuning = cold.tuning || await run(false, async p => {
      await p.click('#settingsBtn');
      await p.click('#retune');
      await p.waitForFunction(() => localStorage.getItem('chdman-web-tuning'));
      return p.evaluate(() => localStorage.getItem('chdman-web-tuning'));
    });
    record({ case: 'cold', i, ...cold });
    await run(false, async p => {
      const cached = await convert(p);
      record({ case: 'cached', i, ...cached });
      // Reuse the same file, source fingerprint and warm workers within this visit.
      p.once('dialog', dialog => dialog.accept());
      await p.getByRole('button', { name: 'Run again', exact: true }).click();
      await p.evaluate(() => {
        for (const k of ['done', 'start', 'firstProgress', 'returned']) delete metrics[k];
        Object.assign(metrics, { long: [], gaps: [], phases: [], modes: [], workerBytes: [], workers: 0, reuse: 0, dock: 0 });
      });
      const warm = await runCard(p);
      const t = await p.evaluate(() => performance.now());
      await p.click('.verify-row button');
      await p.waitForSelector('.verify-note.ok', { timeout: 120000 });
      const verified = await p.evaluate(() => performance.now());
      const [download] = await Promise.all([p.waitForEvent('download'), p.click('.result .out button')]);
      assert.equal(await download.failure(), null);
      const saved = await p.evaluate(() => performance.now());
      record({ case: 'same-tab', i, ...warm, verifyMs: verified - t, exportMs: saved - verified });
    }, tuning);
  }
} finally {
  server.kill();
  await browser?.close();
  for (const name of fs.readdirSync(dir)) if (/^Game\d+\.iso$/.test(name)) fs.unlinkSync(path.join(dir, name));
}
