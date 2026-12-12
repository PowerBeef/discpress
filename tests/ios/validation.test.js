import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkTrace, selectDevice } from './validation.js';

const phone = { properties: {
  hardware: { reality: 'physical', deviceType: 'iPhone', udid: 'phone', marketingName: 'Test phone' },
  connection: { pairingState: 'paired' },
  state: { name: 'My phone', bootState: 'booted' },
  software: { osVersionNumber: { stringValue: '27.2.1' } }
} };
const tablet = {
  hardwareProperties: { reality: 'physical', deviceType: 'iPad', udid: 'tablet' },
  connectionProperties: { pairingState: 'paired' },
  deviceProperties: { name: 'Tablet', bootState: 'booted', osVersionNumber: '18.5' }
};

test('physical selection excludes simulators and unpaired or ambiguous destinations', () => {
  const sim = structuredClone(phone);
  sim.properties.hardware.reality = 'simulated';
  const unpaired = structuredClone(phone);
  unpaired.properties.connection.pairingState = 'unpaired';
  assert.throws(() => selectDevice([sim, unpaired]), /No matching/);
  assert.throws(() => selectDevice([phone, tablet]), /Multiple/);
  assert.throws(() => selectDevice([phone], 'unknown'), /No matching/);
  assert.equal(selectDevice([sim, phone]).id, 'phone');
});

test('name and UDID selectors support both devicectl layouts', () => {
  const devices = [phone, tablet];
  assert.equal(selectDevice(devices, 'My phone').version, '27.2.1');
  assert.equal(selectDevice(devices, 'tablet').platform, 'iPadOS');
});

const hashes = { html: 'page', cd: 'cd-output', dvd: 'dvd-output' };
const trace = [
  ['cd', 'html', hashes.html], ['cd', 'conversionMs', '200'], ['cd', 'download', hashes.cd],
  ['dvd', 'html', hashes.html], ['dvd', 'conversionMs', '900'], ['dvd', 'html', hashes.html],
  ['dvd', 'download', hashes.dvd], ['queue', 'html', hashes.html]
].map(([test, event, value]) => ({ test, event, value }));

test('the same page must run every time and the DVD must download after relaunch', () => {
  assert.deepEqual(checkTrace(trace, hashes), { cd: 200, dvd: 900 });
  for (const row of trace) assert.throws(() => checkTrace(trace.filter(r => r !== row), hashes));
  const early = trace.slice();
  [early[5], early[6]] = [early[6], early[5]];
  assert.throws(() => checkTrace(early, hashes), /relaunch/);
});

test('a mismatched hash, duplicate download or page error fails the run', () => {
  for (const key of Object.keys(hashes)) assert.throws(() => checkTrace(trace, { ...hashes, [key]: 'wrong' }));
  assert.throws(() => checkTrace([...trace, trace[2]], hashes), /download/);
  assert.throws(() => checkTrace([...trace, { event: 'error', value: 'WebKit terminated' }], hashes), /WebKit/);
});
