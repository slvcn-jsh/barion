const fs = require('node:fs');
const path = require('node:path');

const REQUIRED_EAS_PROFILES = ['preview-apk', 'development-simulator', 'production'];
const REQUIRED_NATIVE_FILES = [
  'services/ingestion_api/Dockerfile',
  'scripts/build-native-release.ps1',
  'scripts/verify-native-release.ps1',
  'scripts/run-native-study-smoke.ps1',
];

function readJsonFile(filePath, errors, label) {
  if (!fs.existsSync(filePath)) {
    errors.push(`Missing ${label}: ${path.basename(filePath)}`);
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    errors.push(`Invalid JSON in ${label}: ${error.message}`);
    return null;
  }
}

function evaluateNativeReadiness(repoRoot = process.cwd()) {
  const errors = [];
  const appConfig = readJsonFile(path.join(repoRoot, 'app.json'), errors, 'app.json');
  const easConfig = readJsonFile(path.join(repoRoot, 'eas.json'), errors, 'eas.json');

  const expo = appConfig?.expo || {};
  const iosBundleId = expo.ios?.bundleIdentifier || '';
  const androidPackage = expo.android?.package || '';
  if (!expo.name || !expo.scheme) {
    errors.push('app.json expo.name and expo.scheme are required.');
  }
  if (!iosBundleId) {
    errors.push('app.json expo.ios.bundleIdentifier is required.');
  }
  if (!androidPackage) {
    errors.push('app.json expo.android.package is required.');
  }

  const easProfiles = Object.keys(easConfig?.build || {});
  for (const profile of REQUIRED_EAS_PROFILES) {
    if (!easProfiles.includes(profile)) {
      errors.push(`eas.json is missing required build profile: ${profile}`);
    }
  }

  const filesPresent = {};
  for (const relPath of REQUIRED_NATIVE_FILES) {
    const exists = fs.existsSync(path.join(repoRoot, relPath));
    filesPresent[relPath] = exists;
    if (!exists) {
      errors.push(`Missing required native release asset: ${relPath}`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    appIdentity: {
      name: expo.name || null,
      scheme: expo.scheme || null,
      version: expo.version || null,
      iosBundleIdentifier: iosBundleId || null,
      androidPackage: androidPackage || null,
    },
    easProfiles,
    filesPresent,
    remainingExternalGates: [
      'physical-device-smoke',
      'store-signing-credentials',
      'screen-reader-acceptance',
    ],
  };
}

if (require.main === module) {
  const report = evaluateNativeReadiness(process.cwd());
  console.log(JSON.stringify(report));
  if (!report.ok) process.exitCode = 1;
}

module.exports = { evaluateNativeReadiness };
