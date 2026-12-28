// Who reads and who hashes. Creating: helper workers read the source themselves from the engine's plan of it
// (app/worker/plan.js), and a hash worker or the job worker makes the image's SHA-1 from what they read. Extracting
// and verifying: helpers read the CHD. Whoever does it, the result is the same: convert.spec.js and chd.spec.js
// check every kind of input, this the ways it can be done.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { test, expect, fixture } from '../support/app.js';
import { FIXTURES } from '../support/paths.js';
import { engineChdman, engineReference, nativeChdman, reference, sha1File, sharedCopy } from '../support/native.js';

const inputOf = fx => fx.add.find(n => /\.(cue|gdi)$/i.test(n)) || fx.add[0];
async function metrics(page) {
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage, runs = new WeakMap(); // (workers are used again)
    window.metrics = [];
    window.redump = [];
    Worker.prototype.postMessage = function (m, ...rest) {
      if (m.type === 'run') {
        if (!runs.has(this)) this.addEventListener('message', ({ data }) => {
          if (data.type === 'line' && /^Redump: /.test(data.text)) window.redump.push(data.text);
          if (data.type === 'done') window.metrics.push({ hashWorker: runs.get(this), ...data.metrics });
        });
        runs.set(this, !!m.hashPort);
      }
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

// which inputs the helpers read: files as they are, also joined ones, and compressed ISOs (CSO v1; v2 with LZ4 and
// deflate in 16 KB blocks on 4-byte borders; ZSO); not those the job worker decodes
const PLANNED = { 'ps2-dvd': true, 'ps1-multitrack': true, 'cue-motorola': true, 'cue-shared-file': true, 'dreamcast-gdi': true, 'psp-cso': true, 'psp-cso2': true, 'psp-zso': true, 'ps1-ecm': false };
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
  for (const key of ['ps1-multitrack', 'psp-cso2']) {
    const { fx, card, out } = await create(app, key);
    same(fx, out);
    expect((await last()).planned).toBe(false);
    await card.locator('.job-head .icon-btn').click();
    await expect(app.jobs()).toHaveCount(0);
  }
});

for (const key of ['ps2-dvd', 'ps2-cso']) {
  test(`${key}: hunks a helper cannot read are read by the job worker`, async ({ app, page }) => {
    await app.open({ settings: { target: 'universal', threads: 3 }, debug: { failHelpers: 'unread' } });
    const last = await metrics(page);
    const { fx, card, out } = await create(app, key);
    same(fx, out);
    const m = await last();
    expect(m.planned).toBe(true);
    expect(m.batches[0]).toBeGreaterThan(0); // it still compresses what the job worker read
    await expect(card.locator('.result')).toContainText('Done.');
  });
}

test('a compressed ISO as a CD CHD: the helpers spread its sectors over CD frames', async ({ app, page }) => {
  await app.open({ settings: { target: 'universal', threads: 3, rename: false } });
  const last = await metrics(page), made = [];
  for (const name of ['agent.iso', 'agent.cso']) {
    await app.add([name]);
    const card = app.jobs().first();
    await app.settled(card);
    await card.locator('details.opts summary').click();
    await card.locator('label.field', { hasText: 'Create as' }).locator('select').selectOption('cd');
    await app.run(card);
    expect((await last()).planned).toBe(true);
    made.push(sha1File((await app.downloads(card))[0].path));
    await card.locator('.job-head .icon-btn').click();
    await expect(app.jobs()).toHaveCount(0);
  }
  expect(made[1]).toBe(made[0]);
});

test('a hash worker that fails costs a second try, not the CHD', async ({ app }) => {
  await app.open({ settings: { target: 'universal', threads: 3 }, debug: { hashWorker: true, failHelpers: 'hash' } });
  const { fx, out } = await create(app, 'ps2-dvd');
  same(fx, out);
});

// Firefox gives the page fewer bytes, or none, where other browsers fail the read. The missing part became zeros, in a
// CHD said to be done.
for (const [how, spoil] of [['shrinks', f => fs.truncateSync(f, 3 << 20)], ['is deleted', f => fs.rmSync(f)]]) {
  for (const debug of [{}, { stage: 1 }, { stage: 2 }]) {
    const copied = debug.stage ? `, copied first (${debug.stage})` : '';
    test(`a source that ${how} after it was added stops the conversion with its name${copied}`, async ({ app, browserName }, testInfo) => {
      // (WebKit logs each read that fails, and doesn't say more)
      if (browserName === 'webkit') app.allowErrors(/^Failed to load resource|^Cannot load blob:|due to access control checks/);
      const name = `gone-${how.replace(/\W/g, '')}-${debug.stage || 0}-${testInfo.project.name}`, file = path.join(FIXTURES, `${name}.iso`);
      fs.copyFileSync(path.join(FIXTURES, 'agent.iso'), file);
      await app.open({ settings: { target: 'universal', threads: 3 }, debug });
      await app.add([path.basename(file)]);
      const card = app.jobs().first();
      await app.settled(card);
      spoil(file);
      await app.run(card, { expectState: 'error' });
      await expect(card.locator('.note.err')).toContainText(name);
      await expect(card.locator('.note.err')).toContainText(/could not be read|could not read/i);
      fs.rmSync(file, { force: true });
    });
  }
}

/* ---------- reading a CHD: helpers read, decompress and check the hunks (chd_file::wasm_read_ahead) ---------- */

/** A native CHD in the fixtures folder; damage: change some of its compressed data */
function chdOf(name, command, input, damage) {
  const dir = path.join(FIXTURES, 'chd');
  fs.mkdirSync(dir, { recursive: true });
  const dst = path.join(dir, `${name}.chd`);
  if (!fs.existsSync(dst)) {
    if (!damage) sharedCopy(reference(command, input), dst);
    else {
      const b = fs.readFileSync(reference(command, input));
      for (let i = 0; i < 64; i++) b[Math.floor(b.length * damage) + i] ^= 0x5a;
      fs.writeFileSync(dst + '.tmp' + process.pid, b);
      fs.renameSync(dst + '.tmp' + process.pid, dst);
    }
  }
  return `chd/${name}.chd`;
}
async function verify(app, rel, expectState = 'done') {
  await app.add([rel]);
  const card = app.job(path.basename(rel, '.chd'));
  await app.settled(card);
  await card.locator('.seg button', { hasText: 'Verify' }).click();
  await app.run(card, { expectState });
  return card;
}
const WAYS = {
  'helpers read, a worker hashes': { hashWorker: true },
  'helpers read, the job worker hashes': { hashWorker: false },
  'the job worker reads and hashes': { sourcePlan: false, hashWorker: false },
  'a helper cannot read': { hashWorker: true, failHelpers: 'unread' },
  'a helper stops': { hashWorker: true, failHelpers: 'one' },
  'every helper stops': { hashWorker: true, failHelpers: 'all' },
  'the hash worker stops': { hashWorker: true, failHelpers: 'hash' },
};
for (const [way, debug] of Object.entries(WAYS)) {
  test(`verify, ${way}: chdman's verdict and checksums, and its error for a damaged CHD`, async ({ app, page }) => {
    const engine = engineChdman();
    test.skip(!nativeChdman() || !engine, 'needs native chdman to make the CHDs, and the engine for --redump');
    await app.open({ settings: { threads: 3 }, debug });
    const last = await metrics(page);
    // a CD with data and audio tracks, a GD-ROM and a DVD: --redump adds each track's CRC-32
    for (const [name, command, input] of [['plan-cd', 'createcd', 'codec mix cd.cue'], ['plan-gd', 'createcd', fixture('dreamcast-gdi').add.find(n => /gdi$/.test(n))], ['plan-dvd', 'createdvd', 'agent.iso']]) {
      const rel = chdOf(name, command, input);
      const card = await verify(app, rel);
      await expect(card.locator('.result')).toContainText('Verified.');
      const want = execFileSync(engine, ['verify', '--redump', '-i', path.join(FIXTURES, rel)], { encoding: 'utf8' }).match(/^Redump: .*$/gm);
      expect(want.length).toBeGreaterThan(0);
      expect(await page.evaluate(() => window.redump.splice(0))).toEqual(want);
      const m = await last();
      expect(!!m.planned).toBe(debug.sourcePlan !== false);
      if (!debug.failHelpers) expect(m.hashMs > 0).toBe(debug.hashWorker);
      if (debug.failHelpers === 'hash') expect(await card.locator('pre.logtext').textContent()).toContain('checking again without it');
    }
    const rel = chdOf('plan-damaged', 'createdvd', 'agent.iso', 0.5);
    const card = await verify(app, rel, 'error');
    await expect(card).toContainText('Verification failed.');
    const bad = spawnSync(nativeChdman().bin, ['verify', '-i', path.join(FIXTURES, rel)], { encoding: 'utf8' });
    const line = (bad.stderr + bad.stdout).split(/[\r\n]+/).find(l => /^Error reading CHD file/.test(l)).replace(/^.*\): /, '): ');
    expect(await card.locator('pre.logtext').textContent()).toContain(line);
  });
}

test('extract, when a helper cannot read or stops: the files are the ones the CHD was made from', async ({ app, page }) => {
  test.skip(!nativeChdman(), 'needs native chdman to make the CHDs');
  for (const failHelpers of [undefined, 'unread', 'one']) {
    await app.open({ settings: { threads: 3 }, debug: { failHelpers } });
    const last = await metrics(page);
    await app.add([chdOf('plan-dvd', 'createdvd', 'agent.iso')]);
    const card = app.job('plan-dvd');
    await app.settled(card);
    await app.run(card);
    expect((await last()).planned).toBe(true);
    const [iso] = await app.downloads(card);
    expect(sha1File(iso.path)).toBe(sha1File(path.join(FIXTURES, 'agent.iso')));
  }
});
