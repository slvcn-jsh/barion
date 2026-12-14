# M1C final integration corrections

Date: 2026-12-14. Status: **M1C CORRECTED — READY FOR FINAL FOCUSED ACCEPTANCE**.

## B3 final correction after focused verification

The subsequent focused check found that blank chat fallback variables were validated as absent, then inherited generation fallbacks when `bari_chat_policy` was constructed. This allowed a 148-second effective policy through the 115-second validator. This section supersedes the earlier B3 completion claim and verification counts for configuration/routing changes below.

`GatewaySettings.from_env()` now constructs settings first and validates `settings.card_generation_policy` and `settings.bari_chat_policy` after all fallback inheritance. Both validation and factory construction consume the same resolved model chains and the existing shared attempt limits; no factory, B1, or B2 behavior changed.

`test_task_routing.py` adds 37 regressions: environment-to-factory matrices covering absent, whitespace-blank, inherited, explicit, and mixed primary/secondary fallback settings, plus the exact empty-string reproduction. Before the fix, five inheritance cases failed to reject the over-budget policy. With the fix, 35/2/8 with two effective fallbacks is rejected at 148 seconds; 25/2/5 remains accepted with exactly four attempts and a 105-second configured budget. One- and zero-fallback settings still validate against their actual chains.

Fresh local verification for this final B3 correction:

- `python -m pytest services/ai_gateway/tests/test_task_routing.py services/ai_gateway/tests/test_m1c_integration_corrections.py services/ai_gateway/tests/test_failover.py services/ai_gateway/tests/test_stream_resilience.py services/ai_gateway/tests/test_recovery_hardening.py -q -o addopts= -p no:cacheprovider`: **114 passed, 0 failed/skipped**.
- `python -m pytest services/ai_gateway/tests/test_gateway.py -k 'config or environment or settings or deadline or fallback' -q -o addopts= -p no:cacheprovider`: **9 passed, 55 deselected, 0 failed/skipped**.
- `git diff --check`: pass. The existing Starlette test-client deprecation warning remains visible.

Only `services/ai_gateway/config.py`, `services/ai_gateway/tests/test_task_routing.py`, this report, and `PRODUCTION_READINESS_REPORT.md` changed during the final B3 correction. HEAD remains `3b8edcd01b43365debb608cdafca5394619c6b76`, with no staging, commits, pushes, deployments, paid requests, or additional agents. Other incoming files, including B1/B2 and accepted M1A/M1B code, remain byte-identical. Full-suite and browser counts later in this document are earlier verification evidence; they were not rerun for this bounded backend configuration fix. Independent acceptance and final release gates remain pending.

## Revision and preservation

Workspace: `C:/Users/salva/orca/workspaces/barion/showcase-standardization`.
Branch: `feat/m1-product-trust-accessibility`.
Base and unchanged HEAD: `3b8edcd01b43365debb608cdafca5394619c6b76`.

Recovered the interrupted Antigravity task by reading Orca pane `fa326c00-311b-4f2d-a951-a8ef86423f4d:86f0155e-3621-4610-abef-cec6550cc99d`. The prior provider session remained read-only; no input was sent to it. All 34 incoming modified/untracked files were copied, with SHA-256 manifest and binary tracked diff, to ignored `tmp/m1c-corrections/20261214-220413/` before edits. No stage, commit, push, merge, deployment, production configuration change, paid AI request, or additional agent was used. Sibling worktrees and the pinned showcase branch were not modified.

Final preservation check: all 24 incoming files outside correction scope remain byte-identical to that backup. Ten incoming files changed within scope; four additional paths bring corrections to 14 files. HEAD is unchanged and staging remains empty. Machine-readable evidence is `tmp/m1c-corrections/20261214-220413/preservation-result.json`.

## Corrections and exact request bounds

- **B1 — Client:** `sendBariChatMessageStream` owns one `config.timeoutMs` timer and AbortController, including consent/token acquisition, SSE reads, response parsing, and JSON compatibility fallback. Production configuration defaults to 120,000 ms. A single JSON compatibility operation is permitted only on HTTP 404/405 from the stream route, with the original signal and remaining deadline. SSE error frames, HTTP 502/503/504, ambiguous transport failures, malformed responses, missing readable streams, and unexpected EOF never replay through the JSON endpoint. A JSON response on the original route is consumed directly without first locking its body. The client cancels/releases its SSE reader in `finally`, including early `done` without EOF. Pending reads and transports that ignore AbortSignal cannot keep the client promise waiting beyond the shared timeout; late token completion is checked before sending.
- **Authentication:** Each route operation retains the existing single 401-triggered token refresh. These denied requests do not run inference. With route compatibility plus refresh, the theoretical HTTP maximum is four POSTs (two on an unsupported stream route and two on JSON), but only one accepted inference-bearing gateway request. With fixed tokens, at most two POSTs are sent on compatibility fallback. No automatic retry follows a failed JSON compatibility request. Existing direct `sendBariChatMessage` behavior outside the streaming compatibility path remains unchanged.
- **B2 — Backend:** Failover enforces each reserved stage's absolute wall-clock deadline around every `__anext__` using `asyncio.wait_for`. Empty/trickling events cannot reset it. A helper closes the actual provider iterator in `finally`; failover explicitly closes that helper on completion, error, cancellation, and outer generator closure. RequestBudget context is scoped to each read rather than held across `yield`, because orchestration advances and closes streams in separate tasks. Pre-delta timeouts may fail over; any visible output forbids retry/failover and marks an interruption `partialStream: true`, `recoverable: false`.
- **B3 — Construction/validation:** `provider_attempt_limits` supplies the same per-tier attempt limits to `_validate_deadline` and `build_task_provider`. The configured primary keeps its attempt limit; every fallback gets one attempt, including the existing single-fallback case. The release configuration is **2 + 1 + 1 = at most 4 upstream attempts**, with no client multiplier. The two-tier configuration becomes **2 + 1 = 3 attempts**, correcting the earlier uncounted fallback retry. Non-streaming task providers use the same limits.

| Configuration | Attempt/backoff envelope | Validation |
| --- | --- | --- |
| Current live card/chat: timeout 35, primary attempts 2, retry max 8, one fallback | `35 × (2 + 1) + 8 = 113s` | Accepted by corrected code |
| Prepared two-tier chat: timeout 25, attempts 2, retry max 5 | `25 × (2 + 1) + 5 = 80s` | Accepted |
| Target three-tier chat: timeout 25, attempts 2, retry max 5 | `25 × (2 + 1 + 1) + 5 = 105s` | Accepted |
| Unsafe secondary added to current 35/2/8 settings | `35 × (2 + 1 + 1) + 8 = 148s` | Rejected at startup |

The validator caps the configured timeout/backoff sum at **115s**, reserving five seconds inside the 120s client deadline. The orchestrator enforces a separate **115s total wall-clock request budget**, including retrieval and provider work; failover enforces reserved stages within it. HTTP read timeouts alone are not proof of total duration. Event-loop scheduling and cooperative cancellation/connection cleanup can add scheduling overhead; no hard real-time or live upstream availability claim is made. Retries remain on the authorized Gemini provider. Privacy consent and local evidence/card fallback remain intact.

## Read-only production compatibility inspection

On 2026-12-14, Render service inspection returned `srv-dc7sgu95efls739jr17g`, name `barion`, branch `master`, `autoDeploy: yes`, `autoDeployTrigger: commit`. Environment-name inspection confirmed the existing chat timing variables and no `BARI_CHAT_SECONDARY_FALLBACK_MODEL`. Public `GET https://barion.onrender.com/v1/health` returned HTTP 200, Gemini `gemini-3.8-flash` with `gemini-3.5-flash-lite` fallback, timeout 35, primary attempts 2 for both task policies, and no secondary model. The endpoint does not expose retry-delay values; the 8-second live delay is the prior review's recorded setting, not a freshly retrieved secret/environment value. Corrected validation accepts that recorded configuration, as covered by tests. Release owner must reconfirm dashboard values before any merge.

`render.yaml` describes a Blueprint, while this live service is dashboard-managed. Its `autoDeploy: false` does not change the live service or synchronize new environment variables. This work made no production changes.

## Future owner-authorized staged Render rollout

These are release instructions, not actions performed by this implementation.

1. Obtain independent engineering, security/privacy, and release acceptance plus candidate CI. Coordinate the live `master` auto-deploy trigger before merging; any change to that setting also requires owner authorization. Keep the released backend security hotfix.
2. Inspect the complete card/chat policy settings and current deployed revision. Preserve provider secrets, Supabase JWT mode, exact origins, quotas, and all unrelated environment variables. Confirm generation remains within its validated budget too.
3. **Before the future code merge**, prepare chat timing as one dashboard edit: `BARI_CHAT_PROVIDER_TIMEOUT_SECONDS=25`, `BARI_CHAT_PROVIDER_MAX_ATTEMPTS=2`, `BARI_CHAT_PROVIDER_RETRY_MAX_DELAY_SECONDS=5`; keep `BARI_CHAT_SECONDARY_FALLBACK_MODEL` unset. Confirm any explicit/inherited retry-base delay is at most 5. Under separate deploy authority, apply and verify the existing build starts with this two-tier configuration. Even the older factory's extra fallback retry fits this prepared 25/2/5 envelope (110s).
4. Release the reviewed corrected code with the secondary variable still unset. Verify the actual deployed revision, `/v1/health`, authentication/CORS, and absence of startup errors. Expect 25-second chat timeouts, two primary attempts, and the existing fallback. This order does not rely on `render.yaml` updating dashboard configuration.
5. In **one saved batch**, set/confirm all four values: timeout `25`, attempts `2`, retry max `5`, secondary `gemini-2.5-flash`. Never save the secondary alone against 35/2/8. Render offers **Save only** (applies on next deployment), **Save and deploy** (existing build), and **Save, rebuild, and deploy**; select only the separately authorized action and verify which build receives the batch. Do not enable the secondary on an older build that does not recognize it.
6. Verify the deployed health policy includes both fallback models. Run authorized post-deploy verification and, only with a separate bounded paid-request budget, the live Gemini canary. Local mocks do not establish model availability or billing.
7. If rollback is authorized, remove the secondary and restore the prepared two-tier 25/2/5 policy before selecting an earlier build. Confirm the rollback revision contains the released backend security hotfix; retain production Supabase JWT authentication and existing exact origins. Verify health and authenticated boundaries again.

Render save semantics: [official environment-variable documentation](https://render.com/docs/configure-environment-variables#in-the-render-dashboard). Reader cleanup: [MDN cancel](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStreamDefaultReader/cancel), [MDN releaseLock](https://developer.mozilla.org/en-US/docs/Web/API/ReadableStreamDefaultReader/releaseLock). Backend timeout semantics: [Python 3.12 asyncio](https://docs.python.org/3.12/library/asyncio-task.html#asyncio.wait_for).

## Exact files changed during corrections

Incoming M1A/M1B/M1C edits in other files were retained.

| File | Correction |
| --- | --- |
| `src/ai/bariChat.ts` | Shared timeout/signal, one safe compatibility operation, no ambiguous replay, reader cleanup |
| `src/ai/__tests__/bariChat.test.ts` | Replace unsafe replay expectations with no-duplicate assertions; test recoverable provider SSE errors |
| `src/ai/__tests__/bariChatDeadline.test.ts` | New deterministic deadline, request-bound, reader and late-token regressions |
| `services/ai_gateway/providers/failover.py` | Per-stage read deadlines and explicit iterator cleanup |
| `services/ai_gateway/policies.py` | Shared attempt-limit function |
| `services/ai_gateway/config.py` | Validate actual constructed attempt/backoff limits |
| `services/ai_gateway/providers/factory.py` | Construct providers using shared limits |
| `services/ai_gateway/tests/test_stream_resilience.py` | Assert corrected four-attempt three-tier chain |
| `services/ai_gateway/tests/test_task_routing.py` | Assert one attempt on each fallback |
| `services/ai_gateway/tests/test_m1c_integration_corrections.py` | Stage stalls/trickling, resource cleanup, cancellation, exact budget boundaries and rollout compatibility |
| `render.yaml` | Document separate dashboard state and safe environment sequence |
| `docs/development/dependency-security.md` | Correct backend hotfix dependency on M1 merge and qualify superseded PR state |
| `docs/engineering/PRODUCTION_READINESS_REPORT.md` | Current corrected verification and release boundary |
| `docs/engineering/M1C_FINAL_INTEGRATION_CORRECTIONS.md` | This evidence and rollout handoff |

## Local verification

Checks ran sequentially with mocked providers and no paid AI calls:

| Command | Actual result |
| --- | --- |
| `python -m pytest services/ai_gateway/tests/test_m1c_integration_corrections.py services/ai_gateway/tests/test_stream_resilience.py services/ai_gateway/tests/test_failover.py services/ai_gateway/tests/test_recovery_hardening.py services/ai_gateway/tests/test_task_routing.py -q -o addopts=` | 77 passed, 0 failed |
| `npx jest src/ai/__tests__/bariChat.test.ts src/ai/__tests__/bariChatDeadline.test.ts --runInBand` | 44 passed, 0 failed, 2 suites |
| `npm run test:services` | 476 passed, 2 documented frozen-artifact skips, 0 failed |
| `npm test` | 554 passed, 0 failed, 86 suites |
| `npm run lint` | Exit 0, no lint errors/warnings |
| `npm run typecheck` | Exit 0 |
| `npm run test:scripts` | 24 passed, 0 failed/skipped |
| `npm run export:web` | Exit 0, 1638 modules, 55 assets, 6 bundles |
| `npm run deploy:verify` | Valid Vercel/Render configurations, 0 leaked keys across 8 files; no live checks requested |
| `npm run test:vercel-dist` | 7 routes, cross-origin isolated, 0 CSP violations, SQLite persistence and mocked connect-src controls pass |
| `npm run test:e2e:ai-fallback` | 5 passed, 0 failed/skipped; provider disabled, mocked failures and explicit offline-card opt-in preserved |
| `git diff --check` | Exit 0 |

Backend emitted an existing Starlette test-client deprecation warning; Jest emitted existing Expo push-notification and Node SQLite warnings. No dependency migration or warning suppression was introduced.

## Remaining acceptance and release gates

Independent focused engineering, security/privacy, and release acceptance is pending. This implementation's checks are not independent review. Remote CI on the eventual candidate, authorized deployment, live Gemini availability/billing/canary, Vercel CSP post-deploy verification, real-device/native/accessibility/performance proof, durable production state, and clinical adjudication remain pending. Historical prior-session results are distinct from the corrected checks above. No release-ready or clinically verified claim is made.
