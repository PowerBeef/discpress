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
