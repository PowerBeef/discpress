import { test, expect, fixture, hasOpfs } from '../support/app.js';
import { expectBalanced } from '../support/compression.js';

test('a completed worker whose final message was lost leaves a usable checkpoint', async ({ app, page }) => {
  await page.goto('/blank.html');
  test.skip(!await hasOpfs(page), 'requires private storage');
  await app.open({ settings: { threads: 1, rename: false }, debug: { ckptStride: 256 } });
  // Simulate a reload in the gap between the worker closing its handles and
  // the page accounting for the new files. The wrapper disappears on reload.
  await page.evaluate(() => {
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', e => {
          if (e.data.type === 'ckpt') this.checkpoint = true;
          if (this.checkpoint && e.data.type === 'done' && e.data.code === 0) {
            e.stopImmediatePropagation();
            window.lostCompletion = true;
          }
        });
      }
    };
  });
  await app.add(fixture('ps2-dvd').add);
  const card = app.job('agent');
  await app.settled(card);
  await card.locator('.job-foot .primary').click();
  await page.waitForFunction(() => window.lostCompletion);
  await page.reload();
  await expect(page.locator('#earlier .resume-item')).toBeVisible();
  await app.add(fixture('ps2-dvd').add);
  await expect(card.locator('.resume-note')).toContainText('Resumable from');
  await app.run(card);
  await expect(card.locator('pre.logtext')).toContainText('Resumed from checkpoint at');
  const [out] = await app.downloads(card);
  expectBalanced(out.path, 'createdvd', 'agent.iso');
});

test('a short Advanced conversion also skips calibration', async ({ app, page }) => {
  await app.open({ tuned: false });
  await page.click('.tab[data-tab=cli]');
  await app.add(['twine.cue', 'twine.bin'], { via: '#cliAdd' });
  await expect(page.locator('#cliPreview')).toContainText('createcd');
  await page.click('#cliRun');
  await expect(page.locator('#cliConsole')).toContainText('[exit code 0]');
  expect(await page.evaluate(() => localStorage.getItem('chdman-web-tuning'))).toBeNull();
});

test('a narrow queue links to the current target through Settings', async ({ app, page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await app.open();
  await app.add(['agent.iso']);
  await app.settled(app.job('agent'));
  const button = page.locator('#queueTarget');
  await expect(button).toContainText('Automatic');
  await button.click();
  await expect(page.locator('#setTarget')).toBeFocused();
  await page.selectOption('#setTarget', 'fast-universal');
  await page.click('#settingsClose');
  await expect(button).toContainText('Fast');
  await expect(app.job('agent').locator('code.cmd')).toContainText('--codecplan');
});

test('automatic calibration considers the total size of the ready batch', async ({ app, page }) => {
  await app.open({ tuned: false });
  // Six distinct browser Files over a single immutable synthetic ISO exceed 128 MiB.
  await page.evaluate(() => {
    document.addEventListener('change', function duplicate(e) {
      if (e.target.type !== 'file') return;
      document.removeEventListener('change', duplicate, true);
      const input = e.target.files[0], transfer = new DataTransfer();
      for (let i = 0; i < 6; i++) transfer.items.add(new File([input], 'Batch' + i + '.iso'));
      e.target.files = transfer.files;
    }, true);
  });
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (m, ...rest) {
      if (m.type === 'run') window.tune = m.tune;
      return post.call(this, m, ...rest);
    };
  });
  await app.add(['agent.iso']);
  await expect(app.jobs()).toHaveCount(6);
  await page.click('#startAll');
  await expect.poll(() => page.evaluate(() => window.tune && window.tune.counts.length)).toBeGreaterThan(1);
  await expect(page.locator('.job[data-state=queued]')).toHaveCount(5);
});


test('PSP uses balanced compression and keeps manual overrides inside Options at 320px', async ({ app, page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await app.open({ settings: { threads: 4 } });
  await app.add(['frwl.iso']);
  const card = app.jobs().first();
  await app.settled(card);
  const speed = card.locator('label.field', { hasText: 'Compression' }).locator('select');
  await expect(speed).toHaveCount(1);
  await expect(speed).toBeHidden();
  await card.locator('details.opts summary').click();
  await expect(speed).toBeVisible();
  await expect(speed).toHaveValue('auto');
  await expect(speed.locator('option:checked')).toHaveText('Automatic · Balanced');
  await expect(card.locator('code.cmd')).toContainText('--codecplan');
  await speed.selectOption('fast');
  await expect(card.locator('code.cmd')).toContainText('-c zlib');
  await speed.selectOption('default');
  await expect(card.locator('code.cmd')).toContainText('-hs 2048');
  await expect(card.locator('code.cmd')).not.toContainText('--libdeflate');
  await speed.selectOption('auto');
  await expect(card.locator('code.cmd')).toContainText('--codecplan --libdeflate -hs 2048');
  expect(await card.evaluate(c => c.scrollWidth <= c.clientWidth + 1)).toBe(true);
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (m, ...rest) {
      if (m.type === 'run' && m.args[0] === 'createdvd') {
        const progress = window.samples = [];
        this.addEventListener('message', ({ data }) => {
          if (data.type === 'prog-bin') progress.push(data.done);
          if (data.type === 'done') window.stats = data.metrics;
        });
      }
      return post.call(this, m, ...rest);
    };
  });
  await app.run(card);
  const { samples, stats } = await page.evaluate(() => ({ samples, stats }));
  expect(samples.at(-1)).toBe(100);
  expect(samples).toEqual(samples.slice().sort((a, b) => a - b));
  expect(samples.length).toBeLessThanOrEqual(Math.ceil(stats.engineMs / 200) + 2);
  expect(stats.batches.length).toBe(4);
  expect(stats.storedBytes).toBeGreaterThan(0);
  const [out] = await app.downloads(card);
  expectBalanced(out.path, 'createdvd', 'frwl.iso', ['-hs', '2048']);
});

test('a silent helper is quarantined and its batches replayed exactly once', async ({ app, page }) => {
  await app.open({ settings: { threads: 4 } });
  await page.evaluate(() => {
    let lost;
    window.dropped = window.quarantined = 0;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (m, ...rest) {
      if (m.type === 'helper' && !lost) {
        lost = this;
        window.dropped++;
        return;
      }
      if (m.type === 'run') this.addEventListener('message', ({ data }) => {
        if (data.type === 'quarantine') window.quarantined++;
      });
      if (lost === this && m.type === 'attach') window.reused = true;
      return post.call(this, m, ...rest);
    };
  });
  await app.add(['agent.iso']);
  const card = app.jobs().first();
  await app.settled(card);
  await app.run(card, { timeout: 45000 });
  await expect(card.locator('pre.logtext')).toContainText('no result after a second deadline');
  await expect(card.locator('pre.logtext')).not.toContainText('Converting again');
  expect(await page.evaluate(() => [window.dropped, window.quarantined, !!window.reused])).toEqual([1, 1, false]);
  const [out] = await app.downloads(card);
  expectBalanced(out.path, 'createdvd', 'agent.iso');
});

test('a duplicate batch and a bad stored length cannot overwrite committed PSP hunks', async ({ app, page }) => {
  await app.open({ settings: { threads: 4 } });
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage;
    window.replies = 0;
    Worker.prototype.postMessage = function (m, ...rest) {
      if (m.type !== 'run' || window.replies) return post.call(this, m, ...rest);
      const ports = m.ports.slice(), first = ports[0], proxy = new MessageChannel();
      proxy.port1.onmessage = ({ data }) => first.postMessage(data);
      first.onmessage = ({ data }) => {
        if (data.type === 'result') {
          window.replies++;
          if (window.replies === 1) proxy.port1.postMessage(data);
          // Duplicate the first result with stale data. Corrupt the next live
          // result so the coordinator must reject the whole batch and replay it.
          data.meta[0] = 0xffffffff;
          data.meta[1] = 2047;
        }
        proxy.port1.postMessage(data);
      };
      ports[0] = proxy.port2;
      return post.call(this, { ...m, ports }, m.hashPort ? [...ports, m.hashPort] : ports);
    };
  });
  await app.add(['frwl.iso']);
  const card = app.jobs().first();
  await app.settled(card);
  await app.run(card);
  expect(await page.evaluate(() => window.replies)).toBeGreaterThanOrEqual(2);
  await expect(card.locator('pre.logtext')).toContainText('it answered for other hunks');
  await expect(card.locator('pre.logtext')).not.toContainText('Converting again');
  const [out] = await app.downloads(card);
  expectBalanced(out.path, 'createdvd', 'frwl.iso', ['-hs', '2048']);
});

test('partial helper calibration is discarded without replacing a valid result', async ({ app, page }) => {
  await app.open();
  const key = 'chdman-web-tuning';
  const before = await page.evaluate(k => localStorage.getItem(k), key);
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage;
    let n = 0;
    Worker.prototype.postMessage = function (m, ...rest) {
      if (m.type === 'helper' && ++n === 2) { window.missedInit = true; return; }
      return post.call(this, m, ...rest);
    };
  });
  await page.click('#settingsBtn');
  await page.click('#retune');
  await page.waitForFunction(() => window.missedInit);
  await expect(page.locator('#retune')).toBeEnabled();
  expect(await page.evaluate(k => localStorage.getItem(k), key)).toBe(before);
  await expect(page.locator('#retuneInfo')).toContainText('interrupted');
});

test('a memory staging fallback checks the remaining budget before copying', async ({ app, page }) => {
  await app.open({ settings: { threads: 2 }, debug: { memMax: 1, stage: 1, failStorage: 'other' } });
  await page.evaluate(() => { window.confirm = () => true; });
  await app.add(['agent.iso']);
  const card = app.jobs().first();
  await app.settled(card);
  await app.run(card, { expectState: 'error' });
  await expect(card).toContainText('Private storage is unavailable for this copy');
  await expect(card.locator('pre.logtext')).not.toContainText('copied to private storage');
});


test('a silent group after a checkpoint retries with fewer helpers and validates the prefix', async ({ app, page }) => {
  await page.goto('/blank.html');
  test.skip(!await hasOpfs(page), 'requires private storage');
  await app.open({ settings: { threads: 4 }, debug: { ckptStride: 256 } });
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage;
    window.starts = [];
    Worker.prototype.postMessage = function (m, ...rest) {
      if (m.type !== 'run' || m.args[0] !== 'createdvd') return post.call(this, m, ...rest);
      window.starts.push([m.ports.length, m.resume]);
      if (window.starts.length > 1) return post.call(this, m, ...rest);
      let cut = false;
      this.addEventListener('message', ({ data }) => { if (data.type === 'ckpt') cut = true; });
      // Forward real work until the first durable prefix, then lose replies
      // while the helper still answers pings. Earlier duplicates must be inert.
      const ports = m.ports.map(port => {
        const proxy = new MessageChannel();
        proxy.port1.onmessage = ({ data }) => port.postMessage(data);
        port.onmessage = ({ data }) => {
          if (cut && data.type === 'result') return;
          proxy.port1.postMessage(data);
          if (data.type === 'result') proxy.port1.postMessage(data);
        };
        return proxy.port2;
      });
      return post.call(this, { ...m, ports }, m.hashPort ? [...ports, m.hashPort] : ports);
    };
  });
  await app.add(['agent.iso']);
  const card = app.jobs().first();
  await app.settled(card);
  await app.run(card, { timeout: 45000 });
  expect(await page.evaluate(() => window.starts)).toEqual([[4, false], [2, true]]);
  await expect(card.locator('pre.logtext')).toContainText('Resumed from checkpoint');
  const [out] = await app.downloads(card);
  expectBalanced(out.path, 'createdvd', 'agent.iso');
});

test('hidden time does not consume either helper deadline', async ({ app, page }) => {
  await app.open({ settings: { threads: 2 } });
  await page.evaluate(() => {
    let hidden = true;
    Object.defineProperty(document, 'hidden', { get: () => hidden });
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (m, ...rest) {
      if (m.type === 'helper' && !window.delayed) {
        window.delayed = true;
        setTimeout(() => {
          hidden = false;
          document.dispatchEvent(new Event('visibilitychange'));
          post.call(this, m, ...rest);
        }, 12000);
        return;
      }
      return post.call(this, m, ...rest);
    };
  });
  await app.add(['agent.iso']);
  const card = app.jobs().first();
  await app.settled(card);
  await app.run(card, { timeout: 45000 });
  expect(await page.evaluate(() => window.delayed)).toBe(true);
  await expect(card.locator('pre.logtext')).not.toContainText('A helper thread stopped');
});

test('CSO rejects a malformed batch and limits reordering on retry', async ({ app, page }) => {
  await app.open({ settings: { threads: 4 } });
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage;
    window.sends = [];
    Worker.prototype.postMessage = function (m, ...rest) {
      if (m.type !== 'ciso-write') return post.call(this, m, ...rest);
      window.sends.push(m.ports.length);
      this.addEventListener('message', ({ data }) => {
        if (data.type === 'done' && data.metrics) window.ahead = data.metrics.peakAhead;
      });
      if (window.sends.length > 1) return post.call(this, m, ...rest);
      const ports = m.ports.slice(), first = ports[0], proxy = new MessageChannel();
      proxy.port1.onmessage = ({ data }) => first.postMessage(data);
      first.onmessage = ({ data }) => {
        if (data.type === 'ciso-result') data.lens[0] = 65535;
        proxy.port1.postMessage(data);
      };
      ports[0] = proxy.port2;
      return post.call(this, { ...m, ports }, m.hashPort ? [...ports, m.hashPort] : ports);
    };
  });
  await app.add(['frwl.iso']);
  const card = app.jobs().first();
  await app.settled(card);
  await card.locator('details.opts summary').click();
  await card.locator('label.field', { hasText: 'Output format' }).locator('select').selectOption('cso1');
  await app.run(card);
  expect(await page.evaluate(() => window.sends)).toEqual([4, 2]);
  expect(await page.evaluate(() => window.ahead)).toBeLessThanOrEqual(4);
  await expect(card.locator('pre.logtext')).toContainText('invalid block result');
});

// what bench/bench.js reports as each worker's cost, and what shows a helper that is held back
test('a finished job reports the time each worker spent, and its helpers share the work', async ({ app, page }) => {
  await app.open({ settings: { target: 'universal', threads: 2 } });
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (m, ...rest) {
      if (m.type === 'run') this.addEventListener('message', ({ data }) => { if (data.type === 'done') window.metrics = data.metrics; });
      return post.call(this, m, ...rest);
    };
  });
  await app.add(['agent.iso']);
  const card = app.jobs().first();
  await app.settled(card);
  await app.run(card);
  const m = await page.evaluate(() => window.metrics);
  expect(m.jobMs).toBeGreaterThan(0);
  expect(m.jobMs).toBeLessThan(m.engineMs);
  expect(m.helperMs).toHaveLength(2);
  // ratios, not seconds: they hold on a slow or busy machine too
  expect(Math.min(...m.helperMs) / Math.max(...m.helperMs)).toBeGreaterThan(0.3);
  expect(Math.max(...m.helperMs)).toBeLessThanOrEqual(m.engineMs + 5);
});
