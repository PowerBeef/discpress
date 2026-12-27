// Creating: helper workers read the source themselves from the engine's plan of it (app/worker/plan.js), and a
// hash worker or the job worker makes the image's SHA-1 from what they read. Whoever reads and hashes, the CHD is
// the same: convert.spec.js checks every kind of input, this the ways it can be done.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, fixture } from '../support/app.js';
import { FIXTURES } from '../support/paths.js';
import { engineReference, nativeChdman, reference, sha1File } from '../support/native.js';

const inputOf = fx => fx.add.find(n => /\.(cue|gdi)$/i.test(n)) || fx.add[0];
async function metrics(page) {
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage;
    window.metrics = [];
    Worker.prototype.postMessage = function (m, ...rest) {
      if (m.type === 'run') this.addEventListener('message', ({ data }) => { if (data.type === 'done') window.metrics.push({ hashWorker: !!m.hashPort, ...data.metrics }); });
      return post.call(this, m, ...rest);
    };
  });
  return () => page.evaluate(() => window.metrics.at(-1));
}
async function create(app, key) {
  const fx = fixture(key);
  await app.add(fx.add);
  const card = app.jobs().first();
  await app.settled(card);
  await app.run(card);
  await expect(card.locator('.result')).toContainText('Done.');
  return { fx, card, out: (await app.downloads(card))[0].path };
}
function same(fx, out) {
  if (!nativeChdman()) return;
  const made = fx.engine ? engineReference : reference; // (engine: inputs that chdman 0.289 reads wrongly)
  const ref = made(fx.command, fx.ref || inputOf(fx), fx.sys === 'psp' ? ['-hs', '2048'] : []);
  if (ref) expect(sha1File(out)).toBe(sha1File(ref));
}

// which inputs the helpers read: files as they are, also joined ones; not those the job worker decodes
const PLANNED = { 'ps2-dvd': true, 'ps1-multitrack': true, 'cue-motorola': true, 'cue-shared-file': true, 'dreamcast-gdi': true, 'psp-cso': false, 'ps1-ecm': false };
for (const [key, planned] of Object.entries(PLANNED)) {
  test(`${key}: ${planned ? 'the helpers read the source' : 'the job worker reads the source'}, with and without a hash worker`, async ({ app, page }) => {
    for (const hashWorker of [true, false]) {
      await app.open({ settings: { target: 'universal', threads: 3 }, debug: { hashWorker } });
      const last = await metrics(page);
      const { fx, out } = await create(app, key);
      same(fx, out);
      const m = await last();
      expect([m.planned, m.hashWorker, m.hashMs > 0]).toEqual([planned, hashWorker, hashWorker]);
      expect(m.batches.every(n => n > 0) || m.batches.reduce((a, b) => a + b) < 3).toBe(true);
    }
  });
}

test('with the source plan switched off the job worker reads, as before, and the CHD is the same', async ({ app, page }) => {
  await app.open({ settings: { target: 'universal', threads: 3 }, debug: { sourcePlan: false, hashWorker: false } });
  const last = await metrics(page);
  const { fx, out } = await create(app, 'ps1-multitrack');
  same(fx, out);
  expect((await last()).planned).toBe(false);
});

test('hunks a helper cannot read are read by the job worker', async ({ app, page }) => {
  await app.open({ settings: { target: 'universal', threads: 3 }, debug: { failHelpers: 'unread' } });
  const last = await metrics(page);
  const { fx, card, out } = await create(app, 'ps2-dvd');
  same(fx, out);
  const m = await last();
  expect(m.planned).toBe(true);
  expect(m.batches[0]).toBeGreaterThan(0); // it still compresses what the job worker read
  await expect(card.locator('.result')).toContainText('Done.');
});

test('a hash worker that fails costs a second try, not the CHD', async ({ app }) => {
  await app.open({ settings: { target: 'universal', threads: 3 }, debug: { hashWorker: true, failHelpers: 'hash' } });
  const { fx, out } = await create(app, 'ps2-dvd');
  same(fx, out);
});

test('a source that shrinks after it was added stops the conversion with its name', async ({ app, page }, testInfo) => {
  const file = path.join(FIXTURES, `shrinks-${testInfo.workerIndex}.iso`);
  fs.copyFileSync(path.join(FIXTURES, 'agent.iso'), file);
  await app.open({ settings: { target: 'universal', threads: 3 } });
  await app.add([path.basename(file)]);
  const card = app.jobs().first();
  await app.settled(card);
  fs.truncateSync(file, 3 << 20);
  await app.run(card, { expectState: 'error' });
  await expect(card).toContainText(/shrinks-|could not be read|could not read/i);
  fs.rmSync(file, { force: true });
});
