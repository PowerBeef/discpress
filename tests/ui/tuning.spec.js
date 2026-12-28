// The automatic thread count: measured once per device, in the first seconds of a long
// conversion (or with the Measure button), instead of guessing from the device.
import { test, expect, fixture } from '../support/app.js';
import fs from 'node:fs';
import path from 'node:path';
import { expectBalanced } from '../support/compression.js';
import { FIXTURES } from '../support/paths.js';
import { nativeChdman, reference, sha1File, sharedCopy } from '../support/native.js';

const tuning = page => page.evaluate(() => JSON.parse(localStorage.getItem('chdman-web-tuning') || 'null'));

test('short desktop conversions skip calibration without caching a guess', async ({ app, page }) => {
  await app.open({ tuned: false });
  await app.add(fixture('ps2-dvd').add);
  const card = app.jobs().first();
  await app.settled(card);
  await app.run(card);
  expect(await tuning(page)).toBeNull();
  const [out] = await app.downloads(card);
  expectBalanced(out.path, 'createdvd', 'agent.iso');
});

test('a conversion finds the thread count while it runs, and the next one uses it', async ({ app, page }) => {
  // (a touch device, which measures however short the conversion is)
  await page.addInitScript(() => {
    const match = window.matchMedia.bind(window);
    window.matchMedia = query => query === '(pointer: coarse)' ? { matches: true } : match(query);
  });
  await app.open({ tuned: false });
  await expect(page.locator('#chipThreads')).toHaveText(/^Auto · /);
  expect(await tuning(page)).toBeNull();

  await page.evaluate(() => {
    const post = Worker.prototype.postMessage;
    window.runs = [];
    Worker.prototype.postMessage = function (m, ...rest) {
      if (m.type === 'run' && /^create/.test(m.args[0])) {
        const run = { helpers: m.ports.length, tune: m.tune, events: [] };
        window.runs.push(run);
        this.addEventListener('message', ({ data }) => {
          if (data.type === 'tuned') run.tuned = data;
          if (data.type === 'prog-bin' && data.hunksDone && !run.tuned) run.early = true;
          if (data.type === 'spare') run.spare = data.helpers;
        });
      }
      return post.call(this, m, ...rest);
    };
  });
  const iso = fs.readFileSync(path.join(FIXTURES, 'agent.iso')), long = test.info().outputPath('long.iso');
  fs.writeFileSync(long, Buffer.concat([iso, iso, iso, iso])); // (100 MB, so that it is still at it when the count is known)
  await app.add([path.relative(FIXTURES, long)]);
  const card = app.jobs().first();
  await app.settled(card);
  await app.run(card);

  const [run] = await page.evaluate(() => window.runs);
  expect(run.early, 'hunks are converted before the count is known').toBe(true);
  expect(run.helpers).toBe(Math.max(...run.tune.counts));
  expect(run.spare || []).toHaveLength(run.helpers - run.tuned.threads);
  const t = await tuning(page);
  expect(t.threads).toBe(run.tuned.threads);
  expect(t.cap).toBe(run.helpers);
  expect(t.threads).toBeGreaterThanOrEqual(1);
  expect(t.steps.length).toBeGreaterThanOrEqual(2);
  test.info().annotations.push({ type: 'speed test', description: t.steps.map(([n, r]) => `${n}: ${r} MB/s`).join(', ') + ` -> ${t.threads}` });
  await expect(page.locator('#chipThreads')).toHaveText(`Auto · ${t.threads} thread${t.threads > 1 ? 's' : ''}`);
  const [out] = await app.downloads(card);
  expectBalanced(out.path, 'createdvd', path.relative(FIXTURES, long));

  // a second conversion reuses the stored result
  await app.add(fixture('homebrew-iso').add);
  const second = app.job('homebrew');
  await app.settled(second);
  await second.locator('.job-foot button.primary').click();
  await app.waitState(second, 'done');
  expect((await tuning(page)).date).toBe(t.date);
  const next = (await page.evaluate(() => window.runs))[1];
  expect([next.tune, next.helpers]).toEqual([null, t.threads > 1 ? t.threads : 0]);
});

test('a helper that stops, or a page in the background, ends the measurement and not the conversion', async ({ app, page }) => {
  await page.addInitScript(() => {
    const match = window.matchMedia.bind(window);
    window.matchMedia = query => query === '(pointer: coarse)' ? { matches: true } : match(query);
  });
  for (const debug of [{ failHelpers: 'one' }, {}]) {
    await app.open({ tuned: false, debug });
    if (!debug.failHelpers) await page.evaluate(() => {
      let hidden = false;
      Object.defineProperty(document, 'hidden', { get: () => hidden });
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (m, ...rest) {
        if (m.type === 'run') setTimeout(() => { hidden = true; document.dispatchEvent(new Event('visibilitychange')); }, 300);
        return post.call(this, m, ...rest);
      };
    });
    await app.add(fixture('ps2-dvd').add);
    const card = app.jobs().first();
    await app.settled(card);
    await app.run(card);
    expect(await tuning(page)).toBeNull();
    const [out] = await app.downloads(card);
    expectBalanced(out.path, 'createdvd', 'agent.iso');
  }
});

test('the speed test is not limited by the number of cores the browser reports', async ({ app, page }) => {
  // report a single core on a machine that has several (as privacy-minded browsers may do)
  await app.open({ tuned: false, cores: 1 });
  await page.click('#settingsBtn');
  await expect(page.locator('#retuneRow')).toBeVisible();
  // (a measurement on a busy machine, as when other tests run, is dropped: press again)
  await expect(async () => {
    await page.click('#retune', { timeout: 5000 });
    await expect.poll(() => tuning(page), { timeout: 15_000 }).not.toBeNull();
  }).toPass({ timeout: 90_000 });
  const t = await tuning(page);
  test.info().annotations.push({ type: 'speed test', description: JSON.stringify(t.steps) });
  // it tried more threads than the one reported (whether a second one pays off depends on the load of
  // the machine running the tests, not on the app)
  expect(Math.max(...t.steps.map(([n]) => n))).toBeGreaterThanOrEqual(2);
  await expect(page.locator('#threadsInfo')).toContainText(`Measured on this device: ${t.threads} thread${t.threads > 1 ? 's' : ''}`);
  await page.locator('#diagBox summary').click();
  await expect(page.locator('#diagText')).toContainText('speed test: 1 → ');
});

test('measuring again replaces the stored result', async ({ app, page }) => {
  await app.open(); // starts from a stored result
  const before = await tuning(page);
  await page.click('#settingsBtn');
  await page.click('#retune');
  await expect.poll(async () => (await tuning(page)).date, { timeout: 60_000 }).not.toBe(before.date);
  expect((await tuning(page)).steps.length).toBeGreaterThanOrEqual(2);
});

test('a manual thread count skips the speed test', async ({ app, page }) => {
  await app.open({ tuned: false, settings: { threads: 2 } });
  await expect(page.locator('#chipThreads')).toHaveText('2 threads');
  await page.click('#settingsBtn');
  await expect(page.locator('#setThreads')).toHaveValue('2');
  await expect(page.locator('#retuneRow')).toBeHidden();
  await page.click('#settingsClose');
  await app.add(fixture('ps2-dvd').add);
  const card = app.jobs().first();
  await app.settled(card);
  await app.run(card);
  expect(await tuning(page)).toBeNull();
});

// They got one helper less than there are cores: on two cores a single helper decompressed everything
// while the job worker, given the other core, waited for it more than half the time.
test('verify and extract use a helper for every thread, and all of them work', async ({ app, page }) => {
  test.skip(!nativeChdman(), 'needs native chdman to make the CHD');
  const dir = path.join(FIXTURES, 'chd');
  fs.mkdirSync(dir, { recursive: true });
  sharedCopy(reference('createdvd', 'agent.iso'), path.join(dir, 'agent-helpers.chd'));
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    window.runs = [];
    Worker.prototype.postMessage = function (m, ...rest) {
      if (m.type === 'run') {
        const run = { command: m.args[0], helpers: m.ports.length };
        const record = ({ data }) => {
          if (data.type !== 'done') return;
          this.removeEventListener('message', record);
          run.working = data.metrics.batches.filter(n => n).length;
          window.runs.push(run);
        };
        this.addEventListener('message', record);
      }
      return post.call(this, m, ...rest);
    };
  });
  await app.open({ cores: 2 });
  await app.add(['chd/agent-helpers.chd']);
  const card = app.job('agent-helpers');
  await app.settled(card);
  await card.locator('.seg button', { hasText: 'Verify' }).click();
  await app.run(card);
  await expect(card).toContainText('Verified.');
  await card.locator('.job-foot button', { hasText: 'Run again' }).click();
  await card.locator('.seg button', { hasText: 'Extract' }).click();
  await app.run(card);
  const [out] = await app.downloads(card);
  expect(sha1File(out.path)).toBe(sha1File(path.join(FIXTURES, 'agent.iso')));
  expect((await page.evaluate(() => window.runs)).filter(r => r.command !== 'info')).toEqual([
    { command: 'verify', helpers: 2, working: 2 },
    { command: 'extractdvd', helpers: 2, working: 2 },
  ]);
});

test('switching back to Automatic uses the measured count', async ({ app, page }) => {
  await app.open({ settings: { threads: 1 } });
  await expect(page.locator('#chipThreads')).toHaveText('1 thread');
  await app.settings({ setThreads: 'auto' });
  await expect(page.locator('#chipThreads')).toHaveText(/^Auto · /);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('chdman-web-settings')).threads)).toBe('auto');
});

// A game's checksum running during the speed test took a core from it, which could make the test
// settle on fewer threads; the checksum now stops, and starts over once the test is done (audit)
test('a checksum running when the device is measured starts over after the test', async ({ app, page }) => {
  await page.addInitScript(() => {
    window.__crc = { started: 0, stopped: 0 };
    const W = window.Worker;
    window.Worker = class extends W {
      postMessage(m, t) { if (m && m.type === 'crc') { this.crc = true; window.__crc.started++; } return super.postMessage(m, t); }
      terminate() { if (this.crc && !this.done) window.__crc.stopped++; return super.terminate(); }
      constructor(...a) { super(...a); this.addEventListener('message', e => { if (e.data && e.data.type === 'crc') this.done = true; }); }
    };
  });
  await app.open({ testdb: true, debug: { crcSlow: 3000 } });
  await app.add(fixture('ps1-verified').add);
  const card = app.job('verified');
  await expect(card.locator('.ident-check')).toBeVisible(); // the checksum is running
  await page.click('#settingsBtn');
  await page.click('#retune');
  await page.click('#settingsClose');
  await expect.poll(() => page.evaluate(() => window.__crc.stopped)).toBe(1);
  await app.settled(card);
  await expect(card.locator('.ident-name')).toHaveText(fixture('ps1-verified').name);
  expect(await page.evaluate(() => window.__crc.started)).toBe(2);
});
