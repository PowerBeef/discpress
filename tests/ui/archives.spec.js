// Discs in .zip and .7z archives (app/archives.js): their cards come from the archive's directory and the start of each
// image, their files are unpacked when they are converted, two discs at most at a time, and deleted afterwards.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, fixture, fixturePath, manifest } from '../support/app.js';
import { FIXTURES } from '../support/paths.js';
import { rom, xmlDat } from '../support/dat.js';
import { nativeChdman, reference, sameVersion, sha1File } from '../support/native.js';
import { make7z } from '../support/sevenzip.js';
import { makeZip } from '../support/zip.js';

const read = n => fs.readFileSync(fixturePath(n));
const files = (names, folder = '') => names.map(n => ({ name: folder + n, data: read(n) }));
let dir;
test.beforeEach(({}, testInfo) => { dir = testInfo.outputPath('archives'); fs.mkdirSync(dir, { recursive: true }); });
function write(name, data) { fs.writeFileSync(path.join(dir, name), data); return path.join(dir, name); }
const zip = (name, names) => write(name, makeZip(files(names)));

/** What the page asks workers to unpack, and how many discs' files its storage holds (most, and now) */
async function watch(page) {
  await page.addInitScript(() => {
    const w = window.__archives = { unpacked: [], ranges: 0, most: 0, now: 0, hold: null };
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (m, ...rest) {
      if (m && (m.type === 'unzip' || (m.type === 'un7z' && m.op === 'unpack'))) {
        if (m.type === 'unzip') w.unpacked.push(m.baseName);
        else { w.unpacked.push(...m.files.filter(f => !f.mem).map(f => f.idx)); w.ranges += m.ranges.length; }
        const big = m.type === 'unzip' ? m.usize > 1 << 20 : m.files.some(f => !f.mem);
        if (big && w.hold && w.hold(m)) { const send = () => w.hold ? setTimeout(send, 20) : post.call(this, m, ...rest); return send(); }
      }
      return post.call(this, m, ...rest);
    };
    if (navigator.storage && navigator.storage.getDirectory) (async () => {
      for (;;) {
        let n = 0;
        try {
          for await (const v of (await (await navigator.storage.getDirectory()).getDirectoryHandle('chdman-unzip')).values()) for await (const d of v.values()) if (d.kind === 'directory') n++;
        } catch (e) { /* none yet */ }
        w.now = n;
        w.most = Math.max(w.most, n);
        await new Promise(r => setTimeout(r, 15));
      }
    })();
  });
  return {
    get: () => page.evaluate(() => ({ unpacked: window.__archives.unpacked, most: window.__archives.most, now: window.__archives.now, ranges: window.__archives.ranges })),
    hold: on => page.evaluate(o => { window.__archives.hold = o ? () => true : null; }, on),
  };
}
const same = async (app, card, command, ref) => {
  const [out] = await app.downloads(card);
  if (nativeChdman() && sameVersion()) expect(sha1File(out.path)).toBe(sha1File(reference(command, ref, /frwl/.test(ref) ? ['-hs', '2048'] : []))); // (PSP)
};
const noOpfs = async page => { await page.goto('/blank.html'); return page.evaluate(async () => { try { await navigator.storage.getDirectory(); return false; } catch (e) { return true; } }); };

test('ten zips show their cards at once, and two discs at most are unpacked while they convert', async ({ app, page }, testInfo) => {
  test.skip(testInfo.project.name === 'file-url' || await noOpfs(page), 'no private storage');
  const seen = await watch(page);
  await app.open({ settings: { target: 'universal' } });
  const discs = [['agent.iso', 'createdvd', 'serial+size'], ['frwl.iso', 'createdvd', 'serial+size'], ['homebrew.iso', 'createcd', '']];
  const zips = [];
  for (let i = 0; i < 10; i++) {
    const [iso] = discs[i % 3];
    zips.push(write(`game ${i}.zip`, makeZip([{ name: `game ${i}.iso`, data: read(iso) }])));
  }
  await app.add(zips);
  await expect(app.jobs()).toHaveCount(10);
  for (let i = 0; i < 10; i++) {
    await app.settled(app.job(`game ${i}`));
    if (discs[i % 3][2]) await expect(app.job(`game ${i}`).locator('.note.ident')).toHaveAttribute('data-method', /^serial/);
  }
  // (only the first, so that it can start at once)
  expect((await seen.get()).unpacked.filter(n => n !== 'game 0.iso')).toEqual([]);
  await page.click('#startAll');
  for (let i = 0; i < 10; i++) await app.waitState(app.job(`game ${i}`), 'done');
  const { unpacked, most } = await seen.get();
  expect(unpacked).toEqual(zips.map((_, i) => `game ${i}.iso`));
  expect(most).toBeLessThanOrEqual(2);
  await expect.poll(async () => (await seen.get()).now).toBe(0);
  for (const i of [0, 1, 2, 9]) await same(app, app.job(`game ${i}`), discs[i % 3][1], discs[i % 3][0]);
  // converting one again unpacks it again
  const card = app.job('game 1');
  await card.locator('.job-foot button', { hasText: 'Run again' }).click();
  await app.waitState(card, 'ready');
  await app.run(card);
  await same(app, card, 'createdvd', 'frwl.iso');
});

// what the page says of a disc must not depend on how its files reached it
for (const kind of ['zip', '7z']) {
  test(`every kind of disc gets the same card from a .${kind} as from its files`, async ({ app, page }) => {
    test.setTimeout(300_000);
    const seenAdds = new Set(), list = manifest().filter(f => {
      const key = f.add.join('|');
      return f.add.every(n => fs.existsSync(path.join(FIXTURES, n)) && fs.statSync(path.join(FIXTURES, n)).size < 40 << 20 && !/\.(chd|avi)$/.test(n)) && !seenAdds.has(key) && seenAdds.add(key);
    });
    expect(list.length).toBeGreaterThan(50);
    const cards = async () => {
      await expect(page.locator('#jobs .note.ident.pending, #jobs .spin')).toHaveCount(0, { timeout: 60_000 });
      return page.evaluate(() => [...document.querySelectorAll('#jobs article.job')].map(c => {
        const text = s => [...c.querySelectorAll(s)].map(e => e.textContent.trim().replace(/\s+/g, ' '));
        return { title: c.dataset.title, state: c.dataset.state, method: (c.querySelector('.note.ident') || { dataset: {} }).dataset.method || '', name: text('.ident-name'),
          badges: text('.badge, .sysbadge'), sub: text('.sub'), quirks: [...c.querySelectorAll('[data-quirk]')].map(e => e.dataset.quirk).filter(q => !/zip/.test(q)), warnings: text('.note.warn'), errors: text('.note.err') };
      }).sort((a, b) => a.title < b.title ? -1 : 1));
    };
    // twelve at a time, without two that have a file of the same name
    while (list.length) {
      const some = [], names = new Set(), got = [];
      for (let i = 0; i < list.length && some.length < 12; i++) {
        if (list[i].add.some(n => names.has(path.parse(n).name))) continue;
        list[i].add.forEach(n => names.add(path.parse(n).name));
        some.push(...list.splice(i--, 1));
      }
      for (const packed of [false, true]) {
        await app.open({ testdb: true, settings: { target: 'universal' } });
        // (in a .7z the images come first, as 7-Zip sorts them)
        await app.add(!packed ? some.flatMap(f => f.add) : some.map((f, i) => write(`${i}.${kind}`,
          kind === '7z' ? make7z([files([...f.add].reverse())]) : makeZip(files(f.add), { level: 1 }))));
        await expect.poll(async () => (await app.jobs().count()) >= some.length).toBe(true);
        await expect(page.locator('#opening')).toHaveCount(0);
        for (const c of await app.jobs().all()) if (/ready|blocked/.test(await c.getAttribute('data-state'))) await app.settled(c);
        got.push(await cards());
      }
      expect(got[1]).toEqual(got[0]);
    }
  });
}

test('a .7z with its cue sheet after its images is unpacked once, and two discs of one block together', async ({ app, page }, testInfo) => {
  test.skip(testInfo.project.name === 'file-url' || await noOpfs(page), 'no private storage');
  const seen = await watch(page);
  await app.open({ settings: { target: 'universal' }, debug: { keepFrom: 1 << 20 } });
  const mgs = fixture('ps1-multitrack').add, twine = fixture('ps1-single').add;
  const both = write('both.7z', make7z([files(['mgs disc1 (Track 1).bin', 'mgs disc1 (Track 2).bin', 'twine.bin', 'mgs disc1.cue', 'twine.cue'])]));
  await app.add([both]);
  await expect(app.jobs()).toHaveCount(2);
  const a = app.job('mgs disc1'), b = app.job('twine');
  await app.settled(a);
  await app.settled(b);
  await page.click('#startAll');
  await app.waitState(a, 'done');
  await app.waitState(b, 'done');
  const images = [...mgs, ...twine].filter(n => /\.bin$/.test(n) && read(n).length > 1 << 20).length;
  expect((await seen.get()).unpacked.length).toBe(images);
  await expect.poll(async () => (await seen.get()).now).toBe(0);
  await same(app, a, 'createcd', 'mgs disc1.cue');
  await same(app, b, 'createcd', 'twine.cue');
});

test('without room for more, only the start of a .7z’s images is read for its card', async ({ app, page }, testInfo) => {
  test.skip(testInfo.project.name === 'file-url' || await noOpfs(page), 'no private storage');
  const seen = await watch(page);
  await app.open({ settings: { target: 'universal' }, debug: { keepFrom: 1 << 20 } });
  const zips = ['one', 'two', 'three', 'four'].map(n => write(`${n}.7z`, make7z([[{ name: `${n}.bin`, data: read('twine.bin') }, { name: `${n}.cue`, data: Buffer.from(read('twine.cue').toString().replace(/twine\.bin/g, `${n}.bin`)) }]])));
  await app.add(zips);
  await expect(app.jobs()).toHaveCount(4);
  for (const n of ['one', 'two', 'three', 'four']) {
    await app.settled(app.job(n));
    await expect(app.job(n).locator('.ident-name')).toHaveText('007 - The World Is Not Enough (USA)');
  }
  expect((await seen.get()).unpacked.length).toBe(2);
  expect((await seen.get()).ranges).toBe(2);
  await page.click('#startAll');
  for (const n of ['one', 'two', 'three', 'four']) await app.waitState(app.job(n), 'done');
  expect((await seen.get()).unpacked.length).toBe(4);
  expect((await seen.get()).most).toBeLessThanOrEqual(2);
  await expect.poll(async () => (await seen.get()).now).toBe(0);
  const sums = [];
  for (const n of ['one', 'two', 'three', 'four']) sums.push(sha1File((await app.downloads(app.job(n)))[0].path));
  expect(new Set(sums).size).toBe(1);
});

test('a .7z with a block for each file, and without checksums, converts too', async ({ app }) => {
  await app.open({ testdb: true, settings: { target: 'universal' } });
  const some = fixture('ps1-verified');
  await app.add([write('blocks.7z', make7z(files(some.add).map(f => [{ ...f, crc: null }]))), write('dvd.7z', make7z([[{ name: 'dvd.iso', data: read('agent.iso') }], files(['homebrew.iso'])]))]);
  await expect(app.jobs()).toHaveCount(3);
  await app.run(app.job('verified'));
  await expect(app.job('verified').locator('.ident-name')).toHaveText(some.name);
  await app.run(app.job('dvd'));
  await same(app, app.job('dvd'), 'createdvd', 'agent.iso');
  await app.run(app.job('homebrew'));
  await same(app, app.job('homebrew'), 'createcd', 'homebrew.iso');
});

test('a damaged file stops its own disc, not the ones around it, and can be tried again', async ({ app, page }) => {
  await app.open({ settings: { target: 'universal' } });
  const iso = read('homebrew.iso'), flipped = Buffer.from(iso);
  flipped[2_000_000] ^= 1;
  await app.add([
    zip('first.zip', ['agent.iso']),
    write('second.zip', makeZip([{ name: 'second.iso', data: flipped, crc: 0x12345678 }])),
    write('third.zip', makeZip([{ name: 'third.iso', data: flipped, crc: 0x12345678, method: 0 }])),
    write('fourth.7z', make7z([[{ name: 'fourth.iso', data: flipped, crc: 0x12345678 }]])),
    zip('last.zip', ['homebrew.iso']),
  ]);
  await expect(app.jobs()).toHaveCount(5);
  await page.click('#startAll');
  await app.waitState(app.job('homebrew'), 'done');
  await same(app, app.job('homebrew'), 'createcd', 'homebrew.iso');
  await same(app, app.job('agent'), 'createdvd', 'agent.iso');
  for (const [title, where] of [['second', 'zip'], ['third', 'zip'], ['fourth', '7z archive']]) {
    await expect(app.job(title)).toHaveAttribute('data-state', 'error');
    await expect(app.job(title).locator('.note.err')).toContainText(`${title}.iso is damaged in the ${where}: its checksum doesn’t match`);
  }
  const card = app.job('second');
  await card.locator('.job-foot button', { hasText: 'Try again' }).click();
  await app.waitState(card, 'ready');
  await card.locator('.job-foot button.primary').click();
  await app.waitState(card, 'error');
  await expect(card.locator('.note.err')).toContainText('is damaged in the zip');
});

test('a disc unpacked ahead gives up its space to the one that is started', async ({ app, page }, testInfo) => {
  test.skip(testInfo.project.name === 'file-url' || await noOpfs(page), 'no private storage');
  const seen = await watch(page);
  await app.open({ settings: { target: 'universal' }, debug: { unzipFull: 'shared' } });
  await app.add([zip('agent.zip', ['agent.iso']), zip('frwl.zip', ['frwl.iso'])]);
  await app.settled(app.job('frwl'));
  await expect.poll(async () => (await seen.get()).now).toBe(1); // the first card's
  await app.run(app.job('frwl'));
  await same(app, app.job('frwl'), 'createdvd', 'frwl.iso');
  await app.run(app.job('agent'));
  await same(app, app.job('agent'), 'createdvd', 'agent.iso');
  await expect.poll(async () => (await seen.get()).now).toBe(0);
});

// A .7z with a cue sheet can take minutes on a phone. Its progress was one small line above the start screen, which
// stayed as it was, as if nothing had been added
test('an archive that is being opened has a card, in place of the start screen, and can be canceled', async ({ app, page }) => {
  // the worker that unpacks waits, and says how far it is
  await page.addInitScript(() => {
    window.__say = null;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (m, ...rest) {
      if (m && m.type === 'un7z' && m.op === 'unpack' && window.__wait !== false) {
        window.__say = (done, total) => this.dispatchEvent(new MessageEvent('message', { data: { type: 'un7z-progress', reqId: m.reqId, done, total } }));
        const send = () => window.__wait === false ? post.call(this, m, ...rest) : setTimeout(send, 20);
        return send();
      }
      return post.call(this, m, ...rest);
    };
  });
  await app.open({ settings: { target: 'universal' } });
  const start = page.locator('#drop .lead'), card = page.locator('#opening'), bar = card.getByRole('progressbar');
  await expect(start).toBeVisible();
  const pack = n => write(`${n}.7z`, make7z([[{ name: `${n}.bin`, data: read('twine.bin') }, { name: `${n}.cue`, data: Buffer.from(read('twine.cue').toString().replace(/twine\.bin/g, `${n}.bin`)) }]]));
  const [one, two, three] = ['one', 'two', 'three'].map(pack);
  await app.add([one]);
  await expect(card).toBeVisible();
  await expect(start).toBeHidden();
  await expect(card.locator('h3')).toHaveText('one.7z');
  await expect(card.locator('.sub')).toContainText('7z archive · 1.41 MB');
  await expect(card).toContainText('Opening…');
  await page.evaluate(() => window.__say(300 * 1048576, 400 * 1048576));
  await expect(card).toContainText('Unpacking 75%');
  await expect(card).toContainText('300 MB of 400 MB');
  await expect(bar).toHaveAttribute('aria-valuenow', '75');
  await expect(card).toContainText('The game appears here once this is done.');
  // more can be added meanwhile
  await app.add([two, three]);
  await expect(card.locator('.sub')).toContainText('Archive 1 of 3');
  await expect(card).toContainText('The games appear here once every archive is open.');
  await card.getByRole('button', { name: 'Cancel' }).click();
  await expect(card).toHaveCount(0);
  await expect(page.locator('#toasts')).toContainText('Stopped. “one.7z” wasn’t added.');
  await expect(page.locator('#toasts')).toContainText('Stopped. “two.7z” and 1 more archive weren’t added.');
  await expect(start).toBeVisible();
  await expect(app.jobs()).toHaveCount(0);
  // and added again
  await page.evaluate(() => { window.__wait = false; });
  await app.add([one, two]);
  await expect(app.jobs()).toHaveCount(2);
  await expect(card).toHaveCount(0);
  await app.run(app.job('one'));
});

test('of several archives, those opened before Cancel are added', async ({ app, page }, testInfo) => {
  test.skip(testInfo.project.name === 'file-url' || await noOpfs(page), 'no private storage');
  const seen = await watch(page);
  await app.open({ settings: { target: 'universal' }, debug: { keepFrom: 1 << 20 } });
  await seen.hold(true);
  const add = [zip('agent.zip', ['agent.iso']), write('twine.7z', make7z([files(['twine.bin', 'twine.cue'])])), zip('homebrew.zip', ['homebrew.iso'])];
  await app.add(add);
  const card = page.locator('#opening');
  await expect(card.locator('.sub')).toContainText('Archive 2 of 3');
  await card.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('#toasts')).toContainText('Stopped. “twine.7z” and 1 more archive weren’t added.');
  await expect(app.jobs()).toHaveCount(1);
  await seen.hold(false);
  await app.run(app.job('agent'));
  await same(app, app.job('agent'), 'createdvd', 'agent.iso');
  await expect.poll(async () => (await seen.get()).now).toBe(0);
});

test('canceled or removed while it is unpacked, a disc leaves nothing behind', async ({ app, page }, testInfo) => {
  test.skip(testInfo.project.name === 'file-url' || await noOpfs(page), 'no private storage');
  const seen = await watch(page);
  await app.open({ settings: { target: 'universal' } });
  await seen.hold(true);
  const one = zip('agent.zip', ['agent.iso']), two = write('dvd.7z', make7z([files(['frwl.iso'])]));
  await app.add([one, two]);
  const a = app.job('agent'), b = app.job('frwl');
  for (const card of [a, b]) {
    await app.settled(card);
    await card.locator('.job-foot button.primary').click();
    await expect(card.locator('.ptext')).toContainText(/Unpacking/);
    await card.locator('.job-foot button', { hasText: 'Cancel' }).click();
    await app.waitState(card, 'canceled');
  }
  await b.locator('.job-foot button', { hasText: 'Try again' }).click();
  await app.waitState(b, 'ready');
  await b.locator('.job-foot button.primary').click();
  await expect(b.locator('.ptext')).toContainText(/Unpacking/);
  await b.locator('.job-head button[aria-label^="Remove "]').click();
  await expect(app.jobs()).toHaveCount(1);
  await seen.hold(false);
  await a.locator('.job-foot button', { hasText: 'Try again' }).click();
  await app.waitState(a, 'ready');
  await app.run(a);
  await same(app, a, 'createdvd', 'agent.iso');
  await app.add([two]);
  await app.run(app.job('frwl'));
  await same(app, app.job('frwl'), 'createdvd', 'frwl.iso');
  await expect.poll(async () => (await seen.get()).now).toBe(0);
});

// The checksums of a disc in one .bin aren't the archive's: they come from the conversion, or, for the disc that
// comes first, from its unpacked file
test('the exact release of a disc in one .bin is confirmed by its conversion', async ({ app, page }, testInfo) => {
  test.skip(testInfo.project.name === 'file-url' || await noOpfs(page), 'no private storage');
  const GAME = 'Metal Gear Solid (DAT Test) (Disc 1)', [one, two] = ['mgs disc1 (Track 1).bin', 'mgs disc1 (Track 2).bin'].map(read);
  const at = one.length / 2352, msf = f => [f / 4500, f / 75 % 60, f % 75].map(n => String(Math.floor(n)).padStart(2, '0')).join(':');
  const joined = n => write(`${n}.zip`, makeZip([{ name: `${n}.bin`, data: Buffer.concat([one, two]) },
    { name: `${n}.cue`, data: Buffer.from(`FILE "${n}.bin" BINARY\n  TRACK 01 MODE2/2352\n    INDEX 01 00:00:00\n  TRACK 02 AUDIO\n    INDEX 01 ${msf(at)}\n`) }]));
  const dat = write('tracks.dat', xmlDat('Sony - PlayStation (Test)', [{ name: GAME, roms: [rom(GAME + ' (Track 1).bin', 'mgs disc1 (Track 1).bin'), rom(GAME + ' (Track 2).bin', 'mgs disc1 (Track 2).bin')] }]));
  await page.addInitScript(() => {
    window.__crcs = [];
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (m, ...rest) { if (m && m.type === 'crc') window.__crcs.push(m.blob.name); return post.call(this, m, ...rest); };
  });
  const seen = await watch(page);
  await app.open({ settings: { threads: 3, target: 'universal' } });
  await app.add([dat]);
  await app.add([joined('first'), joined('second')]);
  await expect(app.job('first').locator('.dat-note')).toContainText('All 2 tracks match');
  await expect(app.job('second').locator('.note.ident, .ident-check, .dat-note').first()).toBeVisible();
  expect((await seen.get()).unpacked.filter(n => /^second/.test(n) && /bin$/.test(n))).toEqual([]);
  await page.click('#startAll');
  await app.waitState(app.job('second'), 'done');
  await expect(app.job('second').locator('.dat-note')).toContainText('All 2 tracks match');
  await expect(app.job('second').locator('.result .out .nm')).toContainText(`${GAME}.chd`);
  expect(await page.evaluate(() => window.__crcs.filter(n => /^second/.test(n)))).toEqual([]);
});

test('an interrupted conversion resumes from the same archive added again', async ({ app, page }, testInfo) => {
  test.skip(testInfo.project.name === 'file-url' || await noOpfs(page), 'no private storage');
  await page.addInitScript(() => {
    const W = window.Worker;
    window.Worker = class extends W {
      constructor(...a) {
        super(...a);
        this.addEventListener('message', e => { if (e.data && e.data.type === 'ckpt' && e.data.nextHunk >= 256 && !window.__killed) { window.__killed = true; setTimeout(() => this.terminate(), 30); } });
      }
    };
  });
  await app.open({ settings: { threads: 2, rename: false, target: 'universal' }, debug: { ckptStride: 256 } });
  const archive = zip('agent.zip', ['agent.iso']);
  await app.add([archive]);
  await app.settled(app.jobs().first());
  await app.jobs().first().locator('.job-foot button.primary').click();
  await expect.poll(() => page.evaluate(() => window.__killed), { timeout: 60_000 }).toBe(true);
  await page.waitForTimeout(80);
  await page.reload();
  await expect(page.locator('#chipEngine')).toContainText(/ready/i, { timeout: 60_000 });
  await expect(page.locator('#earlier')).toContainText('Resume interrupted conversion');
  await page.evaluate(() => { window.__killed = true; });
  await app.add([archive]);
  const card = app.jobs().first(), go = card.locator('.job-foot button.primary');
  await expect(go).toContainText('Resume CHD');
  await go.click();
  await app.waitState(card, 'done');
  await expect(card.locator('.logtext, .log pre').first()).toContainText('Resumed from checkpoint');
  await same(app, card, 'createdvd', 'agent.iso');
});

test('without private storage, one disc at a time is unpacked into memory', async ({ app, page }) => {
  const seen = await watch(page);
  await app.open({ noOpfs: true, settings: { target: 'universal' } });
  await app.add([zip('a.zip', ['agent.iso']), write('b.7z', make7z([files(['twine.bin', 'twine.cue'])])), zip('c.zip', ['homebrew.iso'])]);
  await expect(app.jobs()).toHaveCount(3);
  for (const n of ['agent', 'twine', 'homebrew']) await app.settled(app.job(n));
  expect((await seen.get()).unpacked.filter(n => /iso$/.test(n))).toEqual([]);
  await page.click('#startAll');
  for (const [n, command, ref] of [['agent', 'createdvd', 'agent.iso'], ['twine', 'createcd', 'twine.cue'], ['homebrew', 'createcd', 'homebrew.iso']]) {
    await app.waitState(app.job(n), 'done');
    await same(app, app.job(n), command, ref);
  }
});
