import { test, expect } from '../support/app.js';
import { expectBalanced } from '../support/compression.js';

// Simulate only browser-reported hints. The engine, storage and conversions
// still run through the real page, including its offline assertions.
async function emulate(page, values) {
  await page.addInitScript(values => {
    for (const [key, value] of Object.entries(values)) {
      Object.defineProperty(navigator, key, { configurable: true, get: () => value });
    }
  }, { userAgentData: null, deviceMemory: null, maxTouchPoints: 0, platform: '', ...values });
}

async function settings(page) {
  await page.click('#settingsBtn');
  await page.locator('#deviceProfile summary').click();
}

test('the active browser shows its engine and automatic defaults without a saved preference', async ({ app, page, browserName }) => {
  await app.open({ tuned: false });
  await settings(page);
  const title = { chromium: /^(Chromium|Chrome) · /, webkit: /^Safari · /, firefox: /^Firefox · / };
  await expect(page.locator('#deviceName')).toHaveText(title[browserName]);
  await expect(page.locator('#deviceEngine')).toContainText('WebAssembly');
  await expect(page.locator('#deviceStatus')).toHaveText(/^Auto · \d+ threads? · (Browser storage|Memory only)$/);
  await expect(page.locator('#setTarget')).toHaveValue('auto');
});

for (const [name, fields, threads, cap, budget] of [
  ['Safari · iPadOS', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Version/27.0 Safari/605.1.15', platform: 'MacIntel', maxTouchPoints: 5 }, 4, 8, 1024],
  ['Chrome · iOS', { userAgent: 'Mozilla/5.0 (iPhone) CriOS/150.0 Mobile/15E148 Safari/604.1' }, 4, 4, 1024],
  ['Web view · iOS', { userAgent: 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148' }, 4, 4, 1024],
  ['Home Screen · iOS', { userAgent: 'Mozilla/5.0 (iPhone) Mobile/15E148', standalone: true }, 4, 4, 1024],
  ['Firefox · Linux', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Gecko/20100101 Firefox/150.0' }, 8, 16, 2048],
  ['Edge · Windows', { userAgent: 'Mozilla/5.0 Chrome/130.0 Safari/537.36', userAgentData: { platform: 'Windows', brands: [{ brand: 'Chromium' }, { brand: 'Microsoft Edge' }] }, deviceMemory: 4 }, 8, 8, 1024],
  ['Samsung Internet · Android', { userAgent: 'Mozilla/5.0 (Linux; Android 14) SamsungBrowser/26 Chrome/128 Mobile Safari/537.36', deviceMemory: 1 }, 2, 2, 256],
]) {
  test('automatic settings for ' + name, async ({ app, page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await emulate(page, fields);
    await app.open({ tuned: false, cores: 12 });
    await settings(page);
    await expect(page.locator('#deviceName')).toHaveText(name);
    await expect(page.locator('#deviceStatus')).toContainText('Auto · ' + threads + ' threads');
    await expect(page.locator('#deviceLimit')).toContainText(cap + ' threads');
    await expect(page.locator('#deviceBudget')).toHaveText(budget + ' MiB');
    await expect(page.locator('#deviceHardware')).toContainText('12 logical CPUs');
    await expect(page.locator('#setThreads')).toHaveValue('auto');
    await expect(page.locator('#setStorage')).toHaveValue('auto');
    await expect(page.locator('#setTarget')).toHaveValue('auto');
    await expect(page.locator('#useDeviceDefaults')).toBeHidden();
    expect(await page.locator('#settings').evaluate(d => d.scrollWidth <= d.clientWidth + 1)).toBe(true);
  });
}

test('missing or blocked hints keep the offline fallback usable', async ({ app, page }) => {
  await page.addInitScript(() => {
    for (const key of ['hardwareConcurrency', 'deviceMemory', 'userAgentData']) {
      Object.defineProperty(navigator, key, { get() { throw new Error('hidden'); } });
    }
  });
  await app.open({ tuned: false, noOpfs: true, noSimd: true });
  await settings(page);
  await expect(page.locator('#deviceHardware')).toHaveText('CPU count hidden · RAM hidden');
  await expect(page.locator('#deviceStatus')).toContainText('Memory only');
  await expect(page.locator('#deviceEngine')).toHaveText('Standard WebAssembly');
  await expect(page.locator('#chipThreads')).toContainText('4 threads');
});

test('a half-GiB device skips the speed test when only one thread fits', async ({ app, page }) => {
  await emulate(page, { userAgent: 'Mozilla/5.0 (Linux; Android) Chrome/120 Mobile Safari/537.36', deviceMemory: 0.5 });
  await app.open({ tuned: false, cores: 8 });
  await settings(page);
  await expect(page.locator('#deviceBudget')).toHaveText('128 MiB');
  await expect(page.locator('#retuneRow')).toBeHidden();
  await expect(page.locator('#chipThreads')).toHaveText('Auto · 1 thread');
  await page.click('#settingsClose');
  await app.add(['frwl.iso']);
  const card = app.jobs().first();
  await app.settled(card);
  await app.run(card);
  expect(await page.evaluate(() => localStorage.getItem('chdman-web-tuning'))).toBeNull();
});

test('small memory budget limits real workers and preserves balanced bytes', async ({ app, page }) => {
  await emulate(page, { deviceMemory: 1 });
  await app.open({ tuned: false, cores: 8 });
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (m, ...rest) {
      if (m.type === 'run') window.dispatched = { helpers: m.ports.length, budget: m.stageBudget };
      return post.call(this, m, ...rest);
    };
  });
  await app.add(['frwl.iso']);
  const card = app.jobs().first();
  await app.settled(card);
  await app.run(card);
  const dispatch = await page.evaluate(() => window.dispatched);
  expect(dispatch.helpers).toBe(2);
  expect(dispatch.budget).toBeGreaterThan(0);
  expect(dispatch.budget).toBeLessThan(256 * 1048576);
  const [out] = await app.downloads(card);
  expectBalanced(out.path, 'createdvd', 'frwl.iso', ['-hs', '2048']);
});

test('a manual choice survives reload and restoring Auto only resets threads and storage', async ({ app, page }) => {
  await emulate(page, { deviceMemory: 1 });
  await app.open({ tuned: false, cores: 8, settings: { target: 'fast-universal', verifyAfter: true } });
  await app.settings({ setThreads: '5', setStorage: 'memory' });
  await page.reload();
  await settings(page);
  await expect(page.locator('#deviceStatus')).toHaveText('Manual · 5 threads · Memory only');
  await page.click('#useDeviceDefaults');
  await expect(page.locator('#deviceStatus')).toContainText('Auto · 2 threads');
  await expect(page.locator('#setTarget')).toHaveValue('fast-universal');
  await page.reload();
  await expect(page.locator('#chipThreads')).toHaveText('Auto · 2 threads');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('chdman-web-settings')))).toMatchObject({
    threads: 'auto', storage: 'auto', target: 'fast-universal', verifyAfter: true,
  });
});

// Chromium reports CPU use as "pressure". The fake observer hands the page any state a test asks for,
// and window.active collects how many helpers compressed something in each finished conversion.
async function fakePressure(page, initial) {
  await page.addInitScript(initial => {
    window.PressureObserver = class {
      constructor(fn) { window.signalCPU = state => fn([{ state }]); }
      async observe() { if (initial) window.signalCPU(initial); }
    };
    const post = Worker.prototype.postMessage;
    window.active = [];
    Worker.prototype.postMessage = function (m, ...rest) {
      if (m.type === 'run') {
        const record = ({ data }) => {
          if (data.type !== 'done') return;
          this.removeEventListener('message', record);
          window.active.push(data.metrics.batches.filter(n => n).length);
        };
        this.addEventListener('message', record);
      }
      return post.call(this, m, ...rest);
    };
  }, initial);
}

test('a computer keeps every helper busy when its own conversion fills the CPU', async ({ app, page }) => {
  await fakePressure(page, 'critical');
  await app.open({ cores: 4, debug: { pressureStep: 20 } });
  await app.add(['agent.iso']);
  const card = app.jobs().first();
  await app.settled(card);
  await app.run(card);
  expect(await page.evaluate(() => window.active)).toEqual([4]);
  await expect(page.locator('#threadsInfo')).not.toContainText('limited');
});

test('a phone under lasting CPU load rests helpers one at a time, never below half', async ({ app, page }) => {
  await fakePressure(page);
  await emulate(page, { userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/150.0 Mobile Safari/537.36' });
  await app.open({ cores: 4, debug: { pressureStep: 400 } });
  const original = await page.evaluate(() => localStorage.getItem('chdman-web-tuning'));
  const info = page.locator('#threadsInfo');
  await page.evaluate(() => window.signalCPU('serious'));
  await page.evaluate(() => {
    window.limits = [];
    new MutationObserver(() => window.limits.push(+(/limited to (\d+)/.exec(document.querySelector('#threadsInfo').textContent) || [])[1] || 0))
      .observe(document.querySelector('#threadsInfo'), { childList: true, characterData: true, subtree: true });
    window.signalCPU('critical');
  });
  await expect(info).toContainText('limited to 2 threads');
  await expect(info).toContainText('Measured on this device');
  await page.waitForTimeout(1000); // two more steps: half the helpers is the floor
  expect(await page.evaluate(() => window.limits)).toEqual([3, 2]);
  await app.add(['agent.iso']);
  const first = app.jobs().first();
  await app.settled(first);
  await app.run(first);
  expect(await page.evaluate(() => window.active[0])).toBe(2);
  await page.evaluate(() => window.signalCPU('nominal'));
  await expect(info).not.toContainText('limited');
  await expect(page.locator('#chipThreads')).toHaveText('Auto · 4 threads');
  await app.add(['twine.cue', 'twine.bin']);
  const second = app.job('twine');
  await app.settled(second);
  await app.run(second);
  expect(await page.evaluate(() => window.active.at(-1))).toBeGreaterThan(2);
  expect(await page.evaluate(() => localStorage.getItem('chdman-web-tuning'))).toBe(original);
});

test('a measured choice expires when available memory changes', async ({ app, page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'deviceMemory', { get: () => +(localStorage.getItem('test-memory') || 1) });
  });
  await app.open({ cores: 8, tuned: false });
  await page.click('#settingsBtn');
  await page.click('#retune');
  await expect(page.locator('#threadsInfo')).toContainText('Measured on this device');
  const record = await page.evaluate(() => JSON.parse(localStorage.getItem('chdman-web-tuning')));
  expect(record.cap).toBe(2);
  expect(record.steps.map(s => s[0])).toEqual([1, 2]);
  await page.reload();
  await page.click('#settingsBtn');
  await expect(page.locator('#threadsInfo')).toContainText('Measured on this device');
  await page.evaluate(() => localStorage.setItem('test-memory', '8'));
  await page.reload();
  await page.click('#settingsBtn');
  await expect(page.locator('#threadsInfo')).not.toContainText('Measured on this device');
  await expect(page.locator('#chipThreads')).toHaveText('Auto · 8 threads');
});
