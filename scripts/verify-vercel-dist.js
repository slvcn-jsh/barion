const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {
  extractTrustedSupabaseOriginFromCsp,
  validateSecurityHeaders,
} = require('./verify-production-deploy');

const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
};

function readHeaderRules(vercelConfig) {
  const rootHeaders = {};
  const staticHeaders = {};
  for (const rule of vercelConfig.headers || []) {
    const target = rule?.source === '/_expo/static/(.*)'
      ? staticHeaders
      : rule?.source === '/(.*)'
        ? rootHeaders
        : null;
    if (!target || !Array.isArray(rule.headers)) continue;
    for (const header of rule.headers) {
      if (header?.key && header?.value !== undefined) {
        target[header.key] = String(header.value);
      }
    }
  }
  return { rootHeaders, staticHeaders };
}

function shouldRewriteToIndex(pathname, vercelConfig) {
  if (!Array.isArray(vercelConfig.rewrites) || vercelConfig.rewrites.length === 0) return false;
  if (pathname.startsWith('/_expo/') || pathname.startsWith('/assets/')) return false;
  const base = path.posix.basename(pathname);
  if (base.includes('.')) return false;
  return vercelConfig.rewrites.some((rule) => rule && rule.destination === '/index.html');
}

function startVercelDistServer(distDir, vercelConfigPath) {
  const root = path.resolve(distDir);
  if (!fs.existsSync(root)) {
    throw new Error(`Missing exported directory: ${root}. Run "npm run export:web" first.`);
  }
  const vercelConfig = JSON.parse(fs.readFileSync(vercelConfigPath, 'utf8'));
  const { rootHeaders, staticHeaders } = readHeaderRules(vercelConfig);

  const server = http.createServer((request, response) => {
    const urlPath = decodeURIComponent((request.url || '/').split('?')[0]);
    const normalizedPath = urlPath === '/' ? '/index.html' : urlPath;
    let filePath = path.resolve(root, `.${normalizedPath}`);

    if (!filePath.startsWith(root + path.sep) && filePath !== root) {
      response.writeHead(403, rootHeaders);
      response.end('Forbidden');
      return;
    }

    if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
      filePath = path.join(filePath, 'index.html');
    }

    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      if (shouldRewriteToIndex(urlPath, vercelConfig)) {
        filePath = path.join(root, 'index.html');
      } else {
        response.writeHead(404, rootHeaders);
        response.end('Not found');
        return;
      }
    }

    const ext = path.extname(filePath).toLowerCase();
    const isStaticAsset = urlPath.startsWith('/_expo/static/');
    const headers = {
      ...rootHeaders,
      ...(isStaticAsset ? staticHeaders : {}),
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    };
    response.writeHead(200, headers);
    fs.createReadStream(filePath).pipe(response);
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        server,
        url: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

function parseWebUrlArg(argv = process.argv.slice(2)) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--web-url' && argv[i + 1]) {
      return argv[i + 1].trim().replace(/\/$/, '');
    }
  }
  return '';
}

async function attachPersistentCspCollector(context, onViolation) {
  await context.exposeFunction('__barionReportCspViolation', (entry) => {
    onViolation(entry);
  });
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      if (typeof window.__barionReportCspViolation === 'function') {
        window.__barionReportCspViolation({
          route: window.location.pathname,
          effectiveDirective: event.effectiveDirective,
          violatedDirective: event.violatedDirective,
          blockedURI: event.blockedURI,
        });
      }
    });
  });
}

async function verifyRoutesInBrowser(baseUrl, options = {}) {
  const cleanUrl = baseUrl.replace(/\/$/, '');
  const checks = Array.isArray(options.checks) && options.checks.length
    ? options.checks
    : [
        { route: '/', expectedText: 'Barion' },
        { route: '/analytics', expectedText: 'Mastery and workload' },
        { route: '/library', expectedText: 'Tag browser' },
        { route: '/test', expectedText: 'Build a focused test' },
        { route: '/privacy', expectedText: 'Privacy' },
        { route: '/signin', expectedText: 'Sign' },
        { route: '/classes', expectedText: 'CLASS - FOLDER - DECK' },
      ];
  let browser;
  const runtimeErrors = [];
  const cspViolations = [];
  const routesVerified = [];

  try {
    const { chromium } = require('playwright');
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await attachPersistentCspCollector(context, (entry) => {
      cspViolations.push(entry);
    });
    const page = await context.newPage();

    page.on('pageerror', (error) => runtimeErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' && !message.text().includes('Supabase env vars missing')) {
        runtimeErrors.push(message.text());
      }
    });

    let isolated = false;
    for (const check of checks) {
      const response = await page.goto(`${cleanUrl}${check.route}`, { waitUntil: 'domcontentloaded' });
      if (!response || response.status() !== 200) {
        throw new Error(`Route ${check.route} returned HTTP ${response ? response.status() : 'no response'}`);
      }
      validateSecurityHeaders(response.headers(), `Route ${check.route}`);
      if (check.route === '/') {
        isolated = await page.evaluate(() => window.crossOriginIsolated === true);
        if (!isolated) {
          throw new Error('window.crossOriginIsolated is false; SQLite Web COOP/COEP headers failed.');
        }
      }
      if (check.expectedText) {
        await page.getByText(check.expectedText, { exact: false }).first().waitFor({ timeout: 20_000 });
      }
      // Allow asynchronously dispatched securitypolicyviolation bindings to reach Node before navigating away.
      await page.waitForTimeout(50);
      routesVerified.push(check.route);
    }

    if (cspViolations.length) {
      throw new Error(`Unexpected CSP violations across routes: ${JSON.stringify(cspViolations)}`);
    }

    if (runtimeErrors.length) {
      throw new Error(`Runtime browser errors in dist/ export: ${runtimeErrors.join(' | ')}`);
    }

    const result = { ok: true, crossOriginIsolated: isolated, routesVerified, cspViolations: 0 };
    console.log(JSON.stringify(result));
    return result;
  } finally {
    if (browser) await browser.close();
  }
}

async function verifyCspRuntimeInBrowser(baseUrl) {
  const cleanUrl = baseUrl.replace(/\/$/, '');
  let browser;
  const runtimeErrors = [];
  const unexpectedViolations = [];
  const negativeProbeViolations = [];
  let inNegativeProbe = false;

  try {
    const { chromium } = require('playwright');
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await attachPersistentCspCollector(context, (entry) => {
      if (inNegativeProbe) {
        negativeProbeViolations.push(entry);
      } else {
        unexpectedViolations.push(entry);
      }
    });
    const page = await context.newPage();

    page.on('pageerror', (error) => runtimeErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const text = message.text();
      if (text.includes('Supabase env vars missing')) return;
      if (
        inNegativeProbe
        && (text.includes('Content Security Policy') || text.includes('Refused to '))
      ) {
        return;
      }
      runtimeErrors.push(text);
    });

    const rootResponse = await page.goto(`${cleanUrl}/`, { waitUntil: 'domcontentloaded' });
    if (!rootResponse || rootResponse.status() !== 200) {
      throw new Error(`CSP runtime check failed loading /: ${rootResponse ? rootResponse.status() : 'no response'}`);
    }
    const headers = rootResponse.headers();
    validateSecurityHeaders(headers, 'dist/ /');
    const trustedSupabaseOrigin = extractTrustedSupabaseOriginFromCsp(headers['content-security-policy']);

    // 1. Local-first study & SQLite OPFS worker persistence under CSP
    await page.goto(`${cleanUrl}/study?mode=autopilot`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Reveal', exact: true }).waitFor({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Reveal', exact: true }).click();
    await page.getByRole('button', { name: /^Good\b/ }).click();
    await page.getByText(/1\/\d+ complete/i).waitFor({ timeout: 15_000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByText('Saved plan resumed').waitFor({ timeout: 20_000 });
    await page.getByText(/1\/\d+ complete/i).waitFor({ timeout: 15_000 });

    // 2. Pasted-note data: URI ingestion & local card generation under CSP
    await page.goto(`${cleanUrl}/sources`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Paste text/i }).click({ force: true });
    await page.getByLabel('Source title (optional)', { exact: true }).fill('CSP Verification Notes');
    await page.getByRole('textbox', { name: 'Study notes', exact: true }).fill(
      'Loop diuretics inhibit the NKCC2 cotransporter in the thick ascending limb of the loop of Henle. '
      + 'Thiazide diuretics inhibit the NCC cotransporter in the distal convoluted tubule.',
    );
    const prepareButton = page.getByRole('button', { name: 'Prepare deck', exact: true });
    await prepareButton.waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForFunction(() => {
      const btn = document.querySelector('[aria-label="Prepare deck"]');
      if (!btn) return false;
      const rect = btn.getBoundingClientRect();
      return rect.height > 0 && rect.bottom <= window.innerHeight;
    }, { timeout: 10_000 });
    await prepareButton.click({ force: true });
    await page.getByText('READY TO REVIEW', { exact: true }).waitFor({ timeout: 20_000 });

    // 3. Sign-in route + mocked exact Supabase/Render gateway connectivity under CSP
    await page.route(`${trustedSupabaseOrigin}/**`, async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"status":"ok"}' });
    });
    await page.route('https://barion.onrender.com/**', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"status":"ok"}' });
    });
    await page.goto(`${cleanUrl}/signin`, { waitUntil: 'domcontentloaded' });
    await page.getByText('Sign', { exact: false }).first().waitFor({ timeout: 20_000 });

    const allowedConnect = await page.evaluate(async (supabaseOrigin) => {
      const supa = await fetch(`${supabaseOrigin}/auth/v1/health`);
      const gw = await fetch('https://barion.onrender.com/v1/health');
      return { supaStatus: supa.status, gwStatus: gw.status };
    }, trustedSupabaseOrigin);
    if (allowedConnect.supaStatus !== 200 || allowedConnect.gwStatus !== 200) {
      throw new Error(`Allowed CSP connect-src check failed: ${JSON.stringify(allowedConnect)}`);
    }

    await page.waitForTimeout(50);
    if (unexpectedViolations.length) {
      throw new Error(`CSP violated during legitimate flows: ${JSON.stringify(unexpectedViolations)}`);
    }

    // 4. Active CSP blocking proof (restrict console-error exemption strictly to this negative probe)
    let enforcement;
    inNegativeProbe = true;
    try {
      enforcement = await page.evaluate(async () => {
        const probeUrls = [
          'https://untrusted-csp-probe.example/blocked',
          'https://other-tenant.supabase.co/auth/v1/health',
          'https://barion-ai-gateway.onrender.com/v1/health',
        ];
        const blockedUrls = {};
        for (const url of probeUrls) {
          try {
            await fetch(url);
            blockedUrls[url] = false;
          } catch {
            blockedUrls[url] = true;
          }
        }

        window.__barionInlineScriptRan = false;
        const inlineScript = document.createElement('script');
        inlineScript.textContent = 'window.__barionInlineScriptRan = true;';
        document.head.appendChild(inlineScript);
        inlineScript.remove();

        window.__barionAttrScriptRan = false;
        const probeButton = document.createElement('button');
        probeButton.setAttribute('onclick', 'window.__barionAttrScriptRan = true;');
        document.body.appendChild(probeButton);
        probeButton.click();
        probeButton.remove();

        await new Promise((resolve) => setTimeout(resolve, 100));
        return {
          blockedUrls,
          inlineScriptBlocked: window.__barionInlineScriptRan === false,
          attrScriptBlocked: window.__barionAttrScriptRan === false,
        };
      });
      await page.waitForTimeout(50);
    } finally {
      inNegativeProbe = false;
    }

    const allProbesBlocked = Object.values(enforcement.blockedUrls).every(Boolean);
    if (!allProbesBlocked || !enforcement.inlineScriptBlocked || !enforcement.attrScriptBlocked) {
      throw new Error(`CSP did not actively block forbidden probes: ${JSON.stringify(enforcement)}`);
    }
    const directives = new Set(negativeProbeViolations.map((entry) => entry.effectiveDirective));
    if (
      !directives.has('connect-src')
      || (!directives.has('script-src') && !directives.has('script-src-elem'))
      || !directives.has('script-src-attr')
    ) {
      throw new Error(
        `Expected connect-src, script-src(-elem), and script-src-attr CSP violation events, got: ${JSON.stringify(negativeProbeViolations)}`,
      );
    }

    if (runtimeErrors.length) {
      throw new Error(`Runtime errors during CSP functional verification: ${runtimeErrors.join(' | ')}`);
    }

    const summary = {
      ok: true,
      cspHeaderPresent: true,
      trustedSupabaseOrigin,
      studyPersistedUnderCsp: true,
      ingestionReadyUnderCsp: true,
      mockedCloudConnectAllowed: allowedConnect,
      blockedUntrustedConnectAndInlineScripts: true,
    };
    console.log(JSON.stringify(summary));
    return summary;
  } finally {
    if (browser) await browser.close();
  }
}

async function verifyVercelDistInBrowser() {
  const root = process.cwd();
  const serverHandle = await startVercelDistServer(
    path.join(root, 'dist'),
    path.join(root, 'vercel.json'),
  );
  try {
    const routesResult = await verifyRoutesInBrowser(serverHandle.url);
    const cspResult = await verifyCspRuntimeInBrowser(serverHandle.url);
    return { ...routesResult, cspRuntime: cspResult };
  } finally {
    await serverHandle.close();
  }
}

if (require.main === module) {
  const webUrl = parseWebUrlArg();
  const runner = webUrl ? verifyRoutesInBrowser(webUrl) : verifyVercelDistInBrowser();
  runner.catch((error) => {
    console.error(`[Barion vercel-dist verify] ${error.message}`);
    process.exit(1);
  });
}

module.exports = {
  startVercelDistServer,
  parseWebUrlArg,
  verifyRoutesInBrowser,
  verifyCspRuntimeInBrowser,
  verifyVercelDistInBrowser,
};
