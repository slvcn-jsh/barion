const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { evaluateNativeReadiness } = require('../check-native-readiness');

test('evaluateNativeReadiness passes against repository native config and release scripts', () => {
  const root = path.resolve(__dirname, '../..');
  const result = evaluateNativeReadiness(root);
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
  assert.equal(result.appIdentity.iosBundleIdentifier, 'com.barion.medstudy');
  assert.equal(result.appIdentity.androidPackage, 'com.barion.medstudy');
  assert.ok(result.easProfiles.includes('production'));
  assert.ok(result.remainingExternalGates.includes('physical-device-smoke'));
});

test('evaluateNativeReadiness fails cleanly when bundle identifiers or scripts are missing', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'barion-native-ready-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'app.json'), JSON.stringify({ expo: { name: 'BARION' } }));
    fs.writeFileSync(path.join(tmpDir, 'eas.json'), JSON.stringify({ build: {} }));
    const result = evaluateNativeReadiness(tmpDir);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => e.includes('bundleIdentifier')));
    assert.ok(result.errors.some((e) => e.includes('android.package')));
    assert.ok(result.errors.some((e) => e.includes('eas.json')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
