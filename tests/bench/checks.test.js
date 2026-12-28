import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { compatibleBaseline, latestRun, logicalBytes, roleCosts, sameExtraction, slowdown } from './checks.js';

test('a correct subset missing the second audio file fails verification', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const outputs = ['disc.cue', 'track1.bin', 'track2.bin'].map(name => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, name);
    return { name, path: file };
  });
  const check = files => sameExtraction(files, dir, 'cd', f => fs.readFileSync(f, 'utf8'));
  assert.equal(check(outputs.slice(0, 2)), false);
  assert.equal(check([outputs[0], outputs[1], outputs[1]]), false);
  assert.equal(check(outputs.reverse()), true);
  fs.writeFileSync(path.join(dir, 'wrong'), 'changed');
  assert.equal(check(outputs), false);
});

test('old, changed and differently sized fixtures have no comparable baseline', () => {
  const current = { inputs: { cd: { size: 42, sha1: 'a' } }, tools: { browser: 'one' } };
  assert.equal(compatibleBaseline(current, structuredClone(current)), true);
  assert.equal(compatibleBaseline(current, {}), false);
  assert.equal(compatibleBaseline(current, { ...current, tools: { browser: 'two' } }), false);
  for (const cd of [{ size: 41, sha1: 'a' }, { size: 42, sha1: 'b' }]) {
    assert.equal(compatibleBaseline(current, { ...current, inputs: { cd } }), false);
  }
});

test('latest selects timestamped benchmark runs and ignores aggregate reports', () => {
  const newest = '2026-12-11T22-19-50-final.json';
  assert.equal(latestRun([newest, 'paired-comparison.json', '2026-12-11T21-00-00-before.json']), newest);
  assert.equal(latestRun(['paired-comparison.json']), undefined);
});

test('role costs separate the job worker from idle and busy helpers', () => {
  const run = { setupMs: 400, metrics: { engineMs: 1000, jobMs: 500, helperMs: [980, 960], firstCommitMs: 100 } };
  assert.deepEqual(roleCosts(run, 100 * 1048576), { jobMsPerMiB: 5, helpersBusy: 0.97, firstHunkMs: 500 });
  // one of two helpers held back shows as half
  assert.equal(roleCosts({ metrics: { ...run.metrics, helperMs: [980, 20] } }, 1048576).helpersBusy, 0.5);
  // a single thread has no helpers, and an older page reports none of this
  assert.deepEqual(roleCosts({ metrics: { engineMs: 1000, jobMs: 1000, helperMs: [], firstCommitMs: 1000 } }, 1048576),
    { jobMsPerMiB: 1000, helpersBusy: null, firstHunkMs: null });
  assert.equal(roleCosts({ metrics: { engineMs: 1000 } }, 1048576), null);
  assert.equal(roleCosts({}, 1048576), null);
});

test('the image size comes from the CHD header, and only from a v5 one', t => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bench-test-')), 'a.chd');
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true }));
  const head = Buffer.alloc(124);
  head.write('MComprHD', 'latin1'); head.writeUInt32BE(124, 8); head.writeUInt32BE(5, 12); head.writeBigUInt64BE(4700372992n, 32);
  fs.writeFileSync(file, head);
  assert.equal(logicalBytes(file), 4700372992);
  head.writeUInt32BE(4, 12);
  fs.writeFileSync(file, head);
  assert.throws(() => logicalBytes(file), /not a v5 CHD/);
});

test('a job is slower only if its median and its best run both are', () => {
  const base = [10, 10.2, 11];
  assert.equal(slowdown(base, base, 1.1).slower, false);
  assert.equal(slowdown(base, [11.6, 11.9, 12], 1.1).slower, true);
  assert.equal(slowdown(base, [10.1, 14, 15], 1.1).slower, false); // something else ran beside two of them
  assert.equal(slowdown([10, 14, 15], [11.8, 12, 12], 1.1).slower, false);
  assert.equal(slowdown(base, [9, 9, 9], 1.1).slower, false);
  assert.equal(slowdown([0.3, 0.3, 0.31], [0.38, 0.38, 0.39], 1.1).slower, false); // under 0.1 s
  assert.equal(slowdown([10, 12], [11, 13], 1.1).ratio, 12 / 11);
});
