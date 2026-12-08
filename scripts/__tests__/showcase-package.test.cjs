const test = require('node:test');
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '../..');
const SHOWCASE_DIR = path.join(REPO_ROOT, 'showcase');

const ACCEPTED_PRODUCER_BASELINE = 'fe6a67b74755d40b6e06a3cb1dae28b486c1feed';
const ACCEPTED_PRODUCER_WORKING_TREE = 'clean';
const ACCEPTED_PRODUCER_CHANGES_SHA256 = null;
const ACCEPTED_MANIFEST_BYTES = 7202;
const ACCEPTED_MANIFEST_SHA256 =
  '455bb0cbea9d87bcdb6a39b71c699f44406757473847f880cc649cf5f9f67130';
const ACCEPTED_SIDECAR_BYTES = 2400;
const ACCEPTED_SIDECAR_SHA256 =
  '1e2f53e31ffca23ef740d5f717a53ce40b46b4089ca73a96c490ed599d116618';
const MODELED_LF_CHECKOUT_CHANGES_SHA256 =
  '290fc2efbf9fcdf79cc325e7b722df7042e8b4e1e1d6e5e0a6ba742d377f77be';

let verifierMod;
let packagerMod;

async function loadModules() {
  if (!verifierMod) {
    verifierMod = await import('../verify-showcase-package.mjs');
    packagerMod = await import('../package-barion-showcase.mjs');
  }
  return { verifierMod, packagerMod };
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function expectedRawChangesDigest(repoDir, inputs) {
  const lines = inputs.map((relPath) => {
    const buf = fs.readFileSync(path.join(repoDir, ...relPath.split('/')));
    return `${relPath}:${sha256(buf)}\n`;
  });
  return sha256(Buffer.from(lines.join(''), 'utf8'));
}

function writeFixtureInputs(repoDir, inputs, { crlfTracked = false } = {}) {
  const eol = crlfTracked ? '\r\n' : '\n';
  const trackedSet = new Set([
    'package.json',
    'scripts/build-barion-avp.py',
    'scripts/capture-barion-showcase.mjs',
  ]);
  for (const relPath of inputs) {
    const dest = path.join(repoDir, ...relPath.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const lineEnd = trackedSet.has(relPath) ? eol : '\n';
    fs.writeFileSync(dest, `# fixture ${relPath}${lineEnd}line-two${lineEnd}`, 'utf8');
  }
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function rewriteManifestForTamperedFile(pkgDir, sourcePath, newBuf) {
  const manifestPath = path.join(pkgDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const row = manifest.files.find((item) => item.sourcePath === sourcePath);
  assert.ok(row, `Missing manifest row for ${sourcePath}`);
  row.bytes = newBuf.length;
  row.sha256 = sha256(newBuf);
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

test('canonical showcase package passes verification against accepted provenance, preserves §2.1 hashes, and keeps evidence CRLF intact', async () => {
  const { verifierMod: v, packagerMod: p } = await loadModules();
  assert.equal(fs.existsSync(SHOWCASE_DIR), true, 'Expected showcase/ package directory to exist');

  // Retained package verification checks the explicitly accepted producer identity
  // rather than assuming the validation checkout reproduces original Windows CRLF bytes.
  const result = v.verifyShowcasePackage(SHOWCASE_DIR);

  assert.equal(result.fileCount, 11);
  assert.equal(result.manifestBytes, ACCEPTED_MANIFEST_BYTES);
  assert.equal(result.manifestSha256, ACCEPTED_MANIFEST_SHA256);
  assert.equal(result.manifest.schemaVersion, 1);
  assert.equal(result.manifest.packageSource.baselineRevision, ACCEPTED_PRODUCER_BASELINE);
  assert.equal(result.manifest.packageSource.workingTree, ACCEPTED_PRODUCER_WORKING_TREE);
  assert.equal(result.manifest.packageSource.changesSha256, ACCEPTED_PRODUCER_CHANGES_SHA256);
  assert.equal(result.manifest.revisions.observedDeployedRevision, null);
  assert.equal(result.manifest.revisions.observedDeployedAt, null);
  assert.equal(result.manifest.demo.resetSupported, false);

  for (const anchor of p.PRESERVED_BOOTSTRAP_ASSETS) {
    const fileBuf = fs.readFileSync(path.join(SHOWCASE_DIR, ...anchor.sourcePath.split('/')));
    assert.equal(fileBuf.length, anchor.bytes, `Byte size drift for ${anchor.sourcePath}`);
    assert.equal(sha256(fileBuf), anchor.sha256, `SHA-256 drift for ${anchor.sourcePath}`);
  }

  const sidecarBuf = fs.readFileSync(path.join(SHOWCASE_DIR, 'media', 'metadata.json'));
  assert.equal(sidecarBuf.length, ACCEPTED_SIDECAR_BYTES);
  assert.equal(sha256(sidecarBuf), ACCEPTED_SIDECAR_SHA256);

  const evidenceBuf = fs.readFileSync(path.join(SHOWCASE_DIR, 'evidence', 'verification.json'));
  const crlfCount = (evidenceBuf.toString('latin1').match(/\r\n/g) || []).length;
  assert.equal(crlfCount, 44, 'Historical verification.json must preserve exact 44 CRLF pairs');

  assert.throws(
    () =>
      v.verifyShowcasePackage(SHOWCASE_DIR, {
        expectedChangesSha256: '0'.repeat(64),
      }),
    /packageSource\.changesSha256 mismatch/,
  );
});

test('computeProducerChangesSha256 hashes exact raw bytes, distinguishes CRLF vs LF inputs, and leaves retained package provenance intact', async () => {
  const { packagerMod: p, verifierMod: v } = await loadModules();
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'barion-producer-digest-'));
  try {
    const crlfRepo = path.join(tmpBase, 'crlf-repo');
    const lfRepo = path.join(tmpBase, 'lf-repo');
    writeFixtureInputs(crlfRepo, p.PRODUCER_SOURCE_INPUTS, { crlfTracked: true });
    writeFixtureInputs(lfRepo, p.PRODUCER_SOURCE_INPUTS, { crlfTracked: false });

    const expectedCrlf = expectedRawChangesDigest(crlfRepo, p.PRODUCER_SOURCE_INPUTS);
    const expectedLf = expectedRawChangesDigest(lfRepo, p.PRODUCER_SOURCE_INPUTS);
    assert.notEqual(expectedCrlf, expectedLf, 'CRLF and LF source inputs must produce distinct digests');
    assert.equal(p.computeProducerChangesSha256(crlfRepo), expectedCrlf);
    assert.equal(p.computeProducerChangesSha256(lfRepo), expectedLf);

    // Disposable in-temp-dir LF-EOL fixture modeling an LF checkout of current producer inputs
    // (this models raw input EOL sensitivity only and is not Linux execution evidence).
    const modeledLfRepo = path.join(tmpBase, 'modeled-lf-checkout');
    for (const relPath of p.PRODUCER_SOURCE_INPUTS) {
      const srcBuf = fs.readFileSync(path.join(REPO_ROOT, ...relPath.split('/')));
      const lfText = srcBuf.toString('utf8').replace(/\r\n/g, '\n');
      const dest = path.join(modeledLfRepo, ...relPath.split('/'));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, lfText, 'utf8');
    }

    const modeledLfDigest = p.computeProducerChangesSha256(modeledLfRepo);
    assert.equal(modeledLfDigest, expectedRawChangesDigest(modeledLfRepo, p.PRODUCER_SOURCE_INPUTS));
    assert.equal(modeledLfDigest, MODELED_LF_CHECKOUT_CHANGES_SHA256);

    // Retained canonical package remains valid under its accepted Windows provenance,
    // while enforcing the modeled LF checkout digest as expectedChangesSha256 rejects it.
    const verified = v.verifyShowcasePackage(SHOWCASE_DIR);
    assert.equal(verified.manifestSha256, ACCEPTED_MANIFEST_SHA256);
    assert.throws(
      () =>
        v.verifyShowcasePackage(SHOWCASE_DIR, {
          expectedChangesSha256: modeledLfDigest,
        }),
      /packageSource\.changesSha256 mismatch/,
    );
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('intentional temporary packaging records its own source-input digest for modified/non-null and supports clean/null provenance', async () => {
  const { packagerMod: p, verifierMod: v } = await loadModules();
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'barion-showcase-provenance-'));
  try {
    const lfFixtureRepo = path.join(tmpBase, 'lf-fixture-repo');
    writeFixtureInputs(lfFixtureRepo, p.PRODUCER_SOURCE_INPUTS, { crlfTracked: false });
    const expectedFixtureDigest = expectedRawChangesDigest(lfFixtureRepo, p.PRODUCER_SOURCE_INPUTS);

    const modOut = path.join(tmpBase, 'out-modified');
    const modRes = p.packageBarionShowcase({
      repoRoot: lfFixtureRepo,
      sourceDir: SHOWCASE_DIR,
      outDir: modOut,
      baselineRevision: ACCEPTED_PRODUCER_BASELINE,
      workingTree: 'modified',
    });
    assert.equal(modRes.manifest.packageSource.baselineRevision, ACCEPTED_PRODUCER_BASELINE);
    assert.equal(modRes.manifest.packageSource.workingTree, 'modified');
    assert.equal(modRes.manifest.packageSource.changesSha256, expectedFixtureDigest);
    assert.notEqual(expectedFixtureDigest, ACCEPTED_PRODUCER_CHANGES_SHA256);
    v.verifyShowcasePackage(modOut, { expectedChangesSha256: expectedFixtureDigest });
    assert.throws(
      () => v.verifyShowcasePackage(modOut, { expectedChangesSha256: '0'.repeat(64) }),
      /packageSource\.changesSha256 mismatch/,
    );

    for (const row of modRes.manifest.files) {
      const actualBuf = fs.readFileSync(path.join(modOut, ...row.sourcePath.split('/')));
      const retainedBuf = fs.readFileSync(path.join(SHOWCASE_DIR, ...row.sourcePath.split('/')));
      assert.equal(actualBuf.equals(retainedBuf), true, `Payload mismatch for ${row.sourcePath}`);
    }

    const cleanOut1 = path.join(tmpBase, 'out-clean-1');
    const cleanOut2 = path.join(tmpBase, 'out-clean-2');
    const cleanRes1 = p.packageBarionShowcase({
      repoRoot: lfFixtureRepo,
      sourceDir: SHOWCASE_DIR,
      outDir: cleanOut1,
      baselineRevision: ACCEPTED_PRODUCER_BASELINE,
      workingTree: 'clean',
    });
    const cleanRes2 = p.packageBarionShowcase({
      repoRoot: lfFixtureRepo,
      sourceDir: SHOWCASE_DIR,
      outDir: cleanOut2,
      baselineRevision: ACCEPTED_PRODUCER_BASELINE,
      workingTree: 'clean',
    });

    assert.equal(cleanRes1.manifest.packageSource.baselineRevision, ACCEPTED_PRODUCER_BASELINE);
    assert.equal(cleanRes1.manifest.packageSource.workingTree, 'clean');
    assert.equal(cleanRes1.manifest.packageSource.changesSha256, null);
    assert.notEqual(cleanRes1.manifestSha256, modRes.manifestSha256);
    assert.equal(cleanRes1.manifestSha256, cleanRes2.manifestSha256);
    v.verifyShowcasePackage(cleanOut1);

    for (const rel of v.ALLOWED_PACKAGE_FILES) {
      const b1 = fs.readFileSync(path.join(cleanOut1, ...rel.split('/')));
      const b2 = fs.readFileSync(path.join(cleanOut2, ...rel.split('/')));
      assert.equal(b1.equals(b2), true, `Clean-branch byte difference for ${rel}`);
    }

    // Modified workingTree must reject null changesSha256
    const cleanManifestPath = path.join(cleanOut1, 'manifest.json');
    const badManifest = JSON.parse(fs.readFileSync(cleanManifestPath, 'utf8'));
    badManifest.packageSource.workingTree = 'modified';
    fs.writeFileSync(cleanManifestPath, `${JSON.stringify(badManifest, null, 2)}\n`, 'utf8');
    assert.throws(
      () => v.verifyShowcasePackage(cleanOut1),
      /changesSha256 must be 64 lowercase hex characters/,
    );
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('repeat package assembly from local showcase inputs is byte-identical across all 11 files', async () => {
  const { packagerMod: p, verifierMod: v } = await loadModules();
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'barion-showcase-repeat-'));
  try {
    const out1 = path.join(tmpBase, 'run1');
    const out2 = path.join(tmpBase, 'run2');

    const res1 = p.packageBarionShowcase({
      repoRoot: REPO_ROOT,
      sourceDir: SHOWCASE_DIR,
      outDir: out1,
      baselineRevision: ACCEPTED_PRODUCER_BASELINE,
      workingTree: 'modified',
    });
    const res2 = p.packageBarionShowcase({
      repoRoot: REPO_ROOT,
      sourceDir: SHOWCASE_DIR,
      outDir: out2,
      baselineRevision: ACCEPTED_PRODUCER_BASELINE,
      workingTree: 'modified',
    });

    assert.equal(res1.manifest.packageSource.changesSha256, p.computeProducerChangesSha256(REPO_ROOT));
    assert.equal(res1.manifestSha256, res2.manifestSha256);
    for (const rel of v.ALLOWED_PACKAGE_FILES) {
      const b1 = fs.readFileSync(path.join(out1, ...rel.split('/')));
      const b2 = fs.readFileSync(path.join(out2, ...rel.split('/')));
      assert.equal(b1.equals(b2), true, `Byte difference on repeat packaging for ${rel}`);
    }
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('bootstrap mode rejects tampered source assets without creating output', async () => {
  const { packagerMod: p } = await loadModules();
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'barion-showcase-bootstrap-neg-'));
  try {
    const fakePortfolio = path.join(tmpBase, 'portfolio');
    const outDir = path.join(tmpBase, 'out');
    for (const asset of p.PRESERVED_BOOTSTRAP_ASSETS) {
      const src = path.join(SHOWCASE_DIR, ...asset.sourcePath.split('/'));
      const dst = path.join(fakePortfolio, ...asset.bootstrapRelPath.split('/'));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }
    const targetVtt = path.join(fakePortfolio, 'public', 'demos', 'barion', 'media', 'walkthrough.vtt');
    fs.writeFileSync(targetVtt, fs.readFileSync(targetVtt, 'utf8').replace(/\n/g, '\r\n'), 'utf8');

    assert.throws(
      () =>
        p.packageBarionShowcase({
          repoRoot: REPO_ROOT,
          bootstrapDir: fakePortfolio,
          outDir,
        }),
      /Preservation anchor mismatch/,
    );
    assert.equal(fs.existsSync(outDir), false, 'Failed bootstrap must not create output directory');
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('verifier rejects negative fixtures: CRLF text, hash/size mismatch, tampered binary/evidence, missing/extra files, bad schema, unsafe paths, and symlink/junction escape', async () => {
  const { verifierMod: v } = await loadModules();
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'barion-showcase-neg-'));

  function withCopy(fn) {
    const pkgDir = fs.mkdtempSync(path.join(tmpBase, 'case-'));
    copyDirRecursive(SHOWCASE_DIR, pkgDir);
    return fn(pkgDir);
  }

  try {
    // 1. CRLF conversion of walkthrough.vtt (hash mismatch)
    withCopy((pkgDir) => {
      const vttPath = path.join(pkgDir, 'media', 'walkthrough.vtt');
      const crlfBuf = Buffer.from(fs.readFileSync(vttPath, 'utf8').replace(/\n/g, '\r\n'), 'utf8');
      fs.writeFileSync(vttPath, crlfBuf);
      assert.throws(() => v.verifyShowcasePackage(pkgDir), /Byte length mismatch|SHA-256 mismatch/);
    });

    // 2. CRLF conversion of walkthrough.vtt even if manifest hash updated (encoding policy)
    withCopy((pkgDir) => {
      const vttPath = path.join(pkgDir, 'media', 'walkthrough.vtt');
      const crlfBuf = Buffer.from(fs.readFileSync(vttPath, 'utf8').replace(/\n/g, '\r\n'), 'utf8');
      fs.writeFileSync(vttPath, crlfBuf);
      rewriteManifestForTamperedFile(pkgDir, 'media/walkthrough.vtt', crlfBuf);
      assert.throws(() => v.verifyShowcasePackage(pkgDir), /pure LF/);
    });

    // 3. CRLF conversion of media/metadata.json even if manifest hash updated
    withCopy((pkgDir) => {
      const metaPath = path.join(pkgDir, 'media', 'metadata.json');
      const crlfBuf = Buffer.from(fs.readFileSync(metaPath, 'utf8').replace(/\n/g, '\r\n'), 'utf8');
      fs.writeFileSync(metaPath, crlfBuf);
      rewriteManifestForTamperedFile(pkgDir, 'media/metadata.json', crlfBuf);
      assert.throws(() => v.verifyShowcasePackage(pkgDir), /pure LF/);
    });

    // 4. Tampered binary (poster.jpg)
    withCopy((pkgDir) => {
      const posterPath = path.join(pkgDir, 'media', 'poster.jpg');
      const buf = fs.readFileSync(posterPath);
      buf[buf.length - 1] ^= 0xff;
      fs.writeFileSync(posterPath, buf);
      assert.throws(() => v.verifyShowcasePackage(pkgDir), /SHA-256 mismatch/);
    });

    // 5. Normalizing preserved historical evidence CRLF to LF fails
    withCopy((pkgDir) => {
      const evPath = path.join(pkgDir, 'evidence', 'verification.json');
      const lfBuf = Buffer.from(fs.readFileSync(evPath, 'utf8').replace(/\r\n/g, '\n'), 'utf8');
      fs.writeFileSync(evPath, lfBuf);
      assert.throws(() => v.verifyShowcasePackage(pkgDir), /Byte length mismatch/);
    });

    // 6. Missing payload file
    withCopy((pkgDir) => {
      fs.rmSync(path.join(pkgDir, 'media', 'poster.jpg'));
      assert.throws(() => v.verifyShowcasePackage(pkgDir), /Missing required file/);
    });

    // 7. Unexpected extra file
    withCopy((pkgDir) => {
      fs.writeFileSync(path.join(pkgDir, '.env'), 'SECRET=1\n', 'utf8');
      assert.throws(() => v.verifyShowcasePackage(pkgDir), /Unexpected file/);
    });

    // 8. Unsupported schemaVersion
    withCopy((pkgDir) => {
      const manifestPath = path.join(pkgDir, 'manifest.json');
      const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      m.schemaVersion = 2;
      fs.writeFileSync(manifestPath, `${JSON.stringify(m, null, 2)}\n`, 'utf8');
      assert.throws(() => v.verifyShowcasePackage(pkgDir), /Unsupported manifest\.schemaVersion/);
    });

    // 9. Unknown field in manifest
    withCopy((pkgDir) => {
      const manifestPath = path.join(pkgDir, 'manifest.json');
      const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      m.extraField = true;
      fs.writeFileSync(manifestPath, `${JSON.stringify(m, null, 2)}\n`, 'utf8');
      assert.throws(() => v.verifyShowcasePackage(pkgDir), /keys mismatch/);
    });

    // 10. Duplicated role in manifest.files
    withCopy((pkgDir) => {
      const manifestPath = path.join(pkgDir, 'manifest.json');
      const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      m.files[1].role = m.files[0].role;
      fs.writeFileSync(manifestPath, `${JSON.stringify(m, null, 2)}\n`, 'utf8');
      assert.throws(() => v.verifyShowcasePackage(pkgDir), /Duplicate role/);
    });

    // 11. Traversal / absolute / backslash / percent-encoded paths
    for (const badPath of ['../outside.txt', '/abs/path', 'media\\poster.jpg', 'media/%2e%2e/poster.jpg']) {
      assert.throws(() => v.validateSafeRelativePath(badPath), Error, `Expected rejection for ${badPath}`);
      withCopy((pkgDir) => {
        const manifestPath = path.join(pkgDir, 'manifest.json');
        const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        m.files[0].sourcePath = badPath;
        fs.writeFileSync(manifestPath, `${JSON.stringify(m, null, 2)}\n`, 'utf8');
        assert.throws(() => v.verifyShowcasePackage(pkgDir), Error);
      });
    }

    // 12. Cyclic self-reference or wrong asset hash inside media/metadata.json
    withCopy((pkgDir) => {
      const metaPath = path.join(pkgDir, 'media', 'metadata.json');
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      meta.assets[0].path = '/demos/barion/media/metadata.json';
      const tamperedBuf = Buffer.from(`${JSON.stringify(meta, null, 2)}\n`, 'utf8');
      fs.writeFileSync(metaPath, tamperedBuf);
      rewriteManifestForTamperedFile(pkgDir, 'media/metadata.json', tamperedBuf);
      assert.throws(() => v.verifyShowcasePackage(pkgDir), /Unexpected or circular path/);
    });

    // 13. Mismatched historical evidence baseCommit vs manifest.revisions.testedRevision
    withCopy((pkgDir) => {
      const evPath = path.join(pkgDir, 'evidence', 'verification.json');
      const ev = JSON.parse(fs.readFileSync(evPath, 'utf8'));
      ev.baseCommit = '1'.repeat(40);
      const tamperedBuf = Buffer.from(`${JSON.stringify(ev, null, 2)}\r\n`, 'utf8');
      fs.writeFileSync(evPath, tamperedBuf);
      rewriteManifestForTamperedFile(pkgDir, 'evidence/verification.json', tamperedBuf);
      assert.throws(() => v.verifyShowcasePackage(pkgDir), /baseCommit/);
    });

    // 14. Symlink or junction escape outside showcase package root
    withCopy((pkgDir) => {
      const outsideDir = path.join(tmpBase, 'outside-target');
      fs.mkdirSync(outsideDir, { recursive: true });
      fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'nope\n', 'utf8');
      const linkPath = path.join(pkgDir, 'escaped-link');
      const linkType = process.platform === 'win32' ? 'junction' : 'dir';
      fs.symlinkSync(outsideDir, linkPath, linkType);
      assert.throws(() => v.verifyShowcasePackage(pkgDir), /Symlink or junction|escapes/);
    });
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('showcase:verify CLI exits 0 on valid package and non-zero on tampered package', () => {
  const verifierCli = path.join(REPO_ROOT, 'scripts', 'verify-showcase-package.mjs');
  const okRun = spawnSync(process.execPath, [verifierCli, '--source', SHOWCASE_DIR], {
    encoding: 'utf8',
  });
  assert.equal(okRun.status, 0, okRun.stderr);
  assert.match(okRun.stdout, /Verified Barion showcase package/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'barion-showcase-cli-neg-'));
  try {
    copyDirRecursive(SHOWCASE_DIR, tmpDir);
    fs.rmSync(path.join(tmpDir, 'media', 'poster.jpg'));
    const failRun = spawnSync(process.execPath, [verifierCli, '--source', tmpDir], {
      encoding: 'utf8',
    });
    assert.notEqual(failRun.status, 0);
    assert.match(failRun.stderr, /Missing required file/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Python build-barion-avp text serialization regression tests pass', () => {
  const pyTestPath = path.join(REPO_ROOT, 'scripts', '__tests__', 'test_build_barion_avp.py');
  const pythonCmd = process.platform === 'win32' ? 'python' : 'python3';
  let result = spawnSync(pythonCmd, ['-m', 'unittest', '-v', pyTestPath], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  if (result.error && pythonCmd !== 'python') {
    result = spawnSync('python', ['-m', 'unittest', '-v', pyTestPath], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
  }
  assert.equal(result.status, 0, `Python test failed:\n${result.stdout}\n${result.stderr}`);
});
