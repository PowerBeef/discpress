// db/mkdb.py: builds the built-in game database from libretro-database's DATs, on small ones made here
import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { ROOT } from '../support/paths.js';

const PS1 = 'Sony - PlayStation.dat', TOWNS = 'Fujitsu - FM Towns.dat';
const game = (name, crc, { serial = '', size = 2352, track = 0 } = {}) => `game (\n\tname "${name}"\n` + (serial ? `\tserial "${serial}"\n` : '') +
  `\trom ( name "${name}${track ? ` (Track ${track})` : ''}.bin" size ${size} crc ${crc} md5 00 sha1 00 )\n)\n`;

function mkdb(dats, args = []) {
  const src = test.info().outputPath('libretro'), dir = path.join(src, 'metadat', 'redump'), out = test.info().outputPath('db.json.gz');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  for (const [file, [version, ...games]] of Object.entries(dats)) {
    fs.writeFileSync(path.join(dir, file), `clrmamepro (\n\tname "${file}"\n\tversion "${version}"\n)\n${games.join('')}`);
  }
  const r = spawnSync('python3', [path.join(ROOT, 'db', 'mkdb.py'), ...args, src, out], { encoding: 'utf8' });
  const db = fs.existsSync(out) ? JSON.parse(zlib.gunzipSync(fs.readFileSync(out))) : null;
  return { code: r.status, out: r.stdout, err: r.stderr, db, names: key => (db.systems[key] || '').split('\n').filter(Boolean).map(row => row.split('\t')[0]) };
}

test('a DAT that is missing stops the database update, by name', () => {
  const r = mkdb({ [PS1]: ['1', game('A (USA)', '11111111')], 'Fujitsu - FM Towns series.dat': ['1', game('B (Japan)', '22222222')] });
  expect(r.code).toBe(1);
  expect(r.err).toContain(`${TOWNS} (fmtowns)`);
  expect(r.err).toContain('Sega - Saturn.dat (saturn)');
  expect(r.err).not.toContain('PlayStation.dat');
  expect(r.db).toBeNull();
  // asked to go on, it says what it left out, and which files it doesn't know
  const go = mkdb({ [PS1]: ['1', game('A (USA)', '11111111')], 'Fujitsu - FM Towns series.dat': ['1', game('B (Japan)', '22222222')] }, ['--allow-missing']);
  expect(go.code, go.err).toBe(0);
  expect(go.out).toContain(`fmtowns left out: no ${TOWNS}`);
  expect(go.out).toContain('not used: Fujitsu - FM Towns series.dat');
  expect(Object.keys(go.db.systems)).toEqual(['ps1']);
});

test('an update keeps the releases that the DATs lost, and takes their corrections', () => {
  const missing = ['--allow-missing'];
  let r = mkdb({ [PS1]: ['1', game('Alpha (USA)', '11111111', { serial: 'SLUS-00001' }), game('Alpha (USA)', '11111111', { serial: 'SLUS-00002' }), game('Beta Game (USA) (Beta)', '22222222'),
    game('Gamma (USA)', '33333333'), game('Delta (USA)', '44444444', { track: 1 }), game('Epsilon (USA)', '55555555')],
  [TOWNS]: ['1', game('Towns Game (Japan)', '66666666')] }, missing);
  expect(r.code, r.err).toBe(0);
  const next = { [PS1]: ['2',
    game('Alpha (USA, Canada)', '11111111', { serial: 'SLUS-00001' }), // renamed, and without its second serial
    game('Gamma (USA)', '3333333F'), // dumped again: the old checksum was wrong
    game('Delta (USA)', '4444444F', { track: 2 }), // another track of the same disc
    game('Epsilon (USA)', '55555555'), game('Zeta (USA)', '77777777')] };
  r = mkdb(next, missing);
  expect(r.code, r.err).toBe(0);
  expect(r.db.version).toBe('2');
  expect(r.names('ps1')).toEqual(['Alpha (USA, Canada)', 'Gamma (USA)', 'Delta (USA)', 'Epsilon (USA)', 'Zeta (USA)', 'Beta Game (USA) (Beta)', 'Delta (USA)']);
  expect(r.db.systems.ps1).toContain('Alpha (USA, Canada)\tSLUS-00001|SLUS-00002\t');
  expect(r.db.systems.ps1).toContain('Gamma (USA)\t\t2352\t3333333F');
  expect(r.db.systems.ps1).not.toContain('33333333');
  expect(r.names('fmtowns')).toEqual(['Towns Game (Japan)']); // (its DAT is missing, and allowed to be)
  expect(r.out).toContain('ps1: 2 added, 1 renamed, 1 corrected, 1 serials kept, 2 kept');
  // the same again: the same database
  const again = mkdb(next, missing);
  expect(again.db).toEqual(r.db);
  // and the DATs alone, if asked
  r = mkdb(next, [...missing, '--fresh']);
  expect(r.names('ps1')).toEqual(['Alpha (USA, Canada)', 'Gamma (USA)', 'Delta (USA)', 'Epsilon (USA)', 'Zeta (USA)']);
  expect(r.names('fmtowns')).toEqual([]);
});
