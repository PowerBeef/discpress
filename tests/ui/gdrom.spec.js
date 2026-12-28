// Dreamcast GD-ROM layout. Emulators rebuild the disc from the CHGD metadata, so the layout must be
// the one every reader accepts (chdman 0.264-0.289; see docs/chd/fork-plan.md §3):
// - no pregap, postgap or subcode on any track: every Flycast release up to 2.7 refuses the image otherwise;
// - the high-density area (track 3) at LBA 45000 when its start is computed the way MAME and Flycast do.
// MAME 0.290 changed both (gaps kept as numbers for .gdi input, pregaps kept in their track for Redump cues).
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, fixture } from '../support/app.js';
import { chdman, nativeChdman, sha1File } from '../support/native.js';
import { FIXTURES } from '../support/paths.js';
import { rom, xmlDat } from '../support/dat.js';
import { gdDisc, newerChd } from '../support/gdrom.js';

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
function newerDisc(source) {
  const sub = `gen/gdrom-${source}-${test.info().workerIndex}`, dir = path.join(FIXTURES, sub);
  const disc = gdDisc(dir, 'disc', [true, false, false, true], { gaps: 'out' });
  newerChd(nativeChdman().bin, disc, source, path.join(dir, 'disc.chd'));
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
