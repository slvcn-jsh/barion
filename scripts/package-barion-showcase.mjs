/**
 * Deterministically assemble the canonical Barion showcase export package (schema v1).
 *
 * Reads retained AVP deliverables, historical screenshots, and historical verification
 * evidence verbatim (from --bootstrap <portfolio-root> on first intake, or from --source
 * on subsequent local runs), rebuilds LF-normalized media/metadata.json from final
 * post-write raw bytes, generates manifest.json and showcase/README.md, and validates
 * the staged package before touching the output directory.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FIXED_PAYLOAD_SPEC,
  sha256Buffer,
  validateSafeRelativePath,
  verifyShowcasePackage,
} from './verify-showcase-package.mjs';

export const PRODUCER_SOURCE_INPUTS = Object.freeze([
  '.gitattributes',
  'package.json',
  'scripts/build-barion-avp.py',
  'scripts/capture-barion-showcase.mjs',
  'scripts/package-barion-showcase.mjs',
  'scripts/verify-showcase-package.mjs',
]);

export const PRESERVED_BOOTSTRAP_ASSETS = Object.freeze([
  {
    role: 'avp',
    sourcePath: FIXED_PAYLOAD_SPEC.avp.sourcePath,
    portfolioPath: FIXED_PAYLOAD_SPEC.avp.portfolioPath,
    bootstrapRelPath: 'public/demos/barion/media/barion-avp.mp4',
    encoding: FIXED_PAYLOAD_SPEC.avp.encoding,
    bytes: 2679371,
    sha256: '67f89bf5f96f546a06faa6e3583485549eb5e83ce73bd2f023e9876f22270445',
  },
  {
    role: 'poster',
    sourcePath: FIXED_PAYLOAD_SPEC.poster.sourcePath,
    portfolioPath: FIXED_PAYLOAD_SPEC.poster.portfolioPath,
    bootstrapRelPath: 'public/demos/barion/media/poster.jpg',
    encoding: FIXED_PAYLOAD_SPEC.poster.encoding,
    bytes: 98360,
    sha256: '6ea27b1a011d6b42ad3313db3643ce8126bb91c8c63e5f178ef862f2a2004bc4',
  },
  {
    role: 'captions',
    sourcePath: FIXED_PAYLOAD_SPEC.captions.sourcePath,
    portfolioPath: FIXED_PAYLOAD_SPEC.captions.portfolioPath,
    bootstrapRelPath: 'public/demos/barion/media/walkthrough.vtt',
    encoding: FIXED_PAYLOAD_SPEC.captions.encoding,
    bytes: 1796,
    sha256: '41684abf92f6996e71ffbdbc1d4ce5470c77fc0301139fc45d4073cfc0a1845f',
  },
  {
    role: 'stylesheet',
    sourcePath: FIXED_PAYLOAD_SPEC.stylesheet.sourcePath,
    portfolioPath: FIXED_PAYLOAD_SPEC.stylesheet.portfolioPath,
    bootstrapRelPath: 'public/demos/barion/media/overview.css',
    encoding: FIXED_PAYLOAD_SPEC.stylesheet.encoding,
    bytes: 1853,
    sha256: 'cb69dca8ab7078b0b4b74007d557acf5e1ddff6980b2f446be97dde9071c1ec5',
  },
  {
    role: 'transcript',
    sourcePath: FIXED_PAYLOAD_SPEC.transcript.sourcePath,
    portfolioPath: FIXED_PAYLOAD_SPEC.transcript.portfolioPath,
    bootstrapRelPath: 'public/demos/barion/transcript.html',
    encoding: FIXED_PAYLOAD_SPEC.transcript.encoding,
    bytes: 5450,
    sha256: '4b2554e5fe6406c24eb006af16728764ed793b12591388bb6bee3a6c0323655b',
  },
  {
    role: 'screenshot-home',
    sourcePath: FIXED_PAYLOAD_SPEC['screenshot-home'].sourcePath,
    portfolioPath: FIXED_PAYLOAD_SPEC['screenshot-home'].portfolioPath,
    bootstrapRelPath: 'public/images/barion-current-home.webp',
    encoding: FIXED_PAYLOAD_SPEC['screenshot-home'].encoding,
    bytes: 52382,
    sha256: '864f650092070f2f9e5fd73dd29ceff994dc89858f99405146ce7db125e35c86',
  },
  {
    role: 'screenshot-source',
    sourcePath: FIXED_PAYLOAD_SPEC['screenshot-source'].sourcePath,
    portfolioPath: FIXED_PAYLOAD_SPEC['screenshot-source'].portfolioPath,
    bootstrapRelPath: 'public/images/barion-current-source.webp',
    encoding: FIXED_PAYLOAD_SPEC['screenshot-source'].encoding,
    bytes: 27252,
    sha256: '7fe1ddb28afda31e427511d441e822c5cc4099b99d9e92c10e725f60c1a19e11',
  },
  {
    role: 'verification',
    sourcePath: FIXED_PAYLOAD_SPEC.verification.sourcePath,
    portfolioPath: FIXED_PAYLOAD_SPEC.verification.portfolioPath,
    bootstrapRelPath: 'public/evidence/barion-verification.json',
    encoding: FIXED_PAYLOAD_SPEC.verification.encoding,
    bytes: 1943,
    sha256: 'b87a6504326ddf73453a437ea36eefcbf67cfe7346ee01c09e0c6ff246d25a2f',
  },
]);

const HISTORICAL_AVP_CHAPTERS = Object.freeze([
  {
    key: 'overview',
    title: 'From source material to the next review.',
    screenshot: '01-home.png',
    clipSeconds: 11.09,
  },
  {
    key: 'recall',
    title: 'Recall first, then check the answer.',
    screenshot: '02-study-front.png',
    clipSeconds: 9.37,
  },
  {
    key: 'provenance',
    title: 'Every answer linked to source text.',
    screenshot: '03-study-evidence.png',
    clipSeconds: 9.78,
  },
  {
    key: 'scheduling',
    title: 'Deterministic scheduling with instant undo.',
    screenshot: '04-study-undo.png',
    clipSeconds: 9.41,
  },
  {
    key: 'modes',
    title: 'Separate long-term recall from cramming.',
    screenshot: '05-modes.png',
    clipSeconds: 10.81,
  },
  {
    key: 'sources',
    title: 'Inspectable sources and review gates.',
    screenshot: '06-source-detail.png',
    clipSeconds: 10.4,
  },
  {
    key: 'bari',
    title: 'Grounded tutor with clear AI boundaries.',
    screenshot: '07-bari-tutor.png',
    clipSeconds: 11.12,
  },
  {
    key: 'privacy',
    title: 'Your library stays on your device.',
    screenshot: '08-data-privacy.png',
    clipSeconds: 12.42,
  },
]);

const HISTORICAL_METADATA_GENERATED_AT = '2026-12-06T06:37:15.056268+00:00';
const HISTORICAL_AVP_OBSERVED_AT = '2026-12-06T06:36:40.356Z';
const HISTORICAL_TESTED_REVISION = '0a86e2c05c9d5531ca16a07f3d79b458e4abbae6';
const HISTORICAL_TESTED_DATE = '2026-12-06';
const HISTORICAL_STILLS_CAPTURED_AT = '2026-11-15T16:40:52.004Z';
const HISTORICAL_STILLS_DISPLAY_DATE = '2026-11-16';
const HISTORICAL_STILLS_BASE_REVISION = '7e83b70917ff68b68bb5eaacaa458b2f096795a7';

const AVP_SIDECAR_PATHS = Object.freeze([
  '/demos/barion/media/barion-avp.mp4',
  '/demos/barion/media/poster.jpg',
  '/demos/barion/media/walkthrough.vtt',
  '/demos/barion/media/overview.css',
  '/demos/barion/transcript.html',
]);

function compareAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function computeProducerChangesSha256(repoRoot) {
  const lines = [];
  for (const relPath of PRODUCER_SOURCE_INPUTS) {
    const absPath = path.resolve(repoRoot, ...relPath.split('/'));
    if (!fs.existsSync(absPath)) {
      throw new Error(`Missing producer source input for changesSha256: ${relPath}`);
    }
    const buf = fs.readFileSync(absPath);
    lines.push(`${relPath}:${sha256Buffer(buf)}\n`);
  }
  return sha256Buffer(Buffer.from(lines.join(''), 'utf8'));
}

function resolveGitProducerState(repoRoot, options = {}) {
  const git = (args) =>
    execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
  const baselineRevision =
    options.baselineRevision ??
    (git(['log', '-n', '1', '--format=%H', '--', ...PRODUCER_SOURCE_INPUTS]) ||
      git(['rev-parse', 'HEAD']));
  let workingTree = options.workingTree;
  if (!workingTree) {
    const porcelain = git([
      'status',
      '--porcelain',
      '--',
      ...PRODUCER_SOURCE_INPUTS,
    ]);
    workingTree = porcelain.length > 0 ? 'modified' : 'clean';
  }
  const changesSha256 =
    workingTree === 'modified' ? computeProducerChangesSha256(repoRoot) : null;
  return {
    baselineRevision,
    workingTree,
    changesSha256,
  };
}

export function buildShowcaseReadmeContent() {
  return [
    '# Barion Canonical Showcase Package (Schema v1)',
    '',
    'Maintainer-only guide for Barion\'s standardized Phase 4 showcase export bundle. Never copy this file into portfolio `public/` routes.',
    '',
    '## Package Structure & Role Mapping',
    '',
    '| Role | Package Source (`showcase/`) | Portfolio Destination (`portfolio-v2/`) | Encoding |',
    '| :--- | :--- | :--- | :--- |',
    '| `avp` | `media/barion-avp.mp4` | `public/demos/barion/media/barion-avp.mp4` | `binary` |',
    '| `poster` | `media/poster.jpg` | `public/demos/barion/media/poster.jpg` | `binary` |',
    '| `captions` | `media/walkthrough.vtt` | `public/demos/barion/media/walkthrough.vtt` | `utf8-lf` |',
    '| `stylesheet` | `media/overview.css` | `public/demos/barion/media/overview.css` | `utf8-lf` |',
    '| `metadata` | `media/metadata.json` | `public/demos/barion/media/metadata.json` | `utf8-lf` |',
    '| `transcript` | `transcript.html` | `public/demos/barion/transcript.html` | `utf8-lf` |',
    '| `screenshot-home` | `captures/barion-current-home.webp` | `public/images/barion-current-home.webp` | `binary` |',
    '| `screenshot-source` | `captures/barion-current-source.webp` | `public/images/barion-current-source.webp` | `binary` |',
    '| `verification` | `evidence/verification.json` | `public/evidence/barion-verification.json` | `utf8-preserved` |',
    '',
    '## Provenance Separation',
    '',
    '- **`packageSource`:** Records the producer baseline commit (`baselineRevision`), working-tree state (`clean` or `modified`), and `changesSha256`. When `workingTree` is `modified`, `changesSha256` is the SHA-256 over sorted `<relative-path>:<sha256>\\n` lines of the declared producer source inputs:',
    ...PRODUCER_SOURCE_INPUTS.map((relPath) => `  - \`${relPath}\``),
    '- **AVP & Historical Test Record:** Retained `barion-avp.mp4` (81.27s, 1280x720, H.264/AAC), `poster.jpg`, `walkthrough.vtt` (13 cues), `overview.css`, `transcript.html`, and `evidence/verification.json` originate from the 2026-12-06 verification and live capture of commit `0a86e2c05c9d5531ca16a07f3d79b458e4abbae6` (`https://barion-lemon.vercel.app`). The AVP is a narrated live browser capture sequence (`narrated-live-browser-capture-sequence`) rendered from 8 Playwright screenshots with Windows `System.Speech` (`Microsoft Zira Desktop`) narration and FFmpeg crossfades.',
    '- **Historical Static Screenshots:** `captures/barion-current-home.webp` (1366x900) and `captures/barion-current-source.webp` (390x844) are historical captures taken on `2026-11-15T16:40:52.004Z` (previously displayed as `2026-11-16`) from a modified local development tree on base `7e83b70917ff68b68bb5eaacaa458b2f096795a7`. They do not represent clean `0a86e2c` or `28e4070` captures.',
    '- **Observed Deployment & Reset Semantics:** `observedDeployedRevision` and `observedDeployedAt` remain `null` because Barion\'s static web export exposes no unauthenticated build-revision endpoint. `demo.resetSupported` remains `false` because Privacy erasure sets `library-erased=true`, suppressing automatic sample-deck re-seeding.',
    '',
    '## Line-Ending & Integrity Policy (`H01`)',
    '',
    '- Root `.gitattributes` marks `showcase/** -text` so Git preserves exact raw bytes across Windows and Linux.',
    '- Newly generated text deliverables (`manifest.json`, `README.md`, `media/metadata.json`, `media/walkthrough.vtt`, `media/overview.css`, `transcript.html`) must be UTF-8 without BOM using pure LF (`\\n`).',
    '- `evidence/verification.json` retains its exact historical bytes (`utf8-preserved`, including original CRLF pairs) so historical evidence hashes are never silently rewritten.',
    '- `media/metadata.json` hashes only the five AVP deliverables (never itself or `manifest.json`), while `manifest.json` hashes all nine payload files without hashing itself.',
    '',
    '## Maintainer Commands',
    '',
    '- **Verify existing package:** `npm run showcase:verify -- --source showcase`',
    '- **Re-assemble locally from retained package files:** `npm run showcase:package`',
    '- **One-time read-only bootstrap from sibling portfolio workspace:** `npm run showcase:package -- --bootstrap <portfolio-root>`',
    '',
    'Note on future authorized AVP regeneration: re-running `scripts/capture-barion-showcase.mjs` and `scripts/build-barion-avp.py` produces fresh media whose encoded bytes depend on host OS, fonts, Windows `System.Speech` voices, and FFmpeg versions. Always hash finalized post-write bytes rather than expecting bit-identical MP4 output across machines.',
    '',
  ].join('\n');
}

function buildCorrectedMetadata(stageDir) {
  const assets = AVP_SIDECAR_PATHS.map((portfolioPath) => {
    const spec = Object.values(FIXED_PAYLOAD_SPEC).find(
      (entry) => entry.portfolioPath === portfolioPath,
    );
    const absPath = path.join(stageDir, ...spec.sourcePath.split('/'));
    const buf = fs.readFileSync(absPath);
    return {
      path: portfolioPath,
      bytes: buf.length,
      sha256: sha256Buffer(buf),
    };
  });

  return {
    generatedAt: HISTORICAL_METADATA_GENERATED_AT,
    liveUrl: 'https://barion-lemon.vercel.app',
    sourceCommit: '0a86e2c',
    resolution: '1280x720',
    durationSeconds: 81.27,
    narration: 'Microsoft Zira Desktop',
    chapters: HISTORICAL_AVP_CHAPTERS,
    assets,
  };
}

function buildManifest(stageDir, packageSource) {
  const files = Object.entries(FIXED_PAYLOAD_SPEC)
    .map(([role, spec]) => {
      const absPath = path.join(stageDir, ...spec.sourcePath.split('/'));
      const buf = fs.readFileSync(absPath);
      return {
        role,
        sourcePath: spec.sourcePath,
        portfolioPath: spec.portfolioPath,
        bytes: buf.length,
        sha256: sha256Buffer(buf),
        encoding: spec.encoding,
      };
    })
    .sort((a, b) => compareAscii(a.sourcePath, b.sourcePath));

  return {
    schemaVersion: 1,
    projectSlug: 'barion',
    repositoryUrl: 'https://github.com/slvcn-jsh/barion',
    packageSource,
    revisions: {
      testedRevision: HISTORICAL_TESTED_REVISION,
      testedDate: HISTORICAL_TESTED_DATE,
      mediaRevision: HISTORICAL_TESTED_REVISION,
      mediaDate: HISTORICAL_TESTED_DATE,
      observedDeployedRevision: null,
      observedDeployedAt: null,
      deploymentStatusNote:
        'No unauthenticated deployed-revision endpoint is exposed by Barion static web export; live revision remains unobserved.',
      attributionNote:
        'Historical AVP and test verification record belong to commit 0a86e2c (2026-12-06); packageSource identifies the Phase 4 producer baseline and local source inputs.',
    },
    demo: {
      kind: 'external-launch',
      url: 'https://barion-lemon.vercel.app',
      resetSupported: false,
      resetNote:
        'Erasing local data in Privacy sets library-erased=true and suppresses automatic sample-deck re-seeding; recover by importing a saved format-4 JSON backup, clearing browser site data, or opening a fresh private window.',
      signupRequiredForLocalStudy: false,
      cloudAiRequiresSignIn: true,
      medicalAdvice: false,
      storage: 'browser-opfs-sqlite-per-visitor',
      requiredHeaders: {
        crossOriginOpenerPolicy: 'same-origin',
        crossOriginEmbedderPolicy: 'credentialless',
        xFrameOptions: 'DENY',
      },
    },
    avp: {
      status: 'approved',
      durationSeconds: 81.27,
      width: 1280,
      height: 720,
      captureMethod: 'narrated-live-browser-capture-sequence',
      narrationKind: 'synthetic-speech',
      voice: 'Microsoft Zira Desktop',
      sourceObservedAt: HISTORICAL_AVP_OBSERVED_AT,
      sourceAttribution: 'historical-record; deployed-revision-unobserved',
      captionsMode: 'webvtt',
      isVerbatimTranscript: true,
      chapters: HISTORICAL_AVP_CHAPTERS,
    },
    screenshots: [
      {
        role: 'home',
        file: 'captures/barion-current-home.webp',
        width: 1366,
        height: 900,
        capturedAt: HISTORICAL_STILLS_CAPTURED_AT,
        priorDisplayDate: HISTORICAL_STILLS_DISPLAY_DATE,
        sourceBaseRevision: HISTORICAL_STILLS_BASE_REVISION,
        sourceWorkingTree: 'modified',
        historical: true,
        attributionNote:
          'Historical 2026-11-15 capture (previously displayed 2026-11-16) from a modified local development tree on base 7e83b70; predates the 2026-12-06 AVP.',
      },
      {
        role: 'source',
        file: 'captures/barion-current-source.webp',
        width: 390,
        height: 844,
        capturedAt: HISTORICAL_STILLS_CAPTURED_AT,
        priorDisplayDate: HISTORICAL_STILLS_DISPLAY_DATE,
        sourceBaseRevision: HISTORICAL_STILLS_BASE_REVISION,
        sourceWorkingTree: 'modified',
        historical: true,
        attributionNote:
          'Historical 2026-11-15 capture (previously displayed 2026-11-16) from a modified local development tree on base 7e83b70; predates the 2026-12-06 AVP.',
      },
    ],
    evidence: {
      file: 'evidence/verification.json',
      kind: 'historical-application-verification',
      contentEncoding: 'utf8-preserved',
    },
    files,
  };
}

function writeFileIfChanged(targetPath, buffer) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  if (fs.existsSync(targetPath)) {
    const existing = fs.readFileSync(targetPath);
    if (existing.equals(buffer)) {
      return false;
    }
  }
  fs.writeFileSync(targetPath, buffer);
  return true;
}

export function packageBarionShowcase(options = {}) {
  const repoRoot = path.resolve(
    options.repoRoot ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  );
  const outDir = path.resolve(options.outDir ?? path.join(repoRoot, 'showcase'));
  const sourceDir = options.bootstrapDir
    ? path.resolve(options.bootstrapDir)
    : path.resolve(options.sourceDir ?? outDir);
  const usingBootstrap = Boolean(options.bootstrapDir);

  if (!fs.existsSync(sourceDir)) {
    throw new Error(`Input directory does not exist: ${sourceDir}`);
  }

  // 1. Read and strictly verify all 8 retained raw buffers before staging anything.
  const retainedBuffers = new Map();
  for (const asset of PRESERVED_BOOTSTRAP_ASSETS) {
    const relPath = usingBootstrap ? asset.bootstrapRelPath : asset.sourcePath;
    validateSafeRelativePath(relPath, 'inputPath');
    const absInput = path.resolve(sourceDir, ...relPath.split('/'));
    if (!fs.existsSync(absInput)) {
      throw new Error(`Missing required retained input file: ${relPath} (under ${sourceDir})`);
    }
    const stat = fs.lstatSync(absInput);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`Input must be a regular file (not symlink): ${absInput}`);
    }
    const buf = fs.readFileSync(absInput);
    const actualSha = sha256Buffer(buf);
    if (buf.length !== asset.bytes || actualSha !== asset.sha256) {
      throw new Error(
        `Preservation anchor mismatch for ${relPath}: expected ${asset.bytes}B/${asset.sha256}, got ${buf.length}B/${actualSha}`,
      );
    }
    retainedBuffers.set(asset.sourcePath, buf);
  }

  const packageSource = resolveGitProducerState(repoRoot, {
    baselineRevision: options.baselineRevision,
    workingTree: options.workingTree,
  });

  // 2. Stage entire package in an isolated temporary directory.
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'barion-showcase-stage-'));
  try {
    for (const [sourcePath, buf] of retainedBuffers.entries()) {
      const dest = path.join(stageDir, ...sourcePath.split('/'));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);
    }

    const metadataPayload = buildCorrectedMetadata(stageDir);
    const metadataPath = path.join(stageDir, 'media', 'metadata.json');
    fs.mkdirSync(path.dirname(metadataPath), { recursive: true });
    fs.writeFileSync(metadataPath, `${JSON.stringify(metadataPayload, null, 2)}\n`, 'utf8');

    const manifestPayload = buildManifest(stageDir, packageSource);
    fs.writeFileSync(
      path.join(stageDir, 'manifest.json'),
      `${JSON.stringify(manifestPayload, null, 2)}\n`,
      'utf8',
    );
    fs.writeFileSync(path.join(stageDir, 'README.md'), buildShowcaseReadmeContent(), 'utf8');

    // 3. Validate staged output completely before writing to target outDir.
    verifyShowcasePackage(stageDir, {
      expectedChangesSha256: packageSource.changesSha256,
    });

    // 4. Sync verified files into outDir without rewriting identical bytes.
    const stagedFiles = ['README.md', 'manifest.json', ...Object.values(FIXED_PAYLOAD_SPEC).map((s) => s.sourcePath)];
    const changedFiles = [];
    for (const rel of stagedFiles) {
      const buf = fs.readFileSync(path.join(stageDir, ...rel.split('/')));
      const dest = path.join(outDir, ...rel.split('/'));
      if (writeFileIfChanged(dest, buf)) {
        changedFiles.push(rel);
      }
    }

    const verified = verifyShowcasePackage(outDir, {
      expectedChangesSha256: packageSource.changesSha256,
    });

    return {
      ...verified,
      changedFiles,
      packageSource,
    };
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

function parseCliArgs(argv) {
  const parsed = {};
  for (let idx = 0; idx < argv.length; idx += 1) {
    const arg = argv[idx];
    const readVal = (flag) => {
      if (arg === flag) {
        idx += 1;
        return argv[idx] ?? '';
      }
      if (arg.startsWith(`${flag}=`)) {
        return arg.slice(flag.length + 1);
      }
      return null;
    };
    const bootstrapVal = readVal('--bootstrap');
    if (bootstrapVal !== null) {
      parsed.bootstrapDir = bootstrapVal;
      continue;
    }
    const sourceVal = readVal('--source');
    if (sourceVal !== null) {
      parsed.sourceDir = sourceVal;
      continue;
    }
    const outVal = readVal('--out');
    if (outVal !== null) {
      parsed.outDir = outVal;
      continue;
    }
    const baseVal = readVal('--baseline-revision');
    if (baseVal !== null) {
      parsed.baselineRevision = baseVal;
      continue;
    }
    const treeVal = readVal('--working-tree');
    if (treeVal !== null) {
      parsed.workingTree = treeVal;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }
  return parsed;
}

const isMain =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  try {
    const cliOptions = parseCliArgs(process.argv.slice(2));
    const result = packageBarionShowcase(cliOptions);
    console.log(
      `Packaged and verified Barion showcase (${result.fileCount} files) at ${result.root}\n` +
        `manifest.json: ${result.manifestBytes} bytes, sha256=${result.manifestSha256}\n` +
        `changedFiles: ${result.changedFiles.length === 0 ? 'none (byte-identical)' : result.changedFiles.join(', ')}`,
    );
  } catch (error) {
    console.error(`Showcase packaging failed: ${error.message}`);
    process.exit(1);
  }
}
