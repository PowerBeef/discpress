// What a CSO (CISO, versions 1 and 2) or ZSO (ZISO) file holds, read as any player reads it, with Node's zlib and an
// LZ4 decoder of its own
import fs from 'node:fs';
import zlib from 'node:zlib';

function lz4(src, want) {
  const out = Buffer.alloc(want + 256 * 1024);
  let i = 0, o = 0;
  const more = n => { if (n === 15) for (let b = 255; b === 255; n += b) b = src[i++]; return n; };
  while (i < src.length && o < want) {
    const token = src[i++], literals = more(token >> 4);
    src.copy(out, o, i, i + literals);
    i += literals; o += literals;
    if (i >= src.length || o >= want) break;
    const back = src[i] | (src[i + 1] << 8);
    i += 2;
    if (!back || back > o) throw new Error('bad offset');
    for (let n = more(token & 15) + 4; n > 0; n--, o++) out[o] = out[o - back];
  }
  if (o < want) throw new Error('short block');
  return out.subarray(0, want);
}

/** { magic, version, block, align, iso: the ISO's bytes, how: { raw, deflate, lz4 }: how many blocks of each kind } */
export function readCiso(file) {
  const b = fs.readFileSync(file), magic = b.toString('latin1', 0, 4), version = b[20], block = b.readUInt32LE(16), align = 2 ** b[21];
  const size = Number(b.readBigUInt64LE(8)), count = Math.ceil(size / block), parts = [], how = { raw: 0, deflate: 0, lz4: 0 };
  for (let k = 0; k < count; k++) {
    const entry = b.readUInt32LE(24 + 4 * k), start = (entry & 0x7fffffff) * align, data = b.subarray(start, (b.readUInt32LE(28 + 4 * k) & 0x7fffffff) * align);
    const top = entry >>> 31, want = Math.min(block, size - k * block);
    const kind = magic === 'ZISO' ? (top ? 'raw' : 'lz4') : version === 2 ? (data.length >= block ? 'raw' : top ? 'lz4' : 'deflate') : top ? 'raw' : 'deflate';
    how[kind]++;
    parts.push((kind === 'raw' ? data : kind === 'lz4' ? lz4(data, want) : zlib.inflateRawSync(data)).subarray(0, want));
  }
  if ((b.readUInt32LE(24 + 4 * count) & 0x7fffffff) * align !== b.length) throw new Error('the index doesn’t end where the file does');
  return { magic, version, block, align, how, iso: Buffer.concat(parts) };
}
