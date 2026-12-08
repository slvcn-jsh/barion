/**
 * Capture genuine live web screenshots of Barion for the automated portfolio AVP.
 * Runs against the deployed origin (default https://barion-lemon.vercel.app) using
 * an isolated guest browser context and the built-in curated sample deck.
 *
 * Writes capture-manifest.json as UTF-8 LF and records observation timestamp
 * (capturedAt) rather than an observed deployed Git revision (which remains null
 * unless an explicit --source-commit provenance input is supplied).
 */
import assert from 'node:assert/strict';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

function parseArg(prefix, fallback) {
  const match = process.argv.find((arg) => arg.startsWith(`${prefix}=`));
  return match ? match.slice(prefix.length + 1) : fallback;
}

const origin = parseArg('--url', 'https://barion-lemon.vercel.app').replace(/\/+$/, '');
const outDir = resolve(parseArg('--out', 'tmp/barion-avp/captures'));
const sourceCommit = parseArg('--source-commit', '');
const capturedAt = parseArg('--captured-at', new Date().toISOString());

await mkdir(outDir, { recursive: true });

const browser = await chromium.launch();
const pageErrors = [];
const httpFailures = [];
const captures = [];

async function saveShot(page, filename, description) {
  const fullPath = resolve(outDir, filename);
  await page.screenshot({ path: fullPath });
  const info = await stat(fullPath);
  assert(info.size > 30_000, `Capture ${filename} looks too small (${info.size} bytes)`);
  captures.push({
    filename,
    description,
    bytes: info.size,
  });
}

try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('response', (response) => {
    const url = response.url();
    if (url.startsWith(origin) && response.status() >= 400) {
      httpFailures.push({ status: response.status(), url });
    }
  });

  // 1. Live Dashboard
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  const studyBtn = page.getByRole('button', { name: /Study now \(\d+\)/ }).first();
  await studyBtn.waitFor({ state: 'visible', timeout: 60_000 });
  const isolated = await page.evaluate(() => window.crossOriginIsolated);
  assert.equal(isolated, true, `Expected crossOriginIsolated=true on ${origin}`);
  await page.waitForTimeout(800);
  await saveShot(page, '01-home.png', 'Live Barion dashboard with built-in curated sample deck');

  // 2. Study Front (Active Recall)
  await studyBtn.click();
  const revealBtn = page.getByRole('button', { name: 'Reveal', exact: true });
  await revealBtn.waitFor({ state: 'visible' });
  await page.waitForTimeout(600);
  await saveShot(page, '02-study-front.png', 'Active recall prompt before revealing the answer');

  // 3. Study Back + Expanded Source Provenance + FSRS Intervals
  await revealBtn.click();
  const sourceBtn = page.getByRole('button', { name: 'Toggle source provenance', exact: true });
  await sourceBtn.waitFor({ state: 'visible' });
  const expanded = await sourceBtn.getAttribute('aria-expanded');
  if (expanded !== 'true') {
    await sourceBtn.click();
  }
  await page.waitForTimeout(600);
  await saveShot(page, '03-study-evidence.png', 'Revealed answer with expanded source excerpt and TS-FSRS ratings');

  // 4. FSRS Rating + Instant Undo
  await page.getByRole('button', { name: /^Good\b/ }).click();
  const undoBtn = page.getByRole('button', { name: /Undo last rating/i });
  await undoBtn.waitFor({ state: 'visible' });
  await page.waitForTimeout(600);
  await saveShot(page, '04-study-undo.png', 'Progress advanced after FSRS rating with instant undo control');

  // 5. Study Modes
  await page.goto(`${origin}/modes`, { waitUntil: 'domcontentloaded' });
  await page.getByText('Choose a goal, not a complicated setup.').waitFor({ state: 'visible' });
  await page.waitForTimeout(600);
  await saveShot(page, '05-modes.png', 'Study modes selector separating long-term FSRS from cram and practice modes');

  // 6. Sources + Source Detail (with Study Guide First visible)
  await page.goto(`${origin}/sources`, { waitUntil: 'domcontentloaded' });
  const firstSource = page.getByRole('button', { name: /^Open / }).first();
  await firstSource.waitFor({ state: 'visible' });
  await firstSource.click();
  await page.getByText('Source details').waitFor({ state: 'visible' });
  await page.waitForTimeout(700);
  await saveShot(page, '06-source-detail.png', 'Source library detail with study guide first, held-draft review gate, and traceable source controls');

  // 7. Bari Tutor Modal (from Source Detail or Study)
  const askSourceBtn = page.getByRole('button', { name: /Ask Bari about this source/i });
  if (await askSourceBtn.count()) {
    await askSourceBtn.first().click();
  } else {
    await page.goto(`${origin}/study`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Ask Bari/i }).first().click();
  }
  await page.getByRole('button', { name: 'Strict excerpts mode' }).waitFor({ state: 'visible' });
  await page.waitForTimeout(900);
  await saveShot(page, '07-bari-tutor.png', 'Bari 3D tutor modal showing Strict quotes and Smart Tutor mode boundaries');

  // 8. Offline Data & Privacy Controls
  await page.goto(`${origin}/data`, { waitUntil: 'domcontentloaded' });
  await page.getByText(/backup/i).first().waitFor({ state: 'visible' });
  await page.waitForTimeout(700);
  await saveShot(page, '08-data-privacy.png', 'Local SQLite storage summary, portable backup export, and opt-in sync controls');

  assert.equal(pageErrors.length, 0, `Page errors detected: ${pageErrors.join('; ')}`);
  assert.equal(httpFailures.length, 0, `HTTP failures detected: ${JSON.stringify(httpFailures)}`);

  const manifest = {
    capturedAt,
    ...(sourceCommit ? { sourceCommit } : {}),
    url: origin,
    crossOriginIsolated: isolated,
    viewport: '1280x800@2x',
    captures,
    pageErrors,
    httpFailures,
  };
  await writeFile(resolve(outDir, 'capture-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`Captured ${captures.length} live Barion screenshots from ${origin} into ${outDir}`);
} finally {
  await browser.close();
}
