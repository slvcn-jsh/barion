# Barion — Phase 4 Producer Acceptance & LC-04 Evidence Report

- **Date:** 7 December 2026 (Asia/Manila)
- **Repository:** `C:\Users\salva\orca\workspaces\barion\showcase-standardization`
- **Branch / Baseline:** `slvcn-jsh/showcase-standardization` at `28e4070791e3973017773f90d68f00b3632f8f5b`
- **Working-Tree State:** `modified` (uncommitted Phase 4 producer implementation + this acceptance report; zero commits created)
- **Declared Executor:** Antigravity executing the Barion producer role (Codex Education assignment in `COORDINATED_IMPLEMENTATION_HANDOFF.md`)
- **Independent Review Status:** **Pending** — neither producer nor consumer self-declares independent engineering approval or production readiness.

---

## 1. Execution Environment & Tooling

| Attribute | Observed Value (Windows Producer Host) |
| :--- | :--- |
| Operating system | Windows 11 (`win32`) |
| Node.js | `v22.22.2` |
| Python | `3.12.10` (Pillow `12.3.0`, pytest `8.4.2`) |
| Git | `2.52.0.windows.1` (`core.autocrlf=true`) |
| Linux / Docker / WSL | Docker Desktop Linux engine daemon not running; `wsl --status` lists only `docker-desktop`. No Linux environment provisioned or verified. |

---

## 2. Baseline, Scoped Diff & Producer Source-Input Digest

- **Baseline commit:** `28e4070791e3973017773f90d68f00b3632f8f5b` (PR #21 merge on `master`)
- **Declared producer subset (`PRODUCER_SOURCE_INPUTS`):** `packageSource.changesSha256` = `a57ec7f4dcbeb91ceb6ff05c309a43c4dc5d3654b4742f62475dc754ea701ea6`
  *(SHA-256 over sorted `<relative-path>:<sha256>\n` lines for the 6 declared producer input files below; does not hash tests, READMEs, or unrelated repo files.)*

| Producer Source Input | Bytes | CRLF Pairs | LF-Only Lines | Raw SHA-256 |
| :--- | ---: | ---: | ---: | :--- |
| `.gitattributes` | 448 | 0 | 9 | `04595534a84637c8f668cfb88fbde5dce9ec92139f7d104a54da81c32b0a0b0a` |
| `package.json` | 5850 | 112 | 0 | `d4402fd6fb0dc86639746a549ff5a7a6b5dd2139c4870c15e0dba71a29a5d3f1` |
| `scripts/build-barion-avp.py` | 28871 | 871 | 0 | `315b32dcf9695ca0162ff152c65d5e8e24194166159d3fd4877a202160370ff3` |
| `scripts/capture-barion-showcase.mjs` | 6547 | 144 | 0 | `bbaf22fb1c62842e0349419d9a327c3824cfdef9cbcd80e48e14cbe06095ed53` |
| `scripts/package-barion-showcase.mjs` | 22300 | 0 | 550 | `f12f61d657dde2e5679a0ec92715bbd1573fb3269617da82f0887ac64a0cc5c2` |
| `scripts/verify-showcase-package.mjs` | 34856 | 0 | 934 | `610136ead59c50b50251bb15b1dab1fe3fa491afdfc8aa60f0805b1cbada2edb` |

### Scoped Workspace Inventory (`git status --short`)

- **Modified tracked files (3):**
  - `package.json` — added `showcase:package`, `showcase:verify`, and wired `scripts/__tests__/showcase-package.test.cjs` into `test:scripts`
  - `scripts/build-barion-avp.py` — deterministic LF text/JSON serialization helpers (`write_text_lf`, `write_json_lf`, `build_metadata_payload`), optional `--generated-at`, guarded `PIL` import (`require_pillow`), LF `newline="\n"` on temp scripts, preserved post-write `sha256_file`
  - `scripts/capture-barion-showcase.mjs` — optional `--source-commit` and `--captured-at` arguments plus LF/null-observed-revision provenance comment
- **Added untracked files/directories:**
  - `.gitattributes` — `showcase/** -text` plus LF policy for new showcase scripts, tests, and root `README.md`
  - `README.md` — factual root overview, live web URL, visitor isolation/OPFS/non-clinical/erasure boundaries, docs pointers, and verification commands
  - `scripts/package-barion-showcase.mjs` — deterministic schema v1 packager (`--bootstrap` read-only intake + repeatable local re-assembly)
  - `scripts/verify-showcase-package.mjs` — schema v1, allowlist, path-safety, symlink/junction containment, raw SHA-256, LF/preserved-UTF-8, sidecar, VTT/HTML/evidence cross-check, and hygiene verifier
  - `scripts/__tests__/showcase-package.test.cjs` — Node producer, repeat-assembly, tampered-bootstrap, CLI, negative fixture, and Python test runner checks
  - `scripts/__tests__/test_build_barion_avp.py` — Python `unittest` LF serialization and post-write sidecar hash tests (no FFmpeg/TTS/Pillow rendering)
  - `showcase/` — canonical 11-file export package (unchanged since initial Phase 4 assembly)
  - `docs/portfolio-showcase/PHASE4_PRODUCER_ACCEPTANCE_REPORT.md` — this acceptance record outside `showcase/`

No application runtime (`app/`, `src/`), backend services (`services/`), `supabase/`, `vercel.json`, `render.yaml`, `skipjack` worktree, or `portfolio-v2` files were modified by Barion producer work.

---

## 3. Canonical Showcase Package Identity & Inventory

- **Package root:** `C:\Users\salva\orca\workspaces\barion\showcase-standardization\showcase`
- **Manifest file:** `showcase/manifest.json` — **7,267 bytes**, raw SHA-256 `93dd058c462f868ac615e6149b21b99990daf499f72ab77156e511bc53201813`
- **Consumer receipt cross-check (passive read-only inspection):** Matches `portfolio-v2/docs/barion-package-import.json` (`manifestSha256` = `93dd058c462f868ac615e6149b21b99990daf499f72ab77156e511bc53201813`, `changesSha256` = `a57ec7f4dcbeb91ceb6ff05c309a43c4dc5d3654b4742f62475dc754ea701ea6`) and `portfolio-v2/src/content/generated/barion-showcase.json`.

| Package File | Role / Type | Bytes | Raw SHA-256 | CRLF Pairs | Disposition |
| :--- | :--- | ---: | :--- | ---: | :--- |
| `README.md` | Maintainer guide (`utf8-lf`) | 4441 | `6f6dd55e040e8440c590e30e956e7cddc7f80ef25f1c72d300e78bf9647ef94c` | 0 | Generated (`showcase/` only; never copied to `public/`) |
| `manifest.json` | Schema v1 index (`utf8-lf`) | 7267 | `93dd058c462f868ac615e6149b21b99990daf499f72ab77156e511bc53201813` | 0 | Generated canonical manifest |
| `captures/barion-current-home.webp` | `screenshot-home` (`binary`) | 52382 | `864f650092070f2f9e5fd73dd29ceff994dc89858f99405146ce7db125e35c86` | 0 | Exact §2.1 retained bytes (2026-11-15/16 `7e83b70` modified) |
| `captures/barion-current-source.webp` | `screenshot-source` (`binary`) | 27252 | `7fe1ddb28afda31e427511d441e822c5cc4099b99d9e92c10e725f60c1a19e11` | 0 | Exact §2.1 retained bytes (2026-11-15/16 `7e83b70` modified) |
| `evidence/verification.json` | `verification` (`utf8-preserved`) | 1943 | `b87a6504326ddf73453a437ea36eefcbf67cfe7346ee01c09e0c6ff246d25a2f` | 44 | Exact §2.1 retained bytes (44 CRLF pairs intact) |
| `media/barion-avp.mp4` | `avp` (`binary`) | 2679371 | `67f89bf5f96f546a06faa6e3583485549eb5e83ce73bd2f023e9876f22270445` | 35 (binary) | Exact §2.1 retained bytes (81.27s, 1280x720) |
| `media/metadata.json` | `metadata` (`utf8-lf`) | 2400 | `1e2f53e31ffca23ef740d5f717a53ce40b46b4089ca73a96c490ed599d116618` | 0 | Rebuilt LF sidecar fixing CRLF counts/hashes; chapters/narration/timestamp kept |
| `media/overview.css` | `stylesheet` (`utf8-lf`) | 1853 | `cb69dca8ab7078b0b4b74007d557acf5e1ddff6980b2f446be97dde9071c1ec5` | 0 | Exact §2.1 retained bytes |
| `media/poster.jpg` | `poster` (`binary`) | 98360 | `6ea27b1a011d6b42ad3313db3643ce8126bb91c8c63e5f178ef862f2a2004bc4` | 1 (binary) | Exact §2.1 retained bytes |
| `media/walkthrough.vtt` | `captions` (`utf8-lf`) | 1796 | `41684abf92f6996e71ffbdbc1d4ce5470c77fc0301139fc45d4073cfc0a1845f` | 0 | Exact §2.1 retained bytes (13 cues) |
| `transcript.html` | `transcript` (`utf8-lf`) | 5450 | `4b2554e5fe6406c24eb006af16728764ed793b12591388bb6bee3a6c0323655b` | 0 | Exact §2.1 retained bytes |

---

## 4. Historical Evidence vs. Phase 4 Acceptance Results

### 4.1 Historical Records Preserved (Not Phase 4 Acceptance)

- **Historical application verification (`showcase/evidence/verification.json`):** Executed `2026-12-06` against `0a86e2c05c9d5531ca16a07f3d79b458e4abbae6` (`84` frontend suites / `511` frontend tests passed; `432` backend tests passed / `2` skipped; COOP/COEP/XFO live headers verified; 4 source-file LF SHA-256 anchors). Retained byte-for-byte (`1,943` bytes, 44 CRLF pairs).
- **Historical static screenshots:** `barion-current-home.webp` and `barion-current-source.webp` captured `2026-11-15T16:40:52.004Z` (previously displayed `2026-11-16`) from a `modified` local tree on base `7e83b70917ff68b68bb5eaacaa458b2f096795a7`.
- **Deployment & reset fields:** `observedDeployedRevision: null`, `observedDeployedAt: null`, `demo.resetSupported: false`.

### 4.2 Prior Phase 4 Implementation Session Results (7 Dec 2026 ~11:25–11:40 Asia/Manila)

Executed during the Phase 4 producer implementation turn on Windows 11 (`win32`, Node `v22.22.2`, Python `3.12.10`). **Recorded here as prior-session execution results, not freshly rerun during the LC-04 passive documentation pass:**

| Command | Result | Observed Output / Scope |
| :--- | :--- | :--- |
| `npm run showcase:package -- --bootstrap C:/Users/salva/orca/workspaces/joshua-portfolio/portfolio-v2` | PASS | Bootstrapped 8 retained assets with §2.1 check, built `media/metadata.json`, `manifest.json` (`93dd058c...`), `README.md` (11 files) |
| `npm run showcase:package` (repeat local run) | PASS | `changedFiles: none (byte-identical)`, identical `manifest.json` SHA-256 `93dd058c...` |
| `npm run showcase:verify -- --source showcase` | PASS | Verified 11 files, `manifest.json` 7267 bytes |
| `python -m unittest -v scripts/__tests__/test_build_barion_avp.py` | PASS (`2/2`) | `write_text_lf` BOM/CR removal; LF captions/transcript/sidecar determinism & CRLF invalidation |
| `npm run test:scripts` | PASS (`29/29`, 0 skipped) | 23 existing script tests + 6 new showcase tests (parity, 44-CRLF evidence, repeat packaging, tampered bootstrap, CLI exit codes, negative fixtures including CRLF, tampered binary/evidence, missing/extra file, schema/role/path/sidecar/evidence/junction rejection) |
| `npm run lint` | PASS | `expo lint --no-cache` exit 0 |
| `npm run typecheck` | PASS | `tsc --noEmit` exit 0 |
| `git diff --check` | PASS | Exit 0 |
| `npm test -- --runInBand` | PASS (`84` suites, `511` tests, 0 skipped) | Current working-tree Jest run (distinct from Dec 6 `0a86e2c` record) |
| `npm run test:study` | PASS (`6` suites, `24` tests, 0 skipped) | Study queue/repository/review/undo/session tests |
| `npm run test:services` | PASS (`432` passed, `2` skipped) | Existing pytest suite across 4 Python services (2 existing skips) |
| `npm run export:web` | PASS | Exported web bundle to `dist/` |
| `npm run deploy:verify` | PASS | `{"ok":true,"vercelConfig":"valid","renderBlueprint":"valid","distSummary":{"fileCount":8,"leakedKeys":[],"scanned":true},"liveChecks":[]}` |
| `npm run test:vercel-dist` | PASS | `{"ok":true,"crossOriginIsolated":true,"routesVerified":["/","/analytics","/library","/test","/privacy","/signin","/classes"]}` |

### 4.3 Fresh LC-04 Passive Verification Pass (7 Dec 2026 ~18:31 Asia/Manila)

Executed passively after `INTEGRATION_VERIFICATION.md` without tampering fixtures, active security probes, or failure injection:

| Passive Command | Result | Observed Outcome |
| :--- | :--- | :--- |
| `git branch --show-current && git rev-parse HEAD && git status --short && git diff --check` | PASS | `slvcn-jsh/showcase-standardization` at `28e4070791e3973017773f90d68f00b3632f8f5b`, only owned Phase 4 files changed, zero whitespace errors |
| `node scripts/verify-showcase-package.mjs --source showcase` | PASS | Verified 11 files, `manifest.json` 7267 bytes, `sha256=93dd058c462f868ac615e6149b21b99990daf499f72ab77156e511bc53201813` |
| Raw SHA-256 & EOL check on 6 `PRODUCER_SOURCE_INPUTS` + 11 `showcase/` files | PASS | Exact match to §2 and §3 tables (`changesSha256=a57ec7f4...`, `manifestSha256=93dd058c...`) |
| Isolated repeat assembly (`node scripts/package-barion-showcase.mjs --source showcase --out <tmpdir> --baseline-revision 28e4070791e3973017773f90d68f00b3632f8f5b --working-tree modified`) | PASS | `REPEAT_BYTE_PARITY: 11/11 identical`; temp dir cleaned up immediately |
| Read-only consumer receipt comparison (`portfolio-v2/docs/barion-package-import.json`, `src/content/generated/barion-showcase.json`) | PASS | `manifestSha256` and `changesSha256` match producer package |

---

## 5. Linux Verification Preparation & Input Attribution

**Current Linux Status:** **Unverified** (required by handoff §7.3 and §9; not waived).

### Original Windows Producer Inputs vs. Linux Validation Inputs

1. **Original Windows producer inputs (`changesSha256 = a57ec7f4dcbeb91ceb6ff05c309a43c4dc5d3654b4742f62475dc754ea701ea6`):**
   - Pre-existing tracked files `package.json`, `scripts/build-barion-avp.py`, and `scripts/capture-barion-showcase.mjs` have CRLF in the Windows working tree (`core.autocrlf=true`), whereas `.gitattributes`, `scripts/package-barion-showcase.mjs`, and `scripts/verify-showcase-package.mjs` are pure LF.
   - Packaging `showcase/` verbatim in an authorized Linux container/runner (for example, mounting or copying the exact workspace bytes without Git newline re-checkout) reproduces the exact same `changesSha256` (`a57ec7f4...`) and `manifest.json` SHA-256 (`93dd058c...`).
2. **Fresh Git checkout on Linux (`.gitattributes` validation):**
   - Because `.gitattributes` sets `showcase/** -text`, a fresh Git checkout on Linux preserves all 11 `showcase/` files byte-identically — including `evidence/verification.json` with 44 CRLF pairs (`b87a6504...`) and pure LF on `manifest.json`, `README.md`, `media/metadata.json`, `media/walkthrough.vtt`, `media/overview.css`, and `transcript.html`.
   - Under a Linux Git checkout, `node scripts/verify-showcase-package.mjs --source showcase` validates `manifest.json` (`93dd058c...`) with zero changes. However, `package.json`, `scripts/build-barion-avp.py`, and `scripts/capture-barion-showcase.mjs` check out with LF on Linux (index `i/lf`), so `computeProducerChangesSha256(repoRoot)` yields a distinct Linux-LF `changesSha256` unless committed/re-pinned. Do not overwrite `showcase/manifest.json` casually during Linux validation — run repeat assembly into a temporary `--out` directory and compare package payload/manifest bytes explicitly, noting the checkout EOL difference.

### Authorized Linux Execution Checklist (For CI Runner or Authorized Linux Host)

Run inside the Linux checkout or read-only workspace copy without modifying tracked `showcase/**`:

```bash
git ls-files --eol showcase/ .gitattributes README.md scripts/package-barion-showcase.mjs scripts/verify-showcase-package.mjs
node scripts/verify-showcase-package.mjs --source showcase
tmp_out="$(mktemp -d)"
node scripts/package-barion-showcase.mjs \
  --source showcase \
  --out "$tmp_out" \
  --baseline-revision 28e4070791e3973017773f90d68f00b3632f8f5b \
  --working-tree modified
# Verify 11/11 payload+manifest byte parity against showcase/ (or compare 9 payloads + metadata/readme if testing Linux-LF checkout changesSha256)
rm -rf "$tmp_out"
python3 -m unittest -v scripts/__tests__/test_build_barion_avp.py
npm run test:scripts
```

If `.gitattributes` checkout verification on Linux is tested via `git archive` / fresh local `git clone` of committed state, record the exact Linux distro, Git/Node/Python versions, checkout `changesSha256`, `manifest.json` SHA-256, CRLF preservation of `evidence/verification.json`, and pass/fail counts separately from the original Windows producer attribution.

---

## 6. Missing Evidence, Limitations & Boundaries

1. **Linux checkout & execution:** **Missing / Unverified** (no local Linux/Docker/WSL execution environment available).
2. **Browser E2E & live probes:** `npm run test:e2e`, narrow `320x700` E2E, `npm run test:e2e:ai-fallback`, and live HTTP/AI-gateway checks were not executed in this assignment.
3. **Deferred / excluded items:** No media re-rendering, screenshot refresh, sample-deck restore (`resetSupported: false`), deployed-revision endpoint (`observedDeployedRevision: null`), December 5 UI polish transplant, or `skipjack` scratch cleanup was performed.
4. **Consumer corrections:** `LC-01`, `LC-02`, and `LC-03` remain Antigravity-owned in `portfolio-v2`; no Barion `showcase/` payload update is indicated.
5. **Approval boundary:** Independent engineering review by the Portfolio Engineering Reviewer remains pending. This document does not claim independent approval or production readiness.

---

## 7. P4-M02 Review Correction & Verification Evidence (7 December 2026)

In response to [INDEPENDENT_REVIEW.md](../../../joshua-portfolio/portfolio-v2/docs/portfolio-v2-phase4-review/INDEPENDENT_REVIEW.md) (`Require Revision`, preserved untouched as historical review record) and [REVIEW_CORRECTION_HANDOFF.md](../../../joshua-portfolio/portfolio-v2/docs/portfolio-v2-phase4/REVIEW_CORRECTION_HANDOFF.md) finding **P4-M02**, the Barion producer tests were corrected on the preferred no-identity-change path.

### 7.1 Scoped Correction & Preserved Package Identity

- **Changed files (outside `PRODUCER_SOURCE_INPUTS` and `showcase/`):**
  - `scripts/__tests__/showcase-package.test.cjs`
  - `docs/portfolio-showcase/PHASE4_PRODUCER_ACCEPTANCE_REPORT.md`
- **Unchanged producer source inputs (6/6):** `.gitattributes`, `package.json`, `scripts/build-barion-avp.py`, `scripts/capture-barion-showcase.mjs`, `scripts/package-barion-showcase.mjs`, and `scripts/verify-showcase-package.mjs` remain byte-identical (`packageSource.changesSha256` = `a57ec7f4dcbeb91ceb6ff05c309a43c4dc5d3654b4742f62475dc754ea701ea6`).
- **Unchanged canonical showcase package (11/11):** `showcase/manifest.json` remains `7,267` bytes with raw SHA-256 `93dd058c462f868ac615e6149b21b99990daf499f72ab77156e511bc53201813`. All 8 retained §2.1 assets (including 44-CRLF `evidence/verification.json`), the rebuilt `2,400`-byte LF `media/metadata.json` (`1e2f53e31ffca23ef740d5f717a53ce40b46b4089ca73a96c490ed599d116618`), and `showcase/README.md` are unchanged. **No replacement package or consumer re-intake is required.**

### 7.2 What P4-M02 Fixed in `scripts/__tests__/showcase-package.test.cjs`

1. **Separated retained package provenance from validation-checkout EOLs:** Removed `computeProducerChangesSha256(REPO_ROOT)` from the retained `showcase/` verification assertion and pinned it instead to the explicitly accepted producer identity (`baselineRevision`: `28e4070791e3973017773f90d68f00b3632f8f5b`, `workingTree`: `modified`, `changesSha256`: `a57ec7f4...`, `manifest.json`: `7,267` B / `93dd058c...`, `media/metadata.json`: `2,400` B / `1e2f53e3...`), while confirming explicit wrong-digest enforcement still rejects (`0...0`).
2. **Independent raw-byte digest & EOL-sensitivity fixtures:** Added controlled temporary `crlfRepo` and `lfRepo` fixtures verifying `computeProducerChangesSha256` matches independently computed SHA-256 digests and produces distinct hashes for CRLF vs. LF inputs without normalization. Added a disposable in-temp-dir LF-EOL copy of the 6 `PRODUCER_SOURCE_INPUTS` (`08e200ad907a50e8c9a29e8bb9c735a6af2a507671981219656426df1bdf8b38`) proving the retained package passes against its accepted Windows provenance (`a57ec7f4...`) and fails only if explicitly checked against the modeled LF digest. *(Explicitly documented as a disposable EOL fixture, not Linux execution.)*
3. **Intentional current-input packaging & clean/null branch coverage:** Added temporary packaging tests using controlled LF fixture inputs exercising both `workingTree: 'modified'` (records fixture digest; rejects mismatched expected digest; preserves all 9 payload files byte-for-byte) and `workingTree: 'clean'` (`changesSha256: null`, byte-identical across repeat clean runs, distinct manifest digest from `modified`, plus negative rejection when `workingTree: 'modified'` has `changesSha256: null`). Kept repeat `REPO_ROOT` packaging asserting `REPO_ROOT`'s own raw source-input digest.

### 7.3 P4-M02 Verification Commands & Results (7 December 2026, Windows 11)

| Command | Result | Observed Count / Scope |
| :--- | :--- | :--- |
| `node --test scripts/__tests__/showcase-package.test.cjs` | PASS (`8/8`, `0` skipped) | Retained provenance, raw CRLF/LF digest fixtures, modeled LF separation, clean/null & modified/non-null packaging, repeat 11-file assembly, tampered bootstrap, 14+ negative cases, CLI, Python runner |
| `npm run test:scripts` | PASS (`31/31`, `0` skipped) | 23 existing script tests + 8 showcase producer tests |
| `python -m unittest -v scripts/__tests__/test_build_barion_avp.py` | PASS (`2/2`, `0` skipped) | LF serialization and post-write sidecar hash tests |
| `npm run showcase:verify -- --source showcase` | PASS | 11 files, `manifest.json` 7267 bytes, `sha256=93dd058c462f868ac615e6149b21b99990daf499f72ab77156e511bc53201813` |
| `npx eslint scripts/__tests__/showcase-package.test.cjs` | PASS (`0` errors, `0` warnings) | Lint clean |
| `git diff --check` | PASS | Zero whitespace/conflict-marker issues |

### 7.4 Open Phase 7 Gates & Boundaries

- **P7-LINUX (`Unverified` / release-blocking):** Actual Linux checkout and execution remain unexecuted here; the modeled LF fixture in `showcase-package.test.cjs` is **not** Linux evidence.
- **P7-LINK (`Unverified` / release-blocking):** Actual regular-source-file and destination-file/receipt symlink execution remains open per `REVIEW_CORRECTION_HANDOFF.md`.
- **Independent re-review:** Portfolio Engineering Reviewer reassessment of P4-M01–P4-M04 remains pending; no independent approval or release readiness is claimed here.
