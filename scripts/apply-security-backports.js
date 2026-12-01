const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const ORIGINAL_SHA256 = '3b8ba0a765e1089d11bba9a919d0d8789ecd9a6833ea078d8d9114e1db093863';
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function backportFiles(root = path.resolve(__dirname, '..')) {
  const directory = path.join(root, 'node_modules', 'decode-uri-component');
  const metadata = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
  if (metadata.version !== '0.2.2') throw new Error('URI decoder dependency changed. Review and retire or update its documented compatibility backport.');
  return { target: path.join(directory, 'index.js'), replacement: fs.readFileSync(path.join(root, 'patches', 'decode-uri-component-0.5.1.cjs')) };
}

function isSecurityBackportApplied(root) {
  try {
    const { target, replacement } = backportFiles(root);
    return sha256(fs.readFileSync(target)) === sha256(replacement);
  } catch {
    return false;
  }
}

/** Apply reviewed upstream security fixes, refusing unexpected dependency bytes. */
function applySecurityBackport(root) {
  const { target, replacement } = backportFiles(root);
  const currentHash = sha256(fs.readFileSync(target));
  if (currentHash === sha256(replacement)) return;
  if (currentHash !== ORIGINAL_SHA256) throw new Error('URI decoder source differs from reviewed upstream bytes. Refusing to overwrite it.');
  fs.writeFileSync(target, replacement);
}

module.exports = { applySecurityBackport, isSecurityBackportApplied };
if (require.main === module) {
  try {
    applySecurityBackport();
    console.log('Applied verified upstream URI-decoding security backport for Expo Router 57.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
