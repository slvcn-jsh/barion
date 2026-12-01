# AI-Provisional Calibration Report

Status: **PROVISIONAL AI CALIBRATION COMPLETE**. Human validation remains incomplete.

## A. Review status

- AI expert provisional review: **COMPLETE**
- Cases reviewed: **30 / 30**
- Human medical-student review: **NOT PERFORMED**
- Human clinician/SME review: **NOT PERFORMED**
- Human consensus: **NOT AVAILABLE**
- Provisional reference labels: **AVAILABLE**
- Reviewer type: `AI_EXPERT_PROVISIONAL`
- Review method: `SOURCE_BOUNDED_EXPERT_EVALUATION`

These labels are AI-generated development references. They are not human gold, clinical consensus, or production-promotion evidence.

## B. Sample composition

- 30 frozen candidates from 86 baseline candidates
- 8 current `PUBLISH`
- 12 current `REVIEW`
- 10 current `REJECT`
- 12 P02/T02 numeric/table candidates
- All ten benchmark sources represented

No candidate was regenerated, replaced, or removed.

## C. Provisional label distribution

| AI-provisional label | Count |
|---|---:|
| ENTAILED | 28 |
| UNSUPPORTED | 1 |
| CONTRADICTED | 0 |
| AMBIGUOUS | 0 |
| BAD_LEARNING_ITEM | 1 |

## D. Provisional verifier performance

All metrics below use the **AI-PROVISIONAL REFERENCE** and the selected stratified sample. They are not population-weighted or human-validated.

| Metric | Result |
|---|---:|
| False acceptance | 0 / 8 `PUBLISH` (0.0%) |
| False rejection | 9 / 10 `REJECT` (90.0%) |
| PUBLISH precision | 8 / 8 (100.0%) |
| REVIEW entailed yield | 11 / 12 (91.67%) |
| REJECT precision | 1 / 10 (10.0%) |

Interpretation: sampled `PUBLISH` decisions were conservative and precise. Most sampled `REVIEW` and `REJECT` candidates were source-supported, indicating verifier over-rejection rather than widespread generator failure in this sample.

## E. Disposition matrix

| Current disposition | ENTAILED | UNSUPPORTED | CONTRADICTED | AMBIGUOUS | BAD_LEARNING_ITEM | Total |
|---|---:|---:|---:|---:|---:|---:|
| PUBLISH | 8 | 0 | 0 | 0 | 0 | 8 |
| REVIEW | 11 | 1 | 0 | 0 | 0 | 12 |
| REJECT | 9 | 0 | 0 | 0 | 1 | 10 |

## F. Numeric/table subgroup

All 12 P02/T02 cases were reviewed separately.

- AI-provisional labels: 12 `ENTAILED`
- Current dispositions: 3 `PUBLISH`, 3 `REVIEW`, 6 `REJECT`
- Numeric/table false rejection: 6 / 6 sampled `REJECT` cases (100%)
- No wrong values, units, formulas, arithmetic, or causal reversals were found in these 12 candidates.
- Failures instead matched tokenization, symbolic-expression, learning-objective, and evidence-mapping verifier behavior.
- This conclusion applies only to the frozen 12-case subgroup.

## G. BAD_LEARNING_ITEM findings

One case was provisionally labeled `BAD_LEARNING_ITEM`: `M01:004`.

- Diagnostic note: `CONTEXT_DEPENDENT`
- Source supports the noncavitated-versus-cavitated distinction, but the question wording treats “white-spot lesion” as if it necessarily means an intact noncavitated lesion.
- This is a pedagogical framing problem, separate from basic source grounding.

The sample contained no card whose main content was a URL, document identifier, benchmark heading, or source metadata.

## H. Source-type findings

- Clean structured prose and clean PDFs: most sampled `REVIEW`/`REJECT` items were entailed. Exact-source paraphrases were frequently held or rejected.
- Numeric/table material: strongest over-rejection cluster; 9 of 12 were not published despite all 12 being entailed.
- Noisy two-column PDF (`P03`): all three sampled candidates were entailed, but layout interleaving produced wrong-segment or ambiguity signals.
- Long multisystem PDF (`P04`): both sampled cards were correctly published after sanitization.
- Markdown segmentation (`M01`): one primary-prevention card became unsupported because its segment retained the examples but dropped the heading-adjacent objective sentence.

## I. Root-cause assessment

| Area | Assessment | Conclusion |
|---|---|---|
| SOURCE/PARSING | **CONFIRMED** | M01 heading-adjacent definition was placed in `sectionPath` rather than supplied segment text. P03 two-column extraction interleaved unrelated columns, while its reviewed candidates remained recoverable. |
| EVIDENCE CONSTRUCTION | **STRONGLY SUPPORTED** | Several correct cards used evidence text that normalized punctuation/line breaks or crossed structures differently from the supplied segment. |
| GENERATOR | **CONFIRMED** | One context-dependent white-spot question overgeneralized a qualified source distinction. No widespread factual generator failure appeared in this sample. |
| SCHEMA | **CONFIRMED** | Learning objectives are evaluated as claims, causing otherwise correct cards to reject when objective wording is not textually grounded. |
| VERIFIER | **CONFIRMED** | Exact or faithful source claims were marked unsupported, contradicted, uncertain, or wrong-segment across prose, tables, arrows, formulas, and negated distinctions. |
| POLICY | **STRONGLY SUPPORTED** | High-risk or authority-unavailable flags held source-entailed content; conservative policy contributed to `REVIEW`. |
| PEDAGOGICAL QUALITY | **CONFIRMED** | One context-dependent item was unsuitable despite being close to source-supported. |
| DEDUPLICATION | **UNKNOWN** | Frozen sample does not measure duplicate handling. |
| COVERAGE | **UNKNOWN** | Stratified 30-case sample cannot establish concept coverage. |
| DECK SYNTHESIS | **UNKNOWN** | Per-candidate review does not test merge/replacement behavior. |
| UI/SEMANTICS | **UNKNOWN** | Production UI was outside this measurement phase. |

## J. Limitations

These labels were produced by AI expert review, not independent human clinical review. They are suitable for engineering diagnosis and provisional calibration. They are **not final clinical validation** and must not be represented as human consensus.

Only 30 candidates were reviewed. The sample was deliberately stratified and is not population-weighted. Findings must not be generalized to all 86 candidates, future provider outputs, other sources, or clinical correctness beyond the supplied evidence.

## K. Next engineering decision

Recommended next priority: **MULTI-STAGE FIX**, led by **VERIFIER-FIRST** work.

Proposed next phase, not implemented here:

1. Fix verifier false contradiction/unsupported behavior for exact semantic matches, arrows, formulas, negation, and structured comparisons.
2. Fix evidence construction and segment-heading preservation before retuning thresholds.
3. Revisit whether learning objectives should participate in factual publication decisions.
4. Address the narrower generator/pedagogy issue exposed by the white-spot card.
5. Re-run the unchanged frozen sample before altering publication policy.

## L. Human validation future path

Blank human reviewer packets remain preserved. Future independent reviewers can:

1. complete the original medical-student and clinical/education packets;
2. remain blinded to system disposition, hidden gold, AI labels, and each other;
3. adjudicate disagreements;
4. lock true human consensus;
5. compare human consensus against AI-provisional labels;
6. replace provisional calibration for production promotion.

AI-provisional labels remain inference-only and cannot automatically become training truth.
