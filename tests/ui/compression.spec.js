// Exercise the actual default with no stored target. Define the expected
// console/media combinations independently of the app's profile table.
import { test, expect, fixture } from '../support/app.js';
import { expectBalanced } from '../support/compression.js';
import { nativeChdman, reference, sameVersion, sha1File } from '../support/native.js';

const field = (card, name = 'Compression') => card.locator('details.opts label.field', { hasText: name }).locator('select');
const plan = '--codecplan --libdeflate';

for (const [balanced, keys] of [
  [true, ['psp-umd', 'psp-cso', 'psp-cso2', 'psp-zso', 'ps2-cd-iso', 'ps2-dvd', 'ps2-cso', 'ps1-single',
    'saturn', 'segacd', 'pcecd-iso', 'pcfx-iso', 'ngcd-abs', 'cd32-cdtvid', 'cdtv-tm', 'cdi-bridge']],
  [false, ['umd-video', 'homebrew-iso', 'music-cd', 'dreamcast-gdi', 'naomi2-gdi', 'jagcd', 'hard-disk', 'dvd-video']],
]) {
  for (const key of keys) test('Automatic chooses ' + (balanced ? 'Balanced' : 'Universal') + ' for ' + key, async ({ app }) => {
    const fx = fixture(key);
    await app.open();
    await app.add(fx.add);
    const card = app.jobs().first();
    await app.settled(card);
    await expect(field(card)).toHaveValue('auto');
    await expect(field(card).locator('option:checked')).toHaveText('Automatic · ' + (balanced ? 'Balanced' : 'Universal'));
    const command = card.locator('code.cmd');
    await expect(command).toContainText('chdman ' + fx.command);
    if (balanced) await expect(command).toContainText(plan);
    else await expect(command).not.toContainText('--codecplan');
    await expect(command).not.toContainText(/ -c |--keepcue|--sessions|--trailer|--ultra|--zstd/);
    if (fx.sys === 'psp') await expect(command).toContainText('-hs 2048');
  });
}

test('a pinned choice survives a target change even when it matched Automatic', async ({ app, page }) => {
  await app.open();
  await app.add(['frwl.iso', 'agent.iso']);
  const psp = app.job('frwl'), ps2 = app.job('agent');
  for (const card of [psp, ps2]) await app.settled(card);
  await psp.locator('details.opts summary').click();
  await field(psp).selectOption('plan');
  await page.selectOption('#targetSelect', 'universal');
  await expect(field(psp)).toHaveValue('plan');
  await expect(psp.locator('code.cmd')).toContainText(plan);
  await expect(ps2.locator('code.cmd')).not.toContainText(plan);
  await field(psp).selectOption('auto');
  await expect(psp.locator('code.cmd')).not.toContainText(plan);
  await field(psp).selectOption('default');
  await page.selectOption('#targetSelect', 'auto');
  await expect(ps2.locator('code.cmd')).toContainText(plan);
  await expect(psp.locator('code.cmd')).not.toContainText(plan);
  await app.run(psp);
  const [out] = await app.downloads(psp);
  if (nativeChdman() && sameVersion()) expect(sha1File(out.path)).toBe(sha1File(reference('createdvd', 'frwl.iso', ['-hs', '2048'])));
});

test('media changes re-evaluate Automatic and clear an incompatible manual preset', async ({ app }) => {
  await app.open();
  await app.add(['frwl.iso']);
  const card = app.jobs().first();
  await app.settled(card);
  await card.locator('details.opts summary').click();
  await field(card, 'Create as').selectOption('cd');
  await expect(card.locator('code.cmd')).not.toContainText(/--codecplan|-hs 2048/);
  await field(card).selectOption('mister');
  await field(card, 'Create as').selectOption('dvd');
  await expect(field(card)).toHaveValue('auto');
  await expect(card.locator('code.cmd')).toContainText(plan + ' -hs 2048');
  await field(card, 'Output format').selectOption('zso');
  await expect(field(card)).toHaveCount(0);
  await field(card, 'Output format').selectOption('');
  await expect(card.locator('code.cmd')).toContainText(plan + ' -hs 2048');
});

test('an override made before identification stays pinned until reset', async ({ app }) => {
  await app.open({ debug: { identDelay: 1600 } });
  await app.add(['frwl.iso']);
  const card = app.jobs().first();
  await card.locator('details.opts summary').click();
  await expect(field(card).locator('option:checked')).toHaveText('Automatic · Universal');
  await field(card).selectOption('fast');
  await app.settled(card);
  await expect(card.locator('code.cmd')).toContainText('-c zlib --libdeflate -hs 2048');
  await field(card).selectOption('auto');
  await expect(card.locator('code.cmd')).toContainText(plan + ' -hs 2048');
});

test('Start all before identification resolves each job against the target at Start', async ({ app, page }) => {
  await app.open({ debug: { identDelay: 1200 }, settings: { threads: 2 } });
  await app.add(['frwl.iso', 'agent.iso']);
  await page.click('#startAll');
  await page.selectOption('#targetSelect', 'universal');
  for (const [name, args] of [['frwl', ['-hs', '2048']], ['agent', []]]) {
    const card = app.job(name);
    await app.waitState(card, 'done');
    const [out] = await app.downloads(card);
    expectBalanced(out.path, 'createdvd', name + '.iso', args);
  }
});

test('saved Universal stays selected until Automatic is chosen and saved', async ({ app, page }) => {
  await app.open({ settings: { target: 'universal' } });
  await app.add(['agent.iso']);
  await app.settled(app.job('agent'));
  await expect(app.job('agent').locator('code.cmd')).not.toContainText(plan);
  await page.selectOption('#targetSelect', 'auto');
  await page.reload();
  await expect(page.locator('#targetSelect')).toHaveValue('auto');
  await app.add(['agent.iso']);
  await app.settled(app.job('agent'));
  await expect(app.job('agent').locator('code.cmd')).toContainText(plan);
});

test('the older-emulator switch respects the prior target and compression overrides', async ({ app, page }) => {
  await app.open({ settings: { target: 'universal' } });
  await app.add(['agent.iso', 'homebrew.iso']);
  const game = app.job('agent'), pc = app.job('homebrew');
  for (const card of [game, pc]) await app.settled(card);
  await game.locator('details.opts summary').click();
  await field(game).selectOption('fast');
  await page.click('#settingsBtn');
  await page.locator('#setCompat').check();
  await expect(game.locator('code.cmd')).toContainText('-c cdzl,cdfl');
  await expect(pc.locator('code.cmd')).toContainText('-c none');
  await page.locator('#setCompat').uncheck();
  await expect(page.locator('#setTarget')).toHaveValue('universal');
  await expect(game.locator('code.cmd')).toContainText('-c zlib');
  await expect(pc.locator('code.cmd')).not.toContainText('-c none');
});
