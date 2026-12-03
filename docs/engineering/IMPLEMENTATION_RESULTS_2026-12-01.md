# Barion recovery and implementation results

Date: 2026-12-01. Scope: owner-approved M0–M8 in [recovery plan](RECOVERY_AUDIT_AND_COMPLETION_PLAN_2026-12-01.md).

The newer working copy was recovered and the local implementation is validated. Public release remains gated by production infrastructure, provider generation availability, real-device acceptance and independent medical review. This report supersedes the audit's pre-implementation status and historical readiness counts.

## Recovery and reproducibility

- Verified and restored 87 modified/new files from `C:\Users\salva\ansel`, anchored to Git base `7e83b70917ff68b68bb5eaacaa458b2f096795a7`. The original directory remains untouched.
- Original recovery ZIP and hash manifest reside outside the workspace at `C:\Users\salva\orca\recovery\barion-2026-12-01`. A separate final implementation overlay preserves subsequent fixes. A verified `barion-base.bundle` preserves the required Git base/history for independent reconstruction. The bundle plus overlay reconstruct source; learner data/private configuration remain separate.
- Restored private client/server configuration separately. Client dotenv contains only public client values. Provider secrets remain server-side and ignored by Git.
- Private dotenv backup uses Windows DPAPI CurrentUser, with a verified restore helper that refuses overwrites. Recovery requires this Windows user/profile; it is not a portable secret backup. No credentials appear in this report or source archives.
- Original uploaded documents, learner databases and private benchmark inputs require separate preservation. Application backup excludes uploaded file bytes. No live learner database was modified during verification.

## Delivered changes by milestone

| Milestone | Implemented | Remaining acceptance |
| --- | --- | --- |
| M0 Recovery | Reviewed/restored source overlay; separate private configuration; original and final source archives with hashes | Retain independent original-document and learner-data copies |
| M1 Setup | Tested clean install; canonical setup guide; redacted dependency/config/health/auth preflight; correct service-owned dotenv; public Supabase key alias; safe missing-service states | Configure production Supabase, email redirects, service URLs and real account delivery |
| M2 Dependencies and gates | Compatible SDK 57 patches; critical shell-quote update; reviewed URI decoder backport; corrected component/test isolation; ingestion, browser and export CI jobs; prototype scheduler tests separated; cleaned import-order and dead-code lint warnings | Review residual advisory metadata and 22 remaining warnings; execute hosted CI after authorized publication |
| M3 Data correctness | Original-payload checksums for backup v1–4; consistent snapshot export; future-schema guard; transactional migration/undo; deterministic merge/history/memory/learning-state/mode-mastery reconciliation; frozen historical v1–v3 backup fixtures; reminder restore warnings and permission/partial-schedule tests; source-file ownership guard and matching-byte relink; runtime DB cycle removed | Fresh physical-device restoration and interruptions with disposable data |
| M4 AI trust | Supported embedding model and exact Developer API wire format; explicit 768 dimensions/task types; finite-vector validation; bounded TTL cache and visible keyword fallback; exact complete source excerpts; pre-provider validation; bounded single deadlines/fallback reserves; quota/billing/truncation/safety classification; maintained bounded canary (`scripts/provider_canary.py`); per-batch checkpoint recovery; protected subprocess ingestion | Restore reliable live chat/generation availability across both primary and fallback models; deployed auth/limits/observability |
| M5 Account and interactions | Account-bound single-use password recovery; duplicate/late callback and account-switch protection; isolated recovery client; fail-closed device-owned cloud consent (`app/privacy.tsx`) and local erasure (`clearLocalLearningData`); chat abort-on-close, save-retry without regenerating, context epochs/send lock; held-candidate review counts (`app/candidates/[id].tsx`); serialized profile/reminders; evidence setting | Real Supabase email/PKCE/redirect tests; physical reminder permission/replacement tests |
| M6 UX and performance | Compact layout fixes; default/320px browser acceptance with 8-route zero-overflow check; modal focus scopes (`ConfirmDialog`, paste notes, Bari chat, restore dialog); focus/background polling guards; bounded source/library/class pagination; hidden/reduced-motion animation behavior; genuine component rendering tests | Real-device screen readers, large text/tablet/landscape; agreed device measurements and numeric budgets |
| M7 Release candidate | Fresh Android prebuild; bounded Gradle/Ninja debug and release build commands (`scripts/build-native-release.ps1`); root-context non-root service Dockerfiles; protected production configuration and deployment instructions | Docker build/scan, deployment, production signing, physical devices, hosted SQLite headers and operational monitoring |
| M8 Evaluation and evidence | Governed preflight; frozen replay; evaluator calibration; current setup/scope/security/data/readiness documentation | Independent learner and clinical/education review, adjudication and owner-selected acceptance thresholds |
| Post-V1 Library Tools, Analytics & Rich Recall | Card tags/tag browser, transactional move-to-deck, duplicate inspector, review-history & approved-card revision restore (SQLite schema v29, backup v5); pure FSRS mastery analytics & 7/14-day workload forecast (`app/analytics.tsx`); local advisory short-answer concept comparison + `select-all`, `sequencing`, and `matching` Test Mode formats (`app/test.tsx`, `app/study.tsx`) | Real-device learner validation; clinical/educational review of structured item heuristics |
| Milestone D Public Vercel & Cloud AI Hardening | Added `vercel.json` (COOP/COEP SQLite isolation headers, security headers, SPA fallback), `render.yaml` backend Docker blueprint, `scripts/verify-production-deploy.js` (`npm run deploy:verify`), and `docs/deployment/DEPLOY-VERCEL-PUBLIC.md`; fail-closed production env checks in `ai_gateway` and `ingestion_api` (Supabase JWT required, explicit HTTPS origins only, per-user daily quota + 429 `Retry-After`, `nosniff`/`no-store` headers); `src/ai/cloudReadiness.ts` UX banners in `BariChatModal.tsx` and `app/source/[id].tsx` | Provision live Supabase + hosted Python services + Vercel envs and run `deploy:verify --web-url ... --gateway-url ... --ingestion-url ...` |
| Milestone E Docker + Vercel Parity & CI Workflows | Hardened `services/ai_gateway/Dockerfile` & `services/ingestion_api/Dockerfile` (`HEALTHCHECK`, `${PORT:-8080}`, UID `10001`), added root `docker-compose.yml`, created `scripts/verify-vercel-dist.js` (`npm run test:vercel-dist`) proving static `dist/` export loads in Chromium with `crossOriginIsolated: true` and HTTP 200 SPA deep links, and added `docker-containers` + `.github/workflows/live-deploy-verify.yml` CI workflows | Run `live-deploy-verify.yml` after live hosting is provisioned (`docker-containers`, `fast-ci`, and `browser-acceptance` passed on GitHub Actions PR #1 / `master`) |
| Milestone F Source-Grounded Clinical Vignettes | Added `POST /v1/clinical-vignettes` with `vignette_grounding.py` (verbatim quote, polarity, zero-hallucinated-number, no answer-leak checks), deterministic local fallback `src/testing/vignettes.ts`, optional client enhancer `src/ai/vignettes.ts`, Test Mode UI rendering in `app/test.tsx`, and SQLite session persistence | Clinical/educational review of generated vignettes; live provider billing/quota tier |
| Milestone G Cloud AI Quota Visibility, Source-Direct Bari Chat & Lint Cleanup | Added read-only `GET /v1/quota` and `X-RateLimit-*` response headers in `ai_gateway`, privacy-gated `probeCloudAiConnection` in `src/ai/cloudReadiness.ts` & `app/privacy.tsx`, source-direct `"Ask Bari about this source"` + provenance pills & rate-limit/auth fallback notices in `BariChatModal.tsx` & `app/source/[id].tsx`, expanded `verify-production-deploy.js` checks, and eliminated all ESLint warnings (`0 errors, 0 warnings`) | Live cloud endpoint verification with `--web-url`, `--gateway-url`, `--ingestion-url` after hosting setup |
| Milestone H AI Observability, Generation History & Held-Draft Triage | Added read-only redacted `GET /v1/metrics` (`GatewayMetricsCollector` with P50/P95 latency, fallback rate, error categories, threshold alerts), local Smart Generation history panel (`src/analytics/generationHistory.ts`, `getGenerationHistory`, `app/analytics.tsx`), and `Held` / `Published` / `Rejected` draft filtering in `app/candidates/[id].tsx` | External monitoring drain and live production alert routing after hosting setup |
| Milestone I Production Deploy Preflight, Ingestion Parity & Live Chromium Check | Added `ingestion_api` env-bounded burst/daily rate limiting, `X-RateLimit-*` / `WWW-Authenticate` / `X-Request-ID` headers (`render.yaml`, `docker-compose.yml`), `.env.production.example` + fail-closed `npm run deploy:preflight` (`scripts/validate-deploy-env.js`), `--web-url` Chromium verification in `scripts/verify-vercel-dist.js` & `.github/workflows/live-deploy-verify.yml`, and [`SUPABASE-RENDER-VERCEL-RUNBOOK.md`](../deployment/SUPABASE-RENDER-VERCEL-RUNBOOK.md) | Provision Supabase, Render, and Vercel accounts in cloud dashboards and dispatch `live-deploy-verify.yml` (merged in PR #5 `e149799`, CI `46794144956`) |
| Options 1–2 Live Production Polish & Opt-In Cloud Sync (`PR #6`) | Audited live `barion-lemon.vercel.app` (web-isolation + 7 routes pass; zero key leaks), added `AQ.` Gemini key redaction (`providers/gemini.py`, `verify-production-deploy.js`), Render Free 8s cold-start banner (`BariChatModal.tsx`, `app/source/[id].tsx`), optional `--ingestion-url` in `live-deploy-verify.yml`, Supabase `barion_library_snapshots` RLS migration, opt-in `cloudSyncEnabled` gate (`app/privacy.tsx`), and verified snapshot sync/merge (`src/sync/cloudSync.ts`, `app/data.tsx`) | Operator applies `supabase/migrations/20261202_barion_cloud_sync.sql`, sets `EXPO_PUBLIC_BARION_AI_GATEWAY_URL` on Vercel, and redeploys (`fbbd934`, CI `46826274814`) |
| Options 3–5 Native Readiness, Multimodal Slide OCR & Clinical Pilot Export (`PR #7`) | Added `scripts/check-native-readiness.js` (`npm run native:readiness`) and [`NATIVE-RELEASE-RUNBOOK.md`](../deployment/NATIVE-RELEASE-RUNBOOK.md), stateless PNG/JPEG/WEBP OCR (`services/ingestion_api/ocr.py`, `POST /v1/extract-image`, opt-in scanned PDF OCR fallback, `src/ingestion/ocr.ts`), de-identified clinical review export (`src/evaluation/pilotExport.ts`, `exportClinicalReviewPacket`, `app/analytics.tsx`), and dual-reviewer pilot adjudication CLI (`services/card_benchmark/pilot_adjudication.py`) | Merged `04e0ebf`, CI `46828189777` |
| Bari Chat Grounding & Card Quality Hardening (`PR #8`) | Enabled deterministic `temperature <= 0.1` + canonical `normalized` span / bullet / colon-line grounding in `services/ai_gateway/chat_grounding.py`, fixed `citations[*].evidenceText` client mapping in `src/ai/bariChat.ts`, stopped overwriting Gemini questions with raw `target["term"]` labels in `services/ai_gateway/validation.py`, excluded generic lecture headings in `src/ingestion/concepts.ts`, and raised `/privacy` probe timeout to 45s | Merged `181150f`, CI `46836831398` |
| Slide Image OCR UI, Cold-Start UX & Study Sync (`PR #9`) | Wired PNG/JPEG/WEBP slide image import in `app/sources.tsx`, `sourceRepository.ts`, `readSource.web.ts`, and `readSource.native.ts`, added 6s cold-start wakeup indicator in `app/privacy.tsx`, added post-study quick cloud sync in `app/study.tsx`, and added `/v1/extract-image` auth verification in `scripts/verify-production-deploy.js` | Merged `c67b4f2`, CI `46841462947` |
| Full Automation: Single-Service Gateway OCR, Opt-In Auto Sync & CI Workflows (`PR #10`) | Added `POST /v1/extract-image` + `tesseract-ocr` to `services/ai_gateway/main.py` & Dockerfiles with automatic client fallback from `EXPO_PUBLIC_BARION_AI_GATEWAY_URL`, added throttled opt-in background cloud sync (`src/sync/autoSync.ts` in `app/_layout.tsx` + `app/study.tsx`), added Markdown adjudication reports & tracked fixtures (`pilot_adjudication.py`, `pilot_adjudication_sample_a/b.json`) verified in `fast-ci`, scheduled daily `live-deploy-verify.yml` with cold-start retries, and added automated `android-preview-build.yml` APK workflow | Merged `0db1df2`, CI `46847003002` |
| Deep Efficiency, Grounding & Library Retrieval Hardening (`PR #11`) | Upgraded `syncCloudLibrary` (`src/sync/cloudSync.ts`) to two-phase checksum diffing (zero payload download / zero upsert when unchanged), wired Home `BariChatModal` to cross-library search (`searchLocalLibraryEvidence` in `bariRepository.ts`), upgraded `BM25Retriever` with morphological stemming + section indexing + bounded 4s embedding fallback in `orchestration.py`, and aligned clinical inequality (`<`/`below`, `>`/`above`) & same-polarity verb matching in `services/card_evaluation/grounding.py` | Signed store release credentials, physical-device QA, and external clinical cohort adjudication |

## Correctness and security details

Backup checksums are checked against the original serialized version before normalization. Export reads a single SQLite snapshot. Undo/reconciliation run atomically, reject conflicting history and preserve monotonic reverts. Disposable real SQLite tests cover rollback, duplicate operations and event/memory agreement. The production `ts-fsrs` scheduler remains in place; a narrow replay correction preserves failed-practice timing.

Strict chat only returns validated complete source excerpts with resolved citations. Missing source support is declined before generation. Negation, conditions, decimals and partial fragments have regression coverage. Grounding establishes source support, not clinical truth.

Ingestion restricts unauthenticated development to loopback. Production requires Supabase JWT verification. Body/upload/page/text/concurrency/deadline limits and killable PDF subprocesses bound local processing. In-memory conversation and rate-limit state is bounded; multi-instance quotas and durable infrastructure controls remain deployment work.

Expo-compatible updates remove the critical shell-quote advisory. `npm audit --omit=dev` still reports **3 high and 3 moderate entries**, with **0 critical**. High URI-decoder entries retain their original version metadata while executing a hash-checked upstream MIT fix adapted to CommonJS. Installation fails on unexpected dependency bytes/version. Tests exercise the actual query-string consumer, including bounded adversarial malformed input. See [security maintenance](../development/dependency-security.md). No advisory suppression, forced framework downgrade or container/Python vulnerability-scan pass is claimed.

## Current verification

Local evidence resides under ignored `tmp/implementation-2026-12-01/`. Command output is retained there; source archives exclude those logs and private inputs.

| Check | Actual result | Evidence |
| --- | --- | --- |
| Clean `npm ci` with postinstall | Pass; backport applied | `clean-install.txt`, `local-verification.json` |
| TypeScript | Pass (`tsc --noEmit`: 0 errors) | Local `npm run check` |
| ESLint | 0 errors, 0 warnings | Local `npm run check` |
| Node launcher/security/deploy/native tests | 23 pass; `npm run native:readiness` `ok: true` | Local `npm run test:scripts`, `npm run native:readiness` |
| Setup preflight | Pass (10 pass; optional `supabase-client` warning) | Local `npm run setup:check` |
| Full Jest | 81 suites, 455 tests pass | Local `npm run check` |
| Full Python, all four service areas | 381 pass, 2 artifact-dependent skips | Local `npm run test:services` / direct pytest |
| Default browser acceptance (390×844) | 17/17 pass (incl. 10-route zero-overflow, modal focus, library tools, generation history, rich Test Mode, clinical vignettes & source-direct Bari chat) | Local `npm run test:e2e` |
| 320×700 browser acceptance | 17/17 pass (incl. 10-route zero-overflow & modal close) | Local `npm run test:e2e` |
| Mocked AI fallback/persistence | 4/4 pass (local-only block + 60-candidate persistence) | Local `npm run test:e2e:ai-fallback` |
| Expo SDK compatibility | Pass | `compatibility-verified.txt` |
| Production web export, deploy verify & static `dist/` Chromium proof | Pass on PR #12 (`dist/`, `vercel.json`, `render.yaml`, 0 leaked secrets across 8 files; `crossOriginIsolated: true`, 7 direct SPA routes HTTP 200); PR #13 validated `vercel.json` / `render.yaml` & live URLs (local `export:web` skipped due to 0-byte `C:` headroom) | Local `npm run export:web && npm run deploy:verify && npm run test:vercel-dist` |
| Hosted GitHub Actions CI (`PR #1`–`PR #11`, `master`) | Pass (`46692764612`, `46694155652`, `46704425929`, `46787385012`, `46790136997`, `46794144956`, `46826274814`, `46828189777`, `46836831398`, `46841462947`, `46847003002`, `46939102425`, `46939301971`: `fast-ci`, `docker-containers`, `browser-acceptance`) | GitHub Actions workflow runs |
| Private-value scan of exported web bundle | Provider key absent; gateway token absent (0 hits) | Local export boundary scan |
| Gateway health and auth-check | Both HTTP 200 with restored local configuration | `gateway-smoke.json` |
| Workflow syntax/npm references | YAML parsed; referenced scripts exist | Local Node validation |
| Fresh native prebuild | Pass | `native-prebuild-final.txt` |
| Native debug build | Pass: fresh prebuild plus arm64 debug assembly, 12m44s | `android-assemble-pooled.txt`, `native-build-result.json` |
| Bounded release script syntax | Pass (`scripts/build-native-release.ps1` parsed clean; APK assembly requires production signing) | PowerShell AST check |
| Physical-device preflight | `BLOCKED_NO_DEVICE` | `native-device-final.txt` |
| Container build/runtime | Unverified: Docker engine pipe unavailable | Docker CLI present; daemon offline |

The debug APK SHA-256 is `52e770f170ad249eb58a789263156638dd44a3d5d9f8b56e46dd395af4c1b40d`. This development-client artifact proves compilation/packaging only. The scoped native CMake pool was verified at depth 1. SDK XML/deprecation warnings remain nonfatal; they are not suppressed.

The two Python skips (`services/card_benchmark/tests/test_phase5_run.py` for unavailable canonical Phase 4 run and `services/card_benchmark/tests/test_verifier_forensics.py` for unavailable frozen local benchmark artifacts) preserve their explicit skip boundaries; assertions were not weakened. Earlier overlapping Gradle/Jest runs exhausted host memory; JavaScript and browser acceptance pipelines ran sequentially and passed unchanged timeouts. Android assembly now additionally caps Ninja compilation/linking in both debug and release scripts, because Gradle workers alone do not constrain CMake subprocesses.

Gitleaks scanned ~6.70 MB across tracked and unignored workspace files with redaction (`tmp/gitleaks-latest.json`): two findings — the existing synthetic provider-key fixture at `services/ai_gateway/tests/test_gateway.py:878` and the skill doc placeholder `mockToken` at `.agents/skills/write-a-test/references/advanced/authentication-flows.md:46`. No real credential finding was identified. Export scanning compares actual private values without printing them.

## Gemini connection: observed results

The restored API key can read the model catalog: **HTTP 200**, 65 listed models. Configured `gemini-3.8-flash`, `gemini-3.5-flash-lite` and `gemini-embedding-001` are visible. Catalog access does not prove billing tier or sustained inference availability.

Two bounded synthetic canary runs via `scripts/provider_canary.py` exhausted the cumulative 8-request proof ledger (`8 / 8` reserved):

1. Run 1 (`--operation all --max-requests 4`, `tmp/provider-canary-report.json`):
   - **Card generation succeeded:** `gemini-3.8-flash` returned HTTP `200` in `2859 ms` with `1` candidate (`publicationCounts: {"PUBLISH": 1}`, `833` input / `86` output tokens).
   - **Bari chat:** timed out once and received two HTTP `503` responses on `gemini-3.8-flash`, then stopped at the 4-request per-run cap (`canary_budget_exhausted`, `26032 ms`) when failing over to `gemini-3.5-flash-lite`.
2. Run 2 (`--operation chat --max-requests 4`, `tmp/provider-canary-chat-report.json`):
   - **Bari chat failover path exercised end-to-end:** `gemini-3.8-flash` returned HTTP `503 UNAVAILABLE` on all 3 primary attempts, failed over cleanly to `gemini-3.5-flash-lite`, which also returned HTTP `503 UNAVAILABLE` (`errorCategory: provider_unavailable`, `elapsedMs: 10469`, `latencyMs: 23328`).

Live embedding was previously verified after correcting the Developer API batch wire shape to top-level `outputDimensionality` and `taskType` (**768 dimensions, readiness ready, 937 ms**). Only authored synthetic content was sent; no learner documents or broad benchmark inference were submitted. Sustained chat availability and billing tier remain unverified upstream.

## Evaluation limits

- Authorized source preflight: **10/10 ready**, zero blockers.
- Frozen baseline replay: **37/126 concept matches (0.2937)**. These are historical outputs and an automated matcher, not fresh model generation or clinical accuracy.
- Frozen project-authored calibration: **10 cases, 0.9 accuracy, zero false acceptances, one false rejection**. This small set has no independent human truth labels.
- Independent target-learner and clinical/education reviews remain required. Keep provisional labels separate, adjudicate disagreements and select thresholds before scoring a release candidate. No fine-tuning or automatic promotion was performed.

## Remaining release work, in dependency order

1. Complete real Supabase configuration and email callback acceptance; confirm deployed generation/chat quota/access and bounded successful canaries. Preserve server-only secrets and exact origins.
2. Build/scan the prepared images when Docker is available; review production quotas, timeouts, TLS, JWT settings and transient-state retention. Select monitoring and confirm redaction/alerts. Deployment and paid resources require separate authorization.
3. Install a fresh candidate on real target devices. Record cold/warm/offline restart, import, interruption, study/undo, backup/restore, reminders, keyboard/safe areas, large text and screen-reader behavior. Derive performance budgets from those same fixtures/devices.
4. Verify production signing, hosted web isolation headers and HTTPS routes, then exercise staged rollout/rollback with a preserved learner backup. Native debug compilation alone does not satisfy this gate.
5. Complete independent medical review and adjudication; publish only claims supported by the resulting evidence. Confirm privacy/support/retention wording against the actual chosen infrastructure.

Cloud sync, account-separated local libraries, OCR, shared decks and fine-tuning remain outside this local-first completion scope. No commit, push, deployment, production signing, cloud provisioning or public release occurred.

Start development using [setup instructions](../development/setup.md). Current release decision lives in [production readiness](PRODUCTION_READINESS_REPORT.md).
