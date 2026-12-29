// CSO and ZSO files made from an ISO, a CSO and DVD CHDs (runCisoWrite in app/worker/convert.js, wasm/ciso.cpp): whoever
// reads the source and packs the blocks, the file holds the ISO, and a block packed wrongly never gets into it
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { test, expect } from '../support/app.js';
import { FIXTURES } from '../support/paths.js';
import { nativeChdman, reference, sharedCopy } from '../support/native.js';
import { readCiso } from '../support/ciso.js';

const FORMATS = { zso: ['ZISO', 1, 'lz4'], cso1: ['CISO', 1, 'deflate'], cso2: ['CISO', 2, 'deflate'] };
const iso = () => fs.readFileSync(path.join(FIXTURES, 'agent.iso'));

async function metrics(page) {
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (m, ...rest) {
      if (m.type === 'ciso-write') this.addEventListener('message', ({ data }) => { if (data.type === 'done') window.last = data.metrics; });
      return post.call(this, m, ...rest);
    };
  });
  return () => page.evaluate(() => window.last);
}
async function convert(app, card, format) {
  await app.settled(card);
  const field = card.locator('label.field', { hasText: /Output format|Save as/ }).first();
  if (!(await field.isVisible())) await card.locator('details.opts summary').click();
  await field.locator('select').selectOption(format);
  await app.run(card);
  const [out] = await app.downloads(card);
  const got = readCiso(out.path), [magic, version, packed] = FORMATS[format];
  expect([got.magic, got.version, got.block, got.align]).toEqual([magic, version, 2048, 1]);
  expect(got.how[packed]).toBeGreaterThan(0);
  expect(got.how.raw).toBeGreaterThan(0); // (what doesn't pack is stored)
  return got.iso;
}
/** native CHDs of agent.iso in the fixtures folder: chdman's default, one with 2 KB hunks, and one that isn't compressed */
function chd(name, ...args) {
  const file = path.join(FIXTURES, 'chd', `ciso-${name}.chd`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!args.length) sharedCopy(reference('createdvd', 'agent.iso'), file);
  else if (!fs.existsSync(file)) {
    const tmp = file + '.tmp' + process.pid;
    execFileSync(nativeChdman().bin, ['createdvd', '-i', path.join(FIXTURES, 'agent.iso'), '-o', tmp, '-f', ...args], { stdio: 'pipe' });
    fs.renameSync(tmp, file);
  }
  return `chd/ciso-${name}.chd`;
}

for (const [source, planned] of [['agent.iso', true], ['agent.cso', true], ['chd', true], ['2 KB hunks', true], ['stored', false]]) {
  test(`${source}: every format, with helpers and without`, async ({ app, page }) => {
    test.skip(!/^agent/.test(source) && !nativeChdman(), 'needs native chdman to make the CHDs');
    const rel = source === 'chd' ? chd('default') : source === '2 KB hunks' ? chd('2k', '-hs', '2048') : source === 'stored' ? chd('stored', '-c', 'none') : source;
    for (const threads of [3, 1]) {
      await app.open({ settings: { threads, rename: false } });
      const last = await metrics(page);
      for (const format of threads > 1 ? Object.keys(FORMATS) : ['zso', 'cso1']) {
        await app.add([rel]);
        const card = app.jobs().first(), got = await convert(app, card, format);
        expect(got.equals(iso()), `${format}, ${threads} threads`).toBe(true);
        expect((await last()).planned).toBe(planned && threads > 1);
        await card.locator('.job-head .icon-btn').click();
        await expect(app.jobs()).toHaveCount(0);
      }
    }
  });
}

const WAYS = { 'the job worker reads the source': { sourcePlan: false }, 'a helper cannot read': { failHelpers: 'unread' }, 'a helper packs a block wrongly': { failHelpers: 'spoil' }, 'a helper stops': { failHelpers: 'one' } };
for (const [way, debug] of Object.entries(WAYS)) {
  test(`${way}: the file still holds the ISO`, async ({ app }) => {
    const files = nativeChdman() ? ['agent.iso', 'agent.cso', chd('default')] : ['agent.iso', 'agent.cso'];
    for (const rel of files) {
      await app.open({ settings: { threads: 3, rename: false }, debug });
      await app.add([rel]);
      const card = app.jobs().first(), got = await convert(app, card, 'zso');
      expect(got.equals(iso()), rel).toBe(true);
      const log = await card.locator('pre.logtext').textContent();
      if (debug.failHelpers === 'spoil') expect(log).toContain('doesn’t decompress to the same');
      if (/spoil|one/.test(debug.failHelpers)) expect(log).toContain('Converting again');
      else expect(log).not.toContain('Converting again');
    }
  });
}

test('a damaged source is an error, not a file', async ({ app }) => {
  const dir = path.join(FIXTURES, 'gen', 'ciso');
  fs.mkdirSync(dir, { recursive: true });
  const cso = Buffer.from(fs.readFileSync(path.join(FIXTURES, 'agent.cso')));
  for (let i = 0; i < 64; i++) cso[(cso.length >> 1) + i] ^= 0x5a;
  fs.writeFileSync(path.join(dir, 'damaged.cso'), cso);
  const cases = [['gen/ciso/damaged.cso', /could not be read|file could not be read/i]];
  if (nativeChdman()) {
    const bytes = Buffer.from(fs.readFileSync(path.join(FIXTURES, chd('default'))));
    for (let i = 0; i < 64; i++) bytes[(bytes.length >> 1) + i] ^= 0x5a;
    fs.writeFileSync(path.join(dir, 'damaged.chd'), bytes);
    cases.push(['gen/ciso/damaged.chd', /Failed to read blocks \d+ to \d+ from the CHD/]);
  }
  for (const [rel, message] of cases) {
    await app.open({ settings: { threads: 3, rename: false } });
    await app.add([rel]);
    const card = app.jobs().first();
    await app.settled(card);
    const field = card.locator('label.field', { hasText: /Output format|Save as/ }).first();
    if (!(await field.isVisible())) await card.locator('details.opts summary').click();
    await field.locator('select').selectOption('zso');
    await app.run(card, { expectState: 'error' });
    await expect(card.locator('.note.err')).toContainText(message);
  }
});
