// Builders of synthetic audio tracks and Alcohol 120% descriptors, for the tests of the formats and of damaged files.
import crypto from 'node:crypto';

/* ---- Audio builders (FLAC verbatim, WAVE_FORMAT_EXTENSIBLE 24-bit, AIFF, minimal MP3) ---- */
export function makePcm(sectors) {
  const buf = Buffer.alloc(sectors * 2352);
  for (let i = 0; i < sectors * 588; i++) {
    const l = Math.round(Math.sin(i * 0.06) * 16000);
    const r = Math.round(Math.cos(i * 0.04) * 12000);
    buf.writeInt16LE(l, i * 4);
    buf.writeInt16LE(r, i * 4 + 2);
  }
  return buf;
}

function flacCrc8(bytes) {
  let c = 0;
  for (const b of bytes) {
    c ^= b;
    for (let i = 0; i < 8; i++) c = (c & 0x80) ? (((c << 1) ^ 0x07) & 0xFF) : ((c << 1) & 0xFF);
  }
  return c;
}
function flacCrc16(bytes) {
  let c = 0;
  for (const b of bytes) {
    c ^= (b << 8);
    for (let i = 0; i < 8; i++) c = (c & 0x8000) ? (((c << 1) ^ 0x8005) & 0xFFFF) : ((c << 1) & 0xFFFF);
  }
  return c;
}
export function makeFlacFromPcm(pcm) {
  const totalSamples = pcm.length / 4;
  const blk = 588; // 1 CD sector per FLAC frame (exact multiple!)
  const md5 = crypto.createHash('md5').update(pcm).digest();
  // STREAMINFO block (34 bytes)
  const si = Buffer.alloc(34);
  si.writeUInt16BE(blk, 0); si.writeUInt16BE(blk, 2);
  // min/max frame size = 0 (unknown)
  // 20-bit rate (44100), 3-bit ch-1 (1), 5-bit bps-1 (15), 36-bit totalSamples
  const r = 44100;
  si[10] = (r >> 12) & 0xFF;
  si[11] = (r >> 4) & 0xFF;
  si[12] = ((r & 0x0F) << 4) | ((1 & 0x07) << 1) | ((15 >> 4) & 1);
  si[13] = ((15 & 0x0F) << 4) | Math.floor(totalSamples / 4294967296);
  si.writeUInt32BE(totalSamples >>> 0, 14);
  md5.copy(si, 18);
  const parts = [Buffer.from('fLaC'), Buffer.from([0x80, 0x00, 0x00, 34]), si];
  const nFrames = Math.ceil(totalSamples / blk);
  for (let f = 0; f < nFrames; f++) {
    const cnt = Math.min(blk, totalSamples - f * blk);
    const hdr = [
      0xFF, 0xF8, // sync + fixed blocksize
      0x79,       // blocksize = 16-bit at end (0x7), rate = 44.1kHz (0x9)
      0x18,       // independent stereo (0x1), 16-bit (0x4 -> 0x8)
    ];
    // UTF-8 coded frame number
    if (f < 0x80) hdr.push(f);
    else if (f < 0x800) { hdr.push(0xC0 | (f >> 6), 0x80 | (f & 0x3F)); }
    else { hdr.push(0xE0 | (f >> 12), 0x80 | ((f >> 6) & 0x3F), 0x80 | (f & 0x3F)); }
    hdr.push(((cnt - 1) >> 8) & 0xFF, (cnt - 1) & 0xFF);
    hdr.push(flacCrc8(hdr));
    const frameBuf = Buffer.alloc(hdr.length + 2 + cnt * 4 + 2);
    Buffer.from(hdr).copy(frameBuf, 0);
    let o = hdr.length;
    // Subframe 0 (L): verbatim header byte = 0x02 (0 | 000001 << 1 | 0)
    frameBuf[o++] = 0x02;
    for (let i = 0; i < cnt; i++) {
      const s = pcm.readInt16LE((f * blk + i) * 4);
      frameBuf.writeInt16BE(s, o); o += 2;
    }
    // Subframe 1 (R): verbatim header byte = 0x02
    frameBuf[o++] = 0x02;
    for (let i = 0; i < cnt; i++) {
      const s = pcm.readInt16LE((f * blk + i) * 4 + 2);
      frameBuf.writeInt16BE(s, o); o += 2;
    }
    frameBuf.writeUInt16BE(flacCrc16(frameBuf.subarray(0, o)), o);
    parts.push(frameBuf);
  }
  return Buffer.concat(parts);
}

export function makeExtensibleWav24(pcm) {
  const frames = pcm.length / 4;
  const data = Buffer.alloc(frames * 6); // 24-bit stereo LE (low byte 0 -> lossless shift back to 16-bit!)
  for (let i = 0; i < frames * 2; i++) {
    const s = pcm.readInt16LE(i * 2);
    data[i * 3] = 0;
    data[i * 3 + 1] = s & 0xFF;
    data[i * 3 + 2] = (s >> 8) & 0xFF;
  }
  const fmt = Buffer.alloc(40);
  fmt.writeUInt16LE(0xFFFE, 0); // WAVE_FORMAT_EXTENSIBLE
  fmt.writeUInt16LE(2, 2);      // channels
  fmt.writeUInt32LE(44100, 4);  // rate
  fmt.writeUInt32LE(44100 * 6, 8);
  fmt.writeUInt16LE(6, 12);     // blockAlign
  fmt.writeUInt16LE(24, 14);    // bits
  fmt.writeUInt16LE(22, 16);    // cbSize
  fmt.writeUInt16LE(24, 18);    // validBits
  fmt.writeUInt32LE(3, 20);     // channelMask (FL|FR)
  Buffer.from([0x01,0x00,0x00,0x00,0x00,0x00,0x10,0x00,0x80,0x00,0x00,0xAA,0x00,0x38,0x9B,0x71]).copy(fmt, 24);
  const hdr = Buffer.alloc(12);
  hdr.write('RIFF', 0); hdr.writeUInt32LE(4 + 8 + fmt.length + 8 + data.length, 4); hdr.write('WAVE', 8);
  const ch1 = Buffer.alloc(8); ch1.write('fmt ', 0); ch1.writeUInt32LE(fmt.length, 4);
  const ch2 = Buffer.alloc(8); ch2.write('data', 0); ch2.writeUInt32LE(data.length, 4);
  return Buffer.concat([hdr, ch1, fmt, ch2, data]);
}

export function makeAiffFromPcm(pcm) {
  const frames = pcm.length / 4;
  const ssnd = Buffer.alloc(8 + pcm.length);
  for (let i = 0; i < pcm.length; i += 2) ssnd.writeInt16BE(pcm.readInt16LE(i), 8 + i);
  const comm = Buffer.alloc(18);
  comm.writeUInt16BE(2, 0);
  comm.writeUInt32BE(frames, 2);
  comm.writeUInt16BE(16, 6);
  // 80-bit IEEE 754 extended for 44100.0: 0x400E AC44 0000 0000 0000
  Buffer.from([0x40, 0x0E, 0xAC, 0x44, 0, 0, 0, 0, 0, 0]).copy(comm, 8);
  const form = Buffer.alloc(12);
  form.write('FORM', 0); form.writeUInt32BE(4 + 8 + comm.length + 8 + ssnd.length, 4); form.write('AIFF', 8);
  const c1 = Buffer.alloc(8); c1.write('COMM', 0); c1.writeUInt32BE(comm.length, 4);
  const c2 = Buffer.alloc(8); c2.write('SSND', 0); c2.writeUInt32BE(ssnd.length, 4);
  return Buffer.concat([form, c1, comm, c2, ssnd]);
}

export function makeMinimalMp3(frameCount = 4) {
  // MPEG-1 Layer III, 128 kbps, 44100 Hz, stereo, no padding: 417 bytes/frame, 1152 samples/frame
  const frame = Buffer.alloc(417, 0);
  frame[0] = 0xFF; frame[1] = 0xFB; frame[2] = 0x90; frame[3] = 0x00;
  return Buffer.concat(Array.from({ length: frameCount }, () => frame));
}

/* ---- Minimal Alcohol 120% .mds v1.5 builder ---- */
export function makeMdsV1({ isDvd, tracks }) {
  const sessOff = 0x58;
  const tracksOff = sessOff + 24;
  const extraBase = tracksOff + tracks.length * 80;
  const totalLen = extraBase + tracks.length * 8;
  const b = Buffer.alloc(totalLen);
  b.write('MEDIA DESCRIPTOR', 0, 'ascii');
  b[0x10] = 1; b[0x11] = 5;
  b.writeUInt16LE(isDvd ? 0x10 : 0x00, 0x12);
  b.writeUInt16LE(1, 0x14);
  b.writeUInt32LE(sessOff, 0x50);
  // Session 1
  b.writeUInt16LE(1, sessOff + 8);
  b[sessOff + 10] = tracks.length;
  b.writeUInt16LE(1, sessOff + 12);
  b.writeUInt16LE(tracks.length, sessOff + 14);
  b.writeUInt32LE(tracksOff, sessOff + 20);
  tracks.forEach((tr, i) => {
    const to = tracksOff + i * 80;
    const eo = extraBase + i * 8;
    b[to] = tr.modeByte;
    b[to + 1] = tr.hasSub ? 8 : 0;
    b[to + 2] = tr.adrCtl;
    b[to + 4] = i + 1;
    b.writeUInt32LE(isDvd ? tr.length : eo, to + 12);
    b.writeUInt16LE(tr.stride, to + 16);
    b.writeUInt32LE(tr.startLba || 0, to + 36);
    b.writeBigUInt64LE(BigInt(tr.offset), to + 40);
    if (!isDvd) {
      b.writeUInt32LE(tr.pregap || 0, eo);
      b.writeUInt32LE(tr.length, eo + 4);
    }
  });
  return b;
}
