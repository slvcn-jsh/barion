# Barion Study Experience Blueprint

Status: SLICE 1 IMPLEMENTED; SLICE 2 INITIAL HARDENING IMPLEMENTED; SLICE 3 INITIAL HARDENING IMPLEMENTED  
Date: 2026-10-22  
Baseline: ready-study generation and E2E automation frozen

## Objective

Turn the current verified card deck into a reliable active-recall study
experience without reopening source generation, trust verification, or deck
publication architecture.

The first implementation must prove one safe loop:

```text
load eligible cards
  -> build deterministic session
  -> reveal one card
  -> record rating atomically
  -> update FSRS or short-term practice state
  -> persist session progress
  -> resume or complete without duplication
```

## Current repository evidence

- Production scheduling already uses `src/scheduler/fsrs.ts` and `ts-fsrs`.
- Production study state already persists `memory_states`, `review_events`,
  `study_sessions`, `study_session_items`, `study_activity_events`, and
  `card_mode_mastery` in `src/storage/database.ts`.
- Production review writes and undo/replay live in
  `src/storage/repositories/reviewRepository.ts`.
- Production queue and session persistence live in
  `src/storage/repositories/studyRepository.ts`.
- `app/study.tsx` already provides card reveal, rating, undo, source-review
  hold, audio mode, weak-card focus, session resume, and completion states.
- `src/study/engine.ts` defines the current mode contract: FSRS, guided learn,
  loop-sort, spaced-sort, basic-sort, browse, and audio.
- `src/study/fsrs.ts` and `src/study/queue.ts` are prototype/test-only modules.
  They must not be wired into runtime as a parallel scheduler.
- Existing proof: study gate 9 suites / 27 tests, full Jest 56 suites / 297
  tests, TypeScript pass, and browser acceptance baseline default 11/11 plus
  AI-fallback 3/3.

## Architectural decisions

1. Keep `src/scheduler/fsrs.ts` as the only production FSRS adapter.
2. Keep SQLite repositories as the source of truth for review state and
   sessions.
3. Keep study modes explicit. Only `fsrs`/long-term ratings affect durable
   FSRS memory; browse and short-term modes must not mutate durable FSRS state.
4. Keep `needs_review`, suspended, archived, deleted, and buried cards out of
   eligible queues.
5. Keep review writes idempotent at session-item level. A completed item cannot
   be rated twice unless an explicit undo restores it.
6. Treat sub-topic organization as a later evidence-gated slice. Existing
   `sectionPath`/module scope may be used for navigation, but no new taxonomy
   or embedding pipeline is authorized here.
7. Preserve source evidence and trust indicators in study views. Study UX may
   improve presentation, never bypass source-review holds.

## Scope

### In scope

- Production study-session contract and queue invariants.
- Active-recall interaction polish on existing `/study` flow.
- FSRS preview and rating presentation using existing scheduler outputs.
- Durable resume, completion, undo, and duplicate-protection behavior.
- Deterministic queue ordering, limits, weak focus, module/deck scope, and
  empty-state semantics.
- Accessibility and mobile-safe interaction sizing for study controls.
- Automated Jest, storage, and Playwright regression coverage.
- Read-only telemetry for session lifecycle, persistence failures, and timing.

### Out of scope

- New Gemini calls, prompts, models, providers, or generation stages.
- Verifier, pedagogical gate, source parser, or deck-synthesis changes.
- FSRS weight fitting, retention calibration, or claims of medical efficacy.
- Wiring prototype `src/study/fsrs.ts` or `src/study/queue.ts` into runtime.
- Automatic sub-topic clustering, embeddings, knowledge graphs, or taxonomy
  redesign.
- Native store builds, device certification, push reminders, or mobile release
  signing.
- Human medical review or training-data promotion.

## Implementation slices

### Slice 1 — Contract and state proof

Target files:

- `src/scheduler/fsrs.ts`
- `src/storage/repositories/reviewRepository.ts`
- `src/storage/repositories/studyRepository.ts`
- `src/study/repository.ts`
- related tests under `src/scheduler/__tests__`, `src/storage/__tests__`, and
  `src/study/__tests__`

Work:

- Define one review transition contract for each rating and memory policy.
- Verify preview dates and persisted dates use the same injected review time.
- Verify replay after undo equals sequential application of remaining reviews.
- Verify session-item completion, session completion, and review-event writes
  commit atomically.
- Verify duplicate completion fails without a second review/activity event.
- Verify interrupted sessions resume pending items in deterministic order.

Exit gate:

- No duplicate durable review event under repeated submit or reload.
- Undo restores pending item and replayed FSRS state exactly.
- Browse/short-term modes leave `memory_states` and `review_events` unchanged.

### Slice 2 — Queue contract

Target files:

- `src/storage/repositories/studyRepository.ts`
- `src/storage/repositories/studyQueueScope.ts`
- `src/study/availability.ts`
- `src/study/engine.ts`
- queue and repository tests

Work:

- Specify precedence: learning/relearning, due reviews, then eligible new
  cards, subject to profile limits.
- Preserve weak-card prioritization without starving due reviews.
- Preserve deck, module, and all-library scope boundaries.
- Make ordering deterministic for equal due/weakness timestamps.
- Reconcile queue result counts with actual selected cards and exclusions.
- Test daily review/new limits, suspended cards, buried siblings, held cards,
  and empty reasons.

Exit gate:

- Queue output is reproducible for same database snapshot and clock.
- Every excluded-card count has a matching reason.
- Existing queue and module regressions remain green.

### Slice 3 — Active-recall UX

Target files:

- `app/study.tsx`
- `src/components/FlipStudyCard.tsx`
- study-specific components/tests

Work:

- Keep front-first recall: answer remains hidden until deliberate reveal.
- Make rating controls usable on narrow mobile layouts and keyboard/web
  surfaces.
- Show interval previews only when they come from the active scheduler/mode.
- Preserve source evidence/trust affordance and source-review hold action.
- Make progress distinguish remaining cards from repeated short-term attempts.
- Preserve undo affordance after the last durable rating.
- Keep audio mode as presentation only; rating semantics stay unchanged.

Exit gate:

- A learner can complete a session without accidental reveal or accidental
  double-submit.
- Every rating has clear next-step feedback.
- Focus order, accessible names, disabled states, and contrast remain valid.

### Slice 4 — Study organization boundary

Target files:

- Existing module/deck navigation and study entry points only.
- No new clustering service in this slice.

Work:

- Expose existing deck/module scope as deliberate study choices.
- Use existing source section labels only where already persisted and stable.
- Measure whether real decks need additional organization before designing a
  sub-topic model.

Exit gate:

- No duplicate card records or duplicated review history.
- Organization controls never change card eligibility silently.
- Sub-topic clustering remains deferred unless measured usability evidence
  justifies a separate plan.

### Slice 5 — Mobile/browser acceptance

Target files:

- `tests/e2e/study-review.spec.js`
- `tests/e2e/autopilot.spec.js`
- accessibility and study component tests
- CI workflow only where required for deterministic execution

Work:

- Cover start, reveal, rate, reload/resume, undo, completion, source hold,
  empty queue, and weak-focus flows.
- Run browser coverage through existing isolated lifecycle runner.
- Keep native-device validation as a separately reported external gate.

Exit gate:

- Existing default 11/11 and fallback 3/3 baselines remain green.
- Study-specific E2E has no silent READY or persistence mismatch.

## Data and migration posture

- Prefer existing schema and columns.
- Any schema change requires expand/contract migration, backup compatibility,
  and rollback proof.
- Do not rename existing rating, session, or FSRS fields during this phase.
- Do not migrate historical review events solely to support UI polish.

## Metrics

Collect without source-content logging:

- session start, first reveal, first rating, completion, abandon, resume;
- queue build duration and selected/excluded counts;
- rating persistence duration and failure count;
- duplicate-submit rejection count;
- undo success/failure;
- per-mode card completion and requeue counts;
- browser TTFC/TTUS/TTCD for study flow where available.

Do not use completion rate as evidence of learning efficacy. No FSRS tuning or
medical-quality claim is allowed from these behavioral metrics.

## Required regression gates

Before declaring this phase complete:

1. `npm run test:study` passes.
2. Full Jest passes.
3. `npm run typecheck` passes.
4. ESLint has zero errors.
5. Combined Python services remain green.
6. Default and AI-fallback Playwright baselines remain green.
7. `git diff --check` passes.
8. Backup import/export tests pass with any study-state changes.
9. No hidden benchmark data, source content, or provider credentials enter
   logs or test fixtures.

## Stop conditions

Stop implementation and report if any of these occur:

- production scheduler and prototype scheduler disagree on persisted state;
- a queue fix requires changing generation or trust gates;
- a schema migration threatens backup compatibility;
- native-only behavior cannot be validated in the current environment;
- a proposed sub-topic model needs embeddings or new LLM calls;
- human medical review would be required to choose between competing study
  semantics.

## Recommended execution order

1. Approve this blueprint as the study-experience scope.
2. Implement Slice 1 with tests only around existing production contracts.
3. Implement Slice 2 and rerun queue/session regressions.
4. Implement Slice 3 after persistence proof is green.
5. Add/expand browser acceptance for the completed loop.
6. Measure organization gaps; create a separate sub-topic plan only if needed.
7. Validate native/mobile behavior when device/build authority is available.

No FSRS calibration, sub-topic clustering, model work, or provider changes
should begin before these gates pass.

## Slice 1 completion record

- `writeReviewState` now requires both the review-event insert and durable
  `memory_states` update to affect a row.
- Scheduled review completion now requires the session item and active session
  updates to affect a row.
- Short-term activity completion/requeue now has the same affected-row guards.
- Regression coverage added for missing memory state and disappearing pending
  items.
- Validation passed: study gate 9 suites / 30 tests, full Jest 56 suites / 300
  tests, TypeScript, ESLint with zero errors, study-review Playwright 2/2, and
  `git diff --check`.

## Slice 2 initial completion record

- Due queue SQL now gives reviewed cards precedence over new cards when weak
  score ties, then uses due time, creation time, and card ID as deterministic
  tie-breakers.
- All-active mode ordering now has the same stable card-ID tie-breaker.
- Existing daily-limit, empty-reason, module-scope, and queue-parameter tests
  remain green. Added regressions cover weak-focus exclusion predicates and
  selected-card readiness when aggregate counts are stale. Study gate is now
  9 suites / 32 tests; full Jest is 56 suites / 302 tests; TypeScript passes;
  ESLint reports 0 errors / 76 existing warnings; `git diff --check` passes.
- Slice 2 initial queue fixtures are complete for this bounded hardening pass.
  Broader count-reconciliation and daily-limit precedence coverage remains
  optional follow-up work. No new queue model or clustering layer is
  authorized.

## Slice 3 initial hardening record

- Existing `/study` active-recall flow now serializes persisted actions with an
  in-memory action lock. Rating, browse/short-term outcomes, and undo cannot be
  double-submitted while persistence is pending.
- Persistence failures now keep the current card/session state intact and show
  a retryable alert instead of leaving an unhandled promise or advancing the
  queue optimistically.
- Reveal, skip, hold, rating, browse-next, and undo controls expose disabled
  state during a pending action. Reveal accessibility now includes the card
  prompt, reveal hint, and expanded state.
- Rating controls now expose keyboard focus styling matching the shared button
  shell.
- Added a deterministic accessibility regression for reveal semantics. Full
  Jest is 57 suites / 303 tests; TypeScript passes; ESLint remains 0
  errors / 76 existing warnings.
- Clean isolated browser acceptance now passes default **11/11** and
  AI-fallback **3/3** with fresh managed ports.
- Responsive browser acceptance passes **11/11** at 320x700 via configurable
  viewport dimensions. Native-device validation remains external.
- CI now runs default and narrow mobile browser acceptance profiles for
  non-scheduled quality runs.
- Automated gate record is frozen in
  `docs/engineering/STUDY_EXPERIENCE_RELEASE_CHECKLIST.md`; native device
  validation remains open and must not be inferred from browser evidence.
- Broader visual/mobile layout work and browser proof remain separate follow-up
  work; no scheduler, generation, verifier, provider, or schema behavior
  changed.
