const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  validateVercelConfig,
  validateRenderBlueprint,
  scanDistForLeakedSecrets,
  verifyLiveEndpoints,
} = require('../verify-production-deploy');
const { startVercelDistServer, parseWebUrlArg } = require('../verify-vercel-dist');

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

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'barion-render-'));
  try {
    const cleanRender = fs.readFileSync(path.join(root, 'render.yaml'), 'utf8');
    const taintedPath = path.join(tmpDir, 'render.yaml');
    fs.writeFileSync(taintedPath, `${cleanRender}\n# AQ.Ab8RN6L_ExampleTokenPayload12345`);
    assert.throws(() => validateRenderBlueprint(taintedPath, root), /literal API keys/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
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

test('verifyLiveEndpoints enforces gateway auth-check, quota 401, and clinical-vignettes CORS rejection', async () => {
  const routes = [];
  const passingFetch = async (url) => {
    routes.push(url);
    if (url.endsWith('/v1/health') || url.endsWith('/health')) {
      return { status: 200, headers: new Headers() };
    }
    if (url.endsWith('/v1/auth-check') || url.endsWith('/v1/quota') || url.endsWith('/v1/metrics') || url.endsWith('/v1/extract') || url.endsWith('/v1/extract-image')) {
      return { status: 401, headers: new Headers() };
    }
    if (url.endsWith('/v1/card-generation') || url.endsWith('/v1/clinical-vignettes') || (url.startsWith('https://gw.') && url.endsWith('/v1/extract-image'))) {
      return { status: 403, headers: new Headers() };
    }
    return {
      status: 200,
      headers: new Headers({
        'cross-origin-opener-policy': 'same-origin',
        'cross-origin-embedder-policy': 'credentialless',
      }),
    };
  };

  const results = await verifyLiveEndpoints(
    {
      webUrl: 'https://barion.vercel.app',
      gatewayUrl: 'https://gw.barion.example',
      ingestionUrl: 'https://ing.barion.example',
    },
    passingFetch,
  );
  assert.equal(results.length, 3);
  assert.ok(routes.includes('https://gw.barion.example/v1/quota'));
  assert.ok(routes.includes('https://gw.barion.example/v1/metrics'));
  assert.ok(routes.includes('https://gw.barion.example/v1/clinical-vignettes'));
  assert.ok(routes.includes('https://ing.barion.example/v1/extract-image'));

  await assert.rejects(
    () =>
      verifyLiveEndpoints(
        { ingestionUrl: 'https://ing.barion.example' },
        async (url) => ({
          status: url.endsWith('/health') || url.endsWith('/v1/extract-image') ? 200 : 401,
          headers: new Headers(),
        }),
      ),
    /\/v1\/extract-image/,
  );

  await assert.rejects(
    () =>
      verifyLiveEndpoints(
        { gatewayUrl: 'https://gw.barion.example' },
        async (url) => ({
          status: url.endsWith('/v1/quota') || url.endsWith('/v1/metrics')
            ? (url.endsWith('/v1/quota') ? 200 : 401)
            : url.endsWith('/v1/health') ? 200 : url.endsWith('/v1/auth-check') ? 401 : 403,
          headers: new Headers(),
        }),
      ),
    /\/v1\/quota/,
  );

  await assert.rejects(
    () =>
      verifyLiveEndpoints(
        { gatewayUrl: 'https://gw.barion.example' },
        async (url) => ({
          status: url.endsWith('/v1/metrics')
            ? 200
            : url.endsWith('/v1/health') ? 200 : url.endsWith('/v1/auth-check') || url.endsWith('/v1/quota') ? 401 : 403,
          headers: new Headers(),
        }),
      ),
    /\/v1\/metrics/,
  );
});

test('verify-vercel-dist parseWebUrlArg extracts normalized live URL and live-deploy-verify workflow runs Chromium check', () => {
  assert.equal(parseWebUrlArg(['--web-url', 'https://barion-study.vercel.app/']), 'https://barion-study.vercel.app');
  assert.equal(parseWebUrlArg([]), '');

  const workflow = fs.readFileSync(
    path.resolve(__dirname, '../../.github/workflows/live-deploy-verify.yml'),
    'utf8',
  );
  assert.match(workflow, /schedule:/);
  assert.match(workflow, /verify-production-deploy\.js/);
  assert.match(workflow, /verify-vercel-dist\.js --web-url/);

  const androidWorkflow = fs.readFileSync(
    path.resolve(__dirname, '../../.github/workflows/android-preview-build.yml'),
    'utf8',
  );
  assert.match(androidWorkflow, /native:readiness/);
  assert.match(androidWorkflow, /assembleDebug/);
  assert.match(androidWorkflow, /upload-artifact@v4/);
});
