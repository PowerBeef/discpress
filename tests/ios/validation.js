// devicectl moved the hardware, software, connection and state fields in Xcode 27.
export function selectDevice(devices, target) {
  const candidates = [];
  for (const d of devices) {
    const hardware = d.properties?.hardware ?? d.hardwareProperties;
    const connection = d.properties?.connection ?? d.connectionProperties;
    const state = d.properties?.state ?? d.deviceProperties;
    if (hardware?.reality !== 'physical' || !['iPhone', 'iPad'].includes(hardware.deviceType)) continue;
    if (!hardware.udid || connection?.pairingState !== 'paired' || state?.bootState !== 'booted') continue;
    if (target && ![state.name, hardware.udid, d.identifier].includes(target)) continue;
    const version = d.properties?.software?.osVersionNumber ?? d.deviceProperties?.osVersionNumber;
    const platform = hardware.deviceType === 'iPad' ? 'iPadOS' : 'iOS';
    const model = hardware.marketingName || hardware.deviceType;
    candidates.push({ id: hardware.udid, model, platform, version: version?.stringValue ?? version });
  }
  if (!candidates.length) throw Error('No matching physical iPhone or iPad. Check pairing, connection and IOS_DEVICE.');
  if (candidates.length > 1) throw Error('Multiple physical devices. Set IOS_DEVICE to a unique name or UDID.');
  return candidates[0];
}

export function checkTrace(rows, expected) {
  const errors = rows.filter(r => r.event === 'error');
  if (errors.length) throw Error('Device reported errors: ' + errors.map(r => r.value).join(', '));
  const times = {};
  for (const test of ['cd', 'dvd', 'queue']) {
    const events = rows.filter(r => r.test === test);
    const pages = events.filter(r => r.event === 'html');
    if (pages.length !== (test === 'dvd' ? 2 : 1) || pages.some(r => r.value !== expected.html)) {
      throw Error(`${test}: missing or different HTML on device`);
    }
    if (test === 'queue') continue;
    const downloads = events.filter(r => r.event === 'download');
    if (downloads.length !== 1 || downloads[0].value !== expected[test]) {
      throw Error(`${test}: native SHA-256 mismatch or missing download`);
    }
    const conversions = events.filter(r => r.event === 'conversionMs');
    if (conversions.length !== 1 || !(Number(conversions[0].value) > 0)) throw Error(`${test}: invalid conversion timing`);
    times[test] = Number(conversions[0].value);
    if (test === 'dvd' && !(events.indexOf(conversions[0]) < events.indexOf(pages[1]) &&
                            events.indexOf(pages[1]) < events.indexOf(downloads[0]))) {
      throw Error('Expected the DVD download after relaunch.');
    }
  }
  return times;
}
