from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .authorized_pack_review import DISPOSITIONS, PRIORITY_SOURCE_IDS
from .evaluator_calibration import LABELS
from .evaluator_fixture import (
    AUTHORITY_ROLES,
    REVIEWER_ROLES,
    validate_evaluator_fixture,
)
from .io_utils import read_json, sha256_file, write_json

PROVISIONAL_REVIEW_VERSION = "1.0.0"
PROVISIONAL_REVIEWER_TYPE = "AI_EXPERT_PROVISIONAL"
PROVISIONAL_REVIEW_METHOD = "SOURCE_BOUNDED_EXPERT_EVALUATION"
PROVISIONAL_MEASUREMENT_VERSION = "1.0.0"
PROVISIONAL_MEASUREMENT_MODE = "PROVISIONAL_AI_REFERENCE"
PROVISIONAL_REFERENCE_TYPE = "AI_EXPERT_PROVISIONAL_LABEL"

FORBIDDEN_HUMAN_ROLES = frozenset({
    *REVIEWER_ROLES,
    *AUTHORITY_ROLES,
    "human_expert",
    "human",
})

DIAGNOSTIC_QUALITY_NOTES = frozenset({
    "SOURCE_METADATA",
    "BENCHMARK_INSTRUCTION",
    "URL_OR_CITATION",
    "DOCUMENT_IDENTIFIER",
    "NOT_A_RETRIEVAL_CUE",
    "BROKEN_GRAMMAR",
    "NON_ATOMIC",
    "ANSWER_TOO_BROAD",
    "TRIVIAL",
    "CONTEXT_DEPENDENT",
    "WRONG_OR_UNHELPFUL_CARD_TYPE",
    "OTHER_PEDAGOGICAL_FAILURE",
    "SOURCE_PARSING_FAILURE",
})


def validate_provisional_review(payload: object) -> list[dict[str, Any]]:
    """Validate explicit AI expert provisional review artifact and reject any human masquerade."""
    if not isinstance(payload, dict):
        raise ValueError("Provisional review must be a JSON object.")
    if payload.get("reviewVersion") != PROVISIONAL_REVIEW_VERSION:
        raise ValueError(
            f"Unsupported provisional review version: {payload.get('reviewVersion')!r}."
        )
    reviewer_type = payload.get("reviewerType")
    if reviewer_type != PROVISIONAL_REVIEWER_TYPE:
        raise ValueError(
            f"Provisional review must declare reviewerType {PROVISIONAL_REVIEWER_TYPE!r}, got {reviewer_type!r}."
        )
    if payload.get("reviewMethod") != PROVISIONAL_REVIEW_METHOD:
        raise ValueError(
            f"Provisional review must declare reviewMethod {PROVISIONAL_REVIEW_METHOD!r}."
        )

    declared_role = str(payload.get("reviewerRole", "")).strip().lower()
    if declared_role in FORBIDDEN_HUMAN_ROLES:
        raise ValueError(
            f"AI provisional review cannot claim human role {declared_role!r}."
        )

    fixture_hash = payload.get("fixtureSha256")
    if not isinstance(fixture_hash, str) or len(fixture_hash) != 64:
        raise ValueError("Provisional review requires a valid 64-character fixtureSha256.")

    evaluator_system = payload.get("evaluatorSystem")
    if not isinstance(evaluator_system, str) or not evaluator_system.strip():
        raise ValueError("Provisional review requires non-empty evaluatorSystem identity.")
    for field in ("labelContractVersion", "benchmarkVersion", "reviewTimestamp"):
        value = payload.get(field)
        if not isinstance(value, str) or not value.strip():
            raise ValueError(f"Provisional review requires non-empty {field}.")
    if payload.get("trainingEligibility") != "inference-only":
        raise ValueError("AI provisional review must remain inference-only.")
    if payload.get("humanConsensusEligible") is not False:
        raise ValueError("AI provisional review cannot claim human-consensus eligibility.")

    cases = payload.get("cases")
    if not isinstance(cases, list) or not cases:
        raise ValueError("Provisional review must contain a non-empty cases array.")

    seen_ids = set()
    for case in cases:
        if not isinstance(case, dict):
            raise ValueError("Every provisional case must be an object.")
        case_id = case.get("caseId")
        if not isinstance(case_id, str) or not case_id.strip():
            raise ValueError("Every provisional case requires a non-empty caseId.")
        if case_id in seen_ids:
            raise ValueError(f"Duplicate caseId in provisional review: {case_id!r}.")
        seen_ids.add(case_id)

        label = case.get("provisionalLabel")
        if label not in LABELS:
            raise ValueError(
                f"Case {case_id!r} has invalid provisionalLabel: {label!r}. Allowed: {LABELS}."
            )
        rationale = case.get("conciseRationale")
        if not isinstance(rationale, str) or not rationale.strip():
            raise ValueError(f"Case {case_id!r} requires a conciseRationale string.")

        evidence_assessment = case.get("evidenceAssessment")
        if not isinstance(evidence_assessment, str) or not evidence_assessment.strip():
            raise ValueError(f"Case {case_id!r} requires an evidenceAssessment string.")
        quality_notes = case.get("qualityNotes", [])
        if not isinstance(quality_notes, list) or any(note not in DIAGNOSTIC_QUALITY_NOTES for note in quality_notes):
            raise ValueError(f"Case {case_id!r} contains an invalid qualityNotes code.")

    return cases


def measure_provisional_review(
    fixture_path: Path,
    review_path: Path,
    output_path: Path,
) -> Path:
    """Measure frozen baseline candidates against AI expert provisional reference labels."""
    fixture_path = fixture_path.resolve()
    review_path = review_path.resolve()
    output_path = output_path.resolve()

    if output_path.exists():
        raise ValueError(f"Provisional measurement output already exists: {output_path}")

    fixture_payload = read_json(fixture_path)
    review_payload = read_json(review_path)

    fixture_cases = validate_evaluator_fixture(fixture_payload, require_labels=False)
    provisional_cases = validate_provisional_review(review_payload)

    actual_fixture_hash = sha256_file(fixture_path)
    if review_payload.get("fixtureSha256") != actual_fixture_hash:
        raise ValueError(
            f"Provisional review targets fixture hash {review_payload.get('fixtureSha256')}, "
            f"but actual fixture hash is {actual_fixture_hash}."
        )

    fixture_by_id = {str(case["caseId"]): case for case in fixture_cases}
    review_by_id = {str(case["caseId"]): case for case in provisional_cases}

    if set(fixture_by_id) != set(review_by_id):
        raise ValueError("Provisional review cases do not match the fixture cases exactly.")

    false_acceptances = []
    false_rejections = []
    held_entailed = []
    disposition_counts: Counter[str] = Counter()
    provisional_label_counts: Counter[str] = Counter()
    disposition_by_provisional: dict[str, Counter[str]] = defaultdict(Counter)
    provisional_by_disposition: dict[str, Counter[str]] = defaultdict(Counter)

    numeric_table_cases = []
    bad_learning_items = []
    source_type_cases: dict[str, list[dict[str, Any]]] = defaultdict(list)

    for case_id, fixture_case in fixture_by_id.items():
        prov_case = review_by_id[case_id]
        assessment = fixture_case.get("systemAssessment")
        if not isinstance(assessment, dict) or assessment.get("publicationDisposition") not in DISPOSITIONS:
            raise ValueError(f"Case {case_id!r} lacks frozen system assessment.")

        disposition = str(assessment["publicationDisposition"])
        prov_label = str(prov_case["provisionalLabel"])
        source_id = str(fixture_case.get("sourceId", ""))

        disposition_counts[disposition] += 1
        provisional_label_counts[prov_label] += 1
        disposition_by_provisional[prov_label][disposition] += 1
        provisional_by_disposition[disposition][prov_label] += 1

        case_summary = {
            "caseId": case_id,
            "sourceId": source_id,
            "publicationDisposition": disposition,
            "reasonCodes": assessment.get("reasonCodes", []),
            "provisionalLabel": prov_label,
            "conciseRationale": prov_case.get("conciseRationale", ""),
            "evidenceAssessment": prov_case.get("evidenceAssessment", ""),
            "qualityNotes": prov_case.get("qualityNotes", []),
        }

        if disposition == "PUBLISH" and prov_label != "ENTAILED":
            false_acceptances.append(case_id)
        if disposition == "REJECT" and prov_label == "ENTAILED":
            false_rejections.append(case_id)
        if disposition == "REVIEW" and prov_label == "ENTAILED":
            held_entailed.append(case_id)

        if source_id in PRIORITY_SOURCE_IDS:
            numeric_table_cases.append(case_summary)

        if prov_label == "BAD_LEARNING_ITEM":
            bad_learning_items.append(case_summary)

        source_type_cases[source_id].append(case_summary)

    publish_count = disposition_counts["PUBLISH"]
    reject_count = disposition_counts["REJECT"]
    review_count = disposition_counts["REVIEW"]
    total_cases = len(fixture_cases)

    p02_t02_total = len(numeric_table_cases)
    p02_t02_dispositions = Counter(c["publicationDisposition"] for c in numeric_table_cases)
    p02_t02_labels = Counter(c["provisionalLabel"] for c in numeric_table_cases)
    p02_t02_false_rejections = [
        c["caseId"] for c in numeric_table_cases
        if c["publicationDisposition"] == "REJECT" and c["provisionalLabel"] == "ENTAILED"
    ]

    report = {
        "measurementVersion": PROVISIONAL_MEASUREMENT_VERSION,
        "measurementMode": PROVISIONAL_MEASUREMENT_MODE,
        "referenceType": PROVISIONAL_REFERENCE_TYPE,
        "humanValidationStatus": "NOT_HUMAN_VALIDATED",
        "governanceWarning": (
            "These labels were produced by AI expert provisional review, NOT independent human clinical review. "
            "They are suitable for engineering diagnosis and provisional calibration only. "
            "They must NOT be represented as human consensus and CANNOT unlock human-only promotion gates."
        ),
        "provisionalReviewSha256": sha256_file(review_path),
        "reviewedFixtureSha256": actual_fixture_hash,
        "measuredAt": datetime.now(timezone.utc).isoformat(),
        "caseCount": total_cases,
        "samplingScope": "selected-stratified-review-sample; not population-weighted",
        "dispositionCounts": dict(sorted(disposition_counts.items())),
        "provisionalLabelCounts": dict(sorted(provisional_label_counts.items())),
        "provisionalMetrics": {
            "falseAcceptanceCount": len(false_acceptances),
            "falseAcceptanceRate": _ratio(len(false_acceptances), publish_count),
            "falseAcceptanceDenominator": publish_count,
            "falseAcceptanceSampleRate": _ratio(len(false_acceptances), total_cases),
            "publishPrecision": _ratio(
                provisional_by_disposition["PUBLISH"]["ENTAILED"], publish_count
            ),
            "falseRejectionCount": len(false_rejections),
            "falseRejectionRate": _ratio(len(false_rejections), reject_count),
            "falseRejectionDenominator": reject_count,
            "falseRejectionSampleRate": _ratio(len(false_rejections), total_cases),
            "rejectPrecision": _ratio(
                reject_count - len(false_rejections), reject_count
            ),
            "heldEntailedCount": len(held_entailed),
            "heldEntailedRate": _ratio(len(held_entailed), review_count),
            "heldEntailedDenominator": review_count,
            "reviewQualityYield": _ratio(len(held_entailed), review_count),
        },
        "caseIds": {
            "falseAcceptanceCaseIds": sorted(false_acceptances),
            "falseRejectionCaseIds": sorted(false_rejections),
            "heldEntailedCaseIds": sorted(held_entailed),
        },
        "dispositionMatrix": {
            "dispositionByProvisionalLabel": {
                label: dict(sorted(disposition_by_provisional[label].items()))
                for label in LABELS
            },
            "provisionalLabelByDisposition": {
                disp: dict(sorted(provisional_by_disposition[disp].items()))
                for disp in DISPOSITIONS
            },
        },
        "numericTableSubgroup": {
            "caseCount": p02_t02_total,
            "sourceIds": sorted(PRIORITY_SOURCE_IDS),
            "dispositionCounts": dict(sorted(p02_t02_dispositions.items())),
            "provisionalLabelCounts": dict(sorted(p02_t02_labels.items())),
            "falseRejectionCount": len(p02_t02_false_rejections),
            "falseRejectionRate": _ratio(
                len(p02_t02_false_rejections), p02_t02_dispositions.get("REJECT", 0)
            ),
            "cases": numeric_table_cases,
        },
        "badLearningItemAnalysis": {
            "count": len(bad_learning_items),
            "cases": bad_learning_items,
        },
        "sourceTypeAnalysis": {
            source_id: {
                "caseCount": len(cases),
                "dispositionCounts": dict(sorted(Counter(c["publicationDisposition"] for c in cases).items())),
                "provisionalLabelCounts": dict(sorted(Counter(c["provisionalLabel"] for c in cases).items())),
            }
            for source_id, cases in sorted(source_type_cases.items())
        },
        "reviewAuthorization": {
            "eligible": False,
            "mode": PROVISIONAL_MEASUREMENT_MODE,
            "humanConsensus": False,
            "reasons": [
                "ai_expert_provisional_review_only",
                "human_medical_student_review_missing",
                "human_clinical_authority_review_missing",
                "human_consensus_not_available",
            ],
        },
    }

    write_json(output_path, report)
    return output_path


def _ratio(numerator: int, denominator: int) -> float:
    return round(numerator / denominator, 4) if denominator else 0.0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Measure frozen baseline candidate review using AI expert provisional labels."
    )
    subparsers = parser.add_subparsers(dest="command", required=True)
    measure_parser = subparsers.add_parser("measure")
    measure_parser.add_argument("--fixture", type=Path, required=True)
    measure_parser.add_argument("--provisional-review", type=Path, required=True)
    measure_parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args(argv)
    output = measure_provisional_review(args.fixture, args.provisional_review, args.output)
    print(output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
