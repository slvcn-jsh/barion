# V1 Scope

## In Scope

- Offline home dashboard.
- Local deck list and deck detail.
- Source-grounded seeded medical cards.
- Review screen with reveal and Again, Hard, Good, Easy grading.
- Skip that does not contaminate FSRS history.
- Append-only review events.
- Local source library import record.
- Source evidence display on cards.
- Manual deck creation.
- Manual card creation.
- Undo last rating.
- Source detail screen.
- Selectable-text PDF extraction in Barion Web.
- Plain-text and Markdown extraction on web, iOS, and Android.
- Optional stateless PDF extraction service for iOS and Android builds.
- Page/section-aware source segmentation.
- Concept-aware extractive cards with source evidence; a section can yield zero, one, or several cards.
- One automatically created study set per unique source.
- Duplicate-import and regeneration protection.
- Automatic publishing for exact-source cards, with uncertain or edited candidates held for attention.
- Clear import states, errors, and retry actions.
- Barion visual identity and Plus Jakarta Sans typography.
- Source and deck archive/restore.
- Recoverable source, deck, individual-card, and bulk-card removal.
- Reviewed-card warnings that preserve FSRS history in Trash.
- Automatic-card cleanup that preserves manual and edited cards.
- A dedicated Manage Library screen for archived and recently removed material.
- A local Study Profile with medical-study presets rather than unsupported learning-style labels.
- Configurable session length, daily new-card limit, daily review guardrail, feedback timing, and evidence detail.
- Source-, deck-, due-, all-, and weak-card test entry points.
- Best-answer and self-marked written-recall test items with evidence feedback.
- Practice-test answers that update FSRS and automatically form a weak-concept repair queue.
- Per-card pause and flag controls that preserve scheduling history.
- A higher automatic publishing threshold with visible card-quality and answer-to-evidence coverage metadata.
- Optional authenticated Gemini generation with durable jobs, fallback, evidence checks and explicit publication outcomes.
- Source-strict Bari chat with validated complete source excerpts and refusal when evidence is unavailable.
- Optional Supabase sign-in and password recovery, subject to provider configuration and live email/redirect verification.
- Local planning, matching, reminders and learning backup versions 1–5. Original document files remain outside learning backups.
- Compact layouts, keyboard/error states, reduced motion and focus-aware background work.

## Post-V1 Local Capabilities Added

- **Library tools (`src/storage/repositories/libraryToolsRepository.ts`, `app/card/[id].tsx`, `app/deck/[id].tsx`, `app/library.tsx`):** Card tags & tag browser, transactional move-to-deck preserving scheduling/evidence/review history, duplicate card inspector with trash quarantine, append-only review-history UI, and immutable approved-card revision history with non-destructive restore (`DATABASE_VERSION = 29`, `BARION_BACKUP_VERSION = 5`).
- **Mastery analytics & FSRS workload forecasting (`src/analytics/mastery.ts`, `src/storage/repositories/analyticsRepository.ts`, `app/analytics.tsx`):** Pure mastery bucketing (`new`, `learning`, `review`, `mastered`, `leech`, `suspended`), 30-day recall retention summary, 7/14-day FSRS due-load forecasting vs Study Profile daily limits, deck mastery breakdown, and weak-concept hotspots.
- **Advisory short-answer comparison & structured source-grounded test items (`src/testing/shortAnswerGrading.ts`, `src/testing/questions.ts`, `app/test.tsx`, `app/study.tsx`):** Local concept-coverage comparison with safety/negation and numeric qualifier alerts (advisory only — never auto-grades free-text medical wording) plus source-grounded `select-all`, `sequencing`, and `matching` test items persisted through active test sessions.
- **Source-grounded clinical vignettes (`src/testing/vignettes.ts`, `src/ai/vignettes.ts`, `services/ai_gateway/vignette_grounding.py`, `/v1/clinical-vignettes`):** Clinical Test Mode renders source-grounded case vignettes offline from linked card evidence, and optionally upgrades framing via AI Gateway with strict verbatim-quote, polarity, and zero-invented-number checks.
- **Cloud AI quota, observability & held-draft triage (`GET /v1/quota`, `GET /v1/metrics`, `app/privacy.tsx`, `app/analytics.tsx`, `app/candidates/[id].tsx`):** Read-only gateway quota and redacted operational metrics (P50/P95 latency, fallback rate, threshold alerts), explicit Privacy connection diagnostics, local Smart Generation history summaries, source-direct Bari Chat with provenance/rate-limit notices, and `Held` / `Published` / `Rejected` draft filtering.
- **Optional Cross-Device Cloud Sync (`supabase/migrations/20261202_barion_cloud_sync.sql`, `src/sync/cloudSync.ts`, `app/data.tsx`, `app/privacy.tsx`):** Opt-in (`cloudSyncEnabled: false` by default) SHA-256 checksummed encrypted-at-rest snapshot sync to Supabase Storage/Postgres `public.barion_library_snapshots` protected by strict per-user `auth.uid() = user_id` RLS policies, merged transactionally via `restoreBarionBackup` without overwriting existing local scheduling/review history.
- **Native Release Tooling & Multimodal Slide-Image OCR (`scripts/check-native-readiness.js`, `docs/deployment/NATIVE-RELEASE-RUNBOOK.md`, `services/ingestion_api/ocr.py`, `POST /v1/extract-image`, `src/ingestion/ocr.ts`, `app/sources.tsx`):** Native iOS/Android EAS readiness validation CLI (`npm run native:readiness`), end-to-end PNG/JPEG/WEBP slide-image picker & OCR extraction behind `supabase` JWT auth & privacy consent, plus opt-in (`BARION_ENABLE_OCR=1`) scanned-PDF page OCR fallback.
- **Clinical Pilot Evaluation Export & Adjudication (`src/evaluation/pilotExport.ts`, `app/analytics.tsx`, `services/card_benchmark/pilot_adjudication.py`):** De-identified JSON clinical review packet export (strips emails, MRN/DOB/phone/patient names, assigns opaque `item-NNN` / `deck-NN` refs) and standalone dual-reviewer adjudication CLI computing clinical accuracy, evidence support, hard-fail safety hazard gate, exact agreement, and Cohen's kappa.

## Not Yet In Scope

- Faculty/shared decks.
- Audio transcription.
- Local LLM execution.
- LLM-based autonomous semantic short-answer grading.
- Pre-adjudicated clinical certification claims (requires independent medical reviewers running the pilot adjudication workflow against real study cohorts).

## Definition Of Done For The Kernel

- App launches on web and mobile targets.
- Local database initializes safely.
- Seed cards appear without network access.
- Review grading updates due dates.
- Review undo restores local scheduling state.
- Manual decks/cards can be created and reviewed.
- Deck detail shows evidence links.
- Source import stores file metadata and a SHA-256 fingerprint locally.
- Source import keeps a durable local file URI where supported.
- Selectable-text PDFs imported on web become page-linked cards in an independent study set.
- Mobile PDFs can use the separately deployed Barion ingestion service.
- Exact extractive cards can publish automatically but remain labeled source-extracted, not medically verified.
- Re-importing or refreshing the same source does not add duplicate cards.
- Archived and trashed material is excluded from dashboard totals, search, and study queues.
- Restoring an item restores its cards, evidence links, and scheduling history.
- Expo SQLite web runs behind the required cross-origin-isolated development and hosted responses.
- Test mistakes become due immediately and are prioritized as weak concepts without bypassing append-only review history.
- Study Profile workload limits replace the old hard-coded 20-card queue.
- Borderline extractive drafts are held for attention instead of silently auto-publishing.
- TypeScript passes.
