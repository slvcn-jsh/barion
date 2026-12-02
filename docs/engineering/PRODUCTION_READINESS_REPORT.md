# Barion production readiness

Updated: 2026-12-01. This is the current release decision. Historical claims/counts in older handoffs do not establish current availability.

## Verdict

**Recovered local implementation validated; public release remains blocked by external acceptance gates.**

The newer 87-file working copy was restored without changing its original folder. Configuration, dependencies, data integrity, AI trust boundaries, account recovery, interaction failures and compact layouts have been repaired. No deployment, production signing, commit or push occurred.

Detailed changes and evidence: [implementation results](IMPLEMENTATION_RESULTS_2026-12-01.md). Daily setup: [development guide](../development/setup.md). Original requirements: [recovery plan](RECOVERY_AUDIT_AND_COMPLETION_PLAN_2026-12-01.md).

## Current proof

| Check | Result |
| --- | --- |
| Clean npm install and Expo SDK 57 compatibility | Pass |
| TypeScript | Pass |
| ESLint | 0 errors, 0 warnings |
| Node tooling/security/deploy/native tests | 23 pass (`npm run native:readiness` `ok: true`) |
| Jest | 81 suites / 455 tests pass |
| Python services | 381 pass; 2 explicit frozen-artifact skips |
| Browser default / 320×700 / mocked AI fallback | 17/17 / 17/17 / 4/4 pass |
| Production web export, `deploy:verify`, preflight & static `dist/` Chromium | Pass (`vercel.json` + `render.yaml` + Dockerfiles valid; PR #12 verified 0 leaked keys across `dist/` & `crossOriginIsolated: true` on 7 direct SPA routes; PR #13 validated configs & live endpoints) |
| Hosted GitHub Actions CI & Docker builds | Pass on PR #1 (`46692764612`), `master` (`46694155652`), PR #2 (`46704425929`), PR #3 (`46787385012`), PR #4 (`46790136997`), PR #5 (`46794144956`), PR #6 (`46826274814`), PR #7 (`46828189777`), PR #8 (`46836831398`), PR #9 (`46841462947`), PR #10 (`46847003002`), PR #11 (`46939102425`), and `master` (`46939301971`): `fast-ci`, `docker-containers`, `browser-acceptance` |
| Local gateway health/auth | Both HTTP 200 |
| Gemini catalog / embeddings | Catalog HTTP 200; corrected live embedding returns 768 dimensions |
| Gemini generation / chat | Synthetic `cards` succeeded (HTTP 200, `PUBLISH: 1`, `gemini-3.8-flash`); synthetic `chat` hit HTTP 503 on both `gemini-3.8-flash` and fallback `gemini-3.5-flash-lite` (`8/8` canary budget used) |
| Fresh Android prebuild | Pass |
| Android debug assembly | Pass: arm64 APK, fresh prebuild, bounded native compile |
| Physical device | None attached; acceptance blocked |
| Docker images | Hosted CI `docker-containers` build & non-root smoke verified on Linux (`39s` on PR #2); local Windows Docker daemon offline |
| Production dependency audit | 0 critical, 3 high, 3 moderate metadata entries; reviewed URI backport active |

Dependency disposition: [security maintenance](../development/dependency-security.md). The URI fix is tested through the installed CommonJS consumer and refuses unknown dependency versions. Scanner metadata is intentionally preserved. A clean audit or measured performance improvement is not claimed.

## Release gates

1. **Production configuration:** configure actual Supabase project/public key, email delivery and allowed callbacks; test account recovery on web/native. Configure authenticated HTTPS gateway and ingestion routes, exact origins, quotas, transient-state retention and production secret injection.
2. **Provider operation:** establish bounded successful generation and source-strict chat with actual deployed retry/fallback policy. Catalog/embedding access does not establish billing, sustained availability or generation quota.
3. **Native and accessibility:** fresh signed candidate, install/start/offline/reload/interruption, import, study/undo, restore and reminders on supported real devices. Verify keyboard, safe areas, large text, tablet/landscape and TalkBack/VoiceOver. Debug compilation alone is insufficient.
4. **Performance:** measure cold/warm launch, extraction, first studyable card, input latency and background resource usage on agreed devices. Set budgets from recorded measurements. An 8 GB development host cannot establish native product performance using a starved emulator.
5. **Deployment operations:** build/scan prepared non-root images, validate hosted SQLite isolation headers, select approved monitoring, verify redaction/alerts, signing ownership and staged rollout/rollback. These require environment access and separate deployment authorization.
6. **Medical evaluation:** collect independent target-learner and clinical/education labels, adjudicate, freeze consensus and select thresholds before release scoring. Ten project-authored calibration cases score 0.9 with one false rejection; they do not establish clinical accuracy.

Two Python tests (`services/card_benchmark/tests/test_phase5_run.py` and `services/card_benchmark/tests/test_verifier_forensics.py`) explicitly skip unavailable canonical/frozen local artifacts; that boundary is documented rather than worked around. Remaining dependency advisories remain visible and documented rather than hidden by blanket suppression. Hosted GitHub Actions (`fast-ci`, `docker-containers`, `browser-acceptance`) passed cleanly on PR #1 (`46692764612`), `master` (`46694155652`), and PR #2 (`46704425929`); live public deployment checks run once Supabase/Render/Vercel infrastructure is provisioned.

## Product and recovery limits

Barion remains local-first by default, with optional opt-in Supabase cloud sync (`cloudSyncEnabled`, disabled by default, backed by `barion_library_snapshots` RLS + checksummed non-destructive merge), optional bounded slide-image OCR (`POST /v1/extract-image`), and de-identified clinical review export (`exportClinicalReviewPacket` + `pilot_adjudication.py`). Faculty/shared decks and model fine-tuning remain outside scope, and source citations prove resolved source support rather than independent medical correctness until clinician adjudication completes.

Learning backups exclude original uploaded file bytes. Retain those originals separately. Recovery archives contain source overlays anchored to the base Git commit, not complete databases/documents. Private configuration is backed up separately with Windows CurrentUser DPAPI and cannot be restored by another Windows identity without an independently arranged secret-recovery process.

Next work follows the release gates above. No release-ready or clinically verified claim is supported until their evidence exists.
