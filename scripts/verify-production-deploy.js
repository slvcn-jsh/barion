const fs = require('node:fs');
const path = require('node:path');
const { readEnvValue } = require('./development-env');

function validateVercelConfig(configPath) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (error) {
    throw new Error(`Unable to parse Vercel config: ${error.message}`, { cause: error });
  }
  if (!raw || raw.outputDirectory !== 'dist') {
    throw new Error('vercel.json outputDirectory must be "dist".');
  }
  const headerRules = Array.isArray(raw.headers) ? raw.headers : [];
  const rootRule = headerRules.find((rule) => rule && rule.source === '/(.*)');
  const headerMap = new Map(
    (Array.isArray(rootRule?.headers) ? rootRule.headers : []).map((entry) => [
      String(entry.key || '').toLowerCase(),
      String(entry.value || '').toLowerCase(),
    ]),
  );
  if (headerMap.get('cross-origin-opener-policy') !== 'same-origin') {
    throw new Error('vercel.json must set Cross-Origin-Opener-Policy: same-origin for SQLite Web.');
  }
  if (headerMap.get('cross-origin-embedder-policy') !== 'credentialless') {
    throw new Error('vercel.json must set Cross-Origin-Embedder-Policy: credentialless for SQLite Web.');
  }
  if (headerMap.get('x-content-type-options') !== 'nosniff') {
    throw new Error('vercel.json must set X-Content-Type-Options: nosniff.');
  }
  const rewrites = Array.isArray(raw.rewrites) ? raw.rewrites : [];
  if (!rewrites.some((rule) => rule && rule.destination === '/index.html')) {
    throw new Error('vercel.json must include an SPA rewrite to /index.html.');
  }
  return true;
}

function validateRenderBlueprint(renderPath, repoRoot = path.dirname(renderPath)) {
  const text = fs.readFileSync(renderPath, 'utf8');
  const requiredFragments = [
    'barion-ai-gateway',
    'barion-ingestion-api',
    './services/ai_gateway/Dockerfile',
    './services/ingestion_api/Dockerfile',
    'dockerContext: .',
    '/v1/health',
    '/health',
    'BARION_AI_AUTH_MODE',
    'BARION_INGESTION_AUTH_MODE',
    'value: production',
    'value: supabase',
  ];
  for (const fragment of requiredFragments) {
    if (!text.includes(fragment)) {
      throw new Error(`render.yaml is missing required configuration: ${fragment}`);
    }
  }
  if (/AIza[0-9A-Za-z_-]{20,}|\bAQ\.[0-9A-Za-z._-]{20,}/.test(text)) {
    throw new Error('render.yaml must not contain literal API keys.');
  }
  for (const dockerfile of ['services/ai_gateway/Dockerfile', 'services/ingestion_api/Dockerfile']) {
    const fullDockerfile = path.join(repoRoot, dockerfile);
    if (!fs.existsSync(fullDockerfile)) {
      throw new Error(`Missing container definition: ${dockerfile}`);
    }
    const dockerText = fs.readFileSync(fullDockerfile, 'utf8');
    for (const token of ['USER 10001:10001', 'HEALTHCHECK', '${PORT:-8080}']) {
      if (!dockerText.includes(token)) {
        throw new Error(`${dockerfile} is missing required hardening directive: ${token}`);
      }
    }
  }
  return true;
}

function collectBundleFiles(dirPath) {
  const files = [];
  if (!fs.existsSync(dirPath)) return files;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectBundleFiles(full));
    } else if (/\.(?:js|mjs|cjs|html|json|css)$/i.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

function scanDistForLeakedSecrets(distDir, secretMap) {
  const candidates = Object.entries(secretMap).filter(
    ([, value]) => typeof value === 'string' && value.trim().length >= 6,
  );
  const files = collectBundleFiles(distDir);
  const leakedKeys = new Set();
  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    for (const [keyName, secretValue] of candidates) {
      if (content.includes(secretValue.trim())) {
        leakedKeys.add(keyName);
      }
    }
  }
  return { fileCount: files.length, leakedKeys: [...leakedKeys] };
}

async function fetchWithRetry(fetchImpl, url, init, retries = 0, delayMs = 3000) {
  let attempt = 0;
  while (true) {
    try {
      const response = await fetchImpl(url, init);
      if (response.status >= 502 && response.status <= 504 && attempt < retries) {
        attempt += 1;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      return response;
    } catch (error) {
      if (attempt >= retries) throw error;
      attempt += 1;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

async function verifyLiveEndpoints({ webUrl, gatewayUrl, ingestionUrl, retries = 0 }, fetchImpl = fetch) {
  const checks = [];
  if (webUrl) {
    const cleanWeb = webUrl.replace(/\/$/, '');
    for (const route of ['/', '/analytics']) {
      const response = await fetchWithRetry(fetchImpl, `${cleanWeb}${route}`, undefined, retries);
      if (response.status !== 200) {
        throw new Error(`Web route ${route} returned HTTP ${response.status}`);
      }
      const coop = (response.headers.get('cross-origin-opener-policy') || '').toLowerCase();
      const coep = (response.headers.get('cross-origin-embedder-policy') || '').toLowerCase();
      if (coop !== 'same-origin' || coep !== 'credentialless') {
        throw new Error(`Web route ${route} is missing COOP/COEP SQLite isolation headers.`);
      }
    }
    checks.push({ check: 'web-isolation', status: 'pass' });
  }

  if (gatewayUrl) {
    const cleanGateway = gatewayUrl.replace(/\/$/, '');
    const health = await fetchWithRetry(fetchImpl, `${cleanGateway}/v1/health`, undefined, retries);
    if (health.status !== 200) throw new Error(`Gateway /v1/health returned HTTP ${health.status}`);
    const unauth = await fetchImpl(`${cleanGateway}/v1/auth-check`);
    if (unauth.status !== 401) throw new Error(`Gateway /v1/auth-check must reject unsigned requests with 401 (got ${unauth.status})`);
    const quotaUnauth = await fetchImpl(`${cleanGateway}/v1/quota`);
    if (quotaUnauth.status !== 401) throw new Error(`Gateway /v1/quota must reject unsigned requests with 401 (got ${quotaUnauth.status})`);
    const metricsUnauth = await fetchImpl(`${cleanGateway}/v1/metrics`);
    if (metricsUnauth.status !== 401) throw new Error(`Gateway /v1/metrics must reject unsigned requests with 401 (got ${metricsUnauth.status})`);
    const imageUnauth = await fetchImpl(`${cleanGateway}/v1/extract-image`, { method: 'POST' });
    if (imageUnauth.status === 200) throw new Error('Gateway /v1/extract-image accepted an unauthenticated request.');
    for (const protectedRoute of ['/v1/card-generation', '/v1/clinical-vignettes', '/v1/extract-image']) {
      const corsCheck = await fetchImpl(`${cleanGateway}${protectedRoute}`, {
        method: 'POST',
        headers: { Origin: 'https://untrusted-origin.example', 'Content-Type': 'application/json' },
        body: '{}',
      });
      const allowOrigin = corsCheck.headers.get('access-control-allow-origin');
      if (allowOrigin === '*' || allowOrigin === 'https://untrusted-origin.example' || corsCheck.status === 200) {
        throw new Error(`Gateway failed untrusted CORS origin rejection on ${protectedRoute}.`);
      }
    }
    checks.push({ check: 'gateway-security', status: 'pass' });
  }

  if (ingestionUrl) {
    const cleanIngestion = ingestionUrl.replace(/\/$/, '');
    const health = await fetchWithRetry(fetchImpl, `${cleanIngestion}/health`, undefined, retries);
    if (health.status !== 200) throw new Error(`Ingestion /health returned HTTP ${health.status}`);
    for (const protectedRoute of ['/v1/extract', '/v1/extract-image']) {
      const unauth = await fetchImpl(`${cleanIngestion}${protectedRoute}`, { method: 'POST' });
      if (unauth.status === 200) throw new Error(`Ingestion ${protectedRoute} accepted an unauthenticated request.`);
    }
    checks.push({ check: 'ingestion-security', status: 'pass' });
  }

  return checks;
}

function parseCliArgs(argv) {
  const args = { retries: 2 };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === '--web-url' && value) { args.webUrl = value; i += 1; }
    else if (flag === '--gateway-url' && value) { args.gatewayUrl = value; i += 1; }
    else if (flag === '--ingestion-url' && value) { args.ingestionUrl = value; i += 1; }
    else if (flag === '--dist-dir' && value) { args.distDir = value; i += 1; }
    else if (flag === '--retries' && value) {
      const parsed = Number.parseInt(value, 10);
      if (Number.isFinite(parsed) && parsed >= 0) args.retries = parsed;
      i += 1;
    }
  }
  return args;
}

async function main() {
  const root = process.cwd();
  const options = parseCliArgs(process.argv.slice(2));
  validateVercelConfig(path.join(root, 'vercel.json'));
  validateRenderBlueprint(path.join(root, 'render.yaml'), root);

  const distDir = path.resolve(root, options.distDir || 'dist');
  let distSummary = { fileCount: 0, leakedKeys: [], scanned: false };
  if (fs.existsSync(distDir)) {
    const clientEnv = path.join(root, '.env');
    const serverEnv = path.join(root, 'services', 'ai_gateway', '.env');
    const scan = scanDistForLeakedSecrets(distDir, {
      EXPO_PUBLIC_BARION_AI_GATEWAY_TOKEN: readEnvValue(clientEnv, 'EXPO_PUBLIC_BARION_AI_GATEWAY_TOKEN'),
      BARION_AI_GATEWAY_AUTH_TOKEN: readEnvValue(serverEnv, 'BARION_AI_GATEWAY_AUTH_TOKEN'),
      GEMINI_API_KEY: readEnvValue(serverEnv, 'GEMINI_API_KEY'),
    });
    if (scan.leakedKeys.length) {
      throw new Error(`Exported web bundle leaked private keys: ${scan.leakedKeys.join(', ')}`);
    }
    distSummary = { ...scan, scanned: true };
  }

  const liveChecks = await verifyLiveEndpoints(options);
  console.log(JSON.stringify({ ok: true, vercelConfig: 'valid', renderBlueprint: 'valid', distSummary, liveChecks }));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`[Barion deploy verify] ${error.message}`);
    process.exit(1);
  });
}

module.exports = {
  validateVercelConfig,
  validateRenderBlueprint,
  scanDistForLeakedSecrets,
  verifyLiveEndpoints,
};
