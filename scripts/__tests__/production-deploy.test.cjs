const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  validateVercelConfig,
  validateRenderBlueprint,
  scanDistForLeakedSecrets,
} = require('../verify-production-deploy');
const { startVercelDistServer } = require('../verify-vercel-dist');

test('vercel.json satisfies SQLite cross-origin isolation and SPA rewrite requirements', () => {
  const root = path.resolve(__dirname, '../..');
  assert.equal(validateVercelConfig(path.join(root, 'vercel.json')), true);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'barion-vercel-'));
  try {
    const invalidPath = path.join(tmpDir, 'vercel.json');
    fs.writeFileSync(invalidPath, JSON.stringify({ outputDirectory: 'dist', headers: [], rewrites: [] }));
    assert.throws(() => validateVercelConfig(invalidPath), /Cross-Origin-Opener-Policy/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('render.yaml declares root-context Dockerfiles for gateway and ingestion services without literal secrets', () => {
  const root = path.resolve(__dirname, '../..');
  assert.equal(validateRenderBlueprint(path.join(root, 'render.yaml'), root), true);
});

test('scanDistForLeakedSecrets detects configured secret strings in exported artifacts', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'barion-dist-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'index.html'), '<html>ok</html>');
    const clean = scanDistForLeakedSecrets(tmpDir, { GEMINI_API_KEY: 'super-secret-value-123' });
    assert.deepEqual(clean.leakedKeys, []);

    fs.writeFileSync(path.join(tmpDir, 'bundle.js'), 'const leak = "super-secret-value-123";');
    const tainted = scanDistForLeakedSecrets(tmpDir, { GEMINI_API_KEY: 'super-secret-value-123' });
    assert.deepEqual(tainted.leakedKeys, ['GEMINI_API_KEY']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('startVercelDistServer applies vercel.json COOP/COEP headers, SPA fallback, and 404 on missing assets', async () => {
  const root = path.resolve(__dirname, '../..');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'barion-vercel-dist-'));
  let handle;
  try {
    fs.writeFileSync(path.join(tmpDir, 'index.html'), '<!doctype html><html><body>Barion</body></html>');
    handle = await startVercelDistServer(tmpDir, path.join(root, 'vercel.json'));

    const home = await fetch(`${handle.url}/`);
    assert.equal(home.status, 200);
    assert.equal(home.headers.get('cross-origin-opener-policy'), 'same-origin');
    assert.equal(home.headers.get('cross-origin-embedder-policy'), 'credentialless');
    assert.equal(home.headers.get('x-content-type-options'), 'nosniff');

    const spaRoute = await fetch(`${handle.url}/analytics`);
    assert.equal(spaRoute.status, 200);
    assert.match(await spaRoute.text(), /Barion/);

    const missingAsset = await fetch(`${handle.url}/_expo/static/missing.js`);
    assert.equal(missingAsset.status, 404);
  } finally {
    if (handle) await handle.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
