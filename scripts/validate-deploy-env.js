const path = require('node:path');
const { readEnvFile } = require('./development-env');

const PLACEHOLDER_RE = /<[^>]+>|your-|changeme|replace-me|placeholder/i;
const FORBIDDEN_VERCEL_KEYS = [
  'GEMINI_API_KEY',
  'BARION_AI_GATEWAY_AUTH_TOKEN',
  'EXPO_PUBLIC_BARION_AI_GATEWAY_TOKEN',
  'SUPABASE_SERVICE_ROLE_KEY',
];

function isPlaceholder(value) {
  if (typeof value !== 'string') return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  return PLACEHOLDER_RE.test(trimmed) || /^https?:\/\/(localhost|127\.0\.0\.1|example\.|.*\.example\b)/i.test(trimmed);
}

function isSupabaseServiceRoleJwt(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('sb_secret_')) return true;
  const parts = trimmed.split('.');
  if (parts.length !== 3) return false;
  try {
    const decoded = Buffer.from(parts[1], 'base64url').toString('utf8');
    const payload = JSON.parse(decoded);
    return payload && payload.role === 'service_role';
  } catch {
    return false;
  }
}

function validateHttpsOrigin(raw, allowPath = false) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('*') || PLACEHOLDER_RE.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
      return null;
    }
    if (!allowPath && (parsed.pathname !== '/' || trimmed.endsWith('/'))) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function checkBoundInt(env, key, min, max, errors) {
  const raw = env[key];
  if (raw === undefined || String(raw).trim() === '') return;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < min || num > max) {
    errors.push(`${key} must be an integer between ${min} and ${max}.`);
  }
}

function checkAllowedOrigins(env, key, vercelOrigin, errors) {
  const raw = env[key];
  if (typeof raw !== 'string' || !raw.trim()) {
    errors.push(`${key} must list at least one explicit HTTPS origin.`);
    return;
  }
  const origins = raw.split(',').map((item) => item.trim()).filter(Boolean);
  if (!origins.length) {
    errors.push(`${key} must list at least one explicit HTTPS origin.`);
    return;
  }
  const parsedOrigins = [];
  for (const entry of origins) {
    const valid = validateHttpsOrigin(entry, false);
    if (!valid) {
      errors.push(`${key} contains invalid or non-HTTPS/wildcard/trailing-slash origin.`);
      return;
    }
    parsedOrigins.push(valid);
  }
  if (vercelOrigin && !parsedOrigins.includes(vercelOrigin)) {
    errors.push(`${key} must include the deployed Vercel origin (${vercelOrigin}).`);
  }
}

function validateVercelEnvSection(vercelEnv, gatewaySupabaseOrigin, errors, warnings) {
  for (const key of FORBIDDEN_VERCEL_KEYS) {
    if (typeof vercelEnv[key] === 'string' && vercelEnv[key].trim() !== '') {
      errors.push(`Vercel environment must never include ${key}.`);
    }
  }

  const pubSupabaseUrl = vercelEnv.EXPO_PUBLIC_SUPABASE_URL;
  let pubSupabaseOrigin = null;
  if (pubSupabaseUrl && String(pubSupabaseUrl).trim()) {
    pubSupabaseOrigin = validateHttpsOrigin(pubSupabaseUrl, false);
    if (!pubSupabaseOrigin) {
      errors.push('EXPO_PUBLIC_SUPABASE_URL must be an explicit HTTPS origin without trailing slash.');
    } else if (gatewaySupabaseOrigin && pubSupabaseOrigin !== gatewaySupabaseOrigin) {
      errors.push('EXPO_PUBLIC_SUPABASE_URL must match backend SUPABASE_URL.');
    }

    const pubKey = String(
      vercelEnv.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY || vercelEnv.EXPO_PUBLIC_SUPABASE_ANON_KEY || '',
    ).trim();
    if (!pubKey || isPlaceholder(pubKey)) {
      errors.push('EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY (or legacy ANON_KEY) is required when Supabase URL is set.');
    } else if (isSupabaseServiceRoleJwt(pubKey)) {
      errors.push('EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY must never be a Supabase service_role or sb_secret key.');
    }
  } else {
    warnings.push('EXPO_PUBLIC_SUPABASE_URL is unset: Vercel web build will run in local-first offline mode.');
  }

  if (vercelEnv.EXPO_PUBLIC_BARION_AI_GATEWAY_URL) {
    if (!validateHttpsOrigin(vercelEnv.EXPO_PUBLIC_BARION_AI_GATEWAY_URL, false)) {
      errors.push('EXPO_PUBLIC_BARION_AI_GATEWAY_URL must be an explicit HTTPS origin without path or trailing slash.');
    }
    checkBoundInt(vercelEnv, 'EXPO_PUBLIC_BARION_AI_GATEWAY_TIMEOUT_MS', 10_000, 120_000, errors);
  }

  if (vercelEnv.EXPO_PUBLIC_BARION_INGESTION_URL) {
    if (!validateHttpsOrigin(vercelEnv.EXPO_PUBLIC_BARION_INGESTION_URL, false)) {
      errors.push('EXPO_PUBLIC_BARION_INGESTION_URL must be an explicit HTTPS origin without path or trailing slash.');
    }
  }

  return pubSupabaseOrigin;
}

function validateDeployEnv({ vercelEnv = {}, gatewayEnv = {}, ingestionEnv = {}, vercelUrl = '' } = {}) {
  const errors = [];
  const warnings = [];
  let vercelOrigin = null;

  if (vercelUrl) {
    vercelOrigin = validateHttpsOrigin(vercelUrl, false);
    if (!vercelOrigin) {
      errors.push('vercelUrl must be an explicit HTTPS origin without path or trailing slash.');
    }
  }

  let gatewaySupabaseOrigin = null;
  if (Object.keys(gatewayEnv).length > 0) {
    const envName = String(gatewayEnv.BARION_ENV || '').trim().toLowerCase();
    if (envName !== 'production' && envName !== 'prod') {
      errors.push('Gateway BARION_ENV must be set to production.');
    }
    if (String(gatewayEnv.BARION_AI_AUTH_MODE || '').trim().toLowerCase() !== 'supabase') {
      errors.push('Gateway BARION_AI_AUTH_MODE must be set to supabase.');
    }
    gatewaySupabaseOrigin = validateHttpsOrigin(gatewayEnv.SUPABASE_URL, false);
    if (!gatewaySupabaseOrigin) {
      errors.push('Gateway SUPABASE_URL must be an explicit HTTPS origin.');
    }
    checkAllowedOrigins(gatewayEnv, 'BARION_AI_ALLOWED_ORIGINS', vercelOrigin, errors);
    if (isPlaceholder(gatewayEnv.GEMINI_API_KEY)) {
      errors.push('Gateway GEMINI_API_KEY must be configured with a non-placeholder server key.');
    }
    checkBoundInt(gatewayEnv, 'BARION_AI_RATE_LIMIT_REQUESTS', 1, 300, errors);
    checkBoundInt(gatewayEnv, 'BARION_AI_RATE_LIMIT_WINDOW_SECONDS', 1, 3600, errors);
    checkBoundInt(gatewayEnv, 'BARION_AI_DAILY_REQUEST_LIMIT', 1, 10_000, errors);
  }

  let ingestionSupabaseOrigin = null;
  if (Object.keys(ingestionEnv).length > 0) {
    const envName = String(ingestionEnv.BARION_ENV || '').trim().toLowerCase();
    if (envName !== 'production' && envName !== 'prod') {
      errors.push('Ingestion BARION_ENV must be set to production.');
    }
    if (String(ingestionEnv.BARION_INGESTION_AUTH_MODE || '').trim().toLowerCase() !== 'supabase') {
      errors.push('Ingestion BARION_INGESTION_AUTH_MODE must be set to supabase.');
    }
    ingestionSupabaseOrigin = validateHttpsOrigin(ingestionEnv.SUPABASE_URL, false);
    if (!ingestionSupabaseOrigin) {
      errors.push('Ingestion SUPABASE_URL must be an explicit HTTPS origin.');
    } else if (gatewaySupabaseOrigin && ingestionSupabaseOrigin !== gatewaySupabaseOrigin) {
      errors.push('Ingestion SUPABASE_URL must match Gateway SUPABASE_URL.');
    }
    checkAllowedOrigins(ingestionEnv, 'BARION_ALLOWED_ORIGINS', vercelOrigin, errors);
    checkBoundInt(ingestionEnv, 'BARION_INGESTION_RATE_LIMIT_REQUESTS', 1, 300, errors);
    checkBoundInt(ingestionEnv, 'BARION_INGESTION_DAILY_REQUEST_LIMIT', 1, 5000, errors);
  }

  validateVercelEnvSection(vercelEnv, gatewaySupabaseOrigin || ingestionSupabaseOrigin, errors, warnings);

  const supabaseRedirects = vercelOrigin
    ? [`${vercelOrigin}/auth/recovery`, 'barion://auth/recovery']
    : ['barion://auth/recovery'];

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    supabaseRedirects,
  };
}

function splitCombinedEnv(combined) {
  const vercelEnv = {};
  const gatewayEnv = {};
  const ingestionEnv = {};
  for (const [key, value] of Object.entries(combined)) {
    if (key.startsWith('EXPO_PUBLIC_') || key === 'SUPABASE_SERVICE_ROLE_KEY' || key === 'BARION_AI_GATEWAY_AUTH_TOKEN') {
      vercelEnv[key] = value;
    }
    if (
      key.startsWith('BARION_AI_')
      || key.startsWith('PRIMARY_')
      || key.startsWith('FALLBACK_')
      || key.startsWith('BARI_CHAT_')
      || key === 'BARION_ENV'
      || key === 'SUPABASE_URL'
      || key === 'GEMINI_API_KEY'
    ) {
      gatewayEnv[key] = value;
    }
    if (
      key.startsWith('BARION_INGESTION_')
      || key === 'BARION_ENV'
      || key === 'SUPABASE_URL'
      || key === 'BARION_ALLOWED_ORIGINS'
    ) {
      ingestionEnv[key] = value;
    }
  }
  return { vercelEnv, gatewayEnv, ingestionEnv };
}

function parseArgs(argv) {
  const parsed = {};
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = argv[i + 1];
    if (flag === '--env-file' && next) { parsed.envFile = next; i += 1; }
    else if (flag === '--vercel-env' && next) { parsed.vercelEnvPath = next; i += 1; }
    else if (flag === '--gateway-env' && next) { parsed.gatewayEnvPath = next; i += 1; }
    else if (flag === '--ingestion-env' && next) { parsed.ingestionEnvPath = next; i += 1; }
    else if (flag === '--vercel-url' && next) { parsed.vercelUrl = next; i += 1; }
  }
  return parsed;
}

function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  let vercelEnv = {};
  let gatewayEnv = {};
  let ingestionEnv = {};

  if (args.envFile) {
    ({ vercelEnv, gatewayEnv, ingestionEnv } = splitCombinedEnv(readEnvFile(path.resolve(args.envFile))));
  }
  if (args.vercelEnvPath) {
    vercelEnv = readEnvFile(path.resolve(args.vercelEnvPath));
  }
  if (args.gatewayEnvPath) {
    gatewayEnv = readEnvFile(path.resolve(args.gatewayEnvPath));
  }
  if (args.ingestionEnvPath) {
    ingestionEnv = readEnvFile(path.resolve(args.ingestionEnvPath));
  }

  const result = validateDeployEnv({
    vercelEnv,
    gatewayEnv,
    ingestionEnv,
    vercelUrl: args.vercelUrl || '',
  });
  console.log(JSON.stringify(result));
  if (!result.ok) process.exitCode = 1;
}

if (require.main === module) {
  main();
}

module.exports = {
  isPlaceholder,
  isSupabaseServiceRoleJwt,
  validateHttpsOrigin,
  validateDeployEnv,
  splitCombinedEnv,
};
