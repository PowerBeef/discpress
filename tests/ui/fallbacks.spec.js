// Paths the app takes on older or restricted browsers, forced on in Chromium.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, fixture } from '../support/app.js';
import { FIXTURES } from '../support/paths.js';
import { expectBalanced } from '../support/compression.js';
import { engineReference, nativeChdman, reference, sameVersion, sha1File, sharedCopy } from '../support/native.js';

async function convertAgent(app) {
  await app.add(fixture('ps2-dvd').add);
  const card = app.jobs().first();
  await app.settled(card);
  await app.run(card);
  const [out] = await app.downloads(card);
  expectBalanced(out.path, 'createdvd', 'agent.iso');
  return card;
}

test('without WebAssembly SIMD the baseline build is used and gives the same result', async ({ app, page }) => {
  await app.open({ noSimd: true });
  await expect(page.locator('#chipEngine')).toHaveText('Engine ready (without SIMD)');
  await convertAgent(app);
  // the build that was loaded is marked, and both embedded copies are cleared
  await expect(page.locator('#wasm-base[data-used]')).toHaveCount(1);
  await expect(page.locator('#wasm-simd[data-used]')).toHaveCount(0);
  for (const id of ['#wasm-base', '#wasm-simd']) expect(await page.locator(id).evaluate(n => n.textContent.length)).toBe(0);
});

// the faster presets use the engine's codec plan and libdeflate, whose output must not depend on SIMD
test('without SIMD the faster presets give the native engine\'s CHDs', async ({ app }) => {
  await app.open({ noSimd: true, settings: { threads: 2 } });
  for (const [key, input, command, label, own] of [
    ['ps1-multitrack', 'mgs disc1.cue', 'createcd', 'Nearly as small, faster', ['--codecplan', '--libdeflate']],
    ['ps2-dvd', 'agent.iso', 'createdvd', 'Faster to create', ['-c', 'zlib', '--libdeflate']],
  ]) {
    await app.add(fixture(key).add);
    const card = app.jobs().last();
    await app.settled(card);
    await card.locator('details.opts summary').click();
    await card.locator('label.field', { hasText: 'Compression' }).locator('select').selectOption({ label });
    await app.run(card);
    const [out] = await app.downloads(card);
    const engine = engineReference(command, input, own);
    if (engine) expect(sha1File(out.path), `${input}, ${label}`).toBe(sha1File(engine));
  }
});

test('with SIMD the SIMD build is used', async ({ app, page }) => {
  await app.open();
  await expect(page.locator('#wasm-simd[data-used]')).toHaveCount(1);
  await expect(page.locator('#wasm-base[data-used]')).toHaveCount(0);
});

test('without private storage (OPFS) results are kept in memory', async ({ app, page }) => {
  await app.open({ noOpfs: true });
  await expect(page.locator('#chipStore')).toHaveText('Results in memory');
  await expect(page.locator('#memTip')).toBeVisible();
  await convertAgent(app);
});

test('"memory only" setting keeps results in memory', async ({ app, page }) => {
  await app.open({ settings: { storage: 'memory' } });
  await expect(page.locator('#chipStore')).toHaveText('Results in memory');
  await convertAgent(app);
});

test('private storage is used when available', async ({ app, page, browserName }) => {
  test.skip(browserName === 'webkit', 'Playwright\'s WebKit has no navigator.storage');

  await app.open();
  await expect(page.locator('#chipStore')).toHaveText('Large files OK');
});

// (to memory in Playwright's WebKit, which has no navigator.storage)
const COPIED = /is copied to (private storage|memory) first/;

test('inputs the worker cannot read directly are copied to storage first', async ({ app }) => {
  await app.open({ debug: { stage: 1 } });
  const card = await convertAgent(app);
  await expect(card.locator('pre.logtext')).toContainText(COPIED);
});

test('if the worker cannot read them at all, the page streams inputs to it (iOS web view path)', async ({ app }) => {
  await app.open({ debug: { stage: 2 } });
  const card = await convertAgent(app);
  await expect(card.locator('pre.logtext')).toContainText(COPIED);
});

// Cancel while the page streams an input to the worker: the job stops, and runs again from the start
// (audit 2026-10-05, M12)
test('a job canceled while its input is streamed to the worker stops, and runs again', async ({ app }) => {
  await app.open({ debug: { stage: 2 }, settings: { threads: 1 } });
  await app.add(fixture('ps2-dvd').add);
  const card = app.jobs().first();
  await app.settled(card);
  await card.locator('.job-foot button.primary').click();
  await expect(card.locator('pre.logtext')).toContainText(COPIED, { timeout: 60_000 });
  await card.locator('.job-foot button.danger', { hasText: 'Cancel' }).click();
  await app.waitState(card, 'canceled');
  await card.locator('.job-foot button', { hasText: 'Try again' }).click();
  await app.run(card);
  const [out] = await app.downloads(card);
  expectBalanced(out.path, 'createdvd', 'agent.iso');
});

test('a compressed ISO the worker cannot read directly is copied, then decompressed as usual', async ({ app }) => {
  await app.open({ debug: { stage: 2 } });
  await app.add(['umd v2.cso']);
  const card = app.jobs().first();
  await app.settled(card);
  await app.run(card);
  await expect(card.locator('pre.logtext')).toContainText(COPIED);
  const [out] = await app.downloads(card);
  expectBalanced(out.path, 'createdvd', 'umd.iso', ['-hs', '2048']);
});

test('ECM images the worker cannot read directly are copied, then unpacked as usual', async ({ app }) => {
  await app.open({ debug: { stage: 2 } });
  await app.add(fixture('segacd-ecm').add);
  const card = app.job('ax101');
  await app.settled(card);
  await app.run(card);
  await expect(card.locator('pre.logtext')).toContainText(COPIED);
  const [out] = await app.downloads(card);
  expectBalanced(out.path, 'createcd', 'ax101.cue');
});

test('a single CPU core still converts (no helper workers)', async ({ app, page }) => {
  await app.open({ cores: 1 });
  await expect(page.locator('#chipThreads')).toContainText('1 thread');
  await convertAgent(app);
});

test('a helper thread that fails to start stops the job with a message instead of hanging', async ({ app, page }) => {
  // the second helper gets WebAssembly that won't compile (as when an iPhone runs out of memory for it)
  await page.addInitScript(() => {
    let n = 0;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (msg, transfer) {
      if (msg && msg.type === 'helper' && ++n === 2) { msg = { ...msg, wasmModule: undefined, wasmBytes: new Uint8Array([0, 97, 115, 109, 9]) }; }
      return post.call(this, msg, transfer);
    };
  });
  await app.open({ settings: { threads: 4 } });
  app.allowErrors(/WebAssembly|CompileError|helper/i);
  await app.add(fixture('ps2-dvd').add);
  const card = app.jobs().first();
  await app.settled(card);
  await app.run(card, { expectState: 'error', timeout: 30_000 });
  await expect(card).toContainText('A helper thread stopped');
  await expect(card).toContainText('Try again with fewer threads');
});

// Firefox before 159 crashes the tab when a worker is terminated while it starts its WebAssembly: a Cancel right after
// the start did it in a quarter of the tries in Firefox 155, and a helper that fails to start in half. So no worker may
// be terminated between the message that gives it the engine and its 'wasm-ready'.
test('no worker is terminated while its engine starts', async ({ app, page }) => {
  await page.addInitScript(() => {
    window.early = 0; window.stops = 0; window.waited = 0;
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        // (before the page's own listeners, which may terminate it)
        this.addEventListener('message', e => { if (/^(wasm-ready|fatal)$/.test(e.data && e.data.type)) this.engine = 'started'; });
      }
      postMessage(msg, transfer) {
        if (msg && (msg.wasmModule || msg.wasmBytes) && !this.engine) this.engine = 'starting';
        if (msg && msg.type === 'stop') window.waited++;
        return super.postMessage(msg, transfer);
      }
      terminate() { window.stops++; if (this.engine === 'starting') window.early++; return super.terminate(); }
    };
  });
  await app.open({ settings: { threads: 4 } });
  await app.add(fixture('ps2-dvd').add);
  const card = app.jobs().first();
  await app.settled(card);
  for (let i = 0; i < 6; i++) {
    // Cancel as soon as the helpers got the engine, then a little later each time
    const before = await page.evaluate(() => window.stops);
    await page.evaluate(ms => new Promise(done => {
      const card = document.querySelector('#jobs article.job'), post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (msg, transfer) {
        post.call(this, msg, transfer);
        if (msg.type !== 'run') return;
        Worker.prototype.postMessage = post;
        setTimeout(() => { [...card.querySelectorAll('.job-foot button')].find(b => b.textContent === 'Cancel').click(); done(); }, ms);
      };
      card.querySelector('.job-foot button.primary').click();
    }), i * 8);
    await app.waitState(card, 'canceled');
    // (all of them end: the job worker and its helpers)
    await expect.poll(() => page.evaluate(() => window.stops)).toBeGreaterThanOrEqual(before + 5);
    await card.locator('.job-foot button', { hasText: 'Try again' }).click();
    await app.waitState(card, 'ready');
  }
  expect(await page.evaluate(() => window.early)).toBe(0);
  expect(await page.evaluate(() => window.waited), 'none was starting: the test shows nothing').toBeGreaterThan(0);
  await app.run(card);
});

// Some Safari versions' WebAssembly compilers miscompile now and then, and a helper or the job worker traps
// ("Out of bounds memory access", docs/ios/README.md). DEBUG.failHelpers makes helpers fail that way:
// the others take over a helper's work, and when none is left the job runs once more; the CHD is the same.
for (const [mode, logged] of [['one', 'A helper thread stopped (Out of bounds memory access'], ['all', 'Converting again']]) {
  test(`a helper whose WebAssembly traps doesn't fail the conversion (${mode === 'one' ? 'one helper' : 'every helper, on the first run'})`, async ({ app }) => {
    await app.open({ settings: { threads: 4 }, debug: { failHelpers: mode } });
    const card = await convertAgent(app);
    await expect(card.locator('pre.logtext')).toContainText(logged);
    await expect(card.locator('.result')).toContainText('Done.');
  });
}

// Worse than a trap is a wrong result. Helpers can decompress what they compressed and compare it (the
// self-check): always in Safari, elsewhere for the rest of a run in which a helper failed.
test('a helper that compresses wrongly is caught by the self-check, and the others do its work', async ({ app }) => {
  await app.open({ settings: { threads: 4 }, debug: { failHelpers: 'spoil', selfCheck: true } });
  const card = await convertAgent(app);
  await expect(card.locator('pre.logtext')).toContainText('A helper thread stopped (what it compressed doesn\u2019t decompress to the same');
  await expect(card.locator('pre.logtext')).not.toContainText('Converting again');
});
for (const [browser, userAgent, on] of [
  ['Safari', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15', true],
  ['Chrome', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36', false],
]) {
  test(`the self-check is ${on ? 'on' : 'off'} in ${browser}`, async ({ app, page }) => {
    await page.addInitScript(ua => {
      Object.defineProperty(navigator, 'userAgent', { get: () => ua });
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (m, ...rest) { if (m.type === 'run' && /^create/.test(m.args[0])) window.selfCheck = m.selfCheck; return post.call(this, m, ...rest); };
    }, userAgent);
    await app.open({ settings: { threads: 2 } });
    await convertAgent(app);
    expect(await page.evaluate(() => window.selfCheck)).toBe(on);
  });
}

test('when the engine fails again, the error says what to do about the browser, not about threads', async ({ app, browserName }) => {
  await app.open({ settings: { threads: 4 }, debug: { failHelpers: 'always' } });
  await app.add(fixture('ps2-dvd').add);
  const card = app.jobs().first();
  await app.settled(card);
  await app.run(card, { expectState: 'error' });
  await expect(card).toContainText('Multi-core compression failed (Out of bounds memory access');
  await expect(card).toContainText(browserName === 'webkit'
    ? 'This is a fault in this version of Safari, not in your files. Update Safari (or macOS), or convert in Chrome, Edge or Firefox.'
    : 'This is a fault in the browser, not in your files. Update the browser, or convert in another one.');
  await expect(card).not.toContainText('1 thread');
  await expect(card.locator('pre.logtext')).toContainText('Converting again');
});

test('extract and verify go on when helpers fail: the others, or the job worker, decompress their hunks', async ({ app }) => {
  test.skip(!nativeChdman(), 'needs native chdman to make the CHD');
  const dir = path.join(FIXTURES, 'chd');
  fs.mkdirSync(dir, { recursive: true });
  sharedCopy(reference('createdvd', 'agent.iso'), path.join(dir, 'agent-fault.chd'));
  for (const mode of ['one', 'always']) {
    await app.open({ settings: { threads: 4 }, debug: { failHelpers: mode } });
    await app.add(['chd/agent-fault.chd']);
    const card = app.job('agent-fault');
    await app.settled(card);
    await card.locator('.seg button', { hasText: 'Verify' }).click();
    await app.run(card);
    await expect(card).toContainText('Verified.');
    await card.locator('.job-foot button', { hasText: 'Run again' }).click();
    await card.locator('.seg button', { hasText: 'Extract' }).click();
    await app.run(card);
    const [out] = await app.downloads(card);
    expect(sha1File(out.path), mode).toBe(sha1File(path.join(FIXTURES, 'agent.iso')));
    await expect(card.locator('pre.logtext')).toContainText('A helper thread stopped');
  }
});

test('SIMD and non-SIMD builds produce byte-identical CD-audio FLAC CHDs', async ({ app, page }) => {
  const fx = fixture('music-cd');
  await app.open({ settings: { threads: 2, rename: false } });
  await expect(page.locator('#wasm-simd[data-used]')).toHaveCount(1);
  await app.add(fx.add);
  const simdCard = app.jobs().first();
  await app.settled(simdCard);
  await app.run(simdCard);
  const [simdOut] = await app.downloads(simdCard);

  await app.open({ noSimd: true, settings: { threads: 2, rename: false } });
  await expect(page.locator('#wasm-base[data-used]')).toHaveCount(1);
  await app.add(fx.add);
  const baseCard = app.jobs().first();
  await app.settled(baseCard);
  await app.run(baseCard);
  const [baseOut] = await app.downloads(baseCard);

  expect(sha1File(simdOut.path), 'SIMD vs non-SIMD CD-audio FLAC output').toBe(sha1File(baseOut.path));
  if (nativeChdman()) {
    const eng = engineReference('createcd', 'piano.cue', []);
    if (eng) expect(sha1File(simdOut.path), 'matches native engine').toBe(sha1File(eng));
    if (sameVersion() && process.platform === 'linux') {
      expect(sha1File(simdOut.path), 'matches upstream chdman 0.289').toBe(sha1File(reference('createcd', 'piano.cue')));
    }
  }
});

function installWorkerTracker(page) {
  return page.addInitScript(() => {
    const W = window.Worker;
    const stats = { helperInits: 0, helperAttaches: 0, runCount: 0, jobWorkers: 0, jobWorkersAlive: 0, helperWorkersAlive: 0 };
    window.__w = stats;
    window.Worker = class extends W {
      constructor(...a) {
        super(...a);
        this.__role = null;
        this.__dead = false;
        const origPost = this.postMessage.bind(this);
        this.postMessage = (msg, transfer) => {
          if (msg && msg.type === 'helper') {
            stats.helperInits++;
            if (!this.__role) { this.__role = 'helper'; stats.jobWorkers++; stats.jobWorkersAlive++; stats.helperWorkersAlive++; }
          } else if (msg && msg.type === 'attach') {
            stats.helperAttaches++;
          } else if (msg && msg.type === 'run') {
            stats.runCount++;
            if (!this.__role) { this.__role = 'coord'; stats.jobWorkers++; stats.jobWorkersAlive++; }
          }
          return origPost(msg, transfer);
        };
      }
      terminate() {
        if (!this.__dead && this.__role) {
          this.__dead = true;
          stats.jobWorkersAlive--;
          if (this.__role === 'helper') stats.helperWorkersAlive--;
        }
        return super.terminate();
      }
    };
  });
}

test('warm worker pool reuses coordinator and helper workers across sequential jobs with byte-identical output', async ({ app, page }) => {
  await installWorkerTracker(page);
  await app.open({ settings: { threads: 2, rename: false }, debug: { poolIdleMs: 60_000 } });

  await app.add(fixture('ps1-single').add);
  const first = app.job('twine');
  await app.settled(first);
  await app.run(first);
  const [out1] = await app.downloads(first);
  expectBalanced(out1.path, 'createcd', 'twine.cue');

  // wait briefly for detach/park handshake on helpers
  await page.waitForTimeout(100);
  const afterFirst = await page.evaluate(() => ({ ...window.__w }));
  expect(afterFirst.helperInits).toBeGreaterThanOrEqual(2);
  expect(afterFirst.jobWorkersAlive).toBeGreaterThanOrEqual(3);

  await app.add(fixture('ps2-dvd').add);
  const second = app.job('agent');
  await app.settled(second);
  await app.run(second);
  const [out2] = await app.downloads(second);
  expectBalanced(out2.path, 'createdvd', 'agent.iso');

  const afterSecond = await page.evaluate(() => ({ ...window.__w }));
  expect(afterSecond.runCount).toBe(2);
  expect(afterSecond.helperAttaches).toBeGreaterThanOrEqual(2);
  expect(afterSecond.helperInits).toBe(afterFirst.helperInits);
  expect(afterSecond.jobWorkers).toBe(afterFirst.jobWorkers);
});

test('warm worker pool reaps idle workers after timeout and evicts oversized workers immediately', async ({ app, page }) => {
  // 1) Idle reap after poolIdleMs
  await installWorkerTracker(page);
  await app.open({ settings: { threads: 2, rename: false }, debug: { poolIdleMs: 250 } });
  await app.add(fixture('ps1-single').add);
  const c1 = app.job('twine');
  await app.settled(c1);
  await app.run(c1);
  await expect.poll(() => page.evaluate(() => window.__w.jobWorkersAlive), { timeout: 5_000 }).toBe(0);

  // 2) Immediate memory-cap eviction (poolMemCap: 1 byte, long 60s idle timer)
  await app.open({ settings: { threads: 2, rename: false }, debug: { poolIdleMs: 60_000, poolMemCap: 1 } });
  await app.add(fixture('ps1-single').add);
  const c2 = app.job('twine');
  await app.settled(c2);
  await app.run(c2);
  await expect.poll(() => page.evaluate(() => window.__w.jobWorkersAlive), { timeout: 3_000 }).toBe(0);
});
