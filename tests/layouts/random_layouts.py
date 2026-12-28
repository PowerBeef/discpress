#!/usr/bin/env python3
"""Random disc layouts: Discpress's native engine against unmodified chdman 0.289.

  random_layouts.py cd --seed 1 --count 60
  random_layouts.py gd --seed 1 --count 10 [--newer build/chdman-0.290]

cd  Makes CDs (1 to 6 tracks, one file or several, gaps in the file and outside it, every sector size). The
    engine's CHD must be 0.289's byte for byte, and `extractcd --redump` must give the tracks back.
gd  Makes Dreamcast discs as .gdi and as Redump cue sheets. The engine's CHD must be 0.289's, and its .gdi must
    have every track where the disc has it. With --newer (scripts/build-upstream.sh 0.290) the same discs' CHDs of
    MAME 0.290, which keeps the gaps another way, must give the same files and checksums, and be repaired by way of
    a .gdi, as the page does, into 0.289's CHD.

The discs hold random bytes, no game data. The same seed makes the same discs. Exit code 1 if anything differs.
Needs Python 3.9 or newer.
"""
import argparse
import hashlib
import os
import random
import re
import subprocess
import sys
import tempfile

SECTOR = {'AUDIO': 2352, 'MODE1/2352': 2352, 'MODE1/2048': 2048, 'MODE2/2352': 2352, 'MODE2/2336': 2336, 'MODE2/2048': 2048}
HIGH_DENSITY = 45000  # where track 3 of a GD-ROM starts


def msf(frames):
    return '%02d:%02d:%02d' % (frames // 4500, frames // 75 % 60, frames % 75)


def run(*args):
    done = subprocess.run(args, capture_output=True, timeout=120)
    return done.returncode, (done.stdout + done.stderr).decode('utf-8', 'replace')


def sha1(path):
    if not os.path.exists(path):
        return None
    with open(path, 'rb') as f:
        return hashlib.sha1(f.read()).hexdigest()


def put(path, data):
    with open(path, 'wb' if isinstance(data, (bytes, bytearray)) else 'w') as f:
        f.write(data)


def get(path):
    with open(path, 'rb') as f:
        return f.read()


def sectors(rng, count, size):
    """count sectors of random bytes that compress a little, each starting with its own number"""
    data = bytearray((rng.randbytes(64) * (count * size // 64 + 1))[:count * size])
    for n in range(count):
        data[n * size:n * size + 4] = n.to_bytes(4, 'little')
    return bytes(data)


def random_cd(rng, d):
    """writes a CD into d; returns its cue sheet's text and each track's (mode, bytes)"""
    count = rng.choice([1, 2, 2, 3, 3, 4, 6])
    single = count > 1 and rng.random() < .4
    first = ['MODE1/2352', 'MODE2/2352', 'MODE1/2048', 'AUDIO', 'MODE2/2336', 'MODE2/2048']
    later = ['AUDIO', 'AUDIO', 'AUDIO', 'MODE1/2352', 'MODE2/2352', 'MODE1/2048']
    modes = [rng.choice(first if n == 0 else later) for n in range(count)]
    if single and rng.random() < .7:  # one file usually has one sector size
        modes = [m if SECTOR[m] == 2352 else 'MODE1/2352' for m in modes]
    cue, tracks, blob, pos = '', [], b'', 0
    if single:
        cue += 'FILE "disc.bin" BINARY\n'
    for n, mode in enumerate(modes):
        size, length = SECTOR[mode], rng.randint(301, 420)
        index0 = rng.choice([0, 0, 150, 75, 37]) if n else 0
        pregap = 0 if index0 else rng.choice([0, 0, 0, 150, 33])
        postgap = rng.choice([0, 0, 0, 0, 150])
        data = sectors(rng, length, size)
        if single:
            base, blob, pos = pos, blob + data, pos + length
        else:
            base = 0
            data += bytes(rng.choice([0, 0, 0, 0, size // 2]))  # a file that ends inside a sector
            put('%s/t%02d.bin' % (d, n + 1), data)
            cue += 'FILE "t%02d.bin" BINARY\n' % (n + 1)
        tracks.append((mode, data))
        cue += '  TRACK %02d %s\n' % (n + 1, mode)
        if pregap:
            cue += '    PREGAP %s\n' % msf(pregap)
        if index0:
            cue += '    INDEX 00 %s\n' % msf(base)
        cue += '    INDEX 01 %s\n' % msf(base + index0)
        if rng.random() < .1:
            cue += '    INDEX 02 %s\n' % msf(base + index0 + 20)
        if postgap:
            cue += '    POSTGAP %s\n' % msf(postgap)
    if single:
        put(d + '/disc.bin', blob)
    put(d + '/disc.cue', cue)
    return cue, tracks


def check_cd(opt, rng, d):
    cue, tracks = random_cd(rng, d)
    old, _ = run(opt.old, 'createcd', '-i', d + '/disc.cue', '-o', d + '/old.chd', '-f')
    new, out = run(opt.engine, 'createcd', '-i', d + '/disc.cue', '-o', d + '/new.chd', '-f')
    if old and new:
        return []  # both refuse this sheet
    if old or new:
        return ['only one of the two refuses this sheet:\n' + cue + out[-300:]]
    if sha1(d + '/old.chd') != sha1(d + '/new.chd'):
        return ['another CHD than 0.289 makes:\n' + cue]
    code, out = run(opt.engine, 'extractcd', '-i', d + '/new.chd', '-o', d + '/x.cue', '--redump', '-f')
    if code:
        return ['extraction fails:\n' + cue + out[-300:]]
    back = sorted(f for f in os.listdir(d) if f.startswith('x') and f.endswith('.bin'))
    whole = [data[:len(data) // SECTOR[mode] * SECTOR[mode]] for mode, data in tracks]
    if [get(d + '/' + f) for f in back] != whole:
        return ['the extracted tracks are not the ones that went in:\n' + cue]
    return []


def random_gd(rng, d):
    """writes a GD-ROM into d as disc.gdi and disc.cue; returns the track starts"""
    high = rng.choice([1, 1, 2, 3, 4, 6])
    kinds = ['data', 'audio', 'data'] + ['audio'] * (high - 1)
    if high > 1 and rng.random() < .6:
        kinds[-1] = 'data'
    gdi, cue, starts, at = '%d\n' % len(kinds), 'REM SINGLE-DENSITY AREA\n', [], 0
    for n, kind in enumerate(kinds):
        length = rng.randint(300, 500)
        gap = 0 if n in (0, 2) else 225 if (n > 2 and n == len(kinds) - 1 and kind == 'data') else 150
        at = HIGH_DENSITY if n == 2 else at + gap
        data, name = sectors(rng, length, 2352), 'track%02d.%s' % (n + 1, 'bin' if kind == 'data' else 'raw')
        put(d + '/' + name, data)
        put('%s/c%02d.bin' % (d, n + 1), bytes(gap * 2352) + data)
        gdi += '%d %d %d 2352 %s 0\n' % (n + 1, at, 4 if kind == 'data' else 0, name)
        cue += 'REM HIGH-DENSITY AREA\n' if n == 2 else ''
        cue += 'FILE "c%02d.bin" BINARY\n  TRACK %02d %s\n' % (n + 1, n + 1, 'MODE1/2352' if kind == 'data' else 'AUDIO')
        cue += '    INDEX 00 00:00:00\n' if gap else ''
        cue += '    INDEX 01 %s\n' % msf(gap)
        starts.append(at)
        at += length
    put(d + '/disc.gdi', gdi)
    put(d + '/disc.cue', cue)
    return starts


def outputs(engine, chd, d):
    """what the engine gives of a GD-ROM's CHD: name -> the .gdi's text, each file's SHA-1, verify's checksums"""
    out = {}
    for name, extra in (('x.gdi', []), ('y.cue', []), ('z.cue', ['--redump'])):
        with tempfile.TemporaryDirectory(dir=d) as t:
            code, text = run(engine, 'extractcd', '-i', chd, '-o', t + '/' + name, *extra)
            out[name + ' exit code'] = code
            for f in os.listdir(t):
                out[f] = get(t + '/' + f) if f == 'x.gdi' else sha1(t + '/' + f)
    out['verify'] = re.findall(r'^Redump: .*', run(engine, 'verify', '-i', chd, '--redump')[1], re.M)
    return out


def check_gd(opt, rng, d):
    starts, bad = random_gd(rng, d), []
    for src in ('gdi', 'cue'):
        say = lambda what: bad.append('from .%s: %s (track starts %s)' % (src, what, starts))
        run(opt.old, 'createcd', '-i', d + '/disc.' + src, '-o', d + '/old.chd', '-f')
        run(opt.engine, 'createcd', '-i', d + '/disc.' + src, '-o', d + '/new.chd', '-f')
        made = sha1(d + '/old.chd')
        if not made or made != sha1(d + '/new.chd'):
            say('another CHD than 0.289 makes')
            continue
        want = outputs(opt.engine, d + '/new.chd', d)
        lines = want.get('x.gdi', b'').decode().split('\n')[1:-1]
        if [int(line.split()[1]) for line in lines] != starts:
            say('the extracted .gdi has the tracks elsewhere: %s' % lines)
        if not opt.newer:
            continue
        run(opt.newer, 'createcd', '-i', d + '/disc.' + src, '-o', d + '/newer.chd', '-f')
        got = outputs(opt.engine, d + '/newer.chd', d)
        differ = sorted(k for k in set(want) | set(got) if want.get(k) != got.get(k))
        if differ:
            say("MAME 0.290's CHD gives other output than 0.289's: %s" % ', '.join(differ))
        # the page's repair (rebuildChd in app/ui.js)
        run(opt.engine, 'extractcd', '-i', d + '/newer.chd', '-o', d + '/tmp.gdi', '-f')
        run(opt.engine, 'createcd', '-i', d + '/tmp.gdi', '-o', d + '/repaired.chd', '-f')
        if sha1(d + '/repaired.chd') != made:
            say("the repair of MAME 0.290's CHD is not the CHD 0.289 makes")
    return bad


def main():
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('kind', choices=['cd', 'gd'])
    p.add_argument('--seed', type=int, default=1)
    p.add_argument('--count', type=int, default=20)
    p.add_argument('--engine', default=root + '/build/chdman-native', help="Discpress's native engine (scripts/build-native.sh)")
    p.add_argument('--old', default=root + '/build/chdman-0.289', help='unmodified chdman 0.289 (scripts/build-upstream.sh)')
    p.add_argument('--newer', help="MAME 0.290's chdman (scripts/build-upstream.sh 0.290), for gd")
    opt = p.parse_args()
    for tool in filter(None, (opt.engine, opt.old, opt.newer)):
        if not os.access(tool, os.X_OK):
            sys.exit('not found: ' + tool)
    failed = 0
    for n in range(opt.count):
        with tempfile.TemporaryDirectory() as d:
            for problem in (check_cd if opt.kind == 'cd' else check_gd)(opt, random.Random('%s-%d-%d' % (opt.kind, opt.seed, n)), d):
                failed += 1
                print('%s layout %d of seed %d: %s' % (opt.kind, n, opt.seed, problem))
    print('%d %s layouts, %d problems' % (opt.count, opt.kind, failed))
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
