#!/usr/bin/env node
// Is this page slower than another one, such as the last release's? Runs the same jobs in both, by turns, on the same
// machine, so that only the ratio counts and any machine will do (.github/workflows/speed.yml).
//
//   node bench/compare.js [options]
//     --base v2.4.2 or a path   the page to compare with: a tag's dist/discpress.html, or a file. Default: that of the
//                               newest tag that has another page than the one to test
//     --html PATH               the page to test (default dist/discpress.html)
//     --only create,default     only the jobs whose names have all of these words
//     --threads 2               helpers, the same in both
//     --rounds 3 --more 6       rounds of every job, then of the jobs that look slower
//     --limit 1.1               how much longer a job may take
//     --json FILE               the times, for later
//
// A job counts as slower if both its median and its best time are, by more than the limit and 0.1 s. What else runs on
// a machine makes some runs longer, seldom all of them, so jobs that look slower are run again before that is said.
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { CACHE, FIXTURES, ROOT, TESTS, pythonBin } from '../support/paths.js';
import { slowdown } from './checks.js';

const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf('--' + name); return i < 0 ? def : argv[i + 1]; };
const threads = +opt('threads', 2), rounds = +opt('rounds', 3), more = +opt('more', 6), limit = +opt('limit', 1.1);
const words = opt('only', '').split(',').filter(Boolean);
const git = (...args) => execFileSync('git', ['-C', ROOT, ...args], { maxBuffer: 64 << 20 });
const pages = { base: null, next: fs.readFileSync(path.resolve(ROOT, opt('html', 'dist/discpress.html'))) };
let base = opt('base', null);
if (base) pages.base = /^v\d/.test(base) ? git('show', base + ':dist/discpress.html') : fs.readFileSync(path.resolve(base));
else for (const tag of git('tag', '--list', 'v*', '--sort=-v:refname').toString().split('\n').filter(Boolean)) {
  const page = git('show', tag + ':dist/discpress.html');
  if (page.equals(pages.next)) continue;
  base = tag;
  pages.base = page;
  break;
}
if (!pages.base) throw new Error('no tag to compare with (a shallow clone?): give one with --base');
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

// ------------------------------------------------------------------ what is timed
execFileSync(pythonBin(), [path.join(TESTS, 'fixtures', 'make_fixtures.py'), '--out', FIXTURES, '--bench', '--cd-mb', '64', '--dvd-mb', '128'], { stdio: ['ignore', 'ignore', 'inherit'] });
const manifest = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'manifest.json'), 'utf8'));
const fixture = key => manifest.find(f => f.key === key).add.map(name => path.join(FIXTURES, name));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'discpress-compare-'));
// the made-up discs compress better than real ones, and quicker: 64 MB of a real program too, the browser itself
const programs = path.join(work, 'programs.iso');
{
  const from = fs.openSync(chromium.executablePath(), 'r'), bytes = Buffer.alloc(64 << 20);
  fs.readSync(from, bytes, 0, bytes.length, Math.max(0, (fs.fstatSync(from).size - bytes.length) >> 1));
  fs.closeSync(from);
  fs.writeFileSync(programs, bytes);
}
const discs = { cd: fixture('bench-cd'), dvd: fixture('bench-dvd'), audio: fixture('bench-audio'), programs: [programs] };
// [operation, disc, preset]; a CHD to verify or extract is the one its create job gave first
const jobs = [
  ['create', 'cd', 'default'], ['create', 'cd', 'plan'], ['create', 'cd', 'fast'], ['create', 'cd', 'zstd'], ['create', 'cd', 'mister'],
  ['create', 'audio', 'default'],
  ['create', 'programs', 'default'], ['create', 'programs', 'plan'], ['create', 'programs', 'fast'], ['create', 'programs', 'zstd'],
  ['create', 'dvd', 'fast'], ['create', 'dvd', 'none'],
  ['verify', 'dvd', 'fast'], ['verify', 'cd', 'default'], ['extract', 'dvd', 'fast'], ['extract', 'programs', 'default'],
].map(([op, disc, preset]) => ({ name: [op, disc, preset].join(' '), op, disc, preset, times: { base: [], next: [] }, bytes: {}, sums: {} }));
const wanted = jobs.filter(job => words.every(word => job.name.split(' ').includes(word)));
const chdOf = job => path.join(work, `${job.disc}-${job.preset}.chd`);

// ------------------------------------------------------------------ one run
const server = http.createServer((q, r) => {
  const page = pages[q.url.slice(1).replace('.html', '')];
  r.writeHead(page ? 200 : 404, { 'content-type': 'text/html' });
  r.end(page);
}).listen(0, '127.0.0.1');
await new Promise(r => server.once('listening', r));

// a new profile for every run, as in bench.js: nothing is left over from the one before
async function run(which, job, keep) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'discpress-compare-profile-'));
  const ctx = await chromium.launchPersistentContext(profile, { viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  try {
    await ctx.addInitScript(n => localStorage.setItem('chdman-web-settings', JSON.stringify({ threads: n, target: 'universal' })), threads);
    const page = ctx.pages()[0] || await ctx.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/${which}.html`);
    await page.waitForFunction(() => /ready/i.test(document.getElementById('chipEngine')?.textContent || ''), null, { timeout: 60_000 });
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#addFiles')]);
    await chooser.setFiles(job.op === 'create' ? discs[job.disc] : [chdOf(job)]);
    await page.waitForFunction(() => {
      const card = document.querySelector('#jobs article.job');
      return card && card.dataset.state === 'ready' && !/Identifying|Checking against|Reading CHD/.test(card.innerText);
    }, null, { timeout: 600_000 });
    const card = page.locator('#jobs article.job').first();
    if (job.op === 'verify') await card.locator('.seg button', { hasText: 'Verify' }).click();
    if (job.op === 'create' && job.preset !== 'default') {
      await card.locator('details.opts summary').click();
      await card.locator('label.field', { hasText: 'Compression' }).locator('select').selectOption(job.preset);
    }
    // the page's own clock, from the state "running" to "done"
    await page.evaluate(() => {
      const card = document.querySelector('#jobs article.job'), at = window.__at = {};
      new MutationObserver(() => { at[card.dataset.state] ??= performance.now(); }).observe(card, { attributes: true, attributeFilter: ['data-state'] });
    });
    await card.locator('.job-foot button.primary').click();
    await page.waitForFunction(() => /^(done|error|canceled)$/.test(document.querySelector('#jobs article.job').dataset.state), null, { timeout: 180_000 });
    const at = await page.evaluate(() => window.__at);
    if (!at.done) throw new Error(`${which} ${job.name}: ${await card.innerText()}`);
    job.times[which].push(+((at.done - at.running) / 1000).toFixed(3));
    if (keep) {
      const [download] = await Promise.all([page.waitForEvent('download'), card.locator('.result .out button').first().click()]);
      const file = path.join(work, which + '-' + path.basename(chdOf(job)));
      await download.saveAs(file);
      job.bytes[which] = fs.statSync(file).size;
      job.sums[which] = sha256(fs.readFileSync(file));
      if (which === 'base') fs.renameSync(file, chdOf(job));
      else fs.rmSync(file);
    }
  } finally {
    await ctx.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------------ rounds
const log = line => process.stderr.write(line + '\n');
let turn = 0;
async function round(list, first) {
  for (const job of list) {
    if (job.broken) continue;
    const order = turn++ % 2 ? ['next', 'base'] : ['base', 'next'];
    for (const which of order) {
      try { await run(which, job, first && job.op === 'create'); } catch (e) {
        // (what the older page can't do, such as 2.4's "For MiSTer" with a whole CD, can't be compared)
        if (which !== 'base') throw e;
        job.broken = e.message.split('\n')[0];
      }
    }
    if (job.broken) { log(`  ${job.name}: ${base} can't do it (${job.broken}), now ${job.times.next.at(-1).toFixed(2)} s`); continue; }
    log(`  ${job.name}: ${job.times.base.at(-1).toFixed(2)} s, now ${job.times.next.at(-1).toFixed(2)} s`);
  }
}
const seconds = times => times.map(t => t.toFixed(2)).join(' ');
const slow = list => list.filter(job => !job.broken && slowdown(job.times.base, job.times.next, limit).slower);
let failed = false;
try {
  log(`${base} and ${opt('html', 'dist/discpress.html')}${pages.base.equals(pages.next) ? ' (the same page)' : ''}, ${threads} threads, ${os.cpus().length} CPUs: ${os.cpus()[0]?.model}`);
  // (the CHDs to read come from the create jobs)
  const makers = wanted.filter(job => job.op !== 'create').map(job => jobs.find(j => j.op === 'create' && j.disc === job.disc && j.preset === job.preset));
  for (const job of new Set(makers)) if (!wanted.includes(job)) await run('base', job, true);
  for (let r = 0; r < rounds; r++) await round(wanted, r === 0);
  for (let r = 0; r < more && slow(wanted).length; r++) {
    if (!r) log('Again, for the jobs that look slower:');
    await round(slow(wanted), false);
  }
  const rows = wanted.map(job => {
    if (job.broken) return `| ${job.name} | fails | ${seconds(job.times.next)} | | | | |`;
    const { ratio, best, slower } = slowdown(job.times.base, job.times.next, limit);
    const other = job.preset === 'default' && job.sums.next && job.sums.next !== job.sums.base;
    failed ||= slower;
    const size = job.bytes.next ? ((job.bytes.next / job.bytes.base - 1) * 100).toFixed(2).replace(/^(-?0\.00)$/, '0') + '%' : '';
    return `| ${job.name} | ${seconds(job.times.base)} | ${seconds(job.times.next)} | ${ratio.toFixed(2)} | ${best.toFixed(2)} | ${size} | ${slower ? '**slower**' : ''}${other ? ' other bytes' : ''} |`;
  });
  console.log([`Seconds, ${base} and now. Ratios over 1 are slower; a job fails when both its median and its best run are, by more than ${Math.round((limit - 1) * 100)}%.`, '',
    `| Job | ${base} | Now | Median | Best | Size | |`, '|---|---|---|--:|--:|--:|---|', ...rows].join('\n'));
  if (opt('json', null)) fs.writeFileSync(opt('json'), JSON.stringify({ base, threads, limit, cpu: os.cpus()[0]?.model, jobs: wanted }, null, 1));
} finally {
  server.close();
  fs.rmSync(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
