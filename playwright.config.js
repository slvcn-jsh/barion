const { defineConfig } = require('@playwright/test');

const port = Number(process.env.BARION_E2E_PORT || 8081);
const baseURL = `http://127.0.0.1:${port}`;
function readViewportDimension(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

const viewport = {
  width: readViewportDimension('BARION_E2E_VIEWPORT_WIDTH', 390),
  height: readViewportDimension('BARION_E2E_VIEWPORT_HEIGHT', 844),
};

module.exports = defineConfig({
  testDir: './tests/e2e',
  testIgnore: '**/ai-fallback.spec.js',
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
    viewport,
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
      EXPO_PUBLIC_BARION_AI_MODEL: 'e2e-test-model',
      EXPO_PUBLIC_BARION_AI_GATEWAY_TOKEN: 'e2e-test-token',
      BARION_WEB_PORT: String(port),
      BARION_METRO_PORT: String(port + 1),
      BARION_AI_GATEWAY_PORT: String(port + 2),
      BARION_AI_GATEWAY_HEALTH_URL: `http://127.0.0.1:${port + 2}/v1/health`,
      EXPO_PUBLIC_BARION_AI_GATEWAY_URL: `http://127.0.0.1:${port + 2}`,
    },
    url: baseURL,
    // The E2E wrapper owns lifecycle on Windows. Reuse keeps Playwright from
    // waiting on its shell child during teardown (Playwright 1.63 cannot
    // gracefully close webServer processes on Windows).
    reuseExistingServer: process.env.BARION_E2E_MANAGED_SERVER === '1'
      || !process.env.CI,
    timeout: 120_000,
  },
});
