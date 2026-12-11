import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { compatibleBaseline, latestRun, sameExtraction } from './checks.js';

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
