const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { readEnvFile, resolvePython } = require('./development-env');
const { isSecurityBackportApplied } = require('./apply-security-backports');

function configured(value) {
  return Boolean(value?.trim() && !/replace-with|project-ref|your[_-].*key/i.test(value));
}

function validServiceUrl(value) {
  if (!configured(value)) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password && !url.search && !url.hash
      && (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)));
  } catch {
    return false;
  }
}

function validSupabaseUrl(value) {
  if (!validServiceUrl(value)) return false;
  const url = new URL(value);
  return url.protocol === 'https:' && url.pathname === '/';
}

/** Return readiness categories only. Never include environment values in reports. */
function configurationChecks(root, environment = process.env, requireAI = false) {
  const client = { ...readEnvFile(path.join(root, '.env')), ...environment };
  const server = { ...environment, ...readEnvFile(path.join(root, 'services', 'ai_gateway', '.env')) };
  const optional = requireAI ? 'error' : 'warning';
  const check = (id, passed, message, severity = optional) => ({ id, status: passed ? 'pass' : severity, message });
  const authMode = (server.BARION_AI_AUTH_MODE || 'static').trim().toLowerCase();
  const production = (server.BARION_ENV || '').trim().toLowerCase() === 'production';
  return [
    check('gateway-routing', validServiceUrl(client.EXPO_PUBLIC_BARION_AI_GATEWAY_URL) && configured(client.EXPO_PUBLIC_BARION_AI_MODEL), 'Gateway URL and model must be configured; HTTPS is required outside loopback.'),
    check('provider-key', configured(server.GEMINI_API_KEY), 'Server provider credential presence only; account access and billing are unverified.'),
    check('gateway-auth', authMode === 'static'
      ? !production && configured(server.BARION_AI_GATEWAY_AUTH_TOKEN) && client.EXPO_PUBLIC_BARION_AI_GATEWAY_TOKEN === server.BARION_AI_GATEWAY_AUTH_TOKEN
      : authMode === 'supabase' && validSupabaseUrl(server.SUPABASE_URL) && (!production || !configured(client.EXPO_PUBLIC_BARION_AI_GATEWAY_TOKEN)), 'Auth mode must be static or supabase. Local tokens must match; production requires an HTTPS Supabase project root and no client static token.'),
    check('embedding-model', (server.PRIMARY_EMBEDDING_MODEL || 'gemini-embedding-001') !== 'text-embedding-004', 'Retired embedding model must not be selected. Live embeddings remain unverified.'),
    check('supabase-client', validServiceUrl(client.EXPO_PUBLIC_SUPABASE_URL) && configured(client.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY || client.EXPO_PUBLIC_SUPABASE_ANON_KEY), 'Optional account sign-in requires a Supabase URL and public client key.', 'warning'),
    check('ingestion-routing', validServiceUrl(client.EXPO_PUBLIC_BARION_INGESTION_URL), 'Optional native PDF extraction requires HTTPS or loopback service routing.', 'warning'),
    check('client-secret-boundary', !Object.keys(client).some((key) => key.startsWith('EXPO_PUBLIC_') && /GEMINI|PROVIDER.*KEY|SERVICE_ROLE|SECRET/.test(key) && configured(client[key])), 'Provider and service-role credentials must never be public client variables.', 'error'),
  ];
}

async function main() {
  const root = process.cwd();
  const checks = configurationChecks(root, process.env, process.argv.includes('--require-ai'));
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  checks.unshift({ id: 'node', status: nodeMajor >= 22 ? 'pass' : 'error', message: 'Node.js 22 or newer is required by the development scripts.' });
  checks.push({ id: 'javascript-dependencies', status: fs.existsSync(path.join(root, 'node_modules', 'expo', 'package.json')) ? 'pass' : 'error', message: 'Install reviewed JavaScript dependencies with npm ci.' });
  checks.push({ id: 'uri-security-backport', status: isSecurityBackportApplied(root) ? 'pass' : 'error', message: 'Install scripts must apply the reviewed URI decoder security backport; run npm ci.' });
  const probe = spawnSync(resolvePython(root), ['-c', 'import importlib.metadata as m,json; names=["fastapi","httpx","uvicorn","pydantic","PyJWT","python-dotenv","pymupdf","python-multipart"]; print(json.dumps({n:m.version(n) for n in names}))'], { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  checks.push({ id: 'python-services', status: probe.status === 0 ? 'pass' : 'warning', message: 'Python service dependencies must be installed in the selected interpreter; use BARION_PYTHON or the project .venv.' });

  if (process.argv.includes('--probe')) {
    const client = { ...readEnvFile(path.join(root, '.env')), ...process.env };
    const base = client.EXPO_PUBLIC_BARION_AI_GATEWAY_URL;
    if (validServiceUrl(base)) {
      for (const [id, endpoint, token] of [['gateway-health', 'health', undefined], ['gateway-token', 'auth-check', client.EXPO_PUBLIC_BARION_AI_GATEWAY_TOKEN]]) {
        if (id === 'gateway-token' && !token) continue;
        let passed = false;
        try {
          const response = await fetch(`${base.replace(/\/$/, '')}/v1/${endpoint}`, { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(2500) });
          passed = response.ok;
          await response.body?.cancel();
        } catch { /* Reachability is independent of configuration and provider access. */ }
        checks.push({ id, status: passed ? 'pass' : 'warning', message: 'Reachability/authentication only; no inference request was made.' });
      }
    }
  }
  const result = { checks, providerAccess: 'unverified', readyForLocalStudy: checks.filter((item) => ['node', 'javascript-dependencies', 'uri-security-backport', 'client-secret-boundary'].includes(item.id)).every((item) => item.status === 'pass') };
  if (process.argv.includes('--json')) console.log(JSON.stringify(result, null, 2));
  else for (const item of checks) console.log(`${item.status.toUpperCase()} ${item.id}: ${item.message}`);
  process.exitCode = checks.some((item) => item.status === 'error') ? 1 : 0;
}

module.exports = { configurationChecks, validServiceUrl, validSupabaseUrl };
if (require.main === module) main().catch(() => {
  console.error('Setup check could not complete. Check file access and interpreter availability.');
  process.exitCode = 1;
});
