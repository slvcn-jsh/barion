const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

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

async function verifyRoutesInBrowser(baseUrl) {
  const cleanUrl = baseUrl.replace(/\/$/, '');
  let browser;
  const runtimeErrors = [];
  const routesVerified = [];

  try {
    const { chromium } = require('playwright');
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    page.on('pageerror', (error) => runtimeErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' && !message.text().includes('Supabase env vars missing')) {
        runtimeErrors.push(message.text());
      }
    });

    const checks = [
      { route: '/', expectedText: 'Barion' },
      { route: '/analytics', expectedText: 'Mastery and workload' },
      { route: '/library', expectedText: 'Tag browser' },
      { route: '/test', expectedText: 'Build a focused test' },
      { route: '/privacy', expectedText: 'Privacy' },
      { route: '/signin', expectedText: 'Sign' },
      { route: '/classes', expectedText: 'CLASS - FOLDER - DECK' },
    ];

    let isolated = false;
    for (const check of checks) {
      const response = await page.goto(`${cleanUrl}${check.route}`, { waitUntil: 'domcontentloaded' });
      if (!response || response.status() !== 200) {
        throw new Error(`Route ${check.route} returned HTTP ${response ? response.status() : 'no response'}`);
      }
      if (check.route === '/') {
        isolated = await page.evaluate(() => window.crossOriginIsolated === true);
        if (!isolated) {
          throw new Error('window.crossOriginIsolated is false; SQLite Web COOP/COEP headers failed.');
        }
      }
      await page.getByText(check.expectedText, { exact: false }).first().waitFor({ timeout: 20_000 });
      routesVerified.push(check.route);
    }

    if (runtimeErrors.length) {
      throw new Error(`Runtime browser errors in dist/ export: ${runtimeErrors.join(' | ')}`);
    }

    const result = { ok: true, crossOriginIsolated: isolated, routesVerified };
    console.log(JSON.stringify(result));
    return result;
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
    return await verifyRoutesInBrowser(serverHandle.url);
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
  verifyVercelDistInBrowser,
};
