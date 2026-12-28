import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export function sameExtraction(outputs, reference, disc, digest) {
  const expected = fs.readdirSync(reference).sort();
  if (!expected.length || !isDeepStrictEqual(outputs.map(o => o.name).sort(), expected)) return false;
  const cue = file => fs.readFileSync(file, 'latin1').replace(/\r\n/g, '\n');
  return outputs.every(o => {
    const read = disc === 'cd' && o.name.endsWith('.cue') ? cue : digest;
    return read(o.path) === read(path.join(reference, o.name));
  });
}

export function compatibleBaseline(current, prior) {
  return !!prior?.inputs && isDeepStrictEqual(current.inputs, prior.inputs) &&
    isDeepStrictEqual(current.tools, prior.tools) && current.cpuModel === prior.cpuModel &&
    current.cpus === prior.cpus;
}

// The size of the image inside a CHD (v5 header), whichever operation made or read it.
export function logicalBytes(chd) {
  const head = Buffer.alloc(40), fd = fs.openSync(chd, 'r');
  try { fs.readSync(fd, head, 0, 40, 0); } finally { fs.closeSync(fd); }
  if (head.toString('latin1', 0, 8) !== 'MComprHD' || head.readUInt32BE(12) !== 5) throw new Error('not a v5 CHD: ' + chd);
  return Number(head.readBigUInt64BE(32));
}

// Where a run's time went, from the workers' own clocks. The job worker reads, orders and writes, and its
// time per MiB says how many helpers it can feed. Helpers below about 90% busy are waiting for it, or held
// back. All are wall clock times: with more workers than free cores they include waiting for a core.
export function roleCosts(run, bytes) {
  const m = run.metrics || {}, helpers = m.helperMs || [];
  if (!(m.engineMs > 0) || !(m.jobMs >= 0) || !(bytes > 0)) return null;
  return {
    jobMsPerMiB: +(m.jobMs / (bytes / 1048576)).toFixed(2),
    helpersBusy: helpers.length ? +(helpers.reduce((a, b) => a + b, 0) / (helpers.length * m.engineMs)).toFixed(3) : null,
    // reading the source for recovery and starting the workers come before the engine's first hunk
    firstHunkMs: helpers.length && m.firstCommitMs != null ? Math.round((run.setupMs || 0) + m.firstCommitMs) : null,
  };
}

// The directory can also hold hand-written comparisons such as paired-*.json.
export function latestRun(names) {
  return names.filter(n => /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-.*\.json$/.test(n)).sort().pop();
}

// Whether `next` takes longer than `base` by more than the limit (1.1: a tenth): the median and the best run both do,
// and by more than 0.1 s, which starting the workers alone can vary by.
export function slowdown(base, next, limit) {
  const median = times => { const s = [...times].sort((a, b) => a - b); return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2; };
  const best = times => Math.min(...times);
  const over = figure => figure(next) > figure(base) * limit && figure(next) - figure(base) > 0.1;
  return { ratio: median(next) / median(base), best: best(next) / best(base), slower: over(median) && over(best) };
}
