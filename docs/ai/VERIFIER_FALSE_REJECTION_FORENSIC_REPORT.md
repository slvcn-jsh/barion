# Barion verifier false-rejection forensic report

Date: 2026-10-01

Status: **VERIFIER FORENSIC ANALYSIS AND MINIMAL CORRECTION COMPLETE**

Reference provenance: **AI-PROVISIONAL REFERENCE ONLY**. Labels came from one source-bounded AI_EXPERT_PROVISIONAL review, not independent human clinical review. They remain inference-only development references and are not human consensus or training truth.

## A. Forensic summary

- Primary set analyzed: **20 / 20** withheld-but-provisionally-entailed cases.
- Controls preserved: 8 PUBLISH/ENTAILED, 1 REVIEW/UNSUPPORTED, 1 REJECT/BAD_LEARNING_ITEM.
- All 30 frozen candidates were replayed through source-span resolution, normalization, claim extraction, grounding, validation, verification, and publication policy.
- Baseline dispositions reproduced for all 30 cases before production changes.

## B. Root-cause distribution

Case assignment below records primary mechanism. Some cases had interacting mechanisms.

| Failure class | Cases | Count |
|---|---|---:|
| Evidence resolution / markdown normalization | M01:007, M02:004 | 2 |
| Semantic entailment / compositional support | M02:002, M02:007, P01:002, P02:007, T02:002 | 5 |
| Learning objective extracted as unsupported factual claim | P01:005, P02:003, P02:006, T02:004 | 4 |
| Window-level negation contradiction | P02:002, P02:008, P03:002, T01:001, T02:001 | 5 |
| High-risk / external-authority coupling | P02:004, P03:005 | 2 |
| Claim-type false positive ("after" -> medication timing) | T01:007 | 1 |
| Noisy two-column source interleaving / unresolved span | P03:001 | 1 |

Ranking by affected cases, confidence, and implementation risk favored four narrow corrections: clause-aware negation, instructional-objective exclusion, risk/evidence decoupling plus medication-timing specificity, and format-insensitive span resolution. A bounded semantic-support correction was also required for supported paraphrase/composition.

## C. Case-level forensic table

Full machine-readable traces: tmp/barion_quizlet_benchmark_v1/review/native-default-stratified-v1.verifier-forensics-v1.json.

| # | Candidate | Source type | Before | Decisive reason | Confirmed failure layer | After |
|---:|---|---|---|---|---|---|
| 3 | M01:007 | Markdown structured | REVIEW | STALE_OR_AMBIGUOUS_SOURCE_SPAN | Markdown emphasis interrupted character-substring matching; token matcher rejected zero-skipped contiguous match | PUBLISH |
| 5 | M02:002 | Markdown compact/table | REVIEW | CORE_EVIDENCE_UNCERTAIN | Table-derived semantic comparison scored below exact structured-match rule | REVIEW |
| 6 | M02:004 | Markdown compact | REVIEW | STALE_OR_AMBIGUOUS_SOURCE_SPAN | Markdown emphasis broke character span despite exact token sequence | PUBLISH |
| 7 | M02:007 | Markdown compact | REVIEW | CORE_EVIDENCE_UNCERTAIN | Supported two-sentence composition scored 0.917 but only score 1.0 was accepted | PUBLISH |
| 8 | P01:002 | Clean structured PDF | REVIEW | CORE_EVIDENCE_UNCERTAIN | Supported multi-part answer split across source statements remained uncertain | REVIEW |
| 9 | P01:005 | Clean structured PDF | REJECT | UNSUPPORTED_CLAIM | Instructional "Describe ..." objective treated as hard factual claim | PUBLISH |
| 11 | P02:002 | Numeric/table PDF | REJECT | SOURCE_CONTRADICTION | Neighboring negative qualifier contaminated directly asserted affirmative claim | PUBLISH |
| 12 | P02:003 | Numeric/table PDF | REJECT | UNSUPPORTED_CLAIM | Instructional "State ..." objective treated as hard factual claim | PUBLISH |
| 13 | P02:004 | Numeric/table PDF | REVIEW | HIGH_RISK_UNVERIFIED | Low-risk supported claim held because offline authority verification was unavailable | PUBLISH |
| 15 | P02:006 | Numeric/table PDF | REJECT | UNSUPPORTED_CLAIM | Instructional "Describe ..." objective treated as hard factual claim | PUBLISH |
| 16 | P02:007 | Numeric/table PDF | REVIEW | CORE_EVIDENCE_UNCERTAIN | Valid causal/compositional paraphrase failed rigid exactness rule | PUBLISH |
| 17 | P02:008 | Numeric/table PDF | REJECT | SOURCE_CONTRADICTION + UNSUPPORTED_CLAIM | Neighboring prohibition caused false contradiction; "Distinguish ..." objective caused hard reject | PUBLISH |
| 18 | P03:001 | Noisy two-column PDF | REVIEW | STALE_OR_AMBIGUOUS_SOURCE_SPAN | Extracted columns interleaved inside evidence phrase | REVIEW |
| 19 | P03:002 | Noisy two-column PDF | REJECT | SOURCE_CONTRADICTION | Same-clause "but does not ..." qualifier falsely contradicted affirmative subclaim | REVIEW |
| 20 | P03:005 | Noisy two-column PDF | REVIEW | HIGH_RISK_UNVERIFIED | Low-risk supported claim held; span remains corrupted by column interleaving after policy fix | REVIEW |
| 25 | T01:001 | Dense plain text | REJECT | SOURCE_CONTRADICTION | Neighboring/same-answer negative qualifier contaminated affirmative claims | PUBLISH |
| 26 | T01:007 | Dense plain text | REVIEW | HIGH_RISK_UNVERIFIED | Bare "after" mislabeled as medication timing/high risk | PUBLISH |
| 27 | T02:001 | Noisy cardio text | REJECT | SOURCE_CONTRADICTION | Explicit formula/pathway followed by "Do not equate ..." was falsely contradicted | PUBLISH |
| 28 | T02:002 | Noisy cardio text | REVIEW | CORE_EVIDENCE_UNCERTAIN | Arrow notation and paraphrase scored 0.889 but exactness rule rejected it | PUBLISH |
| 30 | T02:004 | Noisy cardio text | REJECT | UNSUPPORTED_CLAIM | Instructional "Calculate ..." objective treated as hard factual claim | PUBLISH |

## D. Reason-code analysis

| Reason code | Exact meaning / code path | Primary cases | Accuracy before | Correction |
|---|---|---:|---|---|
| SOURCE_CONTRADICTION | validation._grounding_findings; hard REJECT when grounding returns contradicted | 5 | False in all five | Negation evaluated against agreeing clauses/subclauses; real contradictions retained |
| CONTRADICTED_CORE_CLAIM | policy.decide_publication; independently sufficient REJECT for contradicted core claims | 5 | Derived from false contradiction | Removed only when corrected grounding no longer reports contradiction |
| UNSUPPORTED_CLAIM | validation._grounding_findings; non-removable unsupported claim previously hard REJECT | 4 primary plus controls | False for four instructional objectives; accurate for bad-learning control's unsupported core | Expanded instructional-objective detection; defensive LO fallback maps to REVIEW |
| CORE_EVIDENCE_UNCERTAIN | policy.decide_publication; REVIEW for uncertain core grounding | 5 | Over-strict for five supported paraphrases/compositions | Accept bounded high-overlap semantic matches only when entities, relations, numbers, negation, and extraction quality agree |
| HIGH_RISK_UNVERIFIED | policy.decide_publication; REVIEW when required verification unresolved | 3 | False for two low-risk claims; one claim falsely classified high-risk | Only high/critical claims trigger code; medication timing now requires medication context |
| STALE_OR_AMBIGUOUS_SOURCE_SPAN | policy.decide_publication; REVIEW when core citation is stale/wrong/uncertain | 3 primary | False for two markdown mismatches; accurate for noisy two-column interleaving | Token-aligned matcher now allows zero skipped tokens |

Triggers are deterministic except external verification status generation. Policy mappings for true contradiction, unsupported core content, and unresolved high-risk verification remain justified.

## E. Numeric/table findings

All 12 P02/T02 cases remain AI-provisionally ENTAILED.

| Metric | Before | After |
|---|---:|---:|
| PUBLISH | 3 | 12 |
| REVIEW | 3 | 0 |
| REJECT | 6 | 0 |
| Provisionally entailed rejected | 6 | 0 |

No threshold was lowered. Recovery came from false contradiction removal, instructional-objective correction, semantic support handling, and high-risk decoupling. Regression tests confirm wrong numeric values still reject.

## F. Confirmed root causes

### CONFIRMED

- Window/sentence negation was incorrectly treated as claim-predicate negation.
- Learning objectives beginning with Describe, State, Calculate, or Distinguish were extracted as factual claims and could hard-reject a grounded card.
- authority_unavailable on low-risk claims incorrectly produced HIGH_RISK_UNVERIFIED.
- Bare temporal words such as after incorrectly created a high-risk medication_timing claim.
- Markdown punctuation interrupted character-span resolution even when token sequence was exact.
- Semantic support required exact token coverage and short claims, withholding legitimate high-overlap paraphrase/composition.

### STRONGLY SUPPORTED

- P03 failures are dominated by two-column extraction interleaving and span-resolution damage, not verifier threshold calibration.

### PLAUSIBLE

- Remaining M02/P01 uncertainty reflects evidence aggregation across table cells or multiple statements.

### UNKNOWN

- Human clinical validation performance. No independent human review or adjudication exists.

## G. Implementation

- Contradiction logic now scopes negation to matching clauses/subclauses. Directly asserted affirmative claims are not contradicted by adjacent negative qualifiers. True polarity conflicts remain blocked.
- Claim extraction now recognizes broader instructional learning-objective verbs. Defensive validation also prevents an unsupported learning objective from hard-rejecting grounded card faces.
- Publication policy now reserves HIGH_RISK_UNVERIFIED for genuinely high/critical claims. Low-risk source-supported claims are not reclassified as high-risk because external authority is unavailable.
- Medication-timing classification now requires medication terms near timing terms.
- Source-span resolution now accepts exact ordered token sequences separated only by formatting punctuation.
- Semantic grounding now accepts bounded high-overlap paraphrase/composition when entity, relation, numeric, negation, and ambiguity checks all pass. This is not global threshold relaxation.
- Added frozen-forensics artifact generator with permanent AI-provisional provenance and inference-only status.

No Gemini prompt/model/configuration, generation strategy, candidate selection, deterministic generator, readiness logic, coverage logic, UX, card count, or training behavior changed.

## H. Before / after frozen sample

All metrics below use **AI-PROVISIONAL REFERENCE**.

| Metric | Before | After |
|---|---:|---:|
| False acceptance | 0 / 8 (0%) | 0 / 23 (0%) |
| False rejection | 9 / 10 (90%) | 0 / 1 (0%) |
| PUBLISH precision | 8 / 8 (100%) | 23 / 23 (100%) |
| REVIEW entailed yield | 11 / 12 (91.67%) | 5 / 6 (83.33%) |
| REJECT precision | 1 / 10 (10%) | 1 / 1 (100%) |
| Provisionally entailed cards published | 8 / 28 | 23 / 28 |
| P02/T02 published | 3 / 12 | 12 / 12 |

Disposition matrix after correction:

| Current corrected disposition | ENTAILED | UNSUPPORTED | CONTRADICTED | AMBIGUOUS | BAD_LEARNING_ITEM |
|---|---:|---:|---:|---:|---:|
| PUBLISH | 23 | 0 | 0 | 0 | 0 |
| REVIEW | 5 | 1 | 0 | 0 | 0 |
| REJECT | 0 | 0 | 0 | 0 | 1 |

Known UNSUPPORTED control remains REVIEW. Known BAD_LEARNING_ITEM control remains REJECT.

## I. Ten-source frozen-run replay

Same 86 frozen candidates and provider responses were replayed with corrected verifier; no provider generation call occurred.

| Metric | Frozen baseline | Corrected verifier replay |
|---|---:|---:|
| Candidates | 86 | 86 |
| PUBLISH | 31 | 60 |
| REVIEW | 34 | 21 |
| REJECT | 21 | 5 |
| SOURCE_CONTRADICTION | 9 | 3 |
| CONTRADICTED_CORE_CLAIM | 9 | 2 |
| UNSUPPORTED_CLAIM | 13 | 2 |
| CORE_EVIDENCE_UNCERTAIN | 21 | 14 |
| HIGH_RISK_UNVERIFIED | 6 | 1 |
| STALE_OR_AMBIGUOUS_SOURCE_SPAN | 7 | 6 |

All eight P02 candidates and all four T02 candidates publish in replay. P03 remains 3 PUBLISH / 5 REVIEW / 1 REJECT, confirming unresolved noisy two-column parsing/evidence issues.

Provider latency/tokens/cost did not change because generation was not rerun: baseline generation remained P50 4,954 ms, P95 11,031 ms, 21,086 input tokens, and 13,427 output tokens. Verifier-only runtime overhead was not separately instrumented; corrections are deterministic local operations.

## J. Safety regression

- UNSUPPORTED control: still withheld in REVIEW.
- BAD_LEARNING_ITEM control: still REJECT.
- True source contradiction: regression test remains REJECT.
- Wrong numeric values: regression test remains REJECT.
- AI provisional labels: remain unable to claim human consensus or enter training truth.
- Hidden gold: not used by verifier replay or review.

## K. Files changed

- services/card_evaluation/grounding.py: clause-aware negation and bounded semantic support.
- services/card_evaluation/claims.py: instructional-objective and medication-timing classification.
- services/card_evaluation/policy.py: high-risk verification decoupling.
- services/card_evaluation/validation.py: learning-objective fallback cannot hard reject.
- services/source_span.py: formatting-insensitive exact-token span resolution.
- services/card_evaluation/tests/test_verifier_false_rejections.py: focused regressions and safety controls.
- services/card_benchmark/verifier_forensics.py: governed frozen replay and metrics.
- services/card_benchmark/tests/test_verifier_forensics.py: provenance safeguards.

## L. Validation

- Combined Python services: **299 passed**.
- Focused card evaluation: **37 passed**.
- Python compilation: pass.
- Jest: **46 suites / 267 tests passed**.
- TypeScript: pass.
- ESLint: pass.
- Authorized ten-source preflight: pass, 10 sources, no provider calls.
- git diff --check: pass.

## M. Remaining issues

- **Verifier:** M02:002 and P01:002 remain REVIEW due to table/multi-statement aggregation uncertainty. No broader semantic relaxation was attempted.
- **Source/parsing:** P03:001, P03:002, and P03:005 remain REVIEW because two-column extraction interleaves unrelated text and prevents trustworthy span resolution.
- **Pedagogical quality:** metadata, URL, heading, non-atomic, malformed-card, and deck-coherence problems remain out of scope. BAD_LEARNING_ITEM control remains blocked.
- **Deck synthesis:** deterministic-card dominance, Smart-reviewed semantics, final deck composition, and local-versus-remote deck policy remain unchanged.

## N. Next recommendation

Next phase should be **SOURCE-PIPELINE-FIRST**, narrowly targeting P03 two-column extraction and evidence construction, followed by **LEARNING-QUALITY-FIRST** work. Remaining verifier uncertainty should be addressed only with new source-bounded regression evidence. Do not start those phases automatically.

Independent human medical-student and clinician/educator review remains required for final clinical validation and production promotion.
