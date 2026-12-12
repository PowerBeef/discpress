import { test, expect, fixture, hasOpfs } from '../support/app.js';
import { nativeChdman, reference, sameVersion, sha1File } from '../support/native.js';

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
  if (nativeChdman() && sameVersion()) expect(sha1File(out.path)).toBe(sha1File(reference('createdvd', 'agent.iso')));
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
  await expect(button).toContainText('Universal');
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
  await app.add(['agent.iso']);
  await expect(app.jobs()).toHaveCount(6);
  await page.click('#startAll');
  await expect(app.jobs().first().locator('.ptext')).toContainText('Measuring this device');
  await expect(page.locator('.job[data-state=queued]')).toHaveCount(5);
});
