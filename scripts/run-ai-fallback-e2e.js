const net = require('node:net');
const http = require('node:http');
const { spawn, spawnSync } = require('node:child_process');

const repoRoot = process.cwd();

/** Register cleanup before startup awaits, and never terminate an exited child's reused PID. */
function manageOwnedProcesses(lifecycle, { signals = process, terminate = terminateTree, finish = (code) => process.exit(code) } = {}) {
  let testRunner;
  let closing = false;
  const stop = (child) => {
    if (child?.pid && child.exitCode === null && child.signalCode === null) terminate(child.pid, 'SIGTERM');
  };
  const complete = (code) => {
    if (closing) return;
    closing = true;
    signals.removeListener('SIGINT', onInterrupt);
    signals.removeListener('SIGTERM', onTerminate);
    stop(testRunner);
    stop(lifecycle);
    finish(code);
  };
  const onInterrupt = () => complete(130);
  const onTerminate = () => complete(143);
  signals.once('SIGINT', onInterrupt);
  signals.once('SIGTERM', onTerminate);
  lifecycle.once('error', () => complete(1));
  lifecycle.once('exit', () => complete(1));
  return {
    complete,
    attach(runner) {
      testRunner = runner;
      if (closing) { stop(runner); return; }
      runner.once('error', () => complete(1));
      runner.once('exit', (code) => complete(code ?? 1));
    },
  };
}

async function main() {
  const port = Number(process.env.BARION_E2E_PORT || await findPortGroup());
  const gatewayPort = Number(process.env.BARION_AI_GATEWAY_PORT || port + 2);
  if (!Number.isInteger(port) || port < 1024 || port > 65533) {
    throw new Error(`Invalid AI fallback E2E port: ${port}`);
  }
  if (!Number.isInteger(gatewayPort) || gatewayPort < 1024 || gatewayPort > 65535) {
    throw new Error(`Invalid AI fallback gateway port: ${gatewayPort}`);
  }

  const runner = process.execPath;
  const requestedConfig = process.argv
    .find((argument) => argument.startsWith('--config='))
    ?.slice('--config='.length);
  const runnerArgs = process.argv.slice(2).filter((argument) => !argument.startsWith('--config='));
  // Acceptance must never start a provider service or inherit owner credentials.
  const testProviderEnv = {
        BARION_E2E_OFFLINE: '1',
        EXPO_PUBLIC_BARION_AI_GATEWAY_URL: `http://127.0.0.1:${gatewayPort}`,
        EXPO_PUBLIC_BARION_AI_MODEL: 'e2e-test-model',
        EXPO_PUBLIC_BARION_AI_GATEWAY_TOKEN: 'e2e-test-token',
        EXPO_PUBLIC_SUPABASE_URL: '',
        EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: '',
        EXPO_PUBLIC_SUPABASE_ANON_KEY: '',
      };
  const inheritedEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !['GEMINI_API_KEY', 'BARION_AI_GATEWAY_AUTH_TOKEN', 'SUPABASE_SERVICE_ROLE_KEY'].includes(name)));
  if (runnerArgs.includes('--list')) {
    const result = spawnSync(
      runner,
      [
        require.resolve('@playwright/test/cli'),
        'test',
        `--config=${requestedConfig || 'playwright.ai-fallback.config.js'}`,
        ...runnerArgs,
      ],
      {
        cwd: repoRoot,
        env: { ...inheritedEnv, ...testProviderEnv },
        stdio: 'inherit',
        windowsHide: true,
      },
    );
    process.exit(result.status ?? 1);
  }
  const lifecycle = spawn(
    runner,
    [require('node:path').join('scripts', 'start-development.js'), '--web'],
    {
      cwd: repoRoot,
      env: {
        ...inheritedEnv,
        BARION_E2E_PORT: String(port),
        BARION_WEB_PORT: String(port),
        BARION_METRO_PORT: String(port + 1),
        BARION_AI_GATEWAY_PORT: String(gatewayPort),
        BARION_AI_GATEWAY_HEALTH_URL: `http://127.0.0.1:${gatewayPort}/v1/health`,
        EXPO_PUBLIC_BARION_AI_GATEWAY_URL: `http://127.0.0.1:${gatewayPort}`,
        BARION_E2E_MANAGED_SERVER: '1',
        ...testProviderEnv,
      },
      stdio: 'inherit',
      windowsHide: true,
    },
  );
  const owned = manageOwnedProcesses(lifecycle);

  try {
    await waitForHttp(`http://127.0.0.1:${port}/`, lifecycle, 120_000);
    if (!runnerArgs.includes('--list')) {
      await warmMetroBundles(port);
    }
  } catch (error) {
    console.error(`[Barion] E2E startup failed: ${error.message}`);
    owned.complete(1);
    return;
  }

  const child = spawn(
    runner,
    [
      require.resolve('@playwright/test/cli'),
      'test',
      `--config=${requestedConfig || 'playwright.ai-fallback.config.js'}`,
      ...runnerArgs,
    ],
    {
      cwd: repoRoot,
      env: {
        ...inheritedEnv,
        BARION_E2E_PORT: String(port),
        BARION_AI_GATEWAY_PORT: String(gatewayPort),
        BARION_E2E_MANAGED_SERVER: '1',
        ...testProviderEnv,
      },
      stdio: 'inherit',
      windowsHide: true,
    },
  );

  owned.attach(child);
}

async function warmMetroBundles(port) {
  const query = 'platform=web&dev=true&hot=false&lazy=true&transform.engine=hermes&transform.routerRoot=app&unstable_transformProfile=hermes-stable';
  const bundles = [
    `/node_modules/expo-router/entry.bundle?${query}`,
    `/node_modules/expo-sqlite/web/worker.bundle?${query}&modulesOnly=false&runModule=true`,
  ];
  for (const path of bundles) {
    await readHttpBody(`http://127.0.0.1:${port}${path}`, 120_000);
  }
}

function readHttpBody(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const request = http.get(url, (response) => {
      response.resume();
      response.on('end', () => {
        if ((response.statusCode || 500) >= 500) {
          reject(new Error(`Metro warmup failed for ${url} with HTTP ${response.statusCode}`));
        } else {
          resolve();
        }
      });
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error(`Timed out warming Metro bundle ${url}`)));
    request.on('error', reject);
  });
}

function waitForHttp(url, lifecycle, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    };
    const probe = () => {
      if (Date.now() >= deadline) {
        finish(new Error(`Timed out waiting for managed E2E server at ${url}`));
        return;
      }
      const request = http.get(url, { timeout: 1_000 }, (response) => {
        response.resume();
        if ((response.statusCode || 500) < 500) finish();
      });
      request.on('timeout', () => request.destroy());
      request.on('error', () => {});
    };
    const timer = setInterval(probe, 250);
    lifecycle.once('exit', (code) => {
      finish(new Error(`Managed E2E server exited before becoming ready${code === null ? '' : ` with code ${code}`}.`));
    });
    probe();
  });
}

async function findPortGroup() {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const port = await findFreePort();
    if (port <= 65533 && await isFree(port + 1) && await isFree(port + 2)) return port;
  }
  throw new Error('Unable to reserve an isolated AI fallback E2E port group.');
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : null;
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

function isFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => {
      server.close(() => resolve(true));
    });
  });
}

function terminateTree(pid, signal) {
  if (!pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    return;
  }
  try {
    process.kill(pid, signal);
  } catch {
    // Process already exited.
  }
}

module.exports = { manageOwnedProcesses };
if (require.main === module) main().catch((error) => {
  console.error(`[Barion] AI fallback E2E runner failed: ${error.message}`);
  process.exit(1);
});
