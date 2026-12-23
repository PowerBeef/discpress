// Balanced output has two independent oracles. The native Discpress engine
// defines its bytes. Unmodified chdman defines both disc checksums.
import { expect } from '@playwright/test';
import { engineReference, info, nativeChdman, reference, sha1File } from './native.js';

export function expectBalanced(file, command, input, extra = []) {
  const engine = engineReference(command, input, ['--codecplan', '--libdeflate', ...extra]);
  if (engine) expect(sha1File(file), input + ' balanced bytes').toBe(sha1File(engine));
  if (!nativeChdman()) return;
  const actual = info(file), upstream = info(reference(command, input, extra));
  expect(actual.dataSha1).toBeTruthy();
  expect(actual.sha1).toBeTruthy();
  expect(actual.dataSha1).toBe(upstream.dataSha1);
  expect(actual.sha1).toBe(upstream.sha1);
}
