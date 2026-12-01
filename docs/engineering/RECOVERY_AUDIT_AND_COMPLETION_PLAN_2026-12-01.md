# Barion recovery audit and completion plan

Audit date: December 1, 2026. Source inspection and verification began November 30.

Barion has a recoverable newer working copy at `C:\Users\salva\ansel`. It contains substantial work beyond the GitHub checkpoint, including study interaction safeguards, accessibility changes, PDF extraction and evaluator fixes, release scripts, and additional tests. Both local environment files survive there. Recovery should precede further feature development.

The present checkout is a substantial local medical-study application. It is not ready for a public production release: configuration is absent here, important backup and chat defects remain in both copies, dependencies have aged, and current production service/device proof is incomplete. This document separates recovered work from work that still needs implementation.

## Recovery evidence

| Location | Verified state | Consequence |
| --- | --- | --- |
| Current worktree | `C:\Users\salva\orca\workspaces\barion\skipjack`, branch `slvcn-jsh/audit-recover-missing-latest`, base `7e83b70917ff68b68bb5eaacaa458b2f096795a7` | This is the September 30 checkpoint. |
| GitHub | `git ls-remote --heads origin` returns only `master` at the same commit | No newer branch was found through the remote head listing. |
| Current Git database | Reflog starts with November 30 clone; `git fsck --no-reflogs --unreachable` returns no unreachable objects | This clone does not contain evidence of a later deleted commit. |
| Original working folder | `C:\Users\salva\ansel`, same base commit, 50 modified tracked files and 37 selected new source/test/document files | Later uncommitted development survives. Its documentation includes October 2026 work. |
| Original environment | `.env` and `services\ai_gateway\.env` exist in `ansel`; provider key is present and static client/server tokens match | Configuration can be recovered privately; key validity and quota remain untested. |
| Original native outputs | Debug APK: 261,927,770 bytes; release APK: 119,239,432 bytes | Build artifacts survive. Presence does not prove signing, fresh-build reproducibility, or device behavior. |
| Original evaluation inputs | `tmp\barion_quizlet_benchmark_v1` and `tmp\card-benchmark\PDF_INPUT.pdf` exist | Governed source/evaluation work also survives outside Git. |

The 87 selected files were copied into an overlay ZIP, with SHA-256 hashes checked for every archived file. The overlay requires the base commit above; it is not a standalone repository or a backup of the database, secrets, native tree, or benchmark inputs.

Persistent recovery copies:

- `C:\Users\salva\orca\recovery\barion-2026-12-01\ansel-uncommitted-source.zip`
- `C:\Users\salva\orca\recovery\barion-2026-12-01\recovery-manifest.json`

Working evidence and a disposable recovered source mirror are under `tmp\recovery-audit-2026-11-30\` in this worktree. The mirror overlays the archived files onto tracked project files and resolves JavaScript dependencies from this worktree. It excludes environment files and does not operate on the original library.

The original `ansel` source was left untouched. No recovery overlay has been applied to product files in the current worktree. No commit, push, deployment, credential rotation, or paid AI request was made. The evidence does not establish that every file from the user's latest version survives; it establishes a substantial later recovery candidate.

## Existing system

Barion uses Expo SDK 57, React 19.2.3, React Native 0.86.3, TypeScript, Expo Router, and local Expo SQLite. Schema version is 27. Python services provide the AI gateway, mobile PDF extraction, evaluation, and benchmark tooling.

| Area | Implementation found | Remaining qualification |
| --- | --- | --- |
| Library | Courses, folders, decks, manual cards, import/export, archive, trash, restoration, source holds | Older-backup compatibility and concurrent restore/export need repairs. |
| Sources | Web PDF extraction; native PDF extraction through service; text/Markdown; segmentation; evidence links | OCR is absent. Original source files are excluded from learning backups. |
| Generation | Local-first extractive cards, optional Gemini generation, retries/failover, source-span validation, publication/review/rejection states | Local fallback is not a generative model. Model availability does not establish owner account access. |
| Durable jobs | Stable generation identity, checkpoints, recovery, provider provenance, publication handling | Recovery candidate includes later publication and quality changes requiring review together. |
| Study | Production `ts-fsrs` scheduling, multiple study modes, sessions, ratings, undo, practice tests, weak concepts, matching | Recover newer action locks and persistence assertions; fix atomic undo. |
| Planning | Study profile, daily planning, calendar, reminders | Concurrent profile/reminder updates and restore reconciliation remain incomplete. |
| Bari | Source/card chat, stored conversations, 3D mascot and fallback | Chat grounding and context isolation have concrete defects. |
| Accounts | Optional Supabase sign-in/session infrastructure; gateway JWT verification | Setup variable mismatch, unfinished password recovery, no cross-device sync or local account partitioning. |
| Quality tooling | Jest, Python tests, Playwright, lint/typecheck, CI, governed evaluation and promotion tooling | Current suite failures, browser gaps, disconnected prototype tests, and historical claims need reconciliation. |

Core flow:

```mermaid
flowchart TD
  A[Import PDF or text] --> B[Extract and segment]
  B --> C[Create local study cards]
  C --> D[SQLite library and study sessions]
  B --> E[Optional authenticated AI gateway]
  E --> F[Gemini generation]
  F --> G[Validate evidence and evaluate candidates]
  G --> H[Publish or hold for review or reject]
  H --> D
  D --> I[Production FSRS scheduler]
  D --> J[Learning backup]
```

## Verification performed

These are audit-time results. Older readiness documents contain useful historical evidence but are not current verification.

| Check | Current checkpoint | Disposable recovered copy |
| --- | --- | --- |
| TypeScript | Pass | Pass |
| Jest | 46 suites, 267 tests pass | 57 suites, 303 tests pass |
| Python, all four service test directories | 276 pass, 2 fail, 1 skipped | 309 pass, 1 fail, 2 skipped |
| Gateway plus ingestion in isolation | 94 pass | Not repeated separately |
| ESLint | 0 errors, 73 warnings | Not rerun; older recovered report is historical |
| Browser backup flow | App launches and exports; test fails expecting format 3 when app exports format 4 | Not rerun against recovered UI |
| Production web export | Pass with `--max-workers 2` | Not repeated |
| Expo dependency compatibility | 14 package updates recommended | Same lockfile; no upgrade performed |
| Production dependency audit | 18 flagged dependency entries: 1 critical, 8 high, 9 moderate | Same lockfile |
| Git whitespace | Clean before report creation; checked again at delivery | No merge into current tree |

JavaScript dependencies were missing here. `npm ci --ignore-scripts --no-audit --no-fund` installed 1,171 packages without changing the lockfile. Dependency lifecycle scripts were not run. Python 3.12.10 and the gateway/ingestion requirement versions were already installed on this machine; no Python package installation was needed for these checks.

### Diagnosed test failures

1. **Expired cache fixture in the checkpoint.** `services/card_evaluation/tests/test_pipeline.py:348` expects a cache hit using authority evidence expiring October 21, 2026. The real current clock makes it expired. The recovered evaluator/test changes remove this observed failure. Fix time-dependent fixtures with an injected clock; never make expired production evidence valid to satisfy a test.
2. **Test environment leakage in both copies.** `services/card_benchmark/tests/test_production.py:42` loads a synthetic dotenv with a 45-second provider timeout through `load_provider_settings` (`production.py:51`). The test does not fully restore names that dotenv introduces. Later `services/ai_gateway/tests/test_gateway.py:193` inherits 45 seconds and correctly fails the 120-second retry deadline validation. Clearing the parent environment before the full run reproduced the failure, so it is not fixed by reinstalling dependencies. Isolated gateway tests pass. Restore test environment completely or parse dotenv without mutating global state.
3. **Stale browser assertion.** `tests/e2e/backup.spec.js:23` expects version 3; the implementation is version 4. Browser execution reproduced this exact mismatch. The recovered test already expects version 4. This test mismatch is separate from the older-backup checksum defect below.

Jest emits invalid-hook-call console errors from tests that directly invoke `BariMascot`; production helpers catch hook failures for those tests (`src/components/BariMascot.tsx:383`). Passing tests do not establish this is a healthy rendering test. Replace direct component calls with renderer-based tests and remove test-driven hook exception handling after equivalent behavior is covered.

The first production export crashed with `Fatal process out of memory: Zone`. Repeating with two Metro workers passed. This proves an export is possible on this host; it does not establish a product memory leak. The export reports a roughly 4.8 MB main JavaScript bundle and additional PDF chunks. These are emitted sizes, not measured download, parse, or interaction performance.

### Security checks

Gitleaks 8.30.1 scanned Git history with text conversion disabled after the initial scan hit a local `.doc` converter failure. Two findings were synthetic tokens in a skill example and a gateway test. A separate scan of the recovered source mirror found the synthetic gateway test token. No real credential exposure was confirmed within those scan scopes. Ignored environment files were inspected only for key presence, public routing metadata, and token agreement; values were not printed or archived.

`npm audit --omit=dev --json` reports dependency advisories. The critical entry is `shell-quote@1.10.0`, reached through React Native development tooling. Expo Router imports the `query-string` path containing high-severity `decode-uri-component@0.2.2`, making URL parsing a relevant follow-up. Other entries include Expo CLI dependencies, `node-forge`, `source-map-js`, and `zod`. Dependency labels do not prove exploitability in a shipped app; assess affected call paths and build-time exposure. Do not run `npm audit fix --force`: the suggested set includes an Expo downgrade and an Expo Router major upgrade.

Detailed scanner/advisory outputs are in the working evidence directory. Python dependency vulnerability scanning, a full Semgrep scan, deployed penetration testing, and native runtime security testing were not performed.

## Gemini and configuration status

### What survives

The Gemini REST provider, retries, fallback chain, independent generation/chat policies, authentication boundary, source provenance, and telemetry are present. The app does not need a new direct client-side Gemini SDK: gateway code calls Gemini through HTTPX. Installing `google-genai` will not repair missing routing/authentication configuration.

Official model lifecycle documentation checked during this audit lists `gemini-3.8-flash` and `gemini-3.5-flash-lite` with no announced shutdown. Provider key validity, project permissions, billing, quota, and actual inference were not tested. September canary results in repository documents do not prove current account health. [Google model lifecycle](https://aistudio.google.com/docs/deprecations#gemini-3-models).

The embedding default is different: both copies still select `text-embedding-004`, which Google lists as shut down on January 14, 2026. This is a confirmed obsolete configuration default. [Google embedding deprecations](https://aistudio.google.com/docs/deprecations#embedding-deprecated-models).

### Configuration matrix

| Capability | Required configuration | Current audit finding |
| --- | --- | --- |
| Local library/study | Installed client dependencies and working SQLite | Source and tests survive; no provider credentials required. |
| Local cloud generation/chat | Client gateway URL/model, matching development token, running gateway, server provider key | Absent in current worktree; both env files survive in `ansel`; static tokens match there. |
| Production generation/chat | HTTPS gateway, Supabase user access token, server JWT issuer/JWKS/audience configuration, server provider key | Deployment and authenticated production request unverified. Static development token is excluded by client production configuration. |
| Semantic retrieval | Supported embedding model and compatible dimensionality/task configuration | Default is retired; current fallback can hide failure. |
| Mobile PDF import | Reachable ingestion URL and extraction service | Example URL is a placeholder LAN address. No deployed service/device proof. |
| Sign-in | Supabase URL and client key matching implementation | Template names `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`; code reads `EXPO_PUBLIC_SUPABASE_ANON_KEY`. |
| Native release | Compatible native dependencies, clean prebuild/build, signing, environment, device verification | Original APKs survive; this audit did not rebuild or run them. |

`EXPO_PUBLIC_*` values enter client bundles and must contain public routing information or public client keys only. Provider secrets stay in gateway environment. A Supabase publishable/anon client key is public by design; its presence does not replace Row Level Security or user access tokens. [Expo environment variable documentation](https://docs.expo.dev/eas/environment-variables/).

### Local restoration procedure

Perform this after preserving the recovered folder and reviewing its overlay. Do not paste secret values into chat, committed files, or client variables.

1. Choose one canonical development folder and reconcile recovered source changes there. Preserve both original folders until verification completes.
2. Recover the root `.env` and service-owned `.env` privately from `ansel`, reviewing routing for the new folder/device. They were deliberately excluded from the recovery ZIP.
3. Keep `GEMINI_API_KEY` server-side. Root environment files should contain only client-needed public configuration; the surviving root env also contains server settings that should be separated during cleanup.
4. Confirm `EXPO_PUBLIC_BARION_AI_GATEWAY_TOKEN` equals server `BARION_AI_GATEWAY_AUTH_TOKEN` only for local static-auth development. Production must use session tokens.
5. Reconcile the Supabase key variable contract before configuring sign-in. Neither Supabase client key name was present in the inspected original env files.
6. Migrate the embedding implementation before claiming semantic retrieval works. Merely renaming its model environment variable is insufficient.
7. Restart Metro after public environment changes. Check gateway health and authentication separately before any approved inference canary.

Existing canonical commands, from the chosen project root:

```powershell
# JavaScript dependency restoration, using the reviewed project lockfile
npm ci

# Optional isolated Python environment; use its interpreter for service commands
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r services/card_benchmark/requirements.txt -r services/ingestion_api/requirements.txt

# Gateway: loads services/ai_gateway/.env with local service-owned precedence
.\.venv\Scripts\python.exe -m services.ai_gateway.local_server --host 127.0.0.1 --port 8790

# Separate terminal: local web app and isolation-header proxy
npm run web -- --web

# Separate terminal when mobile PDF extraction is required
.\.venv\Scripts\python.exe -m uvicorn services.ingestion_api.main:app --host 127.0.0.1 --port 8787

# No generation request or provider charge
Invoke-RestMethod http://127.0.0.1:8790/v1/health
```

The automatic `npm start`/`npm run web` launcher invokes `python` from PATH, not necessarily `.venv`. Activate the selected environment or start services explicitly with its interpreter. `npm run web -- --web` explicitly requests Metro's browser bundle; the surviving newer scripts should be recovered together to avoid launcher inconsistencies.

Health reports configured state; it does not prove provider access. `/v1/auth-check` checks a bearer token without generation. A physical device cannot reach the PC through device `localhost`: use documented device routing such as Android `adb reverse`, or an HTTPS service/tunnel. The AI client rejects non-local HTTP URLs. A PC-local ingestion service also needs deliberate device routing; do not publicly expose the unprotected endpoint.

`SETUP-REAL-AI.md` and `READY-FOR-TESTING.md` contain obsolete `barion_gateway.main`, `/health`, old absolute paths, and unsupported fixed quota/pricing claims. Replace these instructions with one tested setup guide. `docs/product/v1-scope.md` also lists already-implemented generation/sign-in work as out of scope; reconcile scope with actual product behavior.

## Prioritized defects remaining after recovery

Priority P1 means required before distributing the affected feature. P2 means required for reliable completion or a clearly documented product limit. “Reproduced” means an executable check established the mechanism; “source-confirmed” identifies an implementation gap; “risk” requires a targeted regression or runtime measurement.

| ID | Priority and evidence | Finding and required repair |
| --- | --- | --- |
| R01 | P1, reproduced | **Older backups fail checksum validation.** `src/backup/format.ts:127` adds missing versioned tables before `src/storage/backup.ts:153` checks checksum. Valid v1–3 payloads can fail after normalization. Verify original versioned payload first, then migrate. Test authentic checksums through actual inspect/restore. Same defect remains in recovered copy. |
| R02 | P1, source-confirmed | **Supabase setup variable mismatch.** `.env.example:18` vs `src/auth/supabaseClient.ts:15`. Establish one documented public key contract, preserve compatible existing configurations, and test configured/unconfigured auth. |
| R03 | P1, reproduced with fake provider | **Source-strict chat can invent support.** `services/ai_gateway/orchestration.py:160` assigns a citation automatically when there is one evidence segment, even for an unrelated response. Validate structured citations and claim support; refuse unsupported source-strict answers. A citation marker alone is insufficient. |
| R04 | P1, reproduced with mocked transport | **Retired embeddings silently become cached fallback.** `config.py:134`; `retrieval.py:59–147`. An embedding 404 produces deterministic vectors, caches them, and avoids another remote attempt for the same text. Migrate to a supported model, explicitly request the expected 768 dimensions or migrate vector contracts, and isolate cache entries by model/version/dimension/provider. Do not mix fallback and semantic vector spaces. |
| R05 | P1, source-confirmed | **Password recovery stops at sending email.** `src/auth/sessionProvider.ts:52`; `app/signin.tsx:66`. Missing recovery callback/deep link and replacement-password flow. Add valid/expired-link handling and test web/native completion. |
| R06 | P1, source-confirmed race | **Chat results can enter the wrong visible conversation.** `src/components/BariChatModal.tsx:169–305`. Closing A and opening B while A responds can append A's result into B. Add conversation/request identity, cancellation or stale-result rejection, and reset initialization state. |
| R07 | P1, concurrency risk | **Undo selection is outside transaction.** `reviewRepository.ts:66–121` selects latest event before serialized write and does not condition the revert on unreverted state. Concurrent callers can select the same event. Select and revert atomically; tie reverted activities to the exact review. Recovered UI lock mitigates ordinary double taps but does not enforce repository correctness. |
| R08 | P1, recovery risk | **No future-schema guard.** `database.ts:39–42,637` does not reject a higher existing `user_version` before eventually writing 27. Preserve databases and refuse unsupported downgrade opens. Add interrupted-migration/rollback tests and review transaction boundaries. Backup schema validation already exists separately. |
| R09 | P1 for public service, source-confirmed | **PDF ingestion needs access/resource controls.** `services/ingestion_api/main.py:46–84` has no authentication or rate limit and runs synchronous PDF processing in async route. Existing 30 MB/160-page limits help, but do not supply concurrency, upstream body, worker, or processing deadline limits. |
| R10 | P2, source-confirmed | **Generation/verification deadline mismatch.** `orchestration.py:22,48–57` starts a 25-second verification budget before generation; allowed retries can consume much longer. Reserve verification time within one wall-clock deadline. Test slow successful provider responses and high-risk verification. |
| R11 | P2, source-confirmed | **Server caches retain unbounded data.** Raw source text is retained as embedding-cache keys; conversation and rate-limit identity maps have no overall eviction. Add bounded caches, TTL, deletion policy, and deployment-wide quotas where multiple workers run. |
| R12 | P2, source-confirmed | **Invalid source envelope can consume provider work.** `main.py:158–164`, `orchestration.py:48–57`, `validation.py:23`: detailed source parsing follows generation. Validate source structure, ownership and size before network calls. Test zero provider calls for invalid inputs. |
| R13 | P2, concurrency risk | **Backup export is not one database snapshot.** `backup.ts:113–116` reads tables separately while generation/reviews may write. Export within a consistent read snapshot using existing database ownership rules. |
| R14 | P2, data conflict risk | **Restore merge can diverge history and memory.** `backup.ts:188–194` skips conflicting rows while adding missing review events. Define precedence and replay/reconcile derived scheduling state atomically. Test restore of later history onto earlier state. |
| R15 | P2, source-confirmed | **Load errors can leave spinners indefinitely.** Dashboard, profile, test, source detail and calendar loads lack catch/finally; `app/_layout.tsx:73` also lacks session-restore rejection handling. Add error/retry states and protect against stale/unmounted completion. |
| R16 | P2, source-confirmed | **Profile and reminder updates race.** `app/profile.tsx:37–57`; `studyReminders.ts:23–61`. Overlapping saves/reschedules can overwrite latest intent or leave wrong notifications. Serialize/coalesce updates, handle permission/scheduling failures, and reconcile after restore/startup. |
| R17 | P2, source-confirmed | **Evidence-display setting has no effect.** Profile saves compact/expanded; `FlipStudyCard` ignores `evidenceDisplay` and renders provenance collapsed. Connect preference and test actual rendering. Review style affects other logic; it is not wholly unused. |
| R18 | P2, source-confirmed | **Account and AI messaging overpromises.** More/sign-in screens imply AI requires sign-in or progress already syncs. Local static-auth generation can work without accounts; cloud sync has no implementation. Describe each supported mode accurately. General Bari entry should request source context when source-strict mode has none. |
| R19 | P2, source geometry | **Compact layouts can overflow.** More hero minimum geometry requires about 374 px before safe-area loss; profile controls also impose hard minimum widths. Stack at compact widths and verify 320/360/390 px, tablet, landscape and large text. |
| R20 | P2, performance risk | **Background work and long rendering lack bounds.** Source detail polling is not focus-aware or overlap-safe; full segment text renders eagerly. 3D Canvas can animate continuously while mounted. Pause hidden/background work, virtualize or paginate long lists, and measure. |
| R21 | P2, source-confirmed | **Reduced-motion behavior is uneven.** 3D component supports it; decorative mascot loop and card flip do not consistently consult preference. Honor reduced motion without blocking study interactions. |
| R22 | P2, capability limit | **Source documents are not portable learning backups.** Export explicitly sets `includesSourceFiles:false` and uses `backup://` paths. Web picker URIs and native fallback URIs are not guaranteed durable. Explain limits; add relink/archive support if original-file recovery is promised. |
| R23 | P2, test quality | **Recovered prototype scheduler tests do not cover production.** `src/study/fsrs.ts` and `queue.ts` are referenced by their own tests, while production imports `src/scheduler/fsrs.ts` and repository SQL. Preserve prototype work separately; do not replace `ts-fsrs` or count the simulated “E2E” test as device/browser proof. |
| R24 | P2, capability gap | **Document IDs alone do not provide library retrieval.** `main.py:71` constructs an empty shared retriever; `orchestration.py:121–131` retrieves from it when evidence is absent but only indexes a temporary retriever for more than five supplied segments. No production corpus-loading path was found. Current retrieval can rerank supplied evidence, but cannot search the local library merely from document IDs. Supply an explicitly scoped local corpus or implement an authorized index-loading path; decline source-strict questions when neither exists. |

### Work already fixed in the recovery candidate

Recover and review these together before writing replacements:

- Study action lock, disabled controls, caught failures, and queue/session protection in `app/study.tsx`.
- SQL affected-row assertions in review/study repositories and production persistence/undo/session tests.
- Button contrast/focus/disabled semantics; dialog focus and Escape handling; card accessibility labels.
- Current checkpoint's white-on-blue button contrast is about 3.68:1; white-on-coral is about 3.28:1. Recovered primary/danger colors address those normal-text AA failures.
- Two-column PDF extraction, soft-wrap/source-text cleanup, evaluator false-rejection/pedagogy work, and publication changes.
- Benchmark baseline/review/forensic/training-readiness tooling and governance checks.
- Backup format assertion correction, cross-platform browser startup/lifecycle work, narrow-viewport/accessibility/study E2E, and native build/smoke/verification scripts.

Recovery test success does not establish every recovered change is correct. In particular, review generation replacement behavior against manual/edited/reviewed-card preservation and keep prototype scheduling separate from the production scheduler.

## Continuation milestones

Execute in dependency order. Each milestone ends with concrete evidence and a reviewable diff. Do not assign completion percentages from file counts or passing unit tests.

### M0 Preserve and reconcile recovery

**Goal:** establish one verified source baseline without losing code, secrets, learner data or evaluation evidence.

1. Verify the external ZIP/manifest and preserve the full original repository, private env files, generated native build state, and ignored benchmark data through an appropriate private backup.
2. Review the 50 tracked modifications and 37 selected new files. Integrate coherent changesets: study/persistence/accessibility; extraction/evaluator/publication; benchmark tooling; development/CI/native scripts.
3. Preserve disconnected scheduler prototypes without switching production scheduling.
4. Export learner data from the newer functioning application where possible. Never point the older app at an unbacked-up newer database.
5. Repeat typecheck, Jest, Python and browser acceptance on the canonical recovered tree. Record intentional skips and resolve the dotenv leak.

**Exit:** reviewed recovery diff, reproducible tests, a verified data backup, secrets outside Git, clear canonical folder. The audit ZIP is already done; integration and full private data/native backup remain pending. **Rollback:** retain original folder and base commit; use disposable databases for recovery tests.

### M1 Restore development and configuration contracts

**Depends on:** M0.

1. Restore private development env files; separate client routing from server secrets.
2. Fix Supabase variable mismatch and test configured, missing and invalid settings.
3. Standardize gateway launcher, health/auth endpoints, Python interpreter selection, browser launch and device URL instructions.
4. Replace stale setup/readiness/scope documents with tested commands and accurate feature claims.
5. Add a redacted preflight showing dependency availability, required-variable presence, reachability and authentication separately. Never print credential values or claim health proves inference.

**Exit:** clean-shell onboarding runs local study, web PDF import, gateway health and auth-check; optional missing services show actionable states. **Rollback:** preserve old private env copies; keep local offline study available.

### M2 Refresh dependencies and repair quality gates

**Depends on:** M0; coordinate with M1.

1. Update the 14 flagged Expo packages within SDK 57 compatibility recommendations, then regenerate and inspect the lockfile. Audit-time targets include Expo `~57.0.34`, Router `~57.0.32`, SQLite `~57.0.7`, Notifications `~57.0.26` and Jest Expo `~57.0.6`. Re-query targets before implementation.
2. Triage advisory call paths; apply compatible transitive fixes. Treat an SDK major upgrade as its own migration if compatible patches cannot resolve material exposure.
3. Fix test isolation and clock dependencies; recover browser assertion/lifecycle corrections. Replace direct-hook component tests and distinguish prototype tests from production tests.
4. Include ingestion tests/dependencies in CI. Recover browser jobs with installed Chromium on Linux and default plus narrow viewport runs. Add production web export and reviewed dependency/secret checks.
5. Review lint warnings by behavior risk first, especially stale closures and effect dependencies. Avoid blanket warning suppression.

**Exit:** reproducible clean install, compatible dependency check, passing full tests/browser/export, and documented advisory disposition. No forced framework downgrade or silent scheduling migration. **Rollback:** isolated dependency diff with previous lockfile recoverable.

### M3 Protect data and review correctness

**Depends on:** M0, baseline gates in M2.

1. Repair original-payload checksum verification for backup versions 1–4. Test tampering, genuine old backups, missing tables, newer schema, and complete inspect/restore.
2. Add future-database guard and safe interrupted-migration behavior using disposable databases.
3. Make undo atomic/idempotent at repository boundary; test double review, duplicate simple outcomes, concurrent undo, failure rollback, reload/resume and memory/event agreement.
4. Make exports consistent; define merge conflict policy and reconcile derived memory/history.
5. Reconcile reminders after restore and disclose source-file exclusions; verify restoration on a fresh browser profile and fresh mobile installation.

**Exit:** restored scheduling, cards, evidence, sessions and history remain consistent; corrupted/newer data is rejected without altering the existing library. **Rollback:** verified pre-migration/export copy; restore tests never touch production learner data.

### M4 Repair AI retrieval and trust boundaries

**Depends on:** M1–M3.

1. Replace retired embedding model using supported official API contract. Explicitly configure dimensions and retrieval task types; reject invalid/non-finite/short vectors and rebuild or invalidate model-specific caches.
2. Keep fallback observable and separate from semantic vectors. Add cache bounds/TTL and recovery after provider restoration.
3. Enforce source-strict chat support with structured citations, source ownership/span checks and unsupported-answer handling. Cover one-segment unrelated answers and zero-evidence entry. Define how the requested source corpus reaches retrieval; document IDs alone cannot populate the current empty index. Prefer the existing local source store before introducing new infrastructure.
4. Validate source envelopes before provider calls; unify generation/retry/verification deadlines and cancellation behavior.
5. Replay recovered evaluator/benchmark fixtures without changing thresholds to obtain a preferred result. Preserve original outputs, labels, model identity and policy versions.
6. After account configuration is confirmed and a bounded canary is authorized, test one generation, one chat and one embedding operation with synthetic/non-sensitive content. Record request IDs, actual model, fallback status, latency and failures; do not imply sustained reliability from three successes.

**Exit:** mocked regressions pass with zero unsafe citation acceptance; retired model removed; semantic and fallback status are distinguishable; live service proof is recorded or explicitly remains blocked. **Rollback:** retain local studyable cards, previous model policy and frozen evaluation outputs; never erase reviewed/manual content.

### M5 Complete account and interaction failure paths

**Depends on:** M1, M3; coordinate chat work with M4.

1. Complete password recovery callbacks and replacement form; configure redirect allowlists and verify expired/cancelled flows on supported platforms.
2. Isolate in-flight chat by conversation/context and guard initialization, close/reopen and retries.
3. Add recoverable screen/auth error states with retry, request identity and preserved loaded content.
4. Serialize/coalesce profile saves and reminder scheduling; make permission denial and failed replacement recoverable.
5. Connect evidence-display preference. Remove promises of unsupported account sync and distinguish local extraction from cloud generation.

**Exit:** account recovery completes; delayed responses never cross chat contexts; injected DB/auth/network failures recover; final profile choice matches persisted state and scheduled reminders. **Rollback:** retain existing local library independent of optional authentication.

### M6 Finish accessibility and measured performance

**Depends on:** recovered UI work and M5.

1. Verify 320/360/390 px, tablet, landscape and large text across the complete import-to-study flow. Remove hard minimum-width overflow.
2. Check keyboard focus/order, dialog return focus, labels, contrast, target sizes, TalkBack/VoiceOver and reduced motion.
3. Pause polling and animation when hidden/backgrounded; deduplicate polling; virtualize/paginate large source/library views.
4. Measure cold launch, source parsing, time to first studyable card, study input latency, background CPU/memory and bundle loading on agreed low/mid-range devices.
5. Set numeric budgets from those measurements and product requirements; compare before/after with the same fixtures. Keep 3D decoration outside release-critical scope unless measurement proves it blocks usability.

**Exit:** recorded viewport/accessibility evidence and measured performance against agreed budgets. No unsupported speedup claim. **Rollback:** static mascot fallback and bounded document rendering remain available.

### M7 Deploy and prove a production candidate

**Depends on:** M2–M6.

1. Configure chosen HTTPS gateway/ingestion deployment, production Supabase JWT verification, exact CORS origins, service secrets and EAS public routing. Confirm EAS project ownership/access; metadata alone is insufficient.
2. Protect ingestion, bound processing concurrency/body/time, enforce appropriate per-user/deployment quotas, and add TTL/deletion behavior for retained server state.
3. Define privacy/retention and medical-study trust wording. Select approved crash/error monitoring and redact source content, messages and credentials.
4. Produce a fresh native build from recovered tracked configuration. Historical generated Android changes and APKs must not substitute for reproducible prebuild/build evidence.
5. Verify signing, install, cold/warm launch, offline restart, import, generation fallback, study/undo, interruption, backup/restore, reminders, keyboard/safe areas and accessibility on real Android/iOS targets.
6. Test exported web hosting headers for SQLite isolation and HTTPS routing. Add capped deployed canaries with thresholds and an operational rollback procedure.

**Exit:** signed artifacts, fresh-build evidence, device acceptance, authenticated service checks, monitoring and rollback evidence. Deployment, signing, cloud spend and publication remain separately authorized actions. **Rollback:** retained prior artifacts/configuration plus tested compatible data recovery; avoid schema downgrades.

### M8 Complete medical evaluation and release evidence

**Depends on:** stable candidate from M4 and M7.

1. Recover governed benchmark outputs/registries and blinded review packets; verify hashes and authorization before evaluation.
2. Obtain independent target-learner and clinician/medical-educator review with adjudication. Keep AI-provisional reference labels distinct from human-reviewed truth.
3. Record source support, medical correctness, educational value, duplicate/malformed rates, publication safety and failures by source type. Select acceptance thresholds before scoring a candidate.
4. Run frozen regression and representative document/device acceptance. Fix failed conditions, then repeat affected checks.
5. Reconcile readiness reports, known limits, setup, privacy/support instructions and release notes around the final implemented product.

**Exit:** release claims are backed by current evidence; unresolved safety/data blockers remain release blockers. A medical study tool must not label generated/source-grounded output clinically verified without the corresponding review.

### Optional later milestone Cloud sync

Cross-device sync is not implemented. `sync_operations` records local work, but no complete upload/download reconciliation pipeline was found. One local database/default profile also means signing in as a different user does not create a separate library.

If sync is required for the finished product, make it a separate acceptance contract: user ownership/account-switch policy, server schema and RLS, migrations, conflict rules, durable outbox/inbox, retries, tombstones, sign-out/deletion semantics, and multi-device offline tests. Complete these before advertising synced progress. Otherwise ship an honestly described local-first release without a sync promise. OCR, shared decks, fine-tuning, and new clinical question families likewise need separate scope and evidence.

## Release completion checklist

- [ ] Recovered source reviewed and integrated; original and private data backups retained.
- [ ] Clean-machine setup and all supported feature configuration are documented and tested.
- [ ] No failing required tests, stale assertions, hidden unsafe skips, or unexplained dependency incompatibilities.
- [ ] Advisory findings are fixed or have documented, evidence-based exposure decisions.
- [ ] Backup versions, data migrations, review/undo, interruption and restore preserve learner state.
- [ ] Source-strict answers cannot gain citations without verified support; embedding failure is visible.
- [ ] Password recovery, chat isolation, loading errors and reminder synchronization are complete.
- [ ] Compact/large-text, keyboard and native accessibility checks pass.
- [ ] Performance has measured budgets and representative device results.
- [ ] Production HTTPS/authentication, retention, quotas, observability and rollback are verified.
- [ ] Fresh signed native artifacts and web hosting behavior pass acceptance.
- [ ] Medical-quality claims match independent review evidence; product wording matches actual limits.

The next implementation task is M0 recovery reconciliation, followed by M1 configuration and M2 baseline gates. The remaining milestones describe concrete work to completion; this audit has not implemented or marked those milestones complete.

## Reference documentation

- [Expo SDK 57 reference](https://docs.expo.dev/versions/v57.0.0/) and [SDK 57 dependency-check configuration](https://docs.expo.dev/versions/v57.0.0/config/package-json/).
- [Expo public environment variable behavior](https://docs.expo.dev/eas/environment-variables/). Context7 served current rather than indexed SDK 57 docs for this general rule; the exact SDK 57 reference was also read directly.
- [Gemini model lifecycle and embedding shutdowns](https://aistudio.google.com/docs/deprecations).
- [Gemini embedding configuration](https://aistudio.google.com/docs/embeddings), including configurable dimensions and supported models.
- [Critical shell-quote advisory](https://github.com/advisories/GHSA-pqg4-j6r4-53mv) and [URL decoding advisory](https://github.com/advisories/GHSA-vcc3-ghjq-m6fr), also returned by the audit-time npm report.

Repository evidence paths and line numbers refer to the audited checkpoint unless explicitly identified as recovered files. Local scanner/test artifacts are intentionally untracked; the report contains no environment secret values or raw medical source content.
