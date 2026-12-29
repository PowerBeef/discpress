// A small .7z writer for the tests: files in blocks, stored as they are (the Copy method), after 7-Zip's 7zFormat.txt.
import zlib from 'node:zlib';

function number(v) {
  let n = BigInt(v);
  for (let i = 0; i < 8; i++) {
    if (n < 1n << BigInt(7 * (i + 1))) {
      const out = Buffer.alloc(i + 1);
      out[0] = ((0xff << (8 - i)) & 0xff) | Number(n >> BigInt(8 * i));
      for (let b = 0; b < i; b++) out[b + 1] = Number((n >> BigInt(8 * b)) & 0xffn);
      return out;
    }
  }
  const out = Buffer.alloc(9, 0xff);
  out.writeBigUInt64LE(n, 1);
  return out;
}
const u32 = v => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b; };

/**
 * blocks: the solid blocks, each a list of files [{ name, data, crc? }], `crc` overriding the checksum written (a
 * damaged file; null: the archive has none).
 */
export function make7z(blocks) {
  const files = blocks.flat(), packed = blocks.map(b => Buffer.concat(b.map(f => f.data))), payload = Buffer.concat(packed);
  const crcs = files.every(f => f.crc !== null) ? [0x0a, 0x01, ...files.map(f => u32(f.crc ?? zlib.crc32(f.data)))] : [];
  const names = Buffer.concat([Buffer.from([0]), ...files.map(f => Buffer.from(f.name + '\0', 'utf16le'))]);
  const header = Buffer.concat([
    0x01, 0x04, // the header, with its streams
    0x06, number(0), number(blocks.length), 0x09, ...packed.map(p => number(p.length)), 0x00,
    0x07, 0x0b, number(blocks.length), 0x00, ...blocks.flatMap(() => [0x01, 0x01, 0x00]), 0x0c, ...packed.map(p => number(p.length)), 0x00,
    0x08, 0x0d, ...blocks.map(b => number(b.length)),
    ...(blocks.some(b => b.length > 1) ? [0x09, ...blocks.flatMap(b => b.slice(0, -1).map(f => number(f.data.length)))] : []), ...crcs, 0x00, 0x00,
    0x05, number(files.length), 0x11, number(names.length), names, 0x00, 0x00,
  ].map(x => typeof x === 'number' ? Buffer.from([x]) : x));
  const next = Buffer.alloc(20);
  next.writeBigUInt64LE(BigInt(payload.length), 0);
  next.writeBigUInt64LE(BigInt(header.length), 8);
  next.writeUInt32LE(zlib.crc32(header), 16);
  return Buffer.concat([Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0x00, 0x04]), u32(zlib.crc32(next)), next, payload, header]);
}
