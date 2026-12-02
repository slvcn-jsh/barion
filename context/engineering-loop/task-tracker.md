# Recovery and completion checkpoint

Updated 2026-12-01. Canonical workspace: `C:\Users\salva\orca\workspaces\barion\skipjack`. Branch: `slvcn-jsh/audit-recover-missing-latest`.

## Objective and current decision

Owner approved M0–M8 in `docs/engineering/RECOVERY_AUDIT_AND_COMPLETION_PLAN_2026-12-01.md`. Recovered source and local implementation are validated. Production release remains gated by infrastructure/account access, successful deployed generation/chat, physical-device evidence and independent medical review. No commit, push, deployment, production signing or cloud provisioning occurred. Bounded synthetic provider diagnostics were performed; outcomes below are not a full availability claim.

## Recovery

- Original `C:\Users\salva\ansel` remains untouched. Restored 87 verified source files anchored to `7e83b70917ff68b68bb5eaacaa458b2f096795a7`.
- Recovery artifacts are outside Git at `C:\Users\salva\orca\recovery\barion-2026-12-01`. Original overlay and final implemented overlay each require the base checkout. Preserve learner DBs and uploaded documents independently.
- Root private dotenv holds public client values only. Server dotenv holds provider secrets. Encrypted configuration backup uses Windows DPAPI CurrentUser; verified restore helper refuses overwrites. Never print or commit values.

## Implemented

- Data: original v1–4 checksum verification, consistent snapshot, future-schema guard/transactional migrations, atomic/idempotent undo, merge event/memory reconciliation, reminder warnings, runtime SQLite cycle removal. Production ts-fsrs preserved; narrow practice replay timing correction.
- Backend: model-specific bounded semantic cache, finite 768-dimensional vectors, visible keyword fallback, exact complete source citations, source/deadline validation, bounded retention/rate state, loopback/JWT ingestion with upload/text/page/concurrency limits and killable PDF subprocesses.
- Frontend: Supabase alias/safe unconfigured state, account-bound single-use recovery with late callback/logout/account switch regression coverage, isolated password-update client, chat send/epoch guards, retry/error states, serialized profile/notification replacement, evidence setting, compact UI/focus/reduced motion/pagination.
- Tooling: compatible SDK57 updates, expo-system-ui, critical shell-quote fix, hash-checked upstream URI backport, clean-install tests, redacted preflight, owned-process browser cleanup, CI ingestion/browser/export/synthetic weekly evaluation, setup/security/data/deployment docs, root-context non-root Dockerfiles.
- Post-V1 Local Capabilities: SQLite schema v29 & backup v5 (`card_tags`, `card_revisions`), transactional move-to-deck, duplicate card inspector, append-only review & revision restore UI (`app/card/[id].tsx`, `app/deck/[id].tsx`, `app/library.tsx`), pure FSRS mastery analytics & 7/14-day workload forecasting (`src/analytics/mastery.ts`, `app/analytics.tsx`), and local advisory short-answer concept/polarity/numeric checking + source-grounded `select-all`, `sequencing`, and `matching` Test Mode items (`src/testing/shortAnswerGrading.ts`, `src/testing/questions.ts`, `app/test.tsx`, `app/study.tsx`).
- Public Vercel & Cloud AI Hardening (Milestone D): `vercel.json` (COOP/COEP + security headers + SPA rewrites), `render.yaml` backend Docker blueprint, `scripts/verify-production-deploy.js` (`npm run deploy:verify`), fail-closed production checks in `ai_gateway` & `ingestion_api` (Supabase JWT required, explicit HTTPS origins only, daily quota + `Retry-After`, `nosniff`/`no-store`), `src/ai/cloudReadiness.ts` readiness prompts in `BariChatModal.tsx` and `app/source/[id].tsx`, and `docs/deployment/DEPLOY-VERCEL-PUBLIC.md`.
- Docker + Vercel Parity & CI (Milestone E): `HEALTHCHECK` + `${PORT:-8080}` Dockerfile updates, root `docker-compose.yml`, `scripts/verify-vercel-dist.js` (`npm run test:vercel-dist`) proving compiled `dist/` loads in Chromium with `crossOriginIsolated: true` across 7 SPA routes, plus `.github/workflows/quality.yml` (`docker-containers` & `test:vercel-dist` jobs) and `.github/workflows/live-deploy-verify.yml`.
- Source-Grounded Clinical Vignettes (Milestone F): `POST /v1/clinical-vignettes` + `services/ai_gateway/vignette_grounding.py` (verbatim quote, polarity, zero-hallucinated-number, no answer-leak checks), deterministic local fallback (`src/testing/vignettes.ts`), optional Cloud AI upgrade (`src/ai/vignettes.ts`), Test Mode rendering (`app/test.tsx`), and SQLite active-session persistence.
- Cloud AI Quota Visibility, Source-Direct Bari Chat & Lint Cleanup (Milestone G): Read-only `GET /v1/quota` and `X-RateLimit-*` response headers (`services/ai_gateway/security.py`, `main.py`), privacy-gated `probeCloudAiConnection` (`src/ai/cloudReadiness.ts`, `app/privacy.tsx`), source-direct `"Ask Bari about this source"` + provenance pills & rate-limit/auth fallback notices (`app/source/[id].tsx`, `src/components/BariChatModal.tsx`, `src/ai/bariChat.ts`), expanded `scripts/verify-production-deploy.js` checks, and `0 errors / 0 warnings` ESLint cleanup across screens, tests, and R3F config.
- AI Observability Metrics, Generation History & Held-Draft Triage (Milestone H): Read-only redacted `GET /v1/metrics` (`GatewayMetricsCollector` with P50/P95 latency, fallback rate, error categories, threshold alerts), local Smart Generation history UI (`src/analytics/generationHistory.ts`, `getGenerationHistory`, `app/analytics.tsx`), and `Held` / `Published` / `Rejected` draft filtering in `app/candidates/[id].tsx`.
- Production Deploy Preflight, Ingestion Parity & Live Chromium Check (Milestone I): `ingestion_api` env-bounded burst/daily limits & `X-RateLimit-*` / `WWW-Authenticate` / `X-Request-ID` headers (`render.yaml`, `docker-compose.yml`), `.env.production.example` + fail-closed `npm run deploy:preflight` (`scripts/validate-deploy-env.js`), `--web-url` Chromium verification in `scripts/verify-vercel-dist.js` & `.github/workflows/live-deploy-verify.yml`, and `docs/deployment/SUPABASE-RENDER-VERCEL-RUNBOOK.md`.
- Native debug command: one Gradle worker, 1536MiB heap, in-process Kotlin, arm64 and explicitly scoped CMake compile/link pool depth1. No global Gradle changes or broad process termination.

## Final local proof

Evidence root: `tmp/implementation-2026-12-01/` (ignored).

- Clean npm ci/postinstall, typecheck, compatibility and production web export pass; sequential pipeline manifest `local-verification.json`.
- Jest **81 suites / 445 tests pass**. Node script tests **23 pass**. Python all four service areas **376 pass / 2 explicit frozen-artifact skips** (`test_phase5_run.py`, `test_verifier_forensics.py`).
- ESLint **0 errors / 0 warnings**. TypeScript **0 errors**. `npm run native:readiness` passes (`ok: true`, `com.barion.medstudy`). `npm run export:web && npm run deploy:verify && npm run test:vercel-dist` pass (`0` leaked keys across `dist/`, `crossOriginIsolated: true`, 7 direct SPA routes HTTP 200 in Chromium). Default browser **17/17**, 320×700 **17/17** (incl. 10-route zero-overflow, modal focus, library tools, generation history, rich Test Mode, clinical vignettes & source-direct Bari chat), mocked AI fallback **4/4** (incl. default local-only block).
- Hosted GitHub Actions CI passed `fast-ci`, `docker-containers`, and `browser-acceptance` on PR #1 (`46692764612`), `master` (`46694155652`), PR #2 (`46704425929`), PR #3 (`46787385012`), PR #4 (`46790136997`), PR #5 (`46794144956`), PR #6 (`46826274814`), PR #7 (`46828189777`), PR #8 (`46836831398`), PR #9 (`46841462947`), and PR #10 (`46847003002`).
- Export actual-value scan (`tmp/verification-web-export/`): provider key absent, gateway token absent (`0` hits).
- npm production audit **0 critical / 3 high / 3 moderate** metadata entries; URI high paths execute reviewed upstream patch, not hidden metadata. No Python/container vulnerability pass claimed.
- Gitleaks delivery scan (`tmp/gitleaks-latest.json`, ~6.70 MB): two reviewed synthetic/reference findings (`services/ai_gateway/tests/test_gateway.py:878` and `.agents/skills/write-a-test/references/advanced/authentication-flows.md:46`); zero real credentials.
- Bounded synthetic canary (`scripts/provider_canary.py`, `8 / 8` budget used): `cards` succeeded live (`gemini-3.8-flash`, HTTP `200`, `PUBLISH: 1`, `2859 ms`); `chat` exercised primary retries + failover to `gemini-3.5-flash-lite`, hitting upstream HTTP `503 UNAVAILABLE` on both models (`provider_unavailable`, `23328 ms`). Live embedding previously passed at 768 dimensions/937 ms. Sustained upstream availability/SLO remains unverified.
- Workflow YAML/npm script references and PowerShell syntax pass. Hosted CI not executed.
- Fresh Android prebuild pass; bounded arm64 debug assembly **BUILD SUCCESSFUL in12m44s**, APK SHA256 `52e770f170ad249eb58a789263156638dd44a3d5d9f8b56e46dd395af4c1b40d`, in `native-build-result.json` and `android-assemble-pooled.txt`. Earlier unbounded native work stopped only via verified owned wrapper process trees after host memory starvation. No compile error inferred from intentional interruption.
- No physical device; smoke `BLOCKED_NO_DEVICE`. Docker CLI exists; engine offline, images unbuilt.
- Gateway health/auth HTTP200. Catalog HTTP200 lists all three configured models. Generation canary503, capped chat timeout; corrected Developer API embedding canary succeeds768dimensions/937ms. Synthetic data only; no more retries needed. Billing/SLO unverified.
- Authorized preflight10/10 ready; historical baseline replay37/126; project-authored calibration10cases/0.9accuracy/0falseaccept/1falsereject. No independent medical truth or fresh broad inference.

## Remaining work

1. Android debug build is complete and hash recorded. Preserve physical-device/signing as separate gates.
2. Verified final source overlay/hash manifest and base Git bundle preserve source recovery, including replaced-test deletion. Restore check runs in a disposable checkout. Private config remains separate.
3. Configure actual Supabase and test real delivery/redirect/PKCE/permissions. Restore reliable generation/chat provider operation with bounded evidence.
4. With separate deployment authority, build/scan images, configure HTTPS/JWT/exact origins/quotas/monitoring, verify web isolation and rollout/rollback.
5. Real-device acceptance plus large text/tablet/landscape/screen readers and measured performance budgets. No emulator on this resource-constrained host is required to manufacture evidence.
6. Independent learner and clinical/education review, adjudication and predefined thresholds.
7. PR #6 (`fbbd934`, CI `46826274814`) shipped live production polish (Options 1–2): `AQ.` key redaction, Render Free 8s cold-start banner, optional ingestion URL in `live-deploy-verify.yml`, and opt-in Supabase RLS snapshot sync.
8. PR #7 (`04e0ebf`, CI `46828189777`) shipped Options 3–5: native release readiness CLI + runbook, multimodal slide-image / opt-in scanned-PDF OCR, and de-identified clinical review export + adjudication harness.
9. PR #8 (`181150f`, CI `46836831398`) hardened Bari `source-strict` chat grounding (`temperature <= 0.1`, normalized/bullet/colon spans, client `evidenceText`), preserved Gemini questions instead of overwriting with raw target terms, excluded generic headings, and bumped `/privacy` probe timeout to 45s.
10. PR #9 (`c67b4f2`, CI `46841462947`) wired slide-image OCR upload UI (`app/sources.tsx`), 6s cold-start wakeup status (`app/privacy.tsx`), post-study cloud sync (`app/study.tsx`), and `/v1/extract-image` deploy verification.
11. PR #10 (`0db1df2`, CI `46847003002`) shipped single-service gateway `/v1/extract-image` + `tesseract-ocr` Docker installation with automatic client fallback, throttled opt-in background cloud sync (`src/sync/autoSync.ts`), adjudication Markdown reports + CI execution, daily scheduled `live-deploy-verify.yml`, and automated `android-preview-build.yml`.
12. Branch `slvcn-jsh/deep-efficiency-grounding-retrieval` (PR #11) adds two-phase checksum-diff Cloud Sync, library-wide Home Bari retrieval (`searchLocalLibraryEvidence`), stemmed section-aware `BM25Retriever` with bounded embedding timeout fallback, and clinical inequality / same-polarity verb grounding fixes.

Read `docs/engineering/IMPLEMENTATION_RESULTS_2026-12-01.md` and `docs/engineering/PRODUCTION_READINESS_REPORT.md` for current status. Historical handoffs/counts do not supersede these results. Do not rerun passing large suites without relevant code changes or unresolved failures.
