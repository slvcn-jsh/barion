/**
 * Verify a canonical Barion showcase export package (schema v1).
 * Enforces allowlist, path safety, symlink/junction containment,
 * raw-byte SHA-256 parity, LF vs preserved encoding rules, sidecar/evidence
 * consistency, and secret/machine-path hygiene.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FIXED_PAYLOAD_SPEC = Object.freeze({
  avp: Object.freeze({
    sourcePath: 'media/barion-avp.mp4',
    portfolioPath: '/demos/barion/media/barion-avp.mp4',
    encoding: 'binary',
  }),
  poster: Object.freeze({
    sourcePath: 'media/poster.jpg',
    portfolioPath: '/demos/barion/media/poster.jpg',
    encoding: 'binary',
  }),
  captions: Object.freeze({
    sourcePath: 'media/walkthrough.vtt',
    portfolioPath: '/demos/barion/media/walkthrough.vtt',
    encoding: 'utf8-lf',
  }),
  stylesheet: Object.freeze({
    sourcePath: 'media/overview.css',
    portfolioPath: '/demos/barion/media/overview.css',
    encoding: 'utf8-lf',
  }),
  metadata: Object.freeze({
    sourcePath: 'media/metadata.json',
    portfolioPath: '/demos/barion/media/metadata.json',
    encoding: 'utf8-lf',
  }),
  transcript: Object.freeze({
    sourcePath: 'transcript.html',
    portfolioPath: '/demos/barion/transcript.html',
    encoding: 'utf8-lf',
  }),
  'screenshot-home': Object.freeze({
    sourcePath: 'captures/barion-current-home.webp',
    portfolioPath: '/images/barion-current-home.webp',
    encoding: 'binary',
  }),
  'screenshot-source': Object.freeze({
    sourcePath: 'captures/barion-current-source.webp',
    portfolioPath: '/images/barion-current-source.webp',
    encoding: 'binary',
  }),
  verification: Object.freeze({
    sourcePath: 'evidence/verification.json',
    portfolioPath: '/evidence/barion-verification.json',
    encoding: 'utf8-preserved',
  }),
});

export const ALLOWED_PACKAGE_FILES = Object.freeze(
  [
    'README.md',
    'manifest.json',
    ...Object.values(FIXED_PAYLOAD_SPEC).map((entry) => entry.sourcePath),
  ].sort(compareAscii),
);

const ALLOWED_DIRECTORIES = Object.freeze(new Set(['captures', 'evidence', 'media']));

const AVP_PORTFOLIO_PATHS = Object.freeze([
  '/demos/barion/media/barion-avp.mp4',
  '/demos/barion/media/poster.jpg',
  '/demos/barion/media/walkthrough.vtt',
  '/demos/barion/media/overview.css',
  '/demos/barion/transcript.html',
]);

const SHA256_RE = /^[0-9a-f]{64}$/;
const GIT_SHA_RE = /^[0-9a-f]{40}$/;
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_TIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const PERCENT_ENCODING_RE = /%[0-9a-fA-F]{2}/;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

const TOP_LEVEL_KEYS = Object.freeze([
  'schemaVersion',
  'projectSlug',
  'repositoryUrl',
  'packageSource',
  'revisions',
  'demo',
  'avp',
  'screenshots',
  'evidence',
  'files',
]);

const PACKAGE_SOURCE_KEYS = Object.freeze(['baselineRevision', 'workingTree', 'changesSha256']);

const REVISIONS_KEYS = Object.freeze([
  'testedRevision',
  'testedDate',
  'mediaRevision',
  'mediaDate',
  'observedDeployedRevision',
  'observedDeployedAt',
  'deploymentStatusNote',
  'attributionNote',
]);

const DEMO_KEYS = Object.freeze([
  'kind',
  'url',
  'resetSupported',
  'resetNote',
  'signupRequiredForLocalStudy',
  'cloudAiRequiresSignIn',
  'medicalAdvice',
  'storage',
  'requiredHeaders',
]);

const HEADER_KEYS = Object.freeze([
  'crossOriginOpenerPolicy',
  'crossOriginEmbedderPolicy',
  'xFrameOptions',
]);

const AVP_KEYS = Object.freeze([
  'status',
  'durationSeconds',
  'width',
  'height',
  'captureMethod',
  'narrationKind',
  'voice',
  'sourceObservedAt',
  'sourceAttribution',
  'captionsMode',
  'isVerbatimTranscript',
  'chapters',
]);

const CHAPTER_KEYS = Object.freeze(['key', 'title', 'screenshot', 'clipSeconds']);

const SCREENSHOT_KEYS = Object.freeze([
  'role',
  'file',
  'width',
  'height',
  'capturedAt',
  'priorDisplayDate',
  'sourceBaseRevision',
  'sourceWorkingTree',
  'historical',
  'attributionNote',
]);

const EVIDENCE_KEYS = Object.freeze(['file', 'kind', 'contentEncoding']);
const FILE_ROW_KEYS = Object.freeze([
  'role',
  'sourcePath',
  'portfolioPath',
  'bytes',
  'sha256',
  'encoding',
]);
const METADATA_KEYS = Object.freeze([
  'generatedAt',
  'liveUrl',
  'sourceCommit',
  'resolution',
  'durationSeconds',
  'narration',
  'chapters',
  'assets',
]);
const METADATA_ASSET_KEYS = Object.freeze(['path', 'bytes', 'sha256']);

const DISALLOWED_MACHINE_PATH_PATTERNS = Object.freeze([
  /[A-Za-z]:\\Users\\/i,
  /[A-Za-z]:\/Users\//i,
  /(?:^|[\s"'(=])\/(?:Users|home)\/[^/\s"'<>]+/,
]);

const DISALLOWED_SECRET_PATTERNS = Object.freeze([
  /AIza[0-9A-Za-z_-]{20,}/,
  /sb_secret_[A-Za-z0-9_-]{8,}/,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
]);

function compareAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function assertPlainObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object`);
  }
}

function assertExactKeys(value, expectedKeys, label) {
  assertPlainObject(value, label);
  const actualKeys = Object.keys(value);
  if (
    actualKeys.length !== expectedKeys.length ||
    actualKeys.some((key, index) => key !== expectedKeys[index])
  ) {
    throw new Error(
      `${label} keys mismatch: expected [${expectedKeys.join(', ')}], got [${actualKeys.join(', ')}]`,
    );
  }
}

function assertNonEmptyString(value, label) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
}

function assertDateOnly(value, label) {
  assertNonEmptyString(value, label);
  const match = DATE_ONLY_RE.exec(value);
  if (!match) {
    throw new Error(`${label} must be YYYY-MM-DD: ${value}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    throw new Error(`${label} is not a valid calendar date: ${value}`);
  }
}

function assertIsoTime(value, label) {
  assertNonEmptyString(value, label);
  const match = ISO_TIME_RE.exec(value);
  if (!match) {
    throw new Error(`${label} must be an ISO-8601 timestamp with timezone offset or Z: ${value}`);
  }
  assertDateOnly(`${match[1]}-${match[2]}-${match[3]}`, `${label} date portion`);
  if (!Number.isFinite(Date.parse(value))) {
    throw new Error(`${label} is not a valid ISO-8601 timestamp: ${value}`);
  }
}

function assertSha256(value, label) {
  if (typeof value !== 'string' || !SHA256_RE.test(value)) {
    throw new Error(`${label} must be 64 lowercase hex characters`);
  }
}

function assertGitSha(value, label) {
  if (typeof value !== 'string' || !GIT_SHA_RE.test(value)) {
    throw new Error(`${label} must be 40 lowercase hex characters`);
  }
}

export function validateSafeRelativePath(relPath, label = 'sourcePath') {
  assertNonEmptyString(relPath, label);
  if (relPath.startsWith('/') || relPath.startsWith('\\')) {
    throw new Error(`${label} must not be absolute: ${relPath}`);
  }
  if (/^[A-Za-z]:/.test(relPath)) {
    throw new Error(`${label} must not include a Windows drive letter: ${relPath}`);
  }
  if (relPath.includes('\\')) {
    throw new Error(`${label} must use forward slashes only: ${relPath}`);
  }
  if (PERCENT_ENCODING_RE.test(relPath)) {
    throw new Error(`${label} must not contain percent-encoded sequences: ${relPath}`);
  }
  for (let idx = 0; idx < relPath.length; idx += 1) {
    if (relPath.charCodeAt(idx) < 32) {
      throw new Error(`${label} contains control characters`);
    }
  }
  const segments = relPath.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') {
      throw new Error(`${label} contains invalid path segment: ${relPath}`);
    }
    if (!SAFE_SEGMENT_RE.test(segment)) {
      throw new Error(`${label} contains unsupported path characters: ${relPath}`);
    }
  }
  return segments;
}

export function validateSafePortfolioPath(portfolioPath, label = 'portfolioPath') {
  assertNonEmptyString(portfolioPath, label);
  if (!portfolioPath.startsWith('/')) {
    throw new Error(`${label} must be root-relative starting with '/': ${portfolioPath}`);
  }
  validateSafeRelativePath(portfolioPath.slice(1), label);
}

function decodeStrictUtf8(buffer, label) {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    throw new Error(`${label} must not contain a UTF-8 BOM`);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch (error) {
    throw new Error(`${label} is not valid UTF-8: ${error.message}`);
  }
}

function assertUtf8Lf(buffer, label) {
  const text = decodeStrictUtf8(buffer, label);
  if (buffer.includes(0x0d)) {
    throw new Error(`${label} contains CR/CRLF bytes; expected pure LF`);
  }
  return text;
}

function assertTextHygiene(text, label) {
  for (const pattern of DISALLOWED_MACHINE_PATH_PATTERNS) {
    if (pattern.test(text)) {
      throw new Error(`${label} contains a machine-specific user directory path`);
    }
  }
  for (const pattern of DISALLOWED_SECRET_PATTERNS) {
    if (pattern.test(text)) {
      throw new Error(`${label} contains a disallowed secret-like token`);
    }
  }
}

function assertBinarySignature(sourcePath, buffer) {
  if (sourcePath.endsWith('.mp4')) {
    if (buffer.length < 12 || buffer.subarray(4, 8).toString('ascii') !== 'ftyp') {
      throw new Error(`${sourcePath} is missing MP4 ftyp header`);
    }
  } else if (sourcePath.endsWith('.jpg')) {
    if (buffer.length < 3 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
      throw new Error(`${sourcePath} is missing JPEG header`);
    }
  } else if (sourcePath.endsWith('.webp')) {
    if (
      buffer.length < 12 ||
      buffer.subarray(0, 4).toString('ascii') !== 'RIFF' ||
      buffer.subarray(8, 12).toString('ascii') !== 'WEBP'
    ) {
      throw new Error(`${sourcePath} is missing WebP RIFF/WEBP header`);
    }
  }
}

function collectContainedPackageFiles(sourceDir) {
  if (!fs.existsSync(sourceDir)) {
    throw new Error(`Showcase package directory does not exist: ${sourceDir}`);
  }
  const rootStat = fs.lstatSync(sourceDir);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error(`Showcase package root must be a real directory (not symlink/file): ${sourceDir}`);
  }
  const realRoot = fs.realpathSync(sourceDir);
  const discoveredFiles = [];

  function walk(currentDir, relPrefix) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const lstat = fs.lstatSync(fullPath);
      if (entry.isSymbolicLink() || lstat.isSymbolicLink()) {
        throw new Error(`Symlink or junction is disallowed inside showcase package: ${fullPath}`);
      }
      const realEntry = fs.realpathSync(fullPath);
      if (!realEntry.startsWith(`${realRoot}${path.sep}`)) {
        throw new Error(`Path escapes showcase package root: ${fullPath} -> ${realEntry}`);
      }
      const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (lstat.isDirectory()) {
        if (relPrefix !== '' || !ALLOWED_DIRECTORIES.has(entry.name)) {
          throw new Error(`Unexpected directory inside showcase package: ${relPosix}`);
        }
        walk(fullPath, relPosix);
      } else if (lstat.isFile()) {
        discoveredFiles.push(relPosix);
      } else {
        throw new Error(`Unsupported filesystem entry inside showcase package: ${relPosix}`);
      }
    }
  }

  walk(realRoot, '');
  discoveredFiles.sort(compareAscii);

  const unexpected = discoveredFiles.filter((file) => !ALLOWED_PACKAGE_FILES.includes(file));
  if (unexpected.length > 0) {
    throw new Error(`Unexpected file(s) in showcase package: ${unexpected.join(', ')}`);
  }
  const missing = ALLOWED_PACKAGE_FILES.filter((file) => !discoveredFiles.includes(file));
  if (missing.length > 0) {
    throw new Error(`Missing required file(s) in showcase package: ${missing.join(', ')}`);
  }

  return { realRoot, discoveredFiles };
}

function validateManifestSchema(manifest) {
  assertExactKeys(manifest, TOP_LEVEL_KEYS, 'manifest');

  if (manifest.schemaVersion !== 1) {
    throw new Error(`Unsupported manifest.schemaVersion: ${String(manifest.schemaVersion)}`);
  }
  if (manifest.projectSlug !== 'barion') {
    throw new Error(`Unexpected manifest.projectSlug: ${String(manifest.projectSlug)}`);
  }
  if (manifest.repositoryUrl !== 'https://github.com/slvcn-jsh/barion') {
    throw new Error(`Unexpected manifest.repositoryUrl: ${String(manifest.repositoryUrl)}`);
  }

  // packageSource
  assertExactKeys(manifest.packageSource, PACKAGE_SOURCE_KEYS, 'manifest.packageSource');
  assertGitSha(manifest.packageSource.baselineRevision, 'manifest.packageSource.baselineRevision');
  if (
    manifest.packageSource.workingTree !== 'clean' &&
    manifest.packageSource.workingTree !== 'modified'
  ) {
    throw new Error(
      `manifest.packageSource.workingTree must be 'clean' or 'modified': ${String(manifest.packageSource.workingTree)}`,
    );
  }
  if (manifest.packageSource.workingTree === 'modified') {
    assertSha256(manifest.packageSource.changesSha256, 'manifest.packageSource.changesSha256');
  } else if (manifest.packageSource.changesSha256 !== null) {
    assertSha256(manifest.packageSource.changesSha256, 'manifest.packageSource.changesSha256');
  }

  // revisions
  assertExactKeys(manifest.revisions, REVISIONS_KEYS, 'manifest.revisions');
  assertGitSha(manifest.revisions.testedRevision, 'manifest.revisions.testedRevision');
  assertDateOnly(manifest.revisions.testedDate, 'manifest.revisions.testedDate');
  assertGitSha(manifest.revisions.mediaRevision, 'manifest.revisions.mediaRevision');
  assertDateOnly(manifest.revisions.mediaDate, 'manifest.revisions.mediaDate');
  if (manifest.revisions.observedDeployedRevision !== null) {
    assertGitSha(
      manifest.revisions.observedDeployedRevision,
      'manifest.revisions.observedDeployedRevision',
    );
  }
  if (manifest.revisions.observedDeployedAt !== null) {
    assertIsoTime(manifest.revisions.observedDeployedAt, 'manifest.revisions.observedDeployedAt');
  }
  assertNonEmptyString(
    manifest.revisions.deploymentStatusNote,
    'manifest.revisions.deploymentStatusNote',
  );
  assertNonEmptyString(manifest.revisions.attributionNote, 'manifest.revisions.attributionNote');

  // demo
  assertExactKeys(manifest.demo, DEMO_KEYS, 'manifest.demo');
  if (manifest.demo.kind !== 'external-launch') {
    throw new Error(`manifest.demo.kind must be 'external-launch'`);
  }
  if (manifest.demo.url !== 'https://barion-lemon.vercel.app') {
    throw new Error(`manifest.demo.url must be 'https://barion-lemon.vercel.app'`);
  }
  if (manifest.demo.resetSupported !== false) {
    throw new Error(`manifest.demo.resetSupported must be false`);
  }
  assertNonEmptyString(manifest.demo.resetNote, 'manifest.demo.resetNote');
  if (manifest.demo.signupRequiredForLocalStudy !== false) {
    throw new Error(`manifest.demo.signupRequiredForLocalStudy must be false`);
  }
  if (manifest.demo.cloudAiRequiresSignIn !== true) {
    throw new Error(`manifest.demo.cloudAiRequiresSignIn must be true`);
  }
  if (manifest.demo.medicalAdvice !== false) {
    throw new Error(`manifest.demo.medicalAdvice must be false`);
  }
  if (manifest.demo.storage !== 'browser-opfs-sqlite-per-visitor') {
    throw new Error(`manifest.demo.storage must be 'browser-opfs-sqlite-per-visitor'`);
  }
  assertExactKeys(manifest.demo.requiredHeaders, HEADER_KEYS, 'manifest.demo.requiredHeaders');
  if (manifest.demo.requiredHeaders.crossOriginOpenerPolicy !== 'same-origin') {
    throw new Error(`manifest.demo.requiredHeaders.crossOriginOpenerPolicy must be 'same-origin'`);
  }
  if (manifest.demo.requiredHeaders.crossOriginEmbedderPolicy !== 'credentialless') {
    throw new Error(
      `manifest.demo.requiredHeaders.crossOriginEmbedderPolicy must be 'credentialless'`,
    );
  }
  if (manifest.demo.requiredHeaders.xFrameOptions !== 'DENY') {
    throw new Error(`manifest.demo.requiredHeaders.xFrameOptions must be 'DENY'`);
  }

  // avp
  assertExactKeys(manifest.avp, AVP_KEYS, 'manifest.avp');
  if (manifest.avp.status !== 'approved') {
    throw new Error(`manifest.avp.status must be 'approved'`);
  }
  if (manifest.avp.durationSeconds !== 81.27) {
    throw new Error(`manifest.avp.durationSeconds must be 81.27`);
  }
  if (manifest.avp.width !== 1280 || manifest.avp.height !== 720) {
    throw new Error(`manifest.avp dimensions must be 1280x720`);
  }
  if (manifest.avp.captureMethod !== 'narrated-live-browser-capture-sequence') {
    throw new Error(`manifest.avp.captureMethod must be 'narrated-live-browser-capture-sequence'`);
  }
  if (manifest.avp.narrationKind !== 'synthetic-speech') {
    throw new Error(`manifest.avp.narrationKind must be 'synthetic-speech'`);
  }
  if (manifest.avp.voice !== 'Microsoft Zira Desktop') {
    throw new Error(`manifest.avp.voice must be 'Microsoft Zira Desktop'`);
  }
  assertIsoTime(manifest.avp.sourceObservedAt, 'manifest.avp.sourceObservedAt');
  if (manifest.avp.sourceAttribution !== 'historical-record; deployed-revision-unobserved') {
    throw new Error(
      `manifest.avp.sourceAttribution must be 'historical-record; deployed-revision-unobserved'`,
    );
  }
  if (manifest.avp.captionsMode !== 'webvtt') {
    throw new Error(`manifest.avp.captionsMode must be 'webvtt'`);
  }
  if (manifest.avp.isVerbatimTranscript !== true) {
    throw new Error(`manifest.avp.isVerbatimTranscript must be true`);
  }
  if (!Array.isArray(manifest.avp.chapters) || manifest.avp.chapters.length !== 8) {
    throw new Error(`manifest.avp.chapters must contain exactly 8 chapters`);
  }
  const chapterKeys = new Set();
  for (const [idx, chapter] of manifest.avp.chapters.entries()) {
    assertExactKeys(chapter, CHAPTER_KEYS, `manifest.avp.chapters[${idx}]`);
    assertNonEmptyString(chapter.key, `manifest.avp.chapters[${idx}].key`);
    if (chapterKeys.has(chapter.key)) {
      throw new Error(`Duplicate chapter key: ${chapter.key}`);
    }
    chapterKeys.add(chapter.key);
    assertNonEmptyString(chapter.title, `manifest.avp.chapters[${idx}].title`);
    validateSafeRelativePath(chapter.screenshot, `manifest.avp.chapters[${idx}].screenshot`);
    if (typeof chapter.clipSeconds !== 'number' || !Number.isFinite(chapter.clipSeconds) || chapter.clipSeconds <= 0) {
      throw new Error(`manifest.avp.chapters[${idx}].clipSeconds must be a positive number`);
    }
  }

  // screenshots
  if (!Array.isArray(manifest.screenshots) || manifest.screenshots.length !== 2) {
    throw new Error(`manifest.screenshots must contain exactly 2 entries`);
  }
  const expectedShots = {
    home: { file: 'captures/barion-current-home.webp', width: 1366, height: 900 },
    source: { file: 'captures/barion-current-source.webp', width: 390, height: 844 },
  };
  const seenShotRoles = new Set();
  for (const [idx, shot] of manifest.screenshots.entries()) {
    assertExactKeys(shot, SCREENSHOT_KEYS, `manifest.screenshots[${idx}]`);
    if (shot.role !== 'home' && shot.role !== 'source') {
      throw new Error(`Invalid screenshot role: ${String(shot.role)}`);
    }
    if (seenShotRoles.has(shot.role)) {
      throw new Error(`Duplicate screenshot role: ${shot.role}`);
    }
    seenShotRoles.add(shot.role);
    const spec = expectedShots[shot.role];
    validateSafeRelativePath(shot.file, `manifest.screenshots[${idx}].file`);
    if (shot.file !== spec.file || shot.width !== spec.width || shot.height !== spec.height) {
      throw new Error(
        `Screenshot ${shot.role} must match ${spec.file} (${spec.width}x${spec.height})`,
      );
    }
    assertIsoTime(shot.capturedAt, `manifest.screenshots[${idx}].capturedAt`);
    assertDateOnly(shot.priorDisplayDate, `manifest.screenshots[${idx}].priorDisplayDate`);
    assertGitSha(shot.sourceBaseRevision, `manifest.screenshots[${idx}].sourceBaseRevision`);
    if (shot.sourceWorkingTree !== 'modified') {
      throw new Error(`manifest.screenshots[${idx}].sourceWorkingTree must be 'modified'`);
    }
    if (shot.historical !== true) {
      throw new Error(`manifest.screenshots[${idx}].historical must be true`);
    }
    assertNonEmptyString(shot.attributionNote, `manifest.screenshots[${idx}].attributionNote`);
  }

  // evidence
  assertExactKeys(manifest.evidence, EVIDENCE_KEYS, 'manifest.evidence');
  if (manifest.evidence.file !== 'evidence/verification.json') {
    throw new Error(`manifest.evidence.file must be 'evidence/verification.json'`);
  }
  if (manifest.evidence.kind !== 'historical-application-verification') {
    throw new Error(`manifest.evidence.kind must be 'historical-application-verification'`);
  }
  if (manifest.evidence.contentEncoding !== 'utf8-preserved') {
    throw new Error(`manifest.evidence.contentEncoding must be 'utf8-preserved'`);
  }

  // files
  const expectedRoleCount = Object.keys(FIXED_PAYLOAD_SPEC).length;
  if (!Array.isArray(manifest.files) || manifest.files.length !== expectedRoleCount) {
    throw new Error(`manifest.files must contain exactly ${expectedRoleCount} entries`);
  }
  const seenRoles = new Set();
  const seenSourcePaths = new Set();
  const seenPortfolioPaths = new Set();
  let previousSourcePath = null;

  for (const [idx, row] of manifest.files.entries()) {
    assertExactKeys(row, FILE_ROW_KEYS, `manifest.files[${idx}]`);
    assertNonEmptyString(row.role, `manifest.files[${idx}].role`);
    validateSafeRelativePath(row.sourcePath, `manifest.files[${idx}].sourcePath`);
    validateSafePortfolioPath(row.portfolioPath, `manifest.files[${idx}].portfolioPath`);

    if (seenRoles.has(row.role)) {
      throw new Error(`Duplicate role in manifest.files: ${row.role}`);
    }
    if (seenSourcePaths.has(row.sourcePath)) {
      throw new Error(`Duplicate sourcePath in manifest.files: ${row.sourcePath}`);
    }
    if (seenPortfolioPaths.has(row.portfolioPath)) {
      throw new Error(`Duplicate portfolioPath in manifest.files: ${row.portfolioPath}`);
    }
    seenRoles.add(row.role);
    seenSourcePaths.add(row.sourcePath);
    seenPortfolioPaths.add(row.portfolioPath);

    const spec = FIXED_PAYLOAD_SPEC[row.role];
    if (!spec) {
      throw new Error(`Unknown role in manifest.files: ${row.role}`);
    }
    if (row.sourcePath !== spec.sourcePath) {
      throw new Error(
        `Role ${row.role} sourcePath mismatch: expected ${spec.sourcePath}, got ${row.sourcePath}`,
      );
    }
    if (row.portfolioPath !== spec.portfolioPath) {
      throw new Error(
        `Role ${row.role} portfolioPath mismatch: expected ${spec.portfolioPath}, got ${row.portfolioPath}`,
      );
    }
    if (row.encoding !== spec.encoding) {
      throw new Error(
        `Role ${row.role} encoding mismatch: expected ${spec.encoding}, got ${row.encoding}`,
      );
    }
    if (previousSourcePath !== null && compareAscii(previousSourcePath, row.sourcePath) >= 0) {
      throw new Error(
        `manifest.files must be lexically sorted by sourcePath (${previousSourcePath} >= ${row.sourcePath})`,
      );
    }
    previousSourcePath = row.sourcePath;

    if (!Number.isSafeInteger(row.bytes) || row.bytes <= 0) {
      throw new Error(`manifest.files[${idx}].bytes must be a positive safe integer`);
    }
    assertSha256(row.sha256, `manifest.files[${idx}].sha256`);
  }
}

function validateMetadataSidecar(metadataBuf, manifest, payloadMap) {
  const metadataText = assertUtf8Lf(metadataBuf, 'media/metadata.json');
  assertTextHygiene(metadataText, 'media/metadata.json');

  let metadata;
  try {
    metadata = JSON.parse(metadataText);
  } catch (error) {
    throw new Error(`Invalid JSON in media/metadata.json: ${error.message}`);
  }
  if (`${JSON.stringify(metadata, null, 2)}\n` !== metadataText) {
    throw new Error('media/metadata.json is not canonical 2-space LF JSON');
  }

  assertExactKeys(metadata, METADATA_KEYS, 'media/metadata.json');
  assertIsoTime(metadata.generatedAt, 'media/metadata.json.generatedAt');
  if (metadata.liveUrl !== manifest.demo.url) {
    throw new Error(`media/metadata.json.liveUrl must match manifest.demo.url`);
  }
  if (
    typeof metadata.sourceCommit !== 'string' ||
    metadata.sourceCommit.length < 7 ||
    !manifest.revisions.mediaRevision.startsWith(metadata.sourceCommit)
  ) {
    throw new Error(
      `media/metadata.json.sourceCommit (${String(metadata.sourceCommit)}) must match manifest.revisions.mediaRevision`,
    );
  }
  if (metadata.resolution !== `${manifest.avp.width}x${manifest.avp.height}`) {
    throw new Error(`media/metadata.json.resolution must be ${manifest.avp.width}x${manifest.avp.height}`);
  }
  if (metadata.durationSeconds !== manifest.avp.durationSeconds) {
    throw new Error(`media/metadata.json.durationSeconds must match manifest.avp.durationSeconds`);
  }
  if (metadata.narration !== manifest.avp.voice) {
    throw new Error(`media/metadata.json.narration must match manifest.avp.voice`);
  }

  if (!Array.isArray(metadata.chapters) || metadata.chapters.length !== manifest.avp.chapters.length) {
    throw new Error(`media/metadata.json.chapters must contain ${manifest.avp.chapters.length} entries`);
  }
  for (const [idx, chapter] of metadata.chapters.entries()) {
    assertExactKeys(chapter, CHAPTER_KEYS, `media/metadata.json.chapters[${idx}]`);
    const expected = manifest.avp.chapters[idx];
    if (
      chapter.key !== expected.key ||
      chapter.title !== expected.title ||
      chapter.screenshot !== expected.screenshot ||
      chapter.clipSeconds !== expected.clipSeconds
    ) {
      throw new Error(`media/metadata.json.chapters[${idx}] does not match manifest.avp.chapters[${idx}]`);
    }
  }

  if (!Array.isArray(metadata.assets) || metadata.assets.length !== AVP_PORTFOLIO_PATHS.length) {
    throw new Error(
      `media/metadata.json.assets must contain exactly ${AVP_PORTFOLIO_PATHS.length} AVP entries (no self-hash or manifest hash)`,
    );
  }
  const seenPaths = new Set();
  for (const [idx, asset] of metadata.assets.entries()) {
    assertExactKeys(asset, METADATA_ASSET_KEYS, `media/metadata.json.assets[${idx}]`);
    validateSafePortfolioPath(asset.path, `media/metadata.json.assets[${idx}].path`);
    if (!AVP_PORTFOLIO_PATHS.includes(asset.path)) {
      throw new Error(`Unexpected or circular path in media/metadata.json.assets: ${asset.path}`);
    }
    if (seenPaths.has(asset.path)) {
      throw new Error(`Duplicate path in media/metadata.json.assets: ${asset.path}`);
    }
    seenPaths.add(asset.path);

    const manifestRow = manifest.files.find((row) => row.portfolioPath === asset.path);
    const payload = payloadMap.get(manifestRow.sourcePath);
    if (asset.bytes !== payload.bytes || asset.sha256 !== payload.sha256) {
      throw new Error(
        `media/metadata.json asset mismatch for ${asset.path}: expected ${payload.bytes}B/${payload.sha256}, got ${asset.bytes}B/${asset.sha256}`,
      );
    }
  }
}

function validateCaptionsAndTranscript(vttText, transcriptText, manifest) {
  if (!vttText.startsWith('WEBVTT\n')) {
    throw new Error('media/walkthrough.vtt must begin with WEBVTT header');
  }
  const cueMatches = vttText.match(/^\d{2}:\d{2}:\d{2}\.\d{3} --> \d{2}:\d{2}:\d{2}\.\d{3}$/gm) || [];
  if (cueMatches.length !== 13) {
    throw new Error(`media/walkthrough.vtt must contain 13 cues; found ${cueMatches.length}`);
  }
  if (!transcriptText.includes('href="/demos/barion/media/overview.css"')) {
    throw new Error('transcript.html is missing stylesheet link /demos/barion/media/overview.css');
  }
  if (!transcriptText.includes('href="/projects/barion#product"')) {
    throw new Error('transcript.html is missing back-link /projects/barion#product');
  }
  if (!/not medical advice/i.test(transcriptText)) {
    throw new Error('transcript.html is missing study-aid / not medical advice disclosure');
  }
  for (const chapter of manifest.avp.chapters) {
    if (!transcriptText.includes(`<article id="${chapter.key}">`)) {
      throw new Error(`transcript.html is missing chapter article #${chapter.key}`);
    }
  }
}

function validateEvidenceJson(evidenceText, manifest) {
  let evidence;
  try {
    evidence = JSON.parse(evidenceText);
  } catch (error) {
    throw new Error(`Invalid JSON in evidence/verification.json: ${error.message}`);
  }
  if (evidence.baseCommit !== manifest.revisions.testedRevision) {
    throw new Error(
      `evidence/verification.json baseCommit (${String(evidence.baseCommit)}) does not match manifest.revisions.testedRevision (${manifest.revisions.testedRevision})`,
    );
  }
  if (evidence.executedOn !== manifest.revisions.testedDate) {
    throw new Error(
      `evidence/verification.json executedOn (${String(evidence.executedOn)}) does not match manifest.revisions.testedDate (${manifest.revisions.testedDate})`,
    );
  }
  if (evidence.demoUrl !== manifest.demo.url) {
    throw new Error(
      `evidence/verification.json demoUrl (${String(evidence.demoUrl)}) does not match manifest.demo.url (${manifest.demo.url})`,
    );
  }
  assertPlainObject(evidence.publicDemoBoundaries, 'evidence/verification.json.publicDemoBoundaries');
  if (
    evidence.publicDemoBoundaries.signupRequiredForLocalStudy !==
      manifest.demo.signupRequiredForLocalStudy ||
    evidence.publicDemoBoundaries.cloudAiRequiresSignIn !== manifest.demo.cloudAiRequiresSignIn ||
    evidence.publicDemoBoundaries.medicalAdvice !== manifest.demo.medicalAdvice
  ) {
    throw new Error('evidence/verification.json publicDemoBoundaries disagree with manifest.demo');
  }
  assertPlainObject(evidence.liveHeaders, 'evidence/verification.json.liveHeaders');
  if (
    evidence.liveHeaders.crossOriginOpenerPolicy !==
      manifest.demo.requiredHeaders.crossOriginOpenerPolicy ||
    evidence.liveHeaders.crossOriginEmbedderPolicy !==
      manifest.demo.requiredHeaders.crossOriginEmbedderPolicy ||
    evidence.liveHeaders.xFrameOptions !== manifest.demo.requiredHeaders.xFrameOptions
  ) {
    throw new Error('evidence/verification.json liveHeaders disagree with manifest.demo.requiredHeaders');
  }
}

export function verifyShowcasePackage(sourceDir, options = {}) {
  const { realRoot } = collectContainedPackageFiles(sourceDir);

  const readmePath = path.join(realRoot, 'README.md');
  const readmeBuf = fs.readFileSync(readmePath);
  const readmeText = assertUtf8Lf(readmeBuf, 'README.md');
  assertTextHygiene(readmeText, 'README.md');

  const manifestPath = path.join(realRoot, 'manifest.json');
  const manifestBuf = fs.readFileSync(manifestPath);
  const manifestText = assertUtf8Lf(manifestBuf, 'manifest.json');
  assertTextHygiene(manifestText, 'manifest.json');

  let manifest;
  try {
    manifest = JSON.parse(manifestText);
  } catch (error) {
    throw new Error(`Invalid JSON in manifest.json: ${error.message}`);
  }
  if (`${JSON.stringify(manifest, null, 2)}\n` !== manifestText) {
    throw new Error('manifest.json is not canonical 2-space LF JSON');
  }

  validateManifestSchema(manifest);

  const payloadMap = new Map();
  for (const row of manifest.files) {
    const absPath = path.resolve(realRoot, ...row.sourcePath.split('/'));
    const realFile = fs.realpathSync(absPath);
    if (!realFile.startsWith(`${realRoot}${path.sep}`)) {
      throw new Error(`Payload file escapes showcase root: ${row.sourcePath}`);
    }
    const buf = fs.readFileSync(realFile);
    const actualSha = sha256Buffer(buf);
    if (buf.length !== row.bytes) {
      throw new Error(
        `Byte length mismatch for ${row.sourcePath}: manifest=${row.bytes}, disk=${buf.length}`,
      );
    }
    if (actualSha !== row.sha256) {
      throw new Error(
        `SHA-256 mismatch for ${row.sourcePath}: manifest=${row.sha256}, disk=${actualSha}`,
      );
    }

    let decodedText = null;
    if (row.encoding === 'utf8-lf') {
      decodedText = assertUtf8Lf(buf, row.sourcePath);
      assertTextHygiene(decodedText, row.sourcePath);
    } else if (row.encoding === 'utf8-preserved') {
      decodedText = decodeStrictUtf8(buf, row.sourcePath);
      assertTextHygiene(decodedText, row.sourcePath);
    } else if (row.encoding === 'binary') {
      assertBinarySignature(row.sourcePath, buf);
    }

    payloadMap.set(row.sourcePath, {
      role: row.role,
      bytes: buf.length,
      sha256: actualSha,
      buffer: buf,
      text: decodedText,
    });
  }

  validateMetadataSidecar(payloadMap.get('media/metadata.json').buffer, manifest, payloadMap);
  validateCaptionsAndTranscript(
    payloadMap.get('media/walkthrough.vtt').text,
    payloadMap.get('transcript.html').text,
    manifest,
  );
  validateEvidenceJson(payloadMap.get('evidence/verification.json').text, manifest);

  if (typeof options.expectedChangesSha256 === 'string') {
    if (manifest.packageSource.changesSha256 !== options.expectedChangesSha256) {
      throw new Error(
        `packageSource.changesSha256 mismatch: expected ${options.expectedChangesSha256}, got ${String(manifest.packageSource.changesSha256)}`,
      );
    }
  }

  return {
    root: realRoot,
    manifestSha256: sha256Buffer(manifestBuf),
    manifestBytes: manifestBuf.length,
    manifest,
    fileCount: ALLOWED_PACKAGE_FILES.length,
  };
}

function parseCliArgs(argv) {
  let source = 'showcase';
  for (let idx = 0; idx < argv.length; idx += 1) {
    const arg = argv[idx];
    if (arg === '--source') {
      source = argv[idx + 1] ?? '';
      idx += 1;
    } else if (arg.startsWith('--source=')) {
      source = arg.slice('--source='.length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!source) {
    throw new Error('--source requires a directory path');
  }
  return { source: path.resolve(source) };
}

const isMain =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  try {
    const { source } = parseCliArgs(process.argv.slice(2));
    const result = verifyShowcasePackage(source);
    console.log(
      `Verified Barion showcase package (${result.fileCount} files) at ${result.root}\n` +
        `manifest.json: ${result.manifestBytes} bytes, sha256=${result.manifestSha256}`,
    );
  } catch (error) {
    console.error(`Showcase verification failed: ${error.message}`);
    process.exit(1);
  }
}
