// app/worker/stores.js in Node: what the reader of a picked file (BlobStore) keeps in memory
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = fs.readFileSync(fileURLToPath(new URL('../../app/worker/stores.js', import.meta.url)), 'utf8');
const BLOCK = 64; // (1 MiB in the page)

function load() {
  const reads = [];
  const readNow = (blob, from, to) => { reads.push(`${blob.name}:${from / BLOCK}`); return blob.bytes.slice(from, to); };
  const BlobStore = new Function('BLOCK', 'readNow', 'postMessage', 'ERR', source + '\nreturn BlobStore;')(BLOCK, readNow, m => { throw new Error(m.message); }, { EIO: 29 });
  const file = (name, size) => new BlobStore({ name, size, bytes: Uint8Array.from({ length: size }, (_, i) => (i * 31 + name.length * 7 + name.charCodeAt(name.length - 1)) & 255) });
  const check = (store, pos, len) => {
    const got = new Uint8Array(len), n = store.read(got, pos, len);
    assert.equal(n, Math.min(len, store.sizeV - pos));
    assert.deepEqual(got.subarray(0, n), store.blob.bytes.subarray(pos, pos + n));
  };
  return { reads, file, check };
}

test('a disc in many files keeps blocks of three of them at most', () => {
  const { file, check } = load();
  const files = Array.from({ length: 60 }, (_, i) => file('track ' + i, 10 * BLOCK + 5));
  const kept = () => files.reduce((sum, f) => sum + [...f.cache.values()].reduce((a, b) => a + b.length, 0), 0);
  let most = 0;
  files.forEach((f, i) => {
    for (let at = 0; at < f.sizeV; at += 24) {
      check(f, at, 24);
      if (i && at % 5 === 0) check(files[i - 1], files[i - 1].sizeV - 10, 24); // the end of the one before
      most = Math.max(most, kept());
    }
  });
  assert.ok(most <= 18 * BLOCK, `${most / BLOCK} blocks kept`);
  assert.equal(files.filter(f => f.cache.size).length, 3);
  check(files[0], 3, 30); // and one whose blocks are gone is read again
});

test('up to three files read by turns are each read once', () => {
  const { reads, file, check } = load();
  const files = [file('a', 4 * BLOCK), file('b', 4 * BLOCK), file('c', 4 * BLOCK)];
  for (let at = 0; at < 4 * BLOCK; at += 16) for (const f of files) check(f, at, 16);
  assert.equal(reads.length, 12);
  assert.equal(new Set(reads).size, 12);
});
