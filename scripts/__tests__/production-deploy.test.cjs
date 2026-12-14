const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const {
  validateVercelConfig,
  validateVercelCsp,
  validateSecurityHeaders,
  validateRenderBlueprint,
  scanDistForLeakedSecrets,
  verifyLiveEndpoints,
} = require('../verify-production-deploy');
const { startVercelDistServer, parseWebUrlArg, verifyRoutesInBrowser } = require('../verify-vercel-dist');

const VALID_CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "script-src-attr 'none'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "worker-src 'self' blob:",
  "connect-src 'self' data: blob: https://tzikqkxzorpazvqhobwp.supabase.co https://barion.onrender.com",
].join('; ');

const VALID_SECURITY_HEADERS = {
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-embedder-policy': 'credentialless',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'content-security-policy': VALID_CSP,
};

test('vercel.json satisfies SQLite cross-origin isolation, strict CSP, security headers, and SPA rewrite requirements', () => {
  const root = path.resolve(__dirname, '../..');
  assert.equal(validateVercelConfig(path.join(root, 'vercel.json')), true);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'barion-vercel-'));
  try {
    const invalidPath = path.join(tmpDir, 'vercel.json');
    fs.writeFileSync(invalidPath, JSON.stringify({ outputDirectory: 'dist', headers: [], rewrites: [] }));
    assert.throws(() => validateVercelConfig(invalidPath), /exactly one header rule/);

    const missingCspPath = path.join(tmpDir, 'vercel-no-csp.json');
    fs.writeFileSync(missingCspPath, JSON.stringify({
      outputDirectory: 'dist',
      headers: [{
        source: '/(.*)',
        headers: [
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
          { key: 'Cross-Origin-Embedder-Policy', value: 'credentialless' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      }],
      rewrites: [{ source: '/(.*)', destination: '/index.html' }],
    }));
    assert.throws(() => validateVercelConfig(missingCspPath), /Content-Security-Policy/);

    const conflictingStaticPath = path.join(tmpDir, 'vercel-conflict.json');
    fs.writeFileSync(conflictingStaticPath, JSON.stringify({
      outputDirectory: 'dist',
      headers: [
        {
          source: '/(.*)',
          headers: Object.entries(VALID_SECURITY_HEADERS).map(([key, value]) => ({ key, value })),
        },
        {
          source: '/_expo/static/(.*)',
          headers: [{ key: 'Content-Security-Policy', value: "default-src *" }],
        },
      ],
      rewrites: [{ source: '/(.*)', destination: '/index.html' }],
    }));
    assert.throws(() => validateVercelConfig(conflictingStaticPath), /must not override security header/);

    const duplicateKeyPath = path.join(tmpDir, 'vercel-dup-key.json');
    fs.writeFileSync(duplicateKeyPath, JSON.stringify({
      outputDirectory: 'dist',
      headers: [{
        source: '/(.*)',
        headers: [
          ...Object.entries(VALID_SECURITY_HEADERS).map(([key, value]) => ({ key, value })),
          { key: 'x-frame-options', value: 'SAMEORIGIN' },
        ],
      }],
      rewrites: [{ source: '/(.*)', destination: '/index.html' }],
    }));
    assert.throws(() => validateVercelConfig(duplicateKeyPath), /duplicate header/);

    const missingXfoPath = path.join(tmpDir, 'vercel-no-xfo.json');
    const headersWithoutXfo = Object.entries(VALID_SECURITY_HEADERS)
      .filter(([key]) => key !== 'x-frame-options')
      .map(([key, value]) => ({ key, value }));
    fs.writeFileSync(missingXfoPath, JSON.stringify({
      outputDirectory: 'dist',
      headers: [{ source: '/(.*)', headers: headersWithoutXfo }],
      rewrites: [{ source: '/(.*)', destination: '/index.html' }],
    }));
    assert.throws(() => validateVercelConfig(missingXfoPath), /X-Frame-Options/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  assert.equal(validateVercelCsp(VALID_CSP), true);
  assert.equal(
    validateVercelCsp(VALID_CSP.replace("script-src 'self' 'wasm-unsafe-eval'", "SCRIPT-SRC 'SELF' 'WASM-UNSAFE-EVAL'")),
    true,
  );
  assert.throws(() => validateVercelCsp(`${VALID_CSP}; script-src 'self'`), /duplicate directive/);
  assert.throws(() => validateVercelCsp(`${VALID_CSP}; SCRIPT-SRC 'none'`), /duplicate directive/);
  assert.throws(() => validateVercelCsp(VALID_CSP.replace("'unsafe-inline'", "'UNSAFE-EVAL'")), /'unsafe-eval'/);
  assert.throws(() => validateVercelCsp(VALID_CSP.replace("script-src 'self'", "script-src 'self' 'UNSAFE-INLINE'")), /'unsafe-inline'/);
  assert.throws(() => validateVercelCsp(VALID_CSP.replace("script-src 'self' 'wasm-unsafe-eval'", "script-src 'self' 'wasm-unsafe-eval' https://cdn.example")), /must not allow https:\/\/cdn\.example/);
  assert.throws(() => validateVercelCsp(VALID_CSP.replace("worker-src 'self' blob:", "worker-src 'self' data:")), /blob:/);
  assert.throws(() => validateVercelCsp(VALID_CSP.replace("worker-src 'self' blob:", "worker-src 'self' blob: data:")), /must not allow data:/);
  assert.throws(() => validateVercelCsp(`${VALID_CSP}; script-src-elem 'self' 'unsafe-inline'`), /overriding directive script-src-elem/);
  assert.throws(() => validateVercelCsp(`${VALID_CSP}; child-src https://evil.example`), /overriding directive child-src/);
  assert.throws(() => validateVercelCsp(`${VALID_CSP}; frame-src https://evil.example`), /frame-src must include 'none'/);
  assert.throws(() => validateVercelCsp(`${VALID_CSP}; frame-src 'none' https://evil.example`), /frame-src must not allow/);
  assert.throws(() => validateVercelCsp(VALID_CSP.replace('https://tzikqkxzorpazvqhobwp.supabase.co', 'https://*.supabase.co')), /exact https:\/\/<project-ref>\.supabase\.co origin/);
  assert.throws(() => validateVercelCsp(`${VALID_CSP} https://barion-ai-gateway.onrender.com`), /must not allow https:\/\/barion-ai-gateway\.onrender\.com/);
  assert.throws(() => validateVercelCsp(`${VALID_CSP} https://*.onrender.com`), /must not allow https:\/\/\*\.onrender\.com/);
  assert.throws(() => validateVercelCsp(`${VALID_CSP} *`), /\*/);
  assert.throws(() => validateSecurityHeaders({ ...VALID_SECURITY_HEADERS, 'referrer-policy': 'unsafe-url' }, 'probe'), /Referrer-Policy/);
  assert.throws(() => validateSecurityHeaders({ ...VALID_SECURITY_HEADERS, 'permissions-policy': 'camera=(self), microphone=(), geolocation=()' }, 'probe'), /Permissions-Policy/);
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
    assert.match(home.headers.get('content-security-policy') || '', /script-src 'self' 'wasm-unsafe-eval'/);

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
      headers: new Headers(VALID_SECURITY_HEADERS),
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
        { webUrl: 'https://barion.vercel.app' },
        async () => ({
          status: 200,
          headers: new Headers({
            'cross-origin-opener-policy': 'same-origin',
            'cross-origin-embedder-policy': 'credentialless',
            'x-content-type-options': 'nosniff',
            'x-frame-options': 'DENY',
            'referrer-policy': 'strict-origin-when-cross-origin',
            'permissions-policy': 'camera=(), microphone=(), geolocation=()',
          }),
        }),
      ),
    /Content-Security-Policy/,
  );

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

function startFixtureServer(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

test('verifyRoutesInBrowser fails on missing CSP header and retains earlier-route CSP violations across navigation', async () => {
  const missingHeaderServer = await startFixtureServer((req, res) => {
    const { 'content-security-policy': _omitted, ...headersWithoutCsp } = VALID_SECURITY_HEADERS;
    res.writeHead(200, { ...headersWithoutCsp, 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><body><main>Barion</main></body></html>');
  });
  try {
    await assert.rejects(
      () => verifyRoutesInBrowser(missingHeaderServer.url, { checks: [{ route: '/', expectedText: 'Barion' }] }),
      /Content-Security-Policy/,
    );
  } finally {
    await missingHeaderServer.close();
  }

  const earlierViolationServer = await startFixtureServer((req, res) => {
    res.writeHead(200, { ...VALID_SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8' });
    if (req.url === '/') {
      res.end('<!doctype html><html><body><main>Barion</main><script>window.__blockedInline = true;</script></body></html>');
      return;
    }
    res.end('<!doctype html><html><body><main>Clean Route</main></body></html>');
  });
  try {
    await assert.rejects(
      () => verifyRoutesInBrowser(earlierViolationServer.url, {
        checks: [
          { route: '/', expectedText: 'Barion' },
          { route: '/clean', expectedText: 'Clean Route' },
        ],
      }),
      /Unexpected CSP violations across routes/,
    );
  } finally {
    await earlierViolationServer.close();
  }
});
