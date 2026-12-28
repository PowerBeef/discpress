import fs from 'node:fs';
import path from 'node:path';
import { test, expect, fixture } from '../support/app.js';
import { FIXTURES } from '../support/paths.js';

// copies of a small data disc under other names, in a folder of their own
function copies(folder, names) {
  const dir = path.join(FIXTURES, 'gen', folder);
  fs.mkdirSync(dir, { recursive: true });
  return names.map(name => {
    fs.copyFileSync(path.join(FIXTURES, 'homebrew.iso'), path.join(dir, name + '.iso'));
    return `gen/${folder}/${name}.iso`;
  });
}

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

// every finished card was drawn again each time one more finished: a queue of 600 spent most of its time on that
test('a game that finishes redraws the cards of its own discs only', async ({ app }) => {
  await app.open();
  await app.add(copies('redraw', ['Other (USA)', 'Game (USA) (Disc 1)', 'Game (USA) (Disc 2)', 'Third (USA) (Disc 1)']));
  const other = app.job('Other (USA)'), one = app.job('Game (USA) (Disc 1)'), two = app.job('Game (USA) (Disc 2)'), third = app.job('Third (USA) (Disc 1)');
  for (const card of [other, one, two, third]) await app.settled(card);
  for (const card of [other, third, one]) await app.run(card);
  const mark = card => card.locator('.result .out').evaluate(el => { el.dataset.mark = '1'; });
  for (const card of [other, third, one]) await mark(card);
  await app.run(two);
  await expect(one.locator('.playlist')).toContainText('A game on 2 discs.');
  await expect(one.locator('.result .out')).not.toHaveAttribute('data-mark', '1');
  for (const card of [other, third]) await expect(card.locator('.result .out')).toHaveAttribute('data-mark', '1');
  // and one that goes takes the playlist with it
  await two.locator('.job-head .icon-btn').click();
  await expect(two).toHaveCount(0);
  await expect(one.locator('.playlist')).toHaveCount(0);
  for (const card of [other, third]) await expect(card.locator('.result .out')).toHaveAttribute('data-mark', '1');
});

// anything else that moves makes the browser lay out the whole page for every frame: with 400 cards in the list, that
// was half the time of a queue of small games
test('while a conversion runs, only transforms and opacity are animated', async ({ app, page }) => {
  await app.open();
  await app.add([...fixture('ps1-single').add, ...fixture('saturn').add, ...fixture('ps2-dvd').add]);
  for (let i = 0; i < 3; i++) await app.settled(app.jobs().nth(i));
  await page.evaluate(() => {
    const seen = window.__animated = new Set();
    (function look() {
      for (const a of document.getAnimations()) {
        const el = a.effect.target;
        if (!el || !el.closest('#jobs, #dock') || el.closest('button, summary')) continue; // (a click's own effects)
        for (const frame of a.effect.getKeyframes())
          for (const name of Object.keys(frame)) if (!/^(offset|computedOffset|easing|composite)$/.test(name)) seen.add(name);
      }
      requestAnimationFrame(look);
    })();
  });
  await page.click('#startAll');
  await expect(page.locator('#jobs .job[data-state="done"]')).toHaveCount(3, { timeout: 120_000 });
  const animated = await page.evaluate(() => [...window.__animated]);
  expect(animated).toContain('opacity'); // the dot of a running card
  expect(animated.filter(name => !/^(opacity|transform)$/.test(name))).toEqual([]);
});
