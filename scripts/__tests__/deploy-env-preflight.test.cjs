const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  isPlaceholder,
  isSupabaseServiceRoleJwt,
  validateHttpsOrigin,
  validateDeployEnv,
} = require('../validate-deploy-env');

function buildSyntheticJwt(role) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ role, iss: 'supabase' })).toString('base64url');
  return `${header}.${payload}.synthetic-signature`;
}

function validMatrix() {
  return {
    vercelUrl: 'https://barion-study.vercel.app',
    vercelEnv: {
      EXPO_PUBLIC_SUPABASE_URL: 'https://projref.supabase.co',
      EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: buildSyntheticJwt('anon'),
      EXPO_PUBLIC_BARION_AI_GATEWAY_URL: 'https://barion-gw.onrender.com',
      EXPO_PUBLIC_BARION_AI_MODEL: 'gemini-3.8-flash',
      EXPO_PUBLIC_BARION_AI_GATEWAY_TIMEOUT_MS: '120000',
      EXPO_PUBLIC_BARION_INGESTION_URL: 'https://barion-ing.onrender.com',
    },
    gatewayEnv: {
      BARION_ENV: 'production',
      BARION_AI_AUTH_MODE: 'supabase',
      SUPABASE_URL: 'https://projref.supabase.co',
      BARION_AI_ALLOWED_ORIGINS: 'https://barion-study.vercel.app',
      GEMINI_API_KEY: 'synthetic-live-gateway-credential-value',
      BARION_AI_RATE_LIMIT_REQUESTS: '30',
      BARION_AI_DAILY_REQUEST_LIMIT: '200',
    },
    ingestionEnv: {
      BARION_ENV: 'production',
      BARION_INGESTION_AUTH_MODE: 'supabase',
      SUPABASE_URL: 'https://projref.supabase.co',
      BARION_ALLOWED_ORIGINS: 'https://barion-study.vercel.app',
      BARION_INGESTION_RATE_LIMIT_REQUESTS: '15',
      BARION_INGESTION_DAILY_REQUEST_LIMIT: '100',
    },
  };
}

test('validateDeployEnv passes valid production matrix and emits exact Supabase redirect URLs', () => {
  const result = validateDeployEnv(validMatrix());
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.supabaseRedirects, [
    'https://barion-study.vercel.app/auth/recovery',
    'barion://auth/recovery',
  ]);
});

test('isSupabaseServiceRoleJwt blocks service_role and sb_secret keys while allowing anon keys', () => {
  assert.equal(isSupabaseServiceRoleJwt(buildSyntheticJwt('service_role')), true);
  assert.equal(isSupabaseServiceRoleJwt('sb_secret_synthetic_key_value'), true);
  assert.equal(isSupabaseServiceRoleJwt(buildSyntheticJwt('anon')), false);
  assert.equal(isSupabaseServiceRoleJwt('sb_publishable_synthetic_key_value'), false);
  assert.equal(isPlaceholder('<your-key>'), true);
  assert.equal(validateHttpsOrigin('https://barion-study.vercel.app'), 'https://barion-study.vercel.app');
  assert.equal(validateHttpsOrigin('http://barion-study.vercel.app'), null);
  assert.equal(validateHttpsOrigin('https://barion-study.vercel.app/'), null);
});

test('validateDeployEnv rejects leaked secrets on Vercel, static/local auth, wildcard CORS, and mismatched Supabase URLs', () => {
  const matrix = validMatrix();
  matrix.vercelEnv.GEMINI_API_KEY = 'leaked-provider-key';
  matrix.vercelEnv.EXPO_PUBLIC_BARION_AI_GATEWAY_TOKEN = 'leaked-static-token';
  matrix.vercelEnv.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY = buildSyntheticJwt('service_role');
  matrix.gatewayEnv.BARION_AI_AUTH_MODE = 'static';
  matrix.gatewayEnv.BARION_AI_ALLOWED_ORIGINS = '*';
  matrix.ingestionEnv.BARION_INGESTION_AUTH_MODE = 'local';
  matrix.ingestionEnv.SUPABASE_URL = 'https://other-project.supabase.co';
  matrix.ingestionEnv.BARION_ALLOWED_ORIGINS = 'https://wrong-domain.vercel.app';

  const result = validateDeployEnv(matrix);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes('GEMINI_API_KEY')));
  assert.ok(result.errors.some((e) => e.includes('EXPO_PUBLIC_BARION_AI_GATEWAY_TOKEN')));
  assert.ok(result.errors.some((e) => e.includes('service_role')));
  assert.ok(result.errors.some((e) => e.includes('BARION_AI_AUTH_MODE')));
  assert.ok(result.errors.some((e) => e.includes('BARION_AI_ALLOWED_ORIGINS')));
  assert.ok(result.errors.some((e) => e.includes('BARION_INGESTION_AUTH_MODE')));
  assert.ok(result.errors.some((e) => e.includes('must match Gateway SUPABASE_URL')));
  assert.ok(result.errors.some((e) => e.includes('BARION_ALLOWED_ORIGINS')));
  assert.equal(result.errors.join('\n').includes('leaked-provider-key'), false);
});

test('deploy:preflight CLI validates combined --env-file and fails cleanly on template placeholders', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'barion-preflight-'));
  try {
    const combinedPath = path.join(tmpDir, 'combined.env');
    const m = validMatrix();
    const lines = [
      ...Object.entries(m.vercelEnv).map(([k, v]) => `${k}=${v}`),
      ...Object.entries(m.gatewayEnv).map(([k, v]) => `${k}=${v}`),
      ...Object.entries(m.ingestionEnv).map(([k, v]) => `${k}=${v}`),
    ];
    fs.writeFileSync(combinedPath, lines.join('\n'));

    const stdout = execFileSync(
      process.execPath,
      [
        path.resolve(__dirname, '../validate-deploy-env.js'),
        '--env-file',
        combinedPath,
        '--vercel-url',
        m.vercelUrl,
      ],
      { encoding: 'utf8' },
    );
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.ok, true);

    assert.throws(() => {
      execFileSync(
        process.execPath,
        [
          path.resolve(__dirname, '../validate-deploy-env.js'),
          '--env-file',
          path.resolve(__dirname, '../../.env.production.example'),
        ],
        { encoding: 'utf8', stdio: 'pipe' },
      );
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
