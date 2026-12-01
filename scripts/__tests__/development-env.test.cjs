const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readEnvFile, resolvePython, metroWorkerCount } = require('../development-env');
const { configurationChecks, validServiceUrl } = require('../check-setup');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'barion-setup-'));
  t.after(() => {
    assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep + 'barion-setup-'));
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

test('dotenv parsing handles quoted tokens and comments without mutating process environment', (t) => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, '.env'), 'BARION_TEST_ONLY="token # with spaces"\nMODEL=example-model # comment\n');
  const values = readEnvFile(path.join(root, '.env'));
  assert.equal(values.BARION_TEST_ONLY, 'token # with spaces');
  assert.equal(values.MODEL, 'example-model');
  assert.equal(process.env.BARION_TEST_ONLY, undefined);
  assert.deepEqual(readEnvFile(path.join(root, 'missing')), {});
});

test('project interpreter and bounded Metro workers have explicit precedence', (t) => {
  const root = fixture(t);
  const executable = path.join(root, '.venv', 'Scripts', 'python.exe');
  fs.mkdirSync(path.dirname(executable), { recursive: true });
  fs.writeFileSync(executable, 'fixture');
  assert.equal(resolvePython(root, {}), executable);
  assert.equal(resolvePython(root, { BARION_PYTHON: 'selected-python' }), 'selected-python');
  assert.equal(metroWorkerCount({}), '2');
  assert.throws(() => metroWorkerCount({ BARION_METRO_MAX_WORKERS: '0' }));
});

test('setup output redacts all secret values while detecting token mismatch and public credentials', (t) => {
  const root = fixture(t);
  fs.mkdirSync(path.join(root, 'services', 'ai_gateway'), { recursive: true });
  fs.writeFileSync(path.join(root, '.env'), 'EXPO_PUBLIC_BARION_AI_GATEWAY_TOKEN=client-sensitive-test-value\nEXPO_PUBLIC_GEMINI_API_KEY=public-sensitive-test-value\n');
  fs.writeFileSync(path.join(root, 'services', 'ai_gateway', '.env'), 'GEMINI_API_KEY=server-sensitive-test-value\nBARION_AI_GATEWAY_AUTH_TOKEN=server-token-test-value\n');
  const checks = configurationChecks(root, {}, true);
  assert.equal(checks.find((item) => item.id === 'gateway-auth').status, 'error');
  assert.equal(checks.find((item) => item.id === 'client-secret-boundary').status, 'error');
  assert.doesNotMatch(JSON.stringify(checks), /sensitive-test-value|server-token-test-value/);
});

test('service routing rejects credential-bearing, insecure remote and malformed URLs', () => {
  assert.equal(validServiceUrl('https://example.com/api'), true);
  assert.equal(validServiceUrl('http://127.0.0.1:8790'), true);
  for (const value of ['http://192.168.1.2:8790', 'https://user:password@example.com', 'https://example.com?token=private', 'not a URL']) assert.equal(validServiceUrl(value), false);
});

test('required AI setup rejects auth typos, insecure or path-bearing Supabase URLs and production static auth', (t) => {
  const root = fixture(t);
  for (const values of [
    { BARION_AI_AUTH_MODE: 'supabse', SUPABASE_URL: 'https://example.com' },
    { BARION_AI_AUTH_MODE: 'supabase', SUPABASE_URL: 'http://127.0.0.1' },
    { BARION_AI_AUTH_MODE: 'supabase', SUPABASE_URL: 'https://example.com/api' },
    { BARION_AI_AUTH_MODE: 'static', BARION_ENV: 'production', BARION_AI_GATEWAY_AUTH_TOKEN: 'test-token', EXPO_PUBLIC_BARION_AI_GATEWAY_TOKEN: 'test-token' },
  ]) assert.equal(configurationChecks(root, values, true).find((item) => item.id === 'gateway-auth').status, 'error');
  assert.equal(configurationChecks(root, { BARION_AI_AUTH_MODE: ' SUPABASE ', SUPABASE_URL: 'https://example.com/' }, true).find((item) => item.id === 'gateway-auth').status, 'pass');
});
