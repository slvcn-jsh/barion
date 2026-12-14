const fs = require('node:fs');
const path = require('node:path');
const { readEnvValue } = require('./development-env');

const EXACT_SUPABASE_ORIGIN_PATTERN = /^https:\/\/[a-z0-9][a-z0-9-]*\.supabase\.co$/;
const TRUSTED_RENDER_ORIGIN = 'https://barion.onrender.com';
const FORBIDDEN_CSP_DIRECTIVE_OVERRIDES = new Set([
  'script-src-elem',
  'child-src',
  'style-src-elem',
  'style-src-attr',
]);
const SECURITY_HEADER_NAMES = new Set([
  'content-security-policy',
  'content-security-policy-report-only',
  'cross-origin-opener-policy',
  'cross-origin-embedder-policy',
  'x-content-type-options',
  'x-frame-options',
  'referrer-policy',
  'permissions-policy',
]);

function normalizeCspToken(rawToken) {
  const token = String(rawToken || '').trim();
  if (!token) return '';
  if (/^'(?:nonce|sha256|sha384|sha512)-/i.test(token)) {
    return token;
  }
  if (/^'[^']*'$/.test(token)) {
    return token.toLowerCase();
  }
  if (/^[a-z][a-z0-9+.-]*:$/i.test(token)) {
    return token.toLowerCase();
  }
  const schemeMatch = token.match(/^([a-z][a-z0-9+.-]*):\/\/([^/?#]+)(.*)$/i);
  if (schemeMatch) {
    return `${schemeMatch[1].toLowerCase()}://${schemeMatch[2].toLowerCase()}${schemeMatch[3]}`;
  }
  if (/^[\w.*-]+$/i.test(token) && token.includes('.')) {
    return token.toLowerCase();
  }
  return token;
}

function parseCspDirectives(cspValue) {
  const directives = new Map();
  for (const segment of String(cspValue || '').split(';')) {
    const trimmed = segment.trim();
    if (!trimmed) continue;
    const tokens = trimmed.split(/\s+/);
    const name = tokens[0].toLowerCase();
    if (directives.has(name)) {
      throw new Error(`Content-Security-Policy must not contain duplicate directive ${name}.`);
    }
    const normalizedValues = tokens.slice(1).map(normalizeCspToken).filter(Boolean);
    if (!normalizedValues.length) {
      throw new Error(`Content-Security-Policy directive ${name} must specify source expressions.`);
    }
    directives.set(name, normalizedValues);
  }
  return directives;
}

function assertExactDirectiveSet(directives, name, expectedTokens, contextLabel) {
  const values = directives.get(name);
  if (!values || !values.length) {
    throw new Error(`${contextLabel} Content-Security-Policy must define ${name}.`);
  }
  const actualSet = new Set(values);
  for (const expected of expectedTokens) {
    if (!actualSet.has(expected)) {
      throw new Error(`${contextLabel} Content-Security-Policy ${name} must include ${expected}.`);
    }
  }
  for (const actual of actualSet) {
    if (!expectedTokens.has(actual)) {
      throw new Error(`${contextLabel} Content-Security-Policy ${name} must not allow ${actual}.`);
    }
  }
  return values;
}

function assertBoundedDirectiveSubset(directives, name, requiredTokens, allowedTokens, contextLabel) {
  const values = directives.get(name);
  if (!values || !values.length) {
    throw new Error(`${contextLabel} Content-Security-Policy must define ${name}.`);
  }
  const actualSet = new Set(values);
  for (const required of requiredTokens) {
    if (!actualSet.has(required)) {
      throw new Error(`${contextLabel} Content-Security-Policy ${name} must include ${required}.`);
    }
  }
  for (const actual of actualSet) {
    if (!allowedTokens.has(actual)) {
      throw new Error(`${contextLabel} Content-Security-Policy ${name} must not allow ${actual}.`);
    }
  }
  return values;
}

function extractTrustedSupabaseOriginFromCsp(cspHeaderValue) {
  const directives = parseCspDirectives(cspHeaderValue);
  const connectValues = directives.get('connect-src') || [];
  const matches = connectValues.filter((token) => EXACT_SUPABASE_ORIGIN_PATTERN.test(token));
  if (matches.length !== 1) {
    throw new Error('Content-Security-Policy connect-src must contain exactly one exact https://<project-ref>.supabase.co origin.');
  }
  return matches[0];
}

function validateVercelCsp(cspHeaderValue, options = {}) {
  const contextLabel = options.contextLabel || 'vercel.json';
  if (!cspHeaderValue || typeof cspHeaderValue !== 'string' || !cspHeaderValue.trim()) {
    throw new Error(`${contextLabel} must set a non-empty Content-Security-Policy header.`);
  }
  const directives = parseCspDirectives(cspHeaderValue);

  for (const overrideDirective of FORBIDDEN_CSP_DIRECTIVE_OVERRIDES) {
    if (directives.has(overrideDirective)) {
      throw new Error(`${contextLabel} Content-Security-Policy must not define overriding directive ${overrideDirective}.`);
    }
  }
  if (directives.has('frame-src')) {
    assertExactDirectiveSet(directives, 'frame-src', new Set(["'none'"]), contextLabel);
  }
  for (const [directiveName, values] of directives.entries()) {
    if (['style-src', 'script-src'].includes(directiveName)) continue;
    for (const token of values) {
      if (token === "'unsafe-inline'" || token === "'unsafe-eval'" || token === '*' || token === 'http:' || token === 'https:') {
        throw new Error(`${contextLabel} Content-Security-Policy ${directiveName} must not allow ${token}.`);
      }
    }
  }

  assertExactDirectiveSet(directives, 'default-src', new Set(["'self'"]), contextLabel);
  assertExactDirectiveSet(directives, 'base-uri', new Set(["'self'"]), contextLabel);
  assertExactDirectiveSet(directives, 'form-action', new Set(["'self'"]), contextLabel);
  assertExactDirectiveSet(directives, 'frame-ancestors', new Set(["'none'"]), contextLabel);
  assertExactDirectiveSet(directives, 'object-src', new Set(["'none'"]), contextLabel);
  assertExactDirectiveSet(directives, 'script-src', new Set(["'self'", "'wasm-unsafe-eval'"]), contextLabel);
  assertExactDirectiveSet(directives, 'script-src-attr', new Set(["'none'"]), contextLabel);
  assertExactDirectiveSet(directives, 'worker-src', new Set(["'self'", 'blob:']), contextLabel);

  assertBoundedDirectiveSubset(directives, 'style-src', ["'self'"], new Set(["'self'", "'unsafe-inline'"]), contextLabel);
  assertBoundedDirectiveSubset(directives, 'img-src', ["'self'"], new Set(["'self'", 'data:', 'blob:']), contextLabel);
  assertBoundedDirectiveSubset(directives, 'font-src', ["'self'"], new Set(["'self'", 'data:']), contextLabel);

  const connectValues = directives.get('connect-src');
  if (!connectValues || !connectValues.length) {
    throw new Error(`${contextLabel} Content-Security-Policy must define connect-src.`);
  }
  const connectSet = new Set(connectValues);
  if (!connectSet.has("'self'")) {
    throw new Error(`${contextLabel} Content-Security-Policy connect-src must include 'self'.`);
  }
  if (!connectSet.has(TRUSTED_RENDER_ORIGIN)) {
    throw new Error(`${contextLabel} Content-Security-Policy connect-src must include ${TRUSTED_RENDER_ORIGIN}.`);
  }

  const supabaseOrigins = connectValues.filter((token) => EXACT_SUPABASE_ORIGIN_PATTERN.test(token));
  if (supabaseOrigins.length !== 1) {
    throw new Error(
      `${contextLabel} Content-Security-Policy connect-src must include exactly one exact https://<project-ref>.supabase.co origin.`,
    );
  }
  if (options.expectedSupabaseOrigin && supabaseOrigins[0] !== normalizeCspToken(options.expectedSupabaseOrigin)) {
    throw new Error(
      `${contextLabel} Content-Security-Policy connect-src Supabase origin ${supabaseOrigins[0]} does not match expected ${options.expectedSupabaseOrigin}.`,
    );
  }

  const allowedConnectTokens = new Set(["'self'", 'data:', 'blob:', TRUSTED_RENDER_ORIGIN, supabaseOrigins[0]]);
  for (const token of connectValues) {
    if (!allowedConnectTokens.has(token)) {
      throw new Error(`${contextLabel} Content-Security-Policy connect-src must not allow ${token}.`);
    }
  }

  return true;
}

function getNormalizedHeader(headersInput, headerName) {
  const target = headerName.toLowerCase();
  if (!headersInput) return undefined;
  if (typeof headersInput.get === 'function') {
    const val = headersInput.get(target);
    return val == null ? undefined : String(val);
  }
  for (const [key, value] of Object.entries(headersInput)) {
    if (String(key).toLowerCase() === target && value !== undefined && value !== null) {
      return String(value);
    }
  }
  return undefined;
}

function validateSecurityHeaders(headersInput, contextLabel = 'vercel.json', cspOptions = {}) {
  const getLower = (name) => (getNormalizedHeader(headersInput, name) || '').trim().toLowerCase();
  if (getLower('cross-origin-opener-policy') !== 'same-origin') {
    throw new Error(`${contextLabel} must set Cross-Origin-Opener-Policy: same-origin for SQLite Web.`);
  }
  if (getLower('cross-origin-embedder-policy') !== 'credentialless') {
    throw new Error(`${contextLabel} must set Cross-Origin-Embedder-Policy: credentialless for SQLite Web.`);
  }
  if (getLower('x-content-type-options') !== 'nosniff') {
    throw new Error(`${contextLabel} must set X-Content-Type-Options: nosniff.`);
  }
  if (getLower('x-frame-options') !== 'deny') {
    throw new Error(`${contextLabel} must set X-Frame-Options: DENY.`);
  }
  if (getLower('referrer-policy') !== 'strict-origin-when-cross-origin') {
    throw new Error(`${contextLabel} must set Referrer-Policy: strict-origin-when-cross-origin.`);
  }
  const permissionsRaw = getLower('permissions-policy');
  const permissionEntries = new Set(
    permissionsRaw.split(',').map((entry) => entry.replace(/\s+/g, '')).filter(Boolean),
  );
  for (const requiredPermission of ['camera=()', 'microphone=()', 'geolocation=()']) {
    if (!permissionEntries.has(requiredPermission)) {
      throw new Error(`${contextLabel} Permissions-Policy must restrict ${requiredPermission}.`);
    }
  }
  if (permissionEntries.size !== 3) {
    throw new Error(`${contextLabel} Permissions-Policy must only disable camera, microphone, and geolocation.`);
  }
  if (getNormalizedHeader(headersInput, 'content-security-policy-report-only')) {
    throw new Error(`${contextLabel} must not ship Content-Security-Policy-Report-Only.`);
  }
  const cspHeader = getNormalizedHeader(headersInput, 'content-security-policy');
  validateVercelCsp(cspHeader, { ...cspOptions, contextLabel });
  return true;
}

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
  const rootRules = headerRules.filter((rule) => rule && rule.source === '/(.*)');
  if (rootRules.length !== 1) {
    throw new Error('vercel.json must define exactly one header rule for "/(.*)".');
  }
  const seenSources = new Set();
  for (const rule of headerRules) {
    if (!rule || typeof rule.source !== 'string') {
      throw new Error('vercel.json header rules must define a string source.');
    }
    if (seenSources.has(rule.source)) {
      throw new Error(`vercel.json contains duplicate header rule source: ${rule.source}`);
    }
    seenSources.add(rule.source);
    const seenKeys = new Set();
    for (const entry of Array.isArray(rule.headers) ? rule.headers : []) {
      const key = String(entry?.key || '').trim().toLowerCase();
      if (!key) {
        throw new Error(`vercel.json header rule ${rule.source} contains an empty header key.`);
      }
      if (seenKeys.has(key)) {
        throw new Error(`vercel.json header rule ${rule.source} defines duplicate header ${entry.key}.`);
      }
      seenKeys.add(key);
      if (rule.source !== '/(.*)' && SECURITY_HEADER_NAMES.has(key)) {
        throw new Error(`vercel.json header rule ${rule.source} must not override security header ${entry.key}.`);
      }
    }
  }
  const headerEntries = Array.isArray(rootRules[0].headers) ? rootRules[0].headers : [];
  const rawHeaderMap = new Map(
    headerEntries.map((entry) => [
      String(entry.key || '').trim().toLowerCase(),
      String(entry.value || ''),
    ]),
  );
  validateSecurityHeaders(rawHeaderMap, 'vercel.json');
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
      validateSecurityHeaders(response.headers, `Web route ${route}`);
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
  parseCspDirectives,
  extractTrustedSupabaseOriginFromCsp,
  validateVercelConfig,
  validateVercelCsp,
  validateSecurityHeaders,
  validateRenderBlueprint,
  scanDistForLeakedSecrets,
  verifyLiveEndpoints,
};
