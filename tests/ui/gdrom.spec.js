// Dreamcast GD-ROM layout. Emulators rebuild the disc from the CHGD metadata, so the layout must be
// the one every reader accepts (chdman 0.264-0.289; see docs/chd/fork-plan.md §3):
// - no pregap, postgap or subcode on any track: every Flycast release up to 2.7 refuses the image otherwise;
// - the high-density area (track 3) at LBA 45000 when its start is computed the way MAME and Flycast do.
// MAME 0.290 changed both (gaps kept as numbers for .gdi input, pregaps kept in their track for Redump cues).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, fixture } from '../support/app.js';
import { chdman, engineChdman, nativeChdman, sha1File } from '../support/native.js';
import { FIXTURES } from '../support/paths.js';
import { rom, xmlDat } from '../support/dat.js';
import { gdDisc, newerChd, relist } from '../support/gdrom.js';

const CHGD = /TRACK:(\d+) TYPE:(\S+) SUBTYPE:(\S+) FRAMES:(\d+) PAD:(\d+) PREGAP:(\d+) PGTYPE:(\S+) PGSUB:(\S+) POSTGAP:(\d+)/g;

function gdTracks(chd) {
  return [...chdman(['info', '-v', '-i', chd]).matchAll(CHGD)].map(m =>
    ({ track: +m[1], subtype: m[3], frames: +m[4], pregap: +m[6], postgap: +m[9] }));
}

for (const key of ['dreamcast-gdi', 'dreamcast-cue']) {
  test(`GD-ROM from ${key}: no gaps, high-density area at LBA 45000`, async ({ app }) => {
    test.skip(!nativeChdman(), 'needs native chdman to read the metadata');
    await app.open();
    await app.add(fixture(key).add);
    const card = app.job('aerowings');
    await app.settled(card);
    await app.run(card);
    const [out] = await app.downloads(card);

    const tracks = gdTracks(out.path);
    expect(tracks.map(t => t.track)).toEqual([1, 2, 3]);
    for (const t of tracks) expect({ track: t.track, subtype: t.subtype, pregap: t.pregap, postgap: t.postgap })
      .toEqual({ track: t.track, subtype: 'NONE', pregap: 0, postgap: 0 });
    // without gaps a track starts where the frames of the tracks before it end
    expect(tracks[0].frames + tracks[1].frames).toBe(45000);
  });
}

/** A six-track disc (music after the data, then a last data track) and MAME 0.290's CHD of it, in the fixtures dir. */
function newerDisc(source, options) {
  const sub = `gen/gdrom-${source}-${test.info().workerIndex}`, dir = path.join(FIXTURES, sub);
  const disc = gdDisc(dir, 'disc', [true, false, false, true], { gaps: 'out' });
  newerChd(nativeChdman().bin, disc, source, path.join(dir, 'disc.chd'), options);
  return { dir, disc, chd: `${sub}/disc.chd` };
}

for (const [source, format] of [['gdi', '.gdi'], ['gdi', 'Redump'], ['cue', '.gdi'], ['cue', 'Redump']]) {
  test(`a GD-ROM CHD that MAME 0.290 made from a .${source} extracts with every track where it belongs (${format})`, async ({ app }) => {
    test.skip(!nativeChdman(), 'needs native chdman to make the CHD');
    const { dir, disc, chd } = newerDisc(source);
    await app.open({ settings: { rename: false } });
    await app.add([chd]);
    const card = app.job('disc');
    await app.settled(card);
    await expect(card.locator('.sub')).toContainText('GD-ROM (Dreamcast) · 6 tracks');
    if (format === 'Redump') {
      await card.locator('label.field', { hasText: 'Save as' }).locator('select').selectOption({ label: 'CUE + BIN, as Redump' });
    }
    await app.run(card);
    const outs = await app.downloads(card);
    if (format === 'Redump') {
      // Redump's files, byte for byte
      expect(outs.map(o => o.name).sort()).toEqual(fs.readdirSync(dir).filter(n => /^disc( \(Track \d\)\.bin|\.cue)$/.test(n)).sort());
      for (const o of outs) expect(sha1File(o.path), o.name).toBe(sha1File(path.join(dir, o.name)));
    } else {
      // the start sectors of the disc
      const gdi = fs.readFileSync(outs.find(o => o.name === 'disc.gdi').path, 'utf8');
      expect(gdi.trim().split('\n').slice(1).map(l => +l.split(' ')[1])).toEqual(disc.tracks.map(t => t.start));
    }
  });
}

// Verify compares each track with DAT files: with helpers, a worker sums the tracks' data as it is stored, and the
// engine adds the gaps that MAME 0.290 only counts.
for (const source of ['gdi', 'cue']) {
  for (const threads of [1, 4]) {
    test(`verifying a GD-ROM CHD that MAME 0.290 made from a .${source} finds Redump's checksums (${threads} thread${threads > 1 ? 's' : ''})`, async ({ app }) => {
      test.skip(!nativeChdman(), 'needs native chdman to make the CHD');
      const { dir, chd } = newerDisc(source);
      const files = fs.readdirSync(dir).filter(n => /^disc( \(Track \d\)\.bin|\.cue)$/.test(n));
      fs.writeFileSync(path.join(dir, 'gd.dat'), xmlDat('GD', [{ name: 'disc', roms: files.map(n => rom(n, path.join(dir, n))) }]));
      await app.open({ settings: { rename: false, threads } });
      await app.add([chd.replace('disc.chd', 'gd.dat'), chd]);
      const card = app.job('disc');
      await app.settled(card);
      await card.locator('.seg button', { hasText: 'Verify' }).click();
      await app.run(card);
      await expect(card.locator('.result')).toContainText('Verified.');
      await expect(card.locator('.dat-note')).toContainText('✓ Verified with your DAT file. All 6 tracks match “disc” in GD.');
    });
  }
}

// The repair gives the CHD that Discpress makes of the disc itself, with the same codecs' settings.
for (const [source, counted, sev, text] of [
  ['gdi', false, 'Broken', 'MAME and newer Flycast versions look for the game in the wrong place'],
  ['gdi', true, 'Compatibility issue', 'Flycast 2.7 and earlier refuse this file.'],
  ['cue', false, 'Compatibility issue', 'Flycast 2.7 and earlier refuse this file.'],
]) {
  test(`the repair of a GD-ROM CHD that MAME 0.290 made from a .${source}${counted ? ' (gaps counted once)' : ''}`, async ({ app }) => {
    test.skip(!engineChdman(), 'needs the engine\'s native build');
    const { disc, chd } = newerDisc(source, { counted });
    await app.open({ settings: { rename: false } });
    await app.add([chd]);
    const card = app.job('disc');
    await app.settled(card);
    const finding = card.locator('[data-audit^="chd-gdrom"]');
    await expect(finding).toHaveCount(1);
    await expect(finding).toContainText(sev);
    await expect(finding).toContainText(text);
    await finding.locator('button').click();
    await app.waitState(card, 'done');
    await expect(card.locator('.result')).toContainText('Repaired CHD ready.');
    const [out] = await app.downloads(card);
    const want = path.join(path.dirname(disc.gdi), 'want.chd');
    execFileSync(engineChdman(), ['createcd', '-i', disc[source], '-o', want, '-f', '--codecplan', '--libdeflate'], { stdio: 'ignore' });
    expect(sha1File(out.path)).toBe(sha1File(want));

    // the new file has nothing left to repair
    fs.copyFileSync(out.path, path.join(path.dirname(disc.gdi), 'fixed.chd'));
    await app.add([chd.replace('disc.chd', 'fixed.chd')]);
    const fixed = app.job('fixed');
    await app.settled(fixed);
    await expect(fixed.locator('.sub')).toContainText('6 tracks');
    await expect(fixed.locator('[data-audit]')).toHaveCount(0);
  });
}

test('a GD-ROM CHD whose track 3 is elsewhere says so, without a repair that can\'t help', async ({ app }) => {
  test.skip(!nativeChdman(), 'needs native chdman to make the CHD');
  const { dir, disc, chd } = newerDisc('gdi');
  const gdi = fs.readFileSync(disc.gdi, 'utf8').replace(/^([3-9]) (\d+)/gm, (m, no, at) => `${no} ${+at + 100}`);
  fs.writeFileSync(path.join(dir, 'late.gdi'), gdi);
  chdman(['createcd', '-i', path.join(dir, 'late.gdi'), '-o', path.join(dir, 'disc.chd'), '-f']);
  await app.open({ settings: { rename: false } });
  await app.add([chd]);
  const card = app.job('disc');
  await app.settled(card);
  await expect(card.locator('[data-audit]')).toHaveCount(1);
  await expect(card.locator('[data-audit="chd-gdrom-broken"]')).toContainText('Track 3 starts at sector 45100 instead of 45000');
  await expect(card.locator('[data-audit] button')).toHaveCount(0);
});

// A track of 2,048-byte sectors after one of 2,352: its gap can't go into the file before, so the .gdi would have it start
// too early. The repair sees that in the new CHD's track list.
test('a repair that would move a track is not kept', async ({ app }) => {
  test.skip(!nativeChdman(), 'needs native chdman to make the CHD');
  const { dir, chd } = newerDisc('cue');
  const file = path.join(dir, 'disc.chd');
  const list = chdman(['info', '-v', '-i', file]).match(/TRACK:\d+ .* POSTGAP:\d+/g);
  expect(list).toHaveLength(6);
  relist(file, [...list.slice(0, 5), list[5].replace(/MODE1_RAW/g, 'MODE1')]);
  await app.open({ settings: { rename: false } });
  await app.add([chd]);
  const card = app.job('disc');
  await app.settled(card);
  await card.locator('[data-audit="chd-gdrom-gaps"] button').click();
  await app.waitState(card, 'error');
  await expect(card).toContainText('doesn’t have every track where this one has it, so it was not kept');
  await expect(card.locator('.result .out')).toHaveCount(0);
});
