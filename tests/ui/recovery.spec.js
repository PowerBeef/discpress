import fs from 'node:fs';
import path from 'node:path';
import { FIXTURES } from '../support/paths.js';
// Results that outlive a reload (Recovery in app/ui.js): iOS reloads a page it stopped to free memory,
// and a finished CHD that wasn't saved yet used to go with the old visit's storage. Where results can
// only live in memory (a page opened as a file in Chrome: file-url project), a reload loses them, and the
// next visit says which, and how to keep them.
import { test, expect, fixture, hasOpfs, downloadName } from '../support/app.js';
import { engineReference, reference, sameVersion, sha1File, nativeChdman } from '../support/native.js';

// the tests of results kept in the browser's storage, which a page opened as a file doesn't get in Chrome
test.beforeEach(async ({ page }, testInfo) => {
  if (/memory/.test(testInfo.title)) return;
  test.skip(testInfo.project.name === 'file-url', 'no private storage for file:// pages');
  await page.goto('/blank.html');
  test.skip(!await hasOpfs(page), 'cannot create and reopen a private storage file');
});

test('a finished but unsaved result is listed after a reload, and can be saved or deleted', async ({ app, page }) => {
  await app.open({ settings: { target: 'universal' } });
  await app.add(fixture('ps1-single').add);
  const card = app.job('twine');
  await app.settled(card);
  await app.run(card);
  await page.reload();
  await expect(page.locator('#chipEngine')).toContainText(/ready/i, { timeout: 60_000 });
  const earlier = page.locator('#earlier');
  await expect(earlier).toBeVisible();
  await expect(earlier).toContainText('From your last visit');
  const row = earlier.locator('.out');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('.chd');
  const [dl] = await Promise.all([page.waitForEvent('download'), row.locator('button', { hasText: 'Download' }).click()]);
  const file = test.info().outputPath(await downloadName(dl));
  await dl.saveAs(file);
  if (nativeChdman() && sameVersion()) expect(sha1File(file)).toBe(sha1File(reference('createcd', 'twine.cue')));
  // saved, so the next visit doesn't list it again
  await page.reload();
  await expect(page.locator('#chipEngine')).toContainText(/ready/i, { timeout: 60_000 });
  await expect(page.locator('#earlier')).toBeHidden();
});

// Two tabs share the browser's storage. The second one's start-up cleanup must leave the first one's
// results alone while it is open (it holds its Web Lock), and lists them once it's closed
test('a second tab leaves an open tab\'s results alone, and lists them once it is closed', async ({ app, page }) => {
  await app.open();
  await app.add(fixture('ps1-single').add);
  const card = app.job('twine');
  await app.settled(card);
  await app.run(card);
  const files = p => p.evaluate(async () => {
    const work = await (await navigator.storage.getDirectory()).getDirectoryHandle('chdman-work');
    let n = 0;
    for await (const [, d] of work.entries()) if (d.kind === 'directory') for await (const [, j] of d.entries()) if (j.kind === 'directory') for await (const f of j.keys()) n += f ? 1 : 0;
    return n;
  });
  const before = await files(page);
  expect(before).toBeGreaterThan(0);
  const second = await page.context().newPage();
  await second.goto(page.url());
  await expect(second.locator('#chipEngine')).toContainText(/ready/i, { timeout: 60_000 });
  await expect(second.locator('#earlier')).toBeHidden(); // not an ended visit's
  expect(await files(second)).toBe(before);
  await expect(card.locator('.result')).toContainText('Done.');
  await page.close();
  await second.reload();
  await expect(second.locator('#chipEngine')).toContainText(/ready/i, { timeout: 60_000 });
  await expect(second.locator('#earlier .out')).toHaveCount(1);
  await expect(second.locator('#earlier')).toContainText('.chd');
  await second.close();
});

test('an unsaved result can be deleted from the list', async ({ app, page }) => {
  await app.open();
  await app.add(fixture('ps1-single').add);
  const card = app.job('twine');
  await app.settled(card);
  await app.run(card);
  await page.reload();
  await expect(page.locator('#chipEngine')).toContainText(/ready/i, { timeout: 60_000 });
  await page.locator('#earlier .out button', { hasText: 'Delete' }).click();
  await expect(page.locator('#earlier')).toBeHidden();
  const left = await page.evaluate(async () => {
    const work = await (await navigator.storage.getDirectory()).getDirectoryHandle('chdman-work');
    const names = [];
    for await (const k of work.keys()) names.push(k);
    return names.length;
  });
  expect(left).toBe(0); // the earlier visit's folder is gone (this visit makes one only when a job runs)
  await page.reload();
  await expect(page.locator('#chipEngine')).toContainText(/ready/i, { timeout: 60_000 });
  await expect(page.locator('#earlier')).toBeHidden();
});

// Once a reload has begun, WebKit fails the job worker's reads, and logs each one it cut off
const CUT_READ = /^(Cannot load blob:|uncaught: )\S+ due to access control checks\.$/;

test('a conversion stopped by a reload is reported', async ({ app, page, browserName }) => {
  await app.open({ settings: { threads: 1 } });
  if (browserName === 'webkit') app.allowErrors(CUT_READ);
  await app.add(fixture('ps2-dvd').add);
  const card = app.jobs().first();
  await app.settled(card);
  await card.locator('.job-foot button.primary').click();
  await app.waitState(card, 'running');
  await page.reload();
  await expect(page.locator('#chipEngine')).toContainText(/ready/i, { timeout: 60_000 });
  const note = page.locator('#earlier .note.warn');
  await expect(note).toContainText('A conversion didn’t finish');
  await expect(note).toContainText('Add its files again to start over.');
  await note.locator('button', { hasText: 'OK' }).click();
  await expect(page.locator('#earlier')).toBeHidden();
});

// Once a reload has begun, WebKit fails the job worker's reads before the page is gone. The job then ended as an
// error, which deleted its checkpoint and its record: the next visit neither said that it didn't finish nor could go
// on with it. (Here the job worker reports such a read by itself, in every browser that has private storage.)
for (const stays of [false, true]) {
  test(`a read that fails as the page is left ${stays ? 'deletes the checkpoint once the visitor has stayed' : 'keeps the checkpoint'}`, async ({ app, page, browserName }) => {
    test.skip(browserName === 'webkit', 'Playwright\'s WebKit has no navigator.storage');
    await page.addInitScript(() => {
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (msg, transfer) {
        if (msg && msg.type === 'run') {
          this.addEventListener('message', e => { if (e.data.type === 'ckpt' && !window.checkpoint) window.checkpoint = this; });
        }
        return post.call(this, msg, transfer);
      };
      window.failRead = () => window.checkpoint.dispatchEvent(new MessageEvent('message', { data: { type: 'done', code: -1, readFail: true, error: 'The I/O read operation failed.', outputs: [] } }));
    });
    await app.open({ settings: { threads: 1 }, debug: { ckptStride: 64 } });
    await app.add(fixture('ps2-dvd').add);
    const card = app.jobs().first();
    await app.settled(card);
    await card.locator('.job-foot button.primary').click();
    await page.waitForFunction(() => window.checkpoint);
    await page.evaluate(() => { window.dispatchEvent(new Event('beforeunload', { cancelable: true })); window.failRead(); });
    await app.waitState(card, 'error');
    const record = () => page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('chdman-web-sessions') || '{}')).map(r => [r.running, !!r.ckpt]));
    expect(await record()).toEqual([[expect.any(String), true]]);
    if (stays) { await expect.poll(record).toEqual([]); return; }
    await page.reload();
    await expect(page.locator('#chipEngine')).toContainText(/ready/i, { timeout: 60_000 });
    await expect(page.locator('#earlier')).toContainText(/Resum|resum/);
    await app.add(fixture('ps2-dvd').add);
    await app.settled(card);
    await expect(card.locator('.job-foot button.primary')).toHaveText('Resume CHD');
    await app.run(card);
    await expect(card.locator('pre.logtext')).toContainText('Resumed from checkpoint');
  });
}

test('where results live in memory, a reload says which were lost and how to keep them', async ({ app, page }, testInfo) => {
  // a page opened as a file in Chrome gets no private storage; over http, take it away
  await app.open(testInfo.project.name === 'file-url' ? {} : { noOpfs: true });
  await expect(page.locator('#chipStore')).toHaveText(/Results in memory/);
  const tip = page.locator('#memTip');
  await expect(tip).toContainText('closing or reloading the page loses those not saved yet');
  // only browsers with a folder picker (Chrome, Edge) offer the folder
  const folder = await page.evaluate(() => !!window.showDirectoryPicker);
  await expect(tip).toContainText((folder ? 'have results written straight into a folder, or ' : '') + 'use Discpress online at powerbeef.github.io/discpress');
  await app.add(fixture('ps1-single').add);
  const card = app.job('twine');
  await app.settled(card);
  await app.run(card);
  const name = (await card.locator('.result .out .nm').innerText()).split('\n')[0].trim();
  await page.reload();
  await expect(page.locator('#chipEngine')).toContainText(/ready/i, { timeout: 60_000 });
  const note = page.locator('#earlier .note.warn');
  await expect(note).toContainText('A result was lost when the page was closed or reloaded: \u201c' + name + '\u201d');
  await expect(note).toContainText('use Discpress online at powerbeef.github.io/discpress');
  await expect(page.locator('#earlier')).not.toContainText('From your last visit'); // nothing left to save
  await note.locator('button', { hasText: 'OK' }).click();
  await expect(page.locator('#earlier')).toBeHidden();
  // reported once
  await page.reload();
  await expect(page.locator('#chipEngine')).toContainText(/ready/i, { timeout: 60_000 });
  await expect(page.locator('#earlier')).toBeHidden();
  // a result that was saved isn't reported
  await app.add(fixture('ps1-single').add);
  const again = app.job('twine');
  await app.settled(again);
  await app.run(again);
  await app.downloads(again);
  await page.reload();
  await expect(page.locator('#chipEngine')).toContainText(/ready/i, { timeout: 60_000 });
  await expect(page.locator('#earlier')).toBeHidden();
});

test('where results live in memory, a conversion stopped by a reload is reported', async ({ app, page, browserName }, testInfo) => {
  await app.open({ settings: { threads: 1 }, ...(testInfo.project.name === 'file-url' ? {} : { noOpfs: true }) });
  if (browserName === 'webkit') app.allowErrors(CUT_READ);
  await app.add(fixture('ps2-dvd').add);
  const card = app.jobs().first();
  await app.settled(card);
  await card.locator('.job-foot button.primary').click();
  await app.waitState(card, 'running');
  await page.reload();
  await expect(page.locator('#chipEngine')).toContainText(/ready/i, { timeout: 60_000 });
  await expect(page.locator('#earlier .note.warn').first()).toContainText('A conversion didn’t finish');
});

// 'source': another file of the same name and size. 'converted part' and 'rest': the same file, changed somewhere
// between its first and last MiB, which are all that is compared until the conversion goes on
// cd: a disc of two tracks in two files; cso: a compressed ISO, which only the job worker can read
const SOURCES = {
  cd: { command: 'createcd', add: ['resume cd.cue', 'resume cd 1.bin', 'resume cd 2.bin'], ref: 'resume cd.cue' },
  cso: { command: 'createdvd', add: fixture('ps2-cso').add, ref: 'agent.iso' },
  iso: { command: 'createdvd', add: ['agent.iso'], ref: 'agent.iso' },
};
function writeResumeCd() {
  if (fs.existsSync(path.join(FIXTURES, 'resume cd.cue'))) return;
  const iso = fs.readFileSync(path.join(FIXTURES, 'agent.iso'));
  const write = (name, data) => { const tmp = path.join(FIXTURES, `${name}.tmp${process.pid}`); fs.writeFileSync(tmp, data); fs.renameSync(tmp, path.join(FIXTURES, name)); };
  write('resume cd 1.bin', iso.subarray(0, 8000 * 2048));
  write('resume cd 2.bin', iso.subarray(9 << 20, (9 << 20) + 5000 * 2352));
  write('resume cd.cue', 'FILE "resume cd 1.bin" BINARY\n  TRACK 01 MODE1/2048\n    INDEX 01 00:00:00\nFILE "resume cd 2.bin" BINARY\n  TRACK 02 AUDIO\n    INDEX 00 00:00:00\n    INDEX 01 00:02:00\n');
}
for (const [threads, change, from = 'iso'] of [[1], [4], [4, '', 'cd'], [1, '', 'cd'], [4, '', 'cso'], [4, 'source'], [4, 'preset'], [1, 'converted part'], [4, 'converted part'], [1, 'rest'], [4, 'rest']]) {
  test(change === 'rest' ? `a source changed after the converted part gives the CHD of the file as it is now (${threads} thread${threads > 1 ? 's' : ''})` :
    change ? `recovery rejects a changed ${change}${change === 'converted part' ? ` (${threads} thread${threads > 1 ? 's' : ''})` : ''}` : `an interrupted conversion resumes from its OPFS checkpoint and matches chdman byte for byte (${from}, ${threads} thread${threads > 1 ? 's' : ''})`, async ({ app, page }) => {
    await page.addInitScript(() => {
      const W = window.Worker;
      window.__killed = false;
      window.Worker = class extends W {
        constructor(...a) {
          super(...a);
          this.addEventListener('message', e => {
            if (e.data && e.data.type === 'ckpt' && e.data.nextHunk >= window.__killOnCkpt && !window.__killed) {
              window.__ckpt = e.data;
              window.__killed = true;
              setTimeout(() => { this.terminate(); }, 30);
            }
          });
        }
      };
    });
    await app.open({ settings: { threads, rename: false, target: change === 'preset' ? 'fast-universal' : 'universal' }, debug: { ckptStride: 256 } });
    await page.evaluate(n => { window.__killOnCkpt = n; }, change === 'converted part' ? 1024 : 256);
    if (from === 'cd') writeResumeCd();
    const src = SOURCES[from];
    await app.add(src.add);
    const card = app.jobs().first();
    await app.settled(card);
    await card.locator('.job-foot button.primary').click();
    await expect.poll(() => page.evaluate(() => window.__killed), { timeout: 60_000 }).toBe(true);
    // give localStorage write a moment to settle, then simulate crash/reload
    await page.waitForTimeout(80);
    await page.reload();
    await expect(page.locator('#chipEngine')).toContainText(/ready/i, { timeout: 60_000 });
    const earlier = page.locator('#earlier');
    await expect(earlier).toBeVisible();
    await expect(earlier).toContainText('Resume interrupted conversion');
    await expect(earlier.locator('.resume-item')).toContainText('% saved');
    if (change === 'source') {
      const bytes = fs.readFileSync(path.join(FIXTURES, 'agent.iso'));
      bytes[262144] ^= 1;
      bytes[bytes.length - 262144] ^= 1;
      const file = test.info().outputPath('agent.iso');
      fs.writeFileSync(file, bytes);
      await app.add([path.relative(FIXTURES, file)]);
      await expect(page.locator('#toasts')).toContainText('source differs');
      await expect(card.locator('.resume-note')).toHaveCount(0);
      await expect(earlier).toBeVisible();
      return;
    }
    // re-adding the original source file auto-attaches the checkpoint
    let source = src.ref;
    if (change === 'converted part' || change === 'rest') {
      const bytes = fs.readFileSync(path.join(FIXTURES, source));
      bytes[change === 'rest' ? bytes.length - (2 << 20) : 3 << 20] ^= 1;
      const file = test.info().outputPath('agent.iso');
      fs.writeFileSync(file, bytes);
      source = path.relative(FIXTURES, file);
    }
    await app.add(change ? [source] : src.add);
    const resumed = app.jobs().first();
    await app.settled(resumed);
    await expect(resumed.locator('.resume-note')).toContainText('Resumable from');
    await expect(resumed.locator('.job-foot button.primary')).toContainText('Resume CHD');
    await expect(earlier).toBeHidden();
    if (change === 'preset') {
      await page.locator('#targetSelect').selectOption('universal');
      await expect(resumed.locator('.resume-note')).toContainText('start from the beginning');
      await expect(resumed.locator('.job-foot button.primary')).toContainText('Create CHD');
      await app.run(resumed);
      await expect(resumed.locator('pre.logtext')).toContainText('Starting from the beginning');
      const [out] = await app.downloads(resumed);
      if (nativeChdman() && sameVersion()) expect(sha1File(out.path)).toBe(sha1File(reference('createdvd', 'agent.iso')));
      return;
    }
    // resume and finish the conversion
    await app.run(resumed, { timeout: 90_000 });
    if (change === 'converted part') {
      await expect(resumed.locator('pre.logtext')).toContainText('Starting from the beginning');
      await expect(resumed.locator('pre.logtext')).not.toContainText('Resumed from checkpoint at');
      const [out] = await app.downloads(resumed);
      if (nativeChdman() && sameVersion()) expect(sha1File(out.path)).toBe(sha1File(reference('createdvd', source)));
      await expect(earlier).toContainText('Resume interrupted conversion'); // still there for the file it was made from
      return;
    }
    await expect(resumed.locator('pre.logtext')).toContainText('Resumed from checkpoint at');
    const [dl] = await Promise.all([page.waitForEvent('download'), resumed.locator('.result .out button').first().click()]);
    const file = test.info().outputPath(`resumed-${threads}.chd`);
    await dl.saveAs(file);
    if (nativeChdman() && sameVersion()) expect(sha1File(file)).toBe(sha1File(reference(src.command, source)));
    // no checkpoint files left behind in OPFS, and reload shows nothing left in #earlier
    const ckptLeft = await page.evaluate(async () => {
      const work = await (await navigator.storage.getDirectory()).getDirectoryHandle('chdman-work');
      const found = [];
      for await (const [, d] of work.entries()) if (d.kind === 'directory') for await (const [, j] of d.entries()) if (j.kind === 'directory') for await (const k of j.keys()) if (/^ckpt\./.test(k)) found.push(k);
      return found;
    });
    expect(ckptLeft).toEqual([]);
    await page.reload();
    await expect(page.locator('#chipEngine')).toContainText(/ready/i, { timeout: 60_000 });
    await expect(page.locator('#earlier')).toBeHidden();
  });
}

// In the background the page saves a checkpoint every 256 hunks, but chdman reads half a work buffer at a time, 1,024
// hunks of a DVD. Going on from between two reads ran past the buffer when chdman read the source itself: the CHD had
// wrong data, and its own checksum of it (2.4.0 to 2.4.2, with a hashing worker)
test('a source the job worker reads goes on from a checkpoint in the middle of a read', async ({ app, page }) => {
  await page.addInitScript(() => {
    const W = window.Worker;
    window.Worker = class extends W {
      constructor(...a) {
        super(...a);
        this.addEventListener('message', ({ data: d }) => {
          if (!d || d.type !== 'ckpt' || !window.__leaving || window.__ckpt || d.nextHunk % 1024 === 0) return;
          window.__ckpt = d.nextHunk;
          setTimeout(() => this.terminate(), 30);
        });
      }
    };
  });
  await app.open({ settings: { threads: 3, rename: false, target: 'universal' }, debug: { hashWorker: true, sourcePlan: false } });
  const src = SOURCES.cso;
  await app.add(src.add);
  const card = app.jobs().first();
  await app.settled(card);
  await page.evaluate(() => {
    window.__leaving = true;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    setInterval(() => document.dispatchEvent(new Event('visibilitychange')), 20);
  });
  await card.locator('.job-foot button.primary').click();
  await expect.poll(() => page.evaluate(() => window.__ckpt), { timeout: 60_000 }).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.__ckpt % 256)).toBe(0);
  await page.waitForTimeout(80);
  await page.reload();
  await expect(page.locator('#chipEngine')).toContainText(/ready/i, { timeout: 60_000 });
  await app.add(src.add);
  const resumed = app.jobs().first();
  await app.settled(resumed);
  await expect(resumed.locator('.job-foot button.primary')).toContainText('Resume CHD');
  await app.run(resumed, { timeout: 90_000 });
  await expect(resumed.locator('pre.logtext')).toContainText('Resumed from checkpoint at');
  const [out] = await app.downloads(resumed);
  if (nativeChdman() && sameVersion()) expect(sha1File(out.path)).toBe(sha1File(reference(src.command, src.ref)));
});

// Checkpoints need the SHA-1 up to them, which the page has every 256 hunks. MiSTer's hunks make a work buffer of 768,
// and the first checkpoint, where the fifth half of it ends, waited for one that never came: every CD of more than
// 34 MB stopped there (2.4.0 to 2.4.2)
test('a CD for MiSTer goes past its checkpoints, and goes on from one', async ({ app, page }) => {
  writeResumeCd();
  await page.addInitScript(() => {
    const W = window.Worker;
    window.__ckpts = [];
    window.Worker = class extends W {
      constructor(...a) {
        super(...a);
        this.addEventListener('message', ({ data: d }) => {
          if (!d || d.type !== 'ckpt') return;
          window.__ckpts.push(d.nextHunk);
          if (window.__stop) setTimeout(() => this.terminate(), 30);
        });
      }
    };
  });
  await app.open({ settings: { threads: 2, rename: false, target: 'universal' }, debug: { ckptStride: 1100 } });
  const add = async () => {
    await app.add(SOURCES.cd.add);
    const card = app.jobs().first();
    await app.settled(card);
    await card.locator('details.opts summary').click();
    await card.locator('label.field', { hasText: 'Compression' }).locator('select').selectOption('mister');
    await expect(card.locator('code.cmd')).toContainText('-hs 9792');
    return card;
  };
  const same = async card => {
    const [out] = await app.downloads(card), want = engineReference('createcd', SOURCES.cd.ref, ['-c', 'cdzs,cdfl', '--codecplan', '-hs', '9792', '--zstd-level', '19']);
    if (want) expect(sha1File(out.path)).toBe(sha1File(want));
  };
  let card = await add();
  await app.run(card, { timeout: 60_000 });
  const saved = await page.evaluate(() => window.__ckpts);
  expect(saved.length).toBeGreaterThan(0);
  expect(saved.filter(hunk => hunk % 768)).toEqual([]);
  await same(card);
  await card.locator('.job-head .icon-btn').click();
  await expect(app.jobs()).toHaveCount(0);
  card = await add();
  await page.evaluate(() => { window.__stop = true; });
  await card.locator('.job-foot button.primary').click();
  await expect.poll(() => page.evaluate(() => window.__ckpts.length), { timeout: 60_000 }).toBeGreaterThan(saved.length);
  await page.waitForTimeout(80);
  await page.reload();
  await expect(page.locator('#chipEngine')).toContainText(/ready/i, { timeout: 60_000 });
  card = await add();
  await app.run(card, { timeout: 60_000 });
  await expect(card.locator('pre.logtext')).toContainText('Resumed from checkpoint at');
  await same(card);
});

test('recovery availability follows the chosen storage before a run', async ({ app, page }) => {
  await app.open();
  await app.add(fixture('ps2-dvd').add);
  const card = app.jobs().first();
  await app.settled(card);
  const mode = card.locator('.recovery-mode');
  await expect(mode).toContainText('after the first checkpoint');
  await page.click('#settingsBtn');
  await page.selectOption('#setStorage', 'memory');
  await expect(mode).toContainText('cannot resume');
  await page.selectOption('#setStorage', 'auto');
  await expect(mode).toContainText('after the first checkpoint');
  await page.click('#settingsClose');
});


test('OPFS results survive loss of all localStorage session writes', async ({ app, page }) => {
  await app.open({ settings: { target: 'universal', threads: 4 } });
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'chdman-web-sessions') throw new DOMException('quota', 'QuotaExceededError');
      return set.call(this, key, value);
    };
  });
  await app.add(['agent.iso']);
  const card = app.jobs().first();
  await app.settled(card);
  await app.run(card);
  expect(await page.evaluate(() => localStorage.getItem('chdman-web-sessions'))).toBeNull();
  await page.reload();
  const row = page.locator('#earlier .out');
  await expect(row).toHaveCount(1);
  const [dl] = await Promise.all([page.waitForEvent('download'), row.locator('button', { hasText: 'Download' }).click()]);
  const file = test.info().outputPath('recovered.chd');
  await dl.saveAs(file);
  if (nativeChdman() && sameVersion()) expect(sha1File(file)).toBe(sha1File(reference('createdvd', 'agent.iso')));
  await page.reload();
  await expect(page.locator('#chipEngine')).toContainText(/ready/i);
  await expect(row).toHaveCount(0);
});

for (const fault of ['completion metadata', 'final flush']) {
  test(`failed ${fault} keeps the last checkpoint and prompts to save`, async ({ app, page }) => {
    await app.open({ settings: { threads: 2 }, debug: { ckptStride: 256 } });
    await page.evaluate(fault => {
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (m, ...rest) {
        if (m.type === 'record-result') {
          m.record.outputs[0].size++;
          window.fault = 'completion metadata';
        }
        if (fault === 'final flush' && m.type === 'run') {
          // Simulate the coordinator reporting a failed flush after the last
          // checkpoint. The page must not try to publish a success marker.
          const receive = this.onmessage;
          this.onmessage = function (event) {
            if (event.data.type === 'done') {
              event.data.flushFailed = true;
              window.fault = 'final flush';
            }
            return receive.call(this, event);
          };
        }
        return post.call(this, m, ...rest);
      };
    }, fault);
    await app.add(['agent.iso']);
    const card = app.jobs().first();
    await app.settled(card);
    await app.run(card);
    expect(await page.evaluate(() => window.fault)).toBe(fault);
    await expect(card.locator('.result')).toContainText('Save it now');
    await expect(card.locator('.result .out button').first()).toBeVisible();
    await page.evaluate(() => localStorage.removeItem('chdman-web-sessions'));
    await page.reload();
    await expect(page.locator('#earlier .resume-item')).toBeVisible();
    await expect(page.locator('#earlier .out:not(.resume-item)')).toHaveCount(0);
  });
}
