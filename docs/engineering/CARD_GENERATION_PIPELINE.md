# Card Generation Pipeline

Date: 2026-09-30

## Execution map

```text
source picker
  -> sourceRepository.importSourceAsset
  -> persist imported file
  -> one source/deck/sync transaction
  -> sourceRepository.prepareSource
     -> read and normalize source
     -> persist source segments and study guide in one transaction
     -> source status: generating
  -> generationRepository.generateDraftsForSource
     -> in-memory same-source guard
     -> create generation job in one transaction
     -> build local extractive candidates
     -> score and select candidates outside transaction
     -> publication transaction
        -> persist study guide and candidate audit rows
        -> trash only untouched/unreviewed auto-created cards
        -> approve selected candidates
        -> create/update notes, cards, memory state, evidence, quality, search index
        -> finish generation job
        -> source status: ready
  -> source screen polls repository state
  -> local cards become study/browse/test input

Smart Enhancement
  -> source action or queued-job recovery
  -> generationRepository.enhanceDraftsForSource
  -> create generation job transaction
  -> batchGeneration.runBatchedGeneration
  -> gatewayProvider -> POST /v1/card-generation -> Gemini
  -> parse/schema validation/evaluation
  -> candidate scoring and selection outside transaction
  -> persist validated batch checkpoint in a short write transaction
  -> same short publication transaction described above
     -> clear checkpoint only after completed publication
  -> source screen observes completed job and ready source
```

Source screen displays persisted state. With Cloud AI enabled and a configured gateway, import/retry paths queue one durable Smart Enhancement directly. Otherwise they use the local baseline. Startup resumes eligible queued work. Existing local study controls remain usable while source screen polls active enhancement state.

## Study-guide and coverage update (2026-12-04)

Cloud Smart Generation first attempts structured notes through authenticated `POST /v1/study-guide`. Notes include source segment IDs, locators, and resolvable excerpts; invalid citations can trigger configured provider failover. Requests contain at most 40 segments, 140,000 characters overall, and 16,000 characters per segment. Notes disclose omitted, shortened, or uncited sections in the persisted overview. Citation checks establish reference integrity, not clinical truth or complete coverage. Local notes remain available if this optional stage fails.

Guide citation handling is per item: an invalid excerpt, wrong reference, or duplicate item ID omits that entry rather than discarding all valid notes. Partial notes carry a persisted notice and trusted `omittedItemCount`/`citationIssues`; provider token usage and model provenance are preserved. No valid outline means the guide still fails and may use configured provider fallback. Prompt version `1.0.1` explicitly requires one contiguous verbatim excerpt, prohibiting table-column stitching and ellipses. Source-span resolution and flashcard publication gates are unchanged.

Guide topics augment regex targets, whose document-scaled limit is 60. Card selection allows up to 64 cards, subject to page budgets and unchanged quality/publication gates; these are ceilings, not promised yields. Original source text remains card evidence.

Generation sweeps substantive sections not submitted by concept batches, including documents without extracted targets. A maximum of eight card-generation gateway calls includes primary batches, repairs, and sweeps; primary batches and unseen sections take priority over optional repairs. This is separate from the optional guide call and upstream provider retries. If input exceeds this budget, diagnostics report unsent sections rather than implying complete coverage. Submitted input coverage is distinct from verified-concept and published-card coverage.

Partial checkpoints retain the frozen concept plan, source order, submitted segments, and stable request IDs. Completed responses and publication checkpoints are reused on recovery. Saved AI notes survive publication retries.

`Generate more cards` uses the same durable pipeline under purpose `smart-expansion`, with at most two card-generation calls. It prioritizes less-covered sections, excludes existing prompts, checks candidate facts against current cards, and appends without retiring cards. Repeated clicks share one in-flight operation; queued expansion resumes through normal startup recovery. Zero additions means no new candidate passed the checks, not that every topic is covered.

Source Details provides a JSON quality report: current cards and evidence, candidate dispositions and reasons across source jobs, plus latest coverage/selection diagnostics. Export is local or user-directed sharing; identifier stripping is best-effort. Optional clarity ratings are saved locally, and are excluded from this UI export by default. No model training, external feedback upload, prompt-optimization run, or production deployment is performed by these features. Reviewed benchmark evidence is still required before claiming superior quality or promoting a trained model.

Shorthand normalization preserves negation and increase/decrease direction. Horizontal arrows alone do not establish causality; ambiguous causal paraphrases remain for review. Original citation offsets remain unchanged.

An offline dry run using the local `Psychiatric.pdf` extracted 17 nonempty pages (46,472 characters), found 60 concept targets, and submitted all 17 pages within eight mocked gateway calls even when mocks returned no cards. This verifies input scheduling, not generated-card quality, clinical accuracy, or publication yield. Isolated browser acceptance also checks report download against a mocked 60-candidate job; real model output still requires review.

A later bounded local-key live guide test exposed whole-guide loss from one table-column-spliced quote. Offline replay of the captured 29-item response retained 28 citation-valid entries and omitted the unresolved excerpt under the per-item policy. This is response-contract and citation-integrity evidence, not a human assessment of medical accuracy or complete document coverage. Captured source text and model output remain in ignored local diagnostic artifacts.

A separate live 16-candidate smoke batch exposed inline optional sections being classified as nonremovable core claims. Normalization `1.0.1` recognizes explicit inline section labels after `Answer:` and evaluates all content in its correct field. Replaying the same saved candidates changed final evaluator decisions from 16 `REJECT` to 2 `PUBLISH`, 6 `REVIEW`, and 8 `REJECT`; eight candidates underwent sanitization and independent reevaluation. Source grounding and high-risk verification gates were not relaxed. No app cards were created by this replay. This is not a measured live deck yield or human adjudication.

Card prompt `1.6.0` requires the complete core fact to fit the cited contiguous excerpt, defaults to Answer-only, and omits unsupported optional material. Newline formatting is explicit. Verified guide excerpts, rather than generated glossary/section explanations, become card-planning hints. Guide explanations are labeled drafts for review against the original material. Exact excerpt matching alone does not prove a generated explanation is supported.

A bounded follow-up using prompt `1.6.0` and quoted guide hints returned 16 candidates from the fallback model: 5 `PUBLISH`, 7 `REVIEW`, and 4 `REJECT` evaluator decisions. This separate stochastic sample is not a controlled improvement measurement or a full app deck. Remaining holds include lexical shorthand matching, and a lithium range still hits the numeric contradiction gate; those checks were not weakened. Clinical truth still needs human review.

## Resolved 60 to 0 transition

Remote response reaches `runBatchedGeneration`, then `generationRepository` records these selection counts before persistence:

- raw and remote candidates
- publishable candidates
- selected candidates
- unsafe, low-quality, duplicate, and budget drops
- evaluation dispositions and reason codes

Selected candidates enter one publication transaction. Earlier evidence showed `remoteCandidateCount: 60`, `failureReason: null`, then `cannot start a transaction within a transaction`; loss occurred after provider response and before commit.

Fixed behavior:

- All multi-statement repository writes use one per-database FIFO coordinator.
- Connection-wide `isInTransactionSync()` is never treated as proof that a caller owns the active transaction.
- Smart Generation waits behind an overlapping local write while retaining its validated candidate batch in memory; Gemini is not called again.
- Validated remote batches are checkpointed before publication. Interrupted or failed equivalent jobs resume that batch without another provider request.
- Checkpoint recovery preserves original provider, model, prompt, request, and token provenance even if current configuration changes.
- Malformed checkpoints fail terminally, are discarded, and require an explicit clean retry; they cannot cycle forever or publish malformed cards.
- Publication failure persists known provider request ID, token usage, remote candidate count, and selection metadata in the terminal job transition.
- Existing local cards return to `ready` after publication failure.

Focused browser proof now drives Expo SDK 57 SQLite with six mocked Gemini batches totaling 60 valid candidates. Backup inspection confirms 60 candidate audit rows, a completed `REMOTE_AI` job, nonzero published cards, and no nested-transaction error.

## Transaction ownership

Business operation transaction owners:

| Operation | Owner | Called helpers start transaction? |
| --- | --- | --- |
| Initial source/deck persistence | `sourceRepository.importSourceAsset` | No |
| Extracted segments and guide | `sourceRepository.prepareSource` | No |
| Generation-job creation | `generationRepository.generateDraftsForSourceInternal` | No |
| Candidate publication and terminal state | `generationRepository.generateDraftsForSourceInternal` | `approveCandidateUsingDatabase(..., alreadyInTransaction=true)` does not |
| Manual candidate approval | `approveCandidateUsingDatabase` | Yes, only when caller does not own transaction |
| Candidate rejection/finalization | `generationRepository.rejectCandidate` | No |

`runWriteTransaction` is transaction boundary. Before consolidation, four implementations existed: shared repositories, study activity, match game, and backup restore. On web, Expo SDK 57 implements `db.withTransactionAsync` as `BEGIN -> task -> COMMIT` on shared connection. SDK documentation/source states transaction is non-exclusive and can be interrupted by other async queries; exclusive transactions are unsupported on web.

## Root-cause mechanism

```text
writer A: BEGIN -> async writes ----------------------> COMMIT
writer B:            BEGIN
                     -> SQLite: cannot start transaction within transaction
                     -> Expo catch issues ROLLBACK on shared connection
writer A: remaining writes now have lost transaction ownership
```

Required invariant: one active multi-statement transaction per web database connection. All repository transaction wrappers must use one coordinator. Network calls, parsing, evaluation, and merge planning stay outside transaction.

`isInTransactionSync()` exposes connection state, not async caller ownership. An unrelated writer can see `true` while another writer owns transaction. Bypassing coordinator on that signal interleaves writes inside wrong transaction, so coordinator never uses it as nested-call detection.

## State and UI status

- Smart Enhancement uses `waiting-for-generation` while local cards exist, so study and browse actions remain usable.
- Database partial unique index enforces one `running` or `publishing` job per source; in-memory guard coalesces same-runtime calls.
- Startup recovery converts interrupted jobs to durable `queued` state.
- Provider and publication failures preserve usable local cards and return source to `ready`.
- `REVIEW` candidates remain pending and non-studyable. Jobs persist their held count; sources with no study cards but held candidates terminate as `review-ready`.
- `SourceStatusPill` still uses stage estimates rather than measured progress; this is presentation, not transaction correctness.

## Safety invariants

- Local cards remain usable during Smart Enhancement.
- One source has at most one active generation job.
- Every remote candidate is counted as selected or rejected with reason.
- Publication either commits cards plus job/source state, or commits none.
- Publication waits for transaction ownership while retaining validated candidate batch; it does not call Gemini again.
- Process restart after checkpoint persistence resumes publication without calling Gemini.
- Transient publication failure receives one bounded in-process retry using same validated batch; failure count is persisted in selection metadata.
- Reviewed, manually edited, or user-created cards are never replaced automatically.
- Partial Smart Enhancement replaces only untouched auto cards for covered concept targets; uncovered local cards remain active.
- Every generation path ends in completed, queued/deferred, or failed state; UI never depends on permanent `generating`.

## Durable job identity and retry

- Schema version 26 adds `purpose` and stable `generation_key` to generation jobs.
- Schema version 27 adds nullable `candidate_checkpoint_json`; old databases add it in place, and backup rows preserve it as scalar local data.
- Key derives from source ID/hash, purpose, prompt ID, and prompt version.
- Partial unique index permits one equivalent queued/running/publishing job.
- Completed equivalent Smart Enhancement suppresses repeated paid requests.
- Queued jobs resume in place with same job/request identity and a three-attempt Smart ceiling.
- Interrupted local work resumes as local baseline, not remote enhancement.
- Publication retries are separate from provider retries; database failure never automatically calls Gemini again.

## Evaluator calibration gate

Project-authored calibration fixtures distinguish `ENTAILED`, `UNSUPPORTED`, `CONTRADICTED`, `AMBIGUOUS`, and `BAD_LEARNING_ITEM`. Current frozen result is 0.9 label accuracy and 0.9 disposition accuracy, with zero false acceptances and one false rejection. Explicit document-mechanics questions now fail with `LOW_EDUCATIONAL_VALUE`; concise medication, anatomy, and developmental answers remain publishable. Known false rejection is a legitimate endometrial-proliferation paraphrase.

Production evaluation metadata includes exact `validationCodes` separately from final policy `reasonCodes`. Current gateways emit both; TypeScript accepts older responses without `validationCodes` and preserves codes when present.

Semantic verification remains an offline experiment. One Gemini 3.8 Flash diagnostic corrected a lexical paraphrase false rejection but falsely accepted a candidate whose declared evidence was ambiguous because the same text appeared twice. Therefore semantic output cannot override deterministic contradiction, evidence-resolution ambiguity, or educational-value vetoes. Current experimental hybrid escalates only deterministic `UNSUPPORTED` outcomes and has no production publication authority.

Therefore AI-only user-facing generation remains deferred. Removing local studyable cards now would turn valid paraphrases into explicit failures. Existing lexical matcher is not promoted into a semantic publication gate, and no synonym patch is hardcoded. Next prerequisite is authorized human calibration evidence plus a source-bounded semantic verifier experiment.

Immutable generation runs can now become review candidates without treating model output as truth. `evaluator_artifact_fixture` re-extracts the original PDF, reproduces stable segments, verifies manifest source/deck/segment hashes, requires uniquely resolvable evidence, and emits unlabeled cases. It fails closed until source evaluation rights, license status, sensitivity classification, and inference-only use are declared. Human cross-role consensus remains required before calibration or semantic comparison can treat labels as evaluation evidence.
