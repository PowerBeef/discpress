// Phone-specific behaviour (runs in the emulated iphone and android projects).
import { test, expect, fixture, App } from '../support/app.js';
import { engineReference, sha1File } from '../support/native.js';
import { expectBalanced } from '../support/compression.js';
import { overflowReport } from '../support/layout.js';

// An aria-hidden duplicate meter can still cover a button. Check the painted
// elements as well as the accessibility tree, with the browser bars consuming
// space and again after rotation.
async function expectTappable(control) {
  await control.scrollIntoViewIfNeeded();
  await expect.poll(() => control.evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.height >= 44 && [0.15, 0.5, 0.85].every(y =>
      el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height * y)));
  })).toBe(true);
}

test('a PSP disc converts with Automatic and the first option shows its preset', async ({ app, page }) => {
  await app.open({ debug: { shareMax: 1 }, tuning: { workload: 'psp-plan', threads: 2 }, cores: 4 });
  await app.add(['frwl.iso']);
  const card = app.job('frwl');
  await app.settled(card);
  const compression = card.locator('details.opts label.field', { hasText: 'Compression' }).locator('select');
  await expect(compression).toBeHidden();
  await card.locator('details.opts summary').click();
  await expect(card.locator('details.opts select').first().locator('option:checked')).toHaveText('Automatic · Balanced');
  await expectTappable(compression);
  await card.locator('details.opts summary').click();
  await app.run(card);
  await expect(page.locator('#chipThreads')).toHaveText('Auto · 2 threads');
  const [out] = await app.downloads(card);
  expectBalanced(out.path, 'createdvd', 'frwl.iso', ['-hs', '2048']);
});

test('one active meter and unobstructed controls across phone sizes', async ({ app, page }) => {
  await page.setViewportSize({ width: 402, height: 700 });
  await app.open({ theme: 'dark', hideStorageWarning: true, debug: { identDelay: 30000 } });
  await app.add(['agent.iso']);
  const card = app.job('agent');
  await expect(page.locator('#toasts .toast')).toHaveCount(0);
  await expectTappable(card.locator('.job-foot .primary'));
  await card.locator('.job-foot .primary').click();
  await app.waitState(card, 'running');
  await expect(page.locator('#dock')).toBeHidden();
  await expect(page.locator('.bar:visible')).toHaveCount(1);
  await expect(card.getByRole('progressbar')).toBeVisible();
  const cancel = card.getByRole('button', { name: 'Cancel' });
  for (const [width, height] of [[402, 635], [320, 480], [844, 320]]) {
    await page.setViewportSize({ width, height });
    await expectTappable(card.locator('details.log summary'));
    await expectTappable(cancel);
    expect((await overflowReport(page)).offenders).toEqual([]);
  }
  await cancel.click();
  await app.waitState(card, 'canceled');
  await expect(page.locator('.bar:visible')).toHaveCount(0);
});

test('the phone layout fits the screen before and after converting', async ({ app, page }, testInfo) => {
  await app.open({ hideStorageWarning: true });
  // iPhone lacks showDirectoryPicker (no folder picking); Android Chrome 132+ exposes showDirectoryPicker
  const hasDirPicker = await page.evaluate(() => typeof window.showDirectoryPicker === 'function');
  if (/iphone/.test(testInfo.project.name) || !hasDirPicker) await expect(page.locator('#addFolder')).toBeHidden();
  else await expect(page.locator('#addFolder')).toBeVisible();
  expect((await overflowReport(page)).offenders).toEqual([]);
  await app.add(fixture('ps1-multitrack').add);
  const card = app.job('mgs disc1');
  await app.settled(card);
  await card.locator('details.opts summary').click();
  expect((await overflowReport(page)).offenders).toEqual([]);
  await app.run(card);
  expect((await overflowReport(page)).offenders).toEqual([]);
  const label = await card.locator('.result .out button').innerText();
  expect(['Download', 'Save to Files']).toContain(label.trim());
  await expectTappable(card.locator('.result .out button'));
  await expectTappable(card.locator('.verify-row button'));
  await expectTappable(card.locator('.job-foot button'));
  await expectTappable(page.locator('#clearDone'));
  expect(await page.locator('#clearDone').evaluate(el =>
    el.getBoundingClientRect().top >= document.querySelector('.job').getBoundingClientRect().bottom)).toBe(true);
});

test('the status line stays on one line, down to 320 pixels, and never cuts its words short', async ({ app, page }) => {
  await app.open();
  await expect(page.locator('#chipEngine')).toContainText(/ready/i, { timeout: 60_000 });
  for (const width of [page.viewportSize().width, 360, 320]) {
    await page.setViewportSize({ width, height: 700 });
    // the page fits the line once it has seen the new width
    await expect.poll(() => page.evaluate(() => {
      const box = document.querySelector('#chips'), chips = [...box.children].filter(c => getComputedStyle(c).display !== 'none');
      const line = parseFloat(getComputedStyle(box).lineHeight);
      return { lines: Math.round(chips[0].getBoundingClientRect().height / line), top: new Set(chips.map(c => Math.round(c.getBoundingClientRect().top))).size,
        cut: chips.filter(c => c.scrollWidth > c.clientWidth + 1).map(c => c.id), engine: chips.some(c => c.id === 'chipEngine'), fits: box.scrollWidth <= box.clientWidth + 1 };
    }), { message: `at ${width} px`, timeout: 5000 }).toEqual({ lines: 1, top: 1, cut: [], engine: true, fits: true });
  }
});

test('large text wraps the toolbar, warnings and job controls without clipping', async ({ app, page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await app.open({ settings: { scroll: 'shell' }, noOpfs: true, hideStorageWarning: true });
  await expect(page.locator('#chipStore')).toHaveText('Results in memory');
  await expect(page.locator('#memTip')).toBeHidden();
  await app.add(['agent.iso']);
  await app.settled(app.job('agent'));
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await expect.poll(() => page.evaluate(() =>
    [...document.querySelectorAll('.top-row, .tabs, .tab, #scroller, main, #chips, .chip, .drop, .job, .job-body, .job-foot, .btn')]
      .filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
      .map(el => el.id || el.className)
  )).toEqual([]);
  await expectTappable(page.locator('#settingsBtn'));
  await expectTappable(page.locator('.job-foot .primary'));
});

// WebKit's LocalFrameView::fixedContainerEdges, for the top edge: from the element 4 px below the
// middle of the top, the first fixed or sticky ancestor at least 90% as wide as the viewport, taller
// than 10 px, and the first plain background colour on the way; a backdrop filter on the way makes it
// glass. Without such a box, iOS 26 blurs the top of a Home Screen web app, header included.
const topEdge = page => page.evaluate(() => {
  let backdrop = false, color = null;
  for (let n = document.elementFromPoint(innerWidth / 2, 4); n && n.nodeType === 1; n = n.parentElement) {
    const cs = getComputedStyle(n), r = n.getBoundingClientRect();
    if (cs.backdropFilter && cs.backdropFilter !== 'none' || cs.webkitBackdropFilter && cs.webkitBackdropFilter !== 'none') backdrop = true;
    const bg = cs.backgroundColor, wide = r.width >= innerWidth * 0.9 && r.height > 10;
    if (!color && wide && bg !== 'transparent' && !/, 0\)$/.test(bg)) color = bg;
    if ((cs.position === 'fixed' || cs.position === 'sticky') && wide)
      return { container: n.className || n.tagName, glass: backdrop, color: color && !/rgba/.test(color) ? 'solid' : color };
  }
  return { container: null };
});

test('in the installed app, the header gives iOS a solid top edge, so the status bar takes its colour instead of blurring it', async ({ app, page }) => {
  await app.open({ settings: { scroll: 'app' } }); // what a Home Screen web app and app web views get
  await expect(page.locator('html')).toHaveClass(/mode-shell/);
  const before = await page.locator('.top').boundingBox();
  expect(await topEdge(page)).toEqual({ container: 'top', glass: false, color: 'solid' });
  // sticky, but nothing scrolls it: it stays where it was, and the page still scrolls below it
  await app.add(['homebrew.iso', 'agent.iso', 'frwl.iso']);
  await page.locator('#scroller').evaluate(el => el.scrollTo(0, 400));
  expect(await page.locator('.top').boundingBox()).toEqual(before);
  expect(await topEdge(page)).toEqual({ container: 'top', glass: false, color: 'solid' });
});

test('on a touch screen, the empty page asks to choose games rather than drop them', async ({ app, page }) => {
  await app.open();
  await expect(page.locator('#drop h2')).toHaveText('Choose your games');
});

test('before measuring, phones start from fewer threads', async ({ app, page }) => {
  await app.open({ cores: 8, tuned: false });
  await expect(page.locator('#chipThreads')).toHaveText(/Auto · 4 threads/i);
});

test('on iPhone, the speed test tries up to 4 threads, and one that stopped at 1.3.1\u2019s limit of 2 runs again', async ({ app, page }, testInfo) => {
  test.skip(!/iphone/.test(testInfo.project.name), 'iOS only');
  const tuning = () => page.evaluate(() => JSON.parse(localStorage.getItem('chdman-web-tuning') || 'null'));
  // a result measured under a lower limit is dropped, so automatic mode starts from 4 again
  await app.open({ cores: 4, tuning: { threads: 2, cap: 2 } });
  await expect(page.locator('#chipThreads')).toHaveText(/Auto · 4 threads/i);
  await page.click('#settingsBtn');
  await page.click('#retune');
  await expect.poll(async () => (await tuning())?.cap, { timeout: 60_000 }).toBe(4);
  const t = await tuning();
  test.info().annotations.push({ type: 'speed test', description: JSON.stringify(t.steps) });
  expect(t.steps.every(([n]) => n <= 4)).toBe(true);
  // one that chose fewer threads than its limit allowed, or that is older than the limit, is kept
  for (const [fields, chip] of [[{ threads: 3, cap: undefined }, /Auto · 3 threads/i], [{ threads: 1, cap: 2 }, /Auto · 1 thread$/i]]) {
    await page.evaluate(f => localStorage.setItem('chdman-web-tuning',
      JSON.stringify({ ...JSON.parse(localStorage.getItem('chdman-web-tuning')), ...f })), fields);
    await page.reload();
    await expect(page.locator('#chipThreads')).toHaveText(chip);
  }
});

test('inside an iOS app web view the header stays fixed and the content scrolls', async ({ browser, browserName }, testInfo) => {
  test.skip(!/iphone/.test(testInfo.project.name), 'iOS only');
  const base = testInfo.project.use;
  // web views are Safari without the "Safari/" token in the user agent
  const ctx = await browser.newContext({ ...base, userAgent: base.userAgent.replace(/ Safari\/[\d.]+/, '') });
  const page = await ctx.newPage();
  const app = new App(page, testInfo, false);
  await app.open();
  await expect(page.locator('html')).toHaveClass(/mode-shell/);
  // no frosted glass on the fixed header: iOS draws it out of focus there
  expect(await page.locator('header.top').evaluate(h => getComputedStyle(h).backdropFilter)).toBe('none');
  await app.add([...fixture('ps1-single').add, ...fixture('saturn').add, ...fixture('segacd').add, ...fixture('ps2-dvd').add]);
  await expect(app.jobs()).toHaveCount(4);
  const scroller = page.locator('#scroller');
  await scroller.evaluate(s => s.scrollTo(0, s.scrollHeight));
  expect(await scroller.evaluate(s => s.scrollTop)).toBeGreaterThan(0);
  const top = await page.locator('header.top').boundingBox();
  expect(Math.round(top.y)).toBe(0);
  expect(await page.evaluate(() => document.scrollingElement.scrollTop)).toBe(0);
  expect(app.unexpectedErrors()).toEqual([]);
  expect(app.foreignRequests()).toEqual([]);
  await ctx.close();
  void browserName;
});

test('on iPhone, a file the share sheet cannot take is downloaded instead', async ({ app, page }, testInfo) => {
  test.skip(!/iphone/.test(testInfo.project.name), 'iOS only');
  // the share sheet is there, but fails as it can for a very large file
  await page.addInitScript(() => {
    navigator.canShare = () => true;
    navigator.share = () => Promise.reject(new DOMException('The share could not be completed.', 'DataError'));
  });
  await app.open();
  await app.add(fixture('ps1-single').add);
  const card = app.job('twine');
  await app.settled(card);
  await app.run(card);
  const button = card.locator('.result .out button');
  await expect(button).toHaveText(/Save to Files/);
  const download = page.waitForEvent('download');
  await button.click();
  expect((await download).suggestedFilename()).toMatch(/\.chd$/);
  await expect(page.locator('.toast.err', { hasText: 'Downloading it instead' })).toBeVisible();
});

// WebKit reports files the share sheet could not read as an AbortError, like a sheet the user closed
test('on iPhone, Save all downloads the files when the share sheet cannot read them, and does nothing when it is closed', async ({ app, page }, testInfo) => {
  test.skip(!/iphone/.test(testInfo.project.name), 'iOS only');
  await page.addInitScript(() => {
    navigator.canShare = () => true;
    navigator.share = () => Promise.reject(new DOMException(window.__closed ? 'Abort due to cancellation of share.' : 'Abort due to error while reading files.', 'AbortError'));
  });
  await app.open();
  await app.add([...fixture('ps1-single').add, ...fixture('saturn').add]);
  for (const t of ['twine', 'albert odyssey']) await app.settled(app.job(t));
  await page.click('#startAll');
  for (const t of ['twine', 'albert odyssey']) await app.waitState(app.job(t), 'done');
  await expect(page.locator('#dlAll')).toHaveText(/Save all to Files \(2\)/);
  // closed by the user: nothing is downloaded, and the results stay unsaved
  const downloads = [];
  page.on('download', d => downloads.push(d.suggestedFilename()));
  await page.evaluate(() => { window.__closed = true; });
  await page.click('#dlAll');
  await page.waitForTimeout(1500);
  expect(downloads).toEqual([]);
  await expect(page.locator('.toast.err')).toHaveCount(0);
  // not read: both are downloaded
  await page.evaluate(() => { window.__closed = false; });
  await page.click('#dlAll');
  await expect.poll(() => downloads.length, { timeout: 20_000 }).toBe(2);
  await expect(page.locator('.toast.err', { hasText: 'Downloading them instead' })).toBeVisible();
});

test('on iPhone, a result too large for the share sheet is downloaded without it', async ({ app, page }, testInfo) => {
  test.skip(!/iphone/.test(testInfo.project.name), 'iOS only');
  // WebKit's share sheet reads the whole file into memory, which closes the app for a large one
  await page.addInitScript(() => {
    window.__shared = 0;
    navigator.canShare = () => true;
    navigator.share = () => { window.__shared++; return Promise.resolve(); };
  });
  await app.open({ debug: { shareMax: 64 << 10 } }); // "large" = over 64 KiB here
  await app.add(fixture('ps1-single').add);
  const card = app.job('twine');
  await app.settled(card);
  await app.run(card);
  const out = card.locator('.result .out');
  await expect(out.locator('button')).toHaveText(/^\s*Download\s*$/);
  await expect(out).toContainText('too large for the share sheet');
  const download = page.waitForEvent('download');
  await out.locator('button').click();
  expect((await download).suggestedFilename()).toMatch(/\.chd$/);
  expect(await page.evaluate(() => window.__shared)).toBe(0);
});

test('opened from the Home Screen, the fixed header is sharp: no frosted glass', async ({ app, page }, testInfo) => {
  test.skip(!/iphone/.test(testInfo.project.name), 'iOS only');
  await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { get: () => true }));
  await app.open();
  await expect(page.locator('html')).toHaveClass(/mode-shell/);
  const style = await page.locator('header.top').evaluate(h => { const c = getComputedStyle(h); return [c.backdropFilter, c.backgroundColor]; });
  expect(style[0]).toBe('none');
  expect(style[1]).not.toMatch(/rgba\(.*, 0(\.\d+)?\)$/); // opaque
});

test('opened from the Home Screen, a large result downloads and says to use Safari if nothing happens', async ({ app, page }, testInfo) => {
  test.skip(!/iphone/.test(testInfo.project.name), 'iOS only');
  // iOS may not start downloads in a home-screen web app (docs/ios/hosting.md)
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { get: () => true });
    navigator.canShare = () => true;
    navigator.share = () => Promise.resolve();
  });
  await app.open({ debug: { shareMax: 64 << 10 } });
  await expect(page.locator('#iosTip')).toBeHidden();
  await app.add(fixture('ps1-single').add);
  const card = app.job('twine');
  await app.settled(card);
  await app.run(card);
  const out = card.locator('.result .out');
  await expect(out.locator('button')).toHaveText(/^\s*Download\s*$/);
  await expect(out).toContainText('if nothing happens, open powerbeef.github.io/discpress/ in Safari itself');
});

test('inside an iOS app web view, a notice points big games to Discpress online in Safari', async ({ browser }, testInfo) => {
  test.skip(!/iphone/.test(testInfo.project.name), 'iOS only');
  const base = testInfo.project.use;
  const ctx = await browser.newContext({ ...base, userAgent: base.userAgent.replace(/ Safari\/[\d.]+/, '') });
  const page = await ctx.newPage();
  const app = new App(page, testInfo, false);
  await app.open();
  const tip = page.locator('#iosTip');
  await expect(tip).toBeVisible();
  await expect(tip.locator('#hostedLink')).toHaveAttribute('href', 'https://powerbeef.github.io/discpress/');
  await tip.locator('#iosTipOk').click();
  await expect(tip).toBeHidden();
  await page.reload();
  await expect(page.locator('#chipEngine')).toContainText(/ready/i, { timeout: 60_000 });
  await expect(page.locator('#iosTip')).toBeHidden(); // dismissed once, for good
  expect(app.unexpectedErrors()).toEqual([]);
  expect(app.foreignRequests()).toEqual([]);
  await ctx.close();
});

test('in Safari itself, there is no such notice', async ({ app, page }, testInfo) => {
  test.skip(!/iphone/.test(testInfo.project.name), 'iOS only');
  await app.open();
  await expect(page.locator('#iosTip')).toBeHidden();
});

test('iPhone shares the converted file with Files', async ({ app, page }, testInfo) => {
  test.skip(!testInfo.project.name.includes('iphone'), 'iPhone share sheet');
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'canShare', { value: ({ files }) => files.length === 1 });
    Object.defineProperty(navigator, 'share', { value: async ({ files }) => {
      const hash = await crypto.subtle.digest('SHA-1', await files[0].arrayBuffer());
      window.shared = { name: files[0].name, hash: Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('') };
    } });
  });
  const fx = fixture('ps1-single');
  await app.open();
  await app.add(fx.add);
  const card = app.job('twine');
  await app.settled(card);
  await app.run(card);
  await card.locator('.result .out button').click();
  await expect.poll(() => page.evaluate(() => window.shared?.name)).toBe(fx.name + '.chd');
  const ref = engineReference('createcd', 'twine.cue', ['--codecplan', '--libdeflate']);
  if (ref) expect(await page.evaluate(() => window.shared.hash)).toBe(sha1File(ref));
});
