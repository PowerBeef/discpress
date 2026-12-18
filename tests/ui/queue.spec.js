import { test, expect, fixture } from '../support/app.js';

test('a mixed queue exposes the missing file, single Start and pending save', async ({ app, page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await app.open({ hideStorageWarning: true });
  await app.add([...fixture('ps1-single').add, 'ax101.cue', 'ax101.bin', ...fixture('ps1-multitrack').add]);
  const game = app.job('twine');
  await app.settled(game);
  await app.settled(app.job('mgs disc1'));
  await expect(game.locator('.row-options')).toBeVisible();
  await game.locator('.row-options').click();
  await expect(game.locator('details.opts')).toBeVisible();
  await game.locator('.row-options').click();
  await expect(game.locator('details.opts')).toHaveCount(0);
  await app.run(game);
  await expect(page.locator('#dockText')).toHaveText(/1 ready.*1 needs files.*1 to save/);
  // Starting a card can scroll it into view on a short screen. Tapping
  // Convert returns to the in-flow batch actions without covering the result.
  await page.click('#tabbtn-convert');
  await expect(page.locator('#queueMissing')).toBeInViewport();
  await expect(page.locator('#startAll')).toHaveText('Start 1 game');
  await page.click('#queueMissing');
  await expect(page.getByRole('button', { name: 'Add missing files' })).toBeFocused();
  await app.job('mgs disc1').locator('.job-head .icon-btn').click();
  await expect(page.locator('#dlAll')).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#dlAll')]);
  expect(download.suggestedFilename()).toMatch(/\.chd$/);
  await expect(page.locator('#dockText')).not.toContainText('to save');
});

test('bulk start commits the initial summary once and preserves queue order', async ({ app, page }) => {
  await app.open({ debug: { identDelay: 5000 } });
  await app.add([...fixture('ps1-single').add, ...fixture('saturn').add, ...fixture('segacd').add]);
  await expect(app.jobs()).toHaveCount(3);
  const initial = await page.evaluate(async () => {
    const summary = document.querySelector('#dockText');
    const removed = [];
    const collect = records => removed.push(...records.filter(r => r.removedNodes.length));
    const count = new MutationObserver(collect);
    count.observe(summary, { childList: true });
    document.querySelector('#startAll').click();
    await new Promise(requestAnimationFrame);
    collect(count.takeRecords());
    count.disconnect();
    return { rewrites: removed.length, states: [...document.querySelectorAll('.job')].map(el => el.dataset.state) };
  });
  expect(initial).toEqual({ rewrites: 1, states: ['running', 'queued', 'queued'] });
  await expect(page.locator('#dockText')).toHaveText('1 running · 2 queued');
  await expect(page.locator('.bar:visible')).toHaveCount(1);
  await expect(page.locator('.job[data-state=running] .bar')).toBeVisible();
  await expect(page.locator('.job[data-state=queued] .row-options:visible')).toHaveCount(0);
  await page.click('#jobs .job[data-state=queued] .danger');
  await expect(page.locator('#dockText')).toContainText('1 ready');
  await expect(page.locator('.job[data-state=ready] .row-options')).toBeVisible();
});
