// DAT files as Redump publishes them.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { FIXTURES } from './paths.js';

/** A file's entry in a DAT file; `file` is in the fixtures dir. */
export const rom = (name, file) => {
  const b = fs.readFileSync(path.resolve(FIXTURES, file));
  return { name, size: b.length, crc: zlib.crc32(b).toString(16).padStart(8, '0') };
};
/** A DAT file in Redump's XML: `games` are {name, roms}. */
export function xmlDat(name, games) {
  return '<?xml version="1.0"?>\n<!DOCTYPE datafile PUBLIC "-//Logiqx//DTD ROM Management Datafile//EN" "http://www.logiqx.com/dtds/datafile.dtd">\n' +
    `<datafile>\n\t<header>\n\t\t<name>${name}</name>\n\t\t<description>${name} - Datfile</description>\n\t\t<version>2026-09-30</version>\n\t</header>\n` +
    games.map(g => `\t<game name="${g.name}">\n\t\t<category>Games</category>\n\t\t<description>${g.name}</description>\n` +
      g.roms.map(r => `\t\t<rom name="${r.name}" size="${r.size}" crc="${r.crc}" md5="00" sha1="00"/>\n`).join('') + '\t</game>\n').join('') + '</datafile>\n';
}
