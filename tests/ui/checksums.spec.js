// A disc is read once: the checksums its card still waits for when it is converted come from the conversion (planSums in
// app/worker/plan.js, lendChecksums in app/ident.js), not from a second worker that reads all of it again
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, fixture } from '../support/app.js';
import { FIXTURES } from '../support/paths.js';
import { rom, xmlDat } from '../support/dat.js';

const verified = fixture('ps1-verified'), mgs = fixture('ps1-multitrack');
const GAME = 'Metal Gear Solid (DAT Test) (Disc 1)';
const NOTE = '✓ Verified with your DAT file. All 2 tracks match “' + GAME + '” in Sony - PlayStation (Test).';
function dat(name, roms) {
  const dir = path.join(FIXTURES, 'gen', 'checksums');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name + '.dat'), xmlDat('Sony - PlayStation (Test)', [{ name: GAME, roms }]));
  return `gen/checksums/${name}.dat`;
}
const tracks = () => [rom(GAME + ' (Track 1).bin', 'mgs disc1 (Track 1).bin'), rom(GAME + ' (Track 2).bin', 'mgs disc1 (Track 2).bin')];

/** the files that checksum workers read, and the thread counts of the conversions */
async function watch(page) {
  await page.addInitScript(() => {
    window.__crcs = [];
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (m, ...rest) {
      if (m && m.type === 'crc') window.__crcs.push(m.blob.name);
      return post.call(this, m, ...rest);
    };
  });
  return () => page.evaluate(() => window.__crcs);
}

for (const hashWorker of [false, true]) {
  test(`queued discs get their checksums from their conversions${hashWorker ? ', with a hash worker' : ''}`, async ({ app, page }) => {
    const read = await watch(page);
    await app.open({ testdb: true, settings: { threads: 3, target: 'universal' }, debug: { identDelay: 700, hashWorker } });
    await app.add([dat('tracks', tracks())]);
    await app.add([...fixture('ps1-single').add, ...verified.add, ...mgs.add, 'tnd.iso']);
    await expect(app.jobs()).toHaveCount(4);
    await page.click('#startAll');
    const first = app.job('verified'), second = app.job('mgs disc1'), last = app.job('tnd');
    // the ones after them are identified meanwhile
    await expect(last.locator('.note.ident')).toHaveAttribute('data-method', 'serial', { timeout: 30_000 });
    for (const card of [first, second, last]) await app.waitState(card, 'done', 90_000);
    await expect(first.locator('.ident-name')).toHaveText(verified.name);
    await expect(first.locator('.ident-how')).toHaveText('✓ Exact match in the Redump database (checksum verified)');
    await expect(first.locator('.result .out .nm')).toContainText(`${verified.name}.chd`);
    await expect(second.locator('.dat-note')).toHaveText(NOTE);
    await expect(second.locator('.result .out .nm')).toContainText(`${GAME}.chd`);
    expect((await read()).filter(n => /^(verified|mgs)/.test(n))).toEqual([]);
  });
}

test('a disc in one .bin gets the checksums of its tracks and of the whole file', async ({ app, page }) => {
  const dir = path.join(FIXTURES, 'gen', 'checksums'), [one, two] = ['mgs disc1 (Track 1).bin', 'mgs disc1 (Track 2).bin'].map(n => fs.readFileSync(path.join(FIXTURES, n)));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'joined.bin'), Buffer.concat([one, two]));
  const at = one.length / 2352, msf = f => [f / 4500, f / 75 % 60, f % 75].map(n => String(Math.floor(n)).padStart(2, '0')).join(':');
  fs.writeFileSync(path.join(dir, 'joined.cue'), `FILE "joined.bin" BINARY\n  TRACK 01 MODE2/2352\n    INDEX 01 00:00:00\n  TRACK 02 AUDIO\n    INDEX 01 ${msf(at)}\n`);
  for (const [name, roms, total] of [['tracks', tracks(), 2], ['joined', [rom(GAME + '.bin', 'gen/checksums/joined.bin')], 1]]) {
    const read = await watch(page);
    await app.open({ settings: { threads: 3, target: 'universal' }, debug: { identDelay: 700 } });
    await app.add([dat(name, roms)]);
    await app.add([...fixture('ps1-single').add, 'gen/checksums/joined.cue', 'gen/checksums/joined.bin']);
    await page.click('#startAll');
    const card = app.job('joined');
    await app.waitState(card, 'done', 90_000);
    await expect(card.locator('.dat-note')).toContainText(total === 1 ? 'It matches' : 'All 2 tracks match');
    expect((await read()).filter(n => /joined/.test(n))).toEqual([]);
  }
});

test('a checksum that runs when its disc is converted stops, and the conversion gives it', async ({ app, page }) => {
  const read = await watch(page);
  await app.open({ testdb: true, settings: { threads: 3, target: 'universal' }, debug: { crcSlow: 600_000 } });
  await app.add(verified.add);
  const card = app.job('verified');
  await expect(card.locator('.ident-check')).toHaveText(/Checking against the game database/);
  await expect.poll(async () => (await read()).length).toBe(1);
  await app.run(card);
  await expect(card.locator('.ident-check')).toHaveCount(0);
  await expect(card.locator('.ident-name')).toHaveText(verified.name);
  await expect(card.locator('.result .out .nm')).toContainText(`${verified.name}.chd`);
  expect((await read()).length).toBe(1);
});

// (threads 1: chdman hashes by itself; failHelpers: the second try reads the plain way)
for (const [why, options] of Object.entries({ 'one thread': { settings: { threads: 1 } }, 'the helpers stop': { settings: { threads: 3 }, debug: { failHelpers: 'all' } }, 'the source plan is off': { settings: { threads: 3 }, debug: { sourcePlan: false } } })) {
  test(`${why}: the checksum is computed the ordinary way`, async ({ app, page }) => {
    const read = await watch(page);
    await app.open({ testdb: true, settings: { target: 'universal', ...options.settings }, debug: { identDelay: 700, ...options.debug } });
    await app.add([...fixture('ps1-single').add, ...verified.add]);
    await page.click('#startAll');
    const card = app.job('verified');
    await app.waitState(card, 'done', 90_000);
    await expect(card.locator('.ident-name')).toHaveText(verified.name, { timeout: 30_000 });
    await expect(card.locator('.result .out .nm')).toContainText(`${verified.name}.chd`);
    expect((await read()).some(n => /^verified/.test(n))).toBe(true);
  });
}

test('a disc taken out of the queue gets its checksum at once', async ({ app, page }) => {
  const read = await watch(page);
  await page.addInitScript(() => {
    // the first conversion waits, so that the disc after it stays in the queue
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (m, ...rest) {
      if (m && m.type === 'run' && !window.__go) { const send = () => window.__go ? post.call(this, m, ...rest) : setTimeout(send, 50); return send(); }
      return post.call(this, m, ...rest);
    };
  });
  await app.open({ testdb: true, settings: { threads: 3, target: 'universal' }, debug: { identDelay: 700 } });
  await app.add(fixture('ps1-single').add);
  await app.add(verified.add);
  const card = app.job('verified');
  await expect(card).toBeVisible();
  await page.click('#startAll');
  await expect(card.locator('.ident-check')).toHaveText('The exact release is confirmed while it converts.', { timeout: 30_000 });
  expect((await read()).filter(n => /^verified/.test(n))).toEqual([]);
  await card.locator('.job-foot button', { hasText: 'Cancel' }).click();
  await expect(card.locator('.ident-name')).toHaveText(verified.name, { timeout: 30_000 });
  await expect(card.locator('.ident-check')).toHaveCount(0);
  expect((await read()).filter(n => /^verified/.test(n)).length).toBe(1);
  await page.evaluate(() => { window.__go = true; });
  await app.waitState(app.job('twine'), 'done', 60_000);
});
