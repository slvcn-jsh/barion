# Barion production readiness

Updated: 2026-12-14. Reconciled against `origin/master` (`3b8edcd01b43365debb608cdafca5394619c6b76`, PR `#39` backend security hotfix released and verified on Render) plus M1A, M1B, and M1C working-tree updates on `feat/m1-product-trust-accessibility`. Historical claims/counts in older handoffs do not establish current availability, and remote CI has not run on this branch yet.

## Verdict

- **Local implementation & baseline CI:** Local application, recovery contract, and web baseline proof verified through `origin/master` (`3b8edcd`); M1A (product trust copy + offline basic-card opt-in + accessibility polish), M1B (lockfile-only `cross-spawn@7.1.2` + strict `vercel.json` CSP + security verifier hardening; backend security hotfix already merged in `3b8edcd`), and M1C (bounded pre-delta `stream_bari_chat` retry + same-provider cross-family Gemini fallback + partial-stream/cancellation/SSE error hardening) are validated locally with mocked AI providers and await final integration review, remote CI, authorized deployment, and bounded live Gemini verification.
- **Public / clinical release:** **Blocked** by external acceptance gates (live Supabase/Render/Vercel provisioning, paid/live Gemini chat verification, physical-device acceptance, measured performance budgets, and independent clinical adjudication).

M1A updates on `feat/m1-product-trust-accessibility`: corrected contradictory cloud-sync copy in `app/privacy.tsx` and `app/signin.tsx`, added explicit one-tap offline basic-card fallback when Cloud AI fails with zero cards (`src/storage/repositories/generationRepository.ts`, `app/source/[id].tsx`), selectively ported verified accessibility/contrast/focus polish while preserving Undo Last Rating, updated `DATA_RECOVERY_CONTRACT.md` (format 5 / schema 29), and documented the `cross-spawn@7.0.6` advisory investigation.

M1B updates on `feat/m1-product-trust-accessibility`: surgically updated `cross-spawn` in `package-lock.json` (`7.0.6` -> `7.1.2`, `package.json` untouched), added strict `Content-Security-Policy` in `vercel.json` (narrowed to verified `https://tzikqkxzorpazvqhobwp.supabase.co` + `https://barion.onrender.com`, removing unverified Render hostnames) alongside COOP/COEP isolation headers, hardened `scripts/verify-production-deploy.js` + `scripts/verify-vercel-dist.js` + `scripts/__tests__/production-deploy.test.cjs` to enforce duplicate-free/normalized CSP directives, persistent cross-navigation violation tracking, and response CSP headers. The synchronized Python backend security upgrades (`fastapi==0.168.0`, `starlette==1.10.0`, `PyJWT[crypto]==2.15.1`, `python-multipart==0.0.34`, `uvicorn[standard]==0.56.0`) and `Host`-independent middleware/route authentication + bounded streaming limits were released cleanly to `origin/master` (`3b8edcd`, PR `#39`) and synced into `feat/m1-product-trust-accessibility`. No commit, push, deployment, GitHub setting change, or `package.json` dependency upgrade occurred on this branch.

M1C updates on `feat/m1-product-trust-accessibility`: implemented bounded pre-delta retries (respecting remaining request budget, bounded `Retry-After` delays, jitter, and immediate `asyncio.CancelledError` propagation) and strict partial-stream non-retry/non-duplication guards in `services/ai_gateway/providers/gemini.py` (`stream_bari_chat`), `services/ai_gateway/providers/failover.py`, and `services/ai_gateway/orchestration.py`; added same-provider cross-family Gemini secondary fallback support (`gemini-2.5-flash/base` in `policies.py`, `config.py`, `providers/factory.py`, `main.py`, and `render.yaml` `BARI_CHAT_SECONDARY_FALLBACK_MODEL`) within the 115-second gateway deadline budget; hardened `src/ai/bariChat.ts` and `src/components/BariChatModal.tsx` for backend `provider_*` SSE error mapping, `partialStream` duplicate suppression, backoff cancellation safety, and actionable failure notices; added controlled mocked regression suites in `services/ai_gateway/tests/test_stream_resilience.py` and `src/ai/__tests__/bariChat.test.ts`.

M1C final corrections now address integration findings B1–B3: one shared stream/JSON client deadline; compatibility fallback only for HTTP 404/405 with one inference-bearing operation; no replay after SSE/provider/ambiguous transport errors; explicit reader/inner-iterator cleanup; enforced failover stage deadlines; and shared provider attempt limits for construction and validation. The target 25/2/5 three-tier configuration has at most four upstream attempts and a 105-second configured timeout/backoff envelope inside the 115-second gateway wall-clock budget. Existing 35/2/8 two-tier settings validate at 113 seconds; adding the secondary without timing changes fails startup at 148 seconds. See [final corrections, exact bounds, file list and staged Render rollout](M1C_FINAL_INTEGRATION_CORRECTIONS.md). Independent focused engineering, security/privacy, and release acceptance remains pending.

Detailed changes and evidence: [implementation results](IMPLEMENTATION_RESULTS_2026-12-01.md). Daily setup: [development guide](../development/setup.md). Original requirements: [recovery plan](RECOVERY_AUDIT_AND_COMPLETION_PLAN_2026-12-01.md).

Final B3 follow-up: a subsequent focused probe found that blank chat fallback variables could inherit generation fallbacks after raw-variable validation, accepting a 148-second effective chain. `GatewaySettings.from_env()` now validates the fully resolved card/chat policies consumed by the provider factory. New environment-to-factory regressions cover absent, blank, inherited, explicit, and mixed settings: the targeted routing/failover/resilience suite passes **114 tests**, with **9 additional configuration checks passing (55 deselected)**. The unsafe effective chain is rejected; intended 25/2/5 remains four attempts and 105 seconds. B1/B2 and accepted M1A/M1B code are unchanged. Full-suite/browser counts below predate this bounded follow-up. See [B3 final evidence](M1C_FINAL_INTEGRATION_CORRECTIONS.md#b3-final-correction-after-focused-verification); independent acceptance remains pending.

## Historical baseline (2026-12-01)

*Preserved as historical snapshot only; does not establish current M1A or `origin/master` coverage.*

| Historical check (`2026-12-01`) | Recorded result |
| --- | --- |
| Clean npm install, Expo SDK 57 check, TypeScript, ESLint | Pass (0 errors, 0 warnings) |
| Jest / Python services / Node tooling scripts | 81 suites / 469 tests pass; 392 Python pass (2 explicit frozen-artifact skips); 23 scripts pass |
| Browser default / 320×700 / mocked AI fallback | 17/17 / 17/17 / 4/4 pass |
| Production web export, `deploy:verify`, static `dist/` Chromium | Pass (`vercel.json` + `render.yaml` valid; `crossOriginIsolated: true` on 7 routes) |
| Hosted GitHub Actions CI (`PR #1–#16`) & Android debug APK | Pass (`47106798641` through PR #16; arm64 debug APK compiled) |
| Local gateway health/auth & Gemini catalog/embeddings | Gateway health/auth HTTP 200; catalog HTTP 200; embedding 768 dimensions |
| Gemini generation / chat canary (`8/8` budget used) | Synthetic `cards` HTTP 200 (`PUBLISH: 1`, `gemini-3.8-flash`); synthetic `chat` hit HTTP 503 on both `gemini-3.8-flash` and fallback `gemini-3.5-flash-lite` |

## Verified `origin/master` baseline (`3b8edcd`)

| Baseline check (`3b8edcd` / prior `157ebaa`) | Observed state |
| --- | --- |
| Hosted GitHub Actions CI (`quality.yml`) | Pass on prior `origin/master` (`48386826421`); PR `#39` (`3b8edcd`) merged backend security hotfix cleanly to `master` |
| Live Render backend & auto-deploy behavior | `srv-dc7sgu95efls739jr17g` (`https://barion.onrender.com`) deployed `3b8edcd` (`dep-dcfu0nnb9u1s73d87lrg`) via Render dashboard auto-deploy on `master` (overriding `render.yaml` `autoDeploy: false`) |
| Live web headers (read-only) | `https://barion-lemon.vercel.app` HTTP 200 (`crossOriginIsolated: true`; **missing `Content-Security-Policy` header** until M1B deployment) |
| Storage & backup contracts | SQLite `DATABASE_VERSION = 29`; portable backup `BARION_BACKUP_VERSION = 5` |

## Locally verified M1A results (`feat/m1-product-trust-accessibility`)

| Check (run sequentially on current M1A working tree) | Result |
| --- | --- |
| ESLint (`npm run lint`) | Pass (0 errors, 0 warnings) |
| TypeScript (`npm run typecheck`) | Pass (`tsc --noEmit` exit 0) |
| Node scripts (`npm run test:scripts`) | 23/23 pass |
| Study regression suites (`npm run test:study`) | 6/6 suites / 24/24 tests pass |
| Full Jest suite (`npm test`) | 85/85 suites / 527/527 tests pass (`cloudSyncCopy.test.tsx` 2/2 pass in 46 ms / 10 ms cold; `generationLocalFirst.integration.test.ts` 29/29 pass) |
| Targeted Playwright accessibility & review (`accessibility.spec.js`, `study-review.spec.js`) | 6/6 pass (includes keyboard focus, modal focus trap, no horizontal overflow, and Undo Last Rating persistence) |
| Mocked AI fallback E2E (`npm run test:e2e:ai-fallback`) | 5/5 pass (includes test 5: explicit `"Generate offline basic cards"` opt-in after HTTP 503 leaves 0 cards + reload) |
| Whitespace / patch check (`git diff --check`) | Pass (exit 0) |
| Production dependency audit (`npm audit --omit=dev --json`) | 1 critical (`cross-spawn@7.0.6`), 3 high, 26 moderate (30 total); reviewed URI backport active; zero dependencies upgraded in M1A |

Dependency disposition: [security maintenance](../development/dependency-security.md). The URI fix is tested through the installed CommonJS consumer and refuses unknown dependency versions. In **M1B**, `cross-spawn` was updated lockfile-only from `7.0.6` to `7.1.2`, reducing `npm audit --omit=dev --json` from `1 critical` to **`0 critical`** while preserving `package.json` and Expo SDK 57 compatibility. Scanner metadata is intentionally preserved; a clean audit or measured performance improvement is not claimed.

## Locally verified M1B + M1C integration results (`feat/m1-product-trust-accessibility`, synced to `3b8edcd`)

The clean-install and audit rows are prior M1B evidence, not rerun during final corrections. Remaining rows report final correction checks.

| Check | Result |
| --- | --- |
| Clean lockfile install (`npm ci`) & `npx expo install --check` | Pass (M1B lockfile-only `cross-spawn@7.1.2`, `Dependencies are up to date`) |
| Production & full npm audit (`npm audit --omit=dev --json` / `npm audit --json`) | **0 critical** (`3` high, `26` moderate prod / `31` moderate total) |
| Targeted Python stream resilience (`test_stream_resilience.py`, `test_failover.py`, `test_recovery_hardening.py`, `test_task_routing.py`) | **77/77 pass** (includes `test_m1c_integration_corrections.py`: stage deadlines, stalled/trickling streams, explicit iterator/HTTP cleanup, cancellation and exact factory/validator boundaries; no paid live calls) |
| Full backend services suite (`npm run test:services`) | **476 passed, 2 skipped** (same 2 explicit frozen-artifact skips in `card_benchmark`) |
| Full frontend Jest suite (`npm test`, `--runInBand`) | **86/86 suites, 554/554 tests pass** (includes 44/44 targeted client tests covering shared deadlines, safe compatibility requests, no duplicate replay, reader cleanup and late-token suppression) |
| ESLint (`npm run lint`) & TypeScript (`npm run typecheck`) | Pass (0 errors, 0 warnings; `tsc --noEmit` exit 0) |
| Node scripts (`npm run test:scripts`) | **24/24 pass** (hardened CSP validator, conflicting Vercel rule rejection, missing-header & earlier-route Chromium CSP violation failure regressions) |
| Production web export (`npm run export:web`) | Pass (`1638` modules, `55` assets, `6` web bundles in `dist/`) |
| Deploy verification (`npm run deploy:verify`) | Pass (`vercelConfig: "valid"`, `renderBlueprint: "valid"`, 0 leaked keys across 8 files) |
| Exported `dist/` Chromium CSP & isolation (`npm run test:vercel-dist`) | Pass (`crossOriginIsolated: true`, 7/7 routes with validated CSP & security headers and `cspViolations: 0`, persistent Node violation capture, SQLite `/study` reload persistence, pasted-note `data:` ingestion, mocked `https://tzikqkxzorpazvqhobwp.supabase.co` & `https://barion.onrender.com` `connect-src` HTTP 200, active blocking of untrusted `connect-src`, third-party Supabase tenant, unverified Render host, inline `<script>`, and `script-src-attr`) |
| Prior M1C targeted Playwright regressions (`accessibility.spec.js`, `study-review.spec.js`) | **6/6 pass** in prior session; not rerun for network/backend-only corrections. Fresh production-dist browser result appears above. |
| Fresh mocked offline-fallback browser suite (`npm run test:e2e:ai-fallback`) | **5/5 pass**, provider disabled; explicit offline basic-card opt-in and 60-candidate persistence preserved |

## Pending remote CI, live-deploy state & external release gates

- **Live deployment state:** Render `srv-dc7sgu95efls739jr17g` (`https://barion.onrender.com`) runs `3b8edcd` (patched backend dependencies & `Host`-independent security hardening) via Render auto-deploy on `master`. A fresh read-only service inspection confirms auto-deploy on commit remains enabled; public health still reports 35-second card/chat timeouts, two primary attempts, and no secondary chat model. The Blueprint does not synchronize this dashboard-managed service. Follow the staged timing/code/secondary sequence in [M1C corrections](M1C_FINAL_INTEGRATION_CORRECTIONS.md) before any authorized merge/deployment. Live `https://barion-lemon.vercel.app` still lacks M1B's `Content-Security-Policy` header, and M1A/M1B/M1C working-tree changes await merge and authorized deployment.
- **Independent focused acceptance pending:** corrected B1–B3 implementation has not yet received independent engineering, security/privacy, and release acceptance. No additional agents were started.
- **Not yet run on M1 branch:** Hosted GitHub Actions (`fast-ci`, `docker-containers`, `browser-acceptance`, `android-preview-build`), live post-deployment verification (`live-deploy-verify.yml` against deployed Vercel/Render endpoints; local Playwright `connect-src` verification used mocked network responses), and any owner-authorized bounded live Gemini chat canary (no paid live AI calls were executed in M1C; upstream chat availability remains unverified live).
- **Deferred to M2+:** Remaining compatible/routine Dependabot PRs (`#23`–`#33`, `#35`), GitHub `vulnerability-alerts` activation, and external Gates 1–6 below.

1. **Production configuration:** configure actual Supabase project/public key, email delivery and allowed callbacks; test account recovery on web/native. Configure authenticated HTTPS gateway and ingestion routes, exact origins, quotas, transient-state retention and production secret injection.
2. **Provider operation:** establish bounded successful generation and source-strict chat with actual deployed retry/fallback policy. Catalog/embedding access does not establish billing, sustained availability or generation quota.
3. **Native and accessibility:** fresh signed candidate, install/start/offline/reload/interruption, import, study/undo, restore and reminders on supported real devices. Verify keyboard, safe areas, large text, tablet/landscape and TalkBack/VoiceOver. Debug compilation alone is insufficient.
4. **Performance:** measure cold/warm launch, extraction, first studyable card, input latency and background resource usage on agreed devices. Set budgets from recorded measurements. An 8 GB development host cannot establish native product performance using a starved emulator.
5. **Deployment operations:** build/scan prepared non-root images, validate hosted SQLite isolation headers, select approved monitoring, verify redaction/alerts, signing ownership and staged rollout/rollback. These require environment access and separate deployment authorization.
6. **Medical evaluation:** collect independent target-learner and clinical/education labels, adjudicate, freeze consensus and select thresholds before release scoring. Ten project-authored calibration cases score 0.9 with one false rejection; they do not establish clinical accuracy.

Two Python tests (`services/card_benchmark/tests/test_phase5_run.py` and `services/card_benchmark/tests/test_verifier_forensics.py`) explicitly skip unavailable canonical/frozen local artifacts; that boundary is documented rather than worked around. Remaining dependency advisories remain visible and documented rather than hidden by blanket suppression.

## Product and recovery limits

Barion remains local-first by default, with optional opt-in Supabase cloud sync (`cloudSyncEnabled`, disabled by default, backed by `barion_library_snapshots` RLS + checksummed non-destructive merge), optional bounded slide-image OCR (`POST /v1/extract-image`), and de-identified clinical review export (`exportClinicalReviewPacket` + `pilot_adjudication.py`). Faculty/shared decks and model fine-tuning remain outside scope, and source citations prove resolved source support rather than independent medical correctness until clinician adjudication completes.

Learning backups exclude original uploaded file bytes. Retain those originals separately. Recovery archives contain source overlays anchored to the base Git commit, not complete databases/documents. Private configuration is backed up separately with Windows CurrentUser DPAPI and cannot be restored by another Windows identity without an independently arranged secret-recovery process.

Next work follows the release gates above. No release-ready or clinically verified claim is supported until their evidence exists.
