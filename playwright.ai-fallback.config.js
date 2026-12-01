const { defineConfig } = require('@playwright/test');

const port = Number(process.env.BARION_E2E_PORT || 8091);
const gatewayPort = Number(process.env.BARION_AI_GATEWAY_PORT || port + 2);
const baseURL = `http://127.0.0.1:${port}`;
const gatewayURL = `http://127.0.0.1:${gatewayPort}`;

module.exports = defineConfig({
  testDir: './tests/e2e',
  testMatch: 'ai-fallback.spec.js',
  reporter: process.env.CI
    ? [['line'], ['html', { outputFolder: 'playwright-report', open: 'never' }]]
    : 'list',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL,
    channel: process.env.BARION_E2E_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined),
    viewport: { width: 390, height: 844 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  webServer: {
    // Invoke the lifecycle owner directly so Playwright can terminate its
    // gateway/Expo children without leaving an npm wrapper process behind.
    command: 'node scripts/start-development.js --web',
    env: {
      ...process.env,
      BARION_E2E_OFFLINE: '1',
      BARION_WEB_PORT: String(port),
      BARION_METRO_PORT: String(port + 1),
      BARION_AI_GATEWAY_PORT: String(gatewayPort),
      BARION_AI_GATEWAY_HEALTH_URL: `${gatewayURL}/v1/health`,
      EXPO_PUBLIC_BARION_AI_GATEWAY_URL: gatewayURL,
      EXPO_PUBLIC_BARION_AI_MODEL: 'e2e-test-model',
      EXPO_PUBLIC_BARION_AI_GATEWAY_TOKEN: 'e2e-test-token',
    },
    url: baseURL,
    // Fallback runs intentionally own their gateway/proxy lifecycle. Reusing
    // a stale Expo process can leave route handlers and test data from a prior
    // run, causing the suite to stall before its assertions execute.
    // See playwright.config.js: wrapper-owned lifecycle avoids Playwright's
    // Windows webServer teardown hang while retaining isolated ports.
    reuseExistingServer: process.env.BARION_E2E_MANAGED_SERVER === '1',
    timeout: 120_000,
  },
});
