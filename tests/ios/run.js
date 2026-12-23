// Physical iOS only. Never fall back to a simulator or a hosted copy of the app.
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { selectDevice, checkTrace } from './validation.js';
import { CACHE, ROOT, TESTS, pythonBin } from '../support/paths.js';
import { APP_CHDMAN_VERSION, chdman, engineChdman, info, nativeChdman, sameVersion } from '../support/native.js';

const cache = path.join(CACHE, 'ios');
const html = path.join(ROOT, 'dist/discpress.html');
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const exec = (cmd, args, cwd = ROOT) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });

function deviceCtl(...args) {
  return JSON.parse(execFileSync('xcrun', ['devicectl', ...args, '--timeout', '30', '--json-output', '-'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })).result;
}

function destination() {
  const teamFile = path.join(cache, 'team');
  const team = process.env.IOS_TEAM || (fs.existsSync(teamFile) && fs.readFileSync(teamFile, 'utf8').trim());
  if (!/^[A-Z0-9]{10}$/.test(team)) throw Error('Set IOS_TEAM to your Apple development team ID. See tests/ios/README.md.');
  const device = selectDevice(deviceCtl('list', 'devices').devices, process.env.IOS_DEVICE);
  console.log(`Physical device: ${device.model}, ${device.platform} ${device.version}`);
  return { ...device, team };
}

function prepare(project) {
  exec('./scripts/check-dist.sh', []);
  if (!sameVersion()) throw Error(`Need native chdman ${APP_CHDMAN_VERSION}. Run ./scripts/build-upstream.sh first.`);
  console.log(`Reference: ${nativeChdman().bin} ${nativeChdman().version}`);
  const engine = engineChdman();
  if (!engine) throw Error('Build a current native engine with ./scripts/build-native.sh for Automatic compression.');
  const input = path.join(cache, 'fixtures');
  // Don't resize the benchmark suite's fixtures or invalidate Playwright's cache.
  exec(pythonBin(), ['tests/fixtures/make_fixtures.py', '--out', input, '--bench', '--cd-mb', '64', '--dvd-mb', '128']);
  const bundle = path.join(project, 'Fixtures');
  fs.mkdirSync(bundle, { recursive: true });
  for (const file of ['Host.swift', 'Checks.swift', 'project.yml']) {
    fs.copyFileSync(path.join(TESTS, 'ios', file), path.join(project, file));
  }
  fs.copyFileSync(html, path.join(bundle, 'discpress.html'));
  for (const file of ['twine.cue', 'twine.bin', 'ax101.cue', 'bench-dvd.iso']) {
    fs.copyFileSync(path.join(input, file), path.join(bundle, file));
  }
  const cue = fs.readFileSync(path.join(bundle, 'twine.cue'), 'utf8');
  fs.writeFileSync(path.join(bundle, 'copy.cue'), cue.replace('twine.bin', 'copy.bin'));
  fs.copyFileSync(path.join(bundle, 'twine.bin'), path.join(bundle, 'copy.bin'));
  const hashes = { html: sha(html) };
  for (const [kind, file] of [['cd', 'twine.cue'], ['dvd', 'bench-dvd.iso']]) {
    const output = path.join(project, kind + '.chd');
    // Both fixtures are identified PlayStation games. Exercise the real default.
    const reference = path.join(project, kind + '-reference.chd');
    chdman(['create' + kind, '-i', file, '-o', reference], { cwd: bundle });
    exec(engine, ['create' + kind, '-i', file, '-o', output, '--codecplan', '--libdeflate'], bundle);
    chdman(['verify', '-i', output]);
    const balanced = info(output), stock = info(reference);
    if (!balanced.sha1 || !balanced.dataSha1 || balanced.sha1 !== stock.sha1 || balanced.dataSha1 !== stock.dataSha1)
      throw Error('Automatic compression differs from the reference disc checksums for ' + file);
    hashes[kind] = sha(output);
  }
  exec('xcodegen', ['generate'], project);
  return hashes;
}

async function xcode(project, results, app, device) {
  const args = ['-scheme', 'DiscpressDevice', '-derivedDataPath', 'Derived', 'DISCPRESS_TEST_ID=' + app,
    '-destination', device ? 'platform=iOS,id=' + device.id : 'generic/platform=iOS',
    '-resultBundlePath', path.join(results, 'Tests.xcresult'), '-parallel-testing-enabled', 'NO',
    '-collect-test-diagnostics', 'never', ...(device ? ['DEVELOPMENT_TEAM=' + device.team, 'test']
      : ['CODE_SIGNING_ALLOWED=NO', 'build-for-testing'])];
  const log = fs.openSync(path.join(results, 'xcodebuild.log'), 'w');
  try {
    const child = spawn('xcodebuild', args, { cwd: project, stdio: ['ignore', log, log] });
    const stop = () => child.kill('SIGINT');
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    try {
      const [code] = await once(child, 'exit');
      if (code !== 0) throw Error('Xcode failed. See xcodebuild.log in the results directory.');
    } finally {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
    }
  } finally {
    fs.closeSync(log);
  }
}

function installed(id, app) {
  return deviceCtl('device', 'info', 'apps', '--device', id, '--filter', `bundleIdentifier BEGINSWITH '${app}'`)
    .apps.map(a => a.bundleIdentifier);
}

function cleanup(id, app) {
  const present = installed(id, app);
  for (const bundle of [app + '.tests.xctrunner', app]) {
    if (present.includes(bundle)) {
      try { exec('xcrun', ['devicectl', 'device', 'uninstall', 'app', '--device', id, bundle, '--timeout', '30']); }
      catch { console.warn(`Removal failed for ${bundle}`); }
    }
  }
  const left = installed(id, app);
  if (left.length) throw Error('Still installed: ' + left.join(', '));
  console.log('Confirmed both temporary bundles are absent.');
}

async function main() {
  const { values } = parseArgs({ options: { 'build-only': { type: 'boolean' }, help: { type: 'boolean' } } });
  if (values.help) {
    console.log('npm --prefix tests run test:ios [-- --build-only]\nPhysical iOS via XCUITest. Set IOS_TEAM and optionally IOS_DEVICE. See tests/ios/README.md.');
    return;
  }
  if (process.platform !== 'darwin') throw Error('Physical iOS tests need a Mac with Xcode and XcodeGen.');
  const device = values['build-only'] ? null : destination();
  fs.mkdirSync(cache, { recursive: true });
  const results = fs.mkdtempSync(path.join(cache, 'run-'));
  const project = path.join(results, 'project');
  const app = 'local.discpress.devicecheck.r' + randomBytes(6).toString('hex');
  console.log('Local results:', results);
  try {
    const hashes = prepare(project);
    fs.writeFileSync(path.join(results, 'expected.json'), JSON.stringify(hashes, null, 2) + '\n');
    if (device) {
      if (installed(device.id, app).length) throw Error('Test bundle ID already in use.');
      console.log('Starting XCUITest:', app);
    }
    const trace = path.join(results, 'trace.jsonl');
    try {
      await xcode(project, results, app, device);
      const bundled = path.join(project, 'Derived/Build/Products/Debug-iphoneos/DiscpressDevice.app/Fixtures/discpress.html');
      if (sha(bundled) !== hashes.html) throw Error('Bundled page differs from dist.');
      console.log('Bundled HTML SHA-256:', hashes.html);
      if (device) {
        exec('xcrun', ['devicectl', 'device', 'copy', 'from', '--device', device.id,
          '--domain-type', 'appDataContainer', '--domain-identifier', app, '--timeout', '30',
          '--source', 'Documents/trace.jsonl', '--destination', trace]);
      }
    } finally {
      if (device) cleanup(device.id, app);
    }
    if (device) {
      const rows = fs.readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const conversionMs = checkTrace(rows, hashes);
      const { model, platform, version } = device;
      const summary = { model, platform, version, hashes, conversionMs };
      fs.writeFileSync(path.join(results, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
      for (const [test, ms] of Object.entries(conversionMs)) {
        console.log(`${test}: ${ms} ms, SHA-256 matches native ${hashes[test]}`);
      }
      exec('xcrun', ['xcresulttool', 'export', 'attachments', '--path', path.join(results, 'Tests.xcresult'),
        '--output-path', path.join(results, 'screens')]);
      console.log('Physical CD, DVD recovery and mixed queue checks passed.');
    } else {
      console.log('Unsigned test build passed. No device was used.');
    }
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
