from __future__ import annotations

from collections import Counter
from pathlib import Path
from typing import Any

from services.card_evaluation.models import Card, Segment
from services.card_evaluation.pipeline import evaluate_production_candidate
from services.card_evaluation.verification import VerificationCoordinator
from services.source_span import resolve_source_span

from .io_utils import read_json, write_json
from .provisional_expert_review import validate_provisional_review

FORENSIC_VERSION = "1.0.0"
REFERENCE_TYPE = "AI_EXPERT_PROVISIONAL_LABEL"
SOURCE_TYPES = {
    "M01": "Markdown (structured)",
    "M02": "Markdown (compact)",
    "P01": "PDF (clean structured)",
    "P02": "PDF (table/numeric)",
    "P03": "PDF (noisy 2-column)",
    "P04": "PDF (long multisystem)",
    "S01": "Paste (correction-heavy)",
    "S02": "Paste (compact matrix)",
    "T01": "Text (dense plain text)",
    "T02": "Text (noisy cardio rapid review)",
}


def analyze_frozen_fixture(
    fixture_path: Path,
    provisional_review_path: Path,
    output_path: Path,
) -> Path:
    """Replay frozen cards through current verifier and compare to AI-provisional labels."""
    fixture = read_json(fixture_path.resolve())
    review = read_json(provisional_review_path.resolve())
    provisional_cases = validate_provisional_review(review)
    review_by_case = {str(case["caseId"]): case for case in provisional_cases}
    fixture_cases = fixture.get("cases")
    if not isinstance(fixture_cases, list) or len(fixture_cases) != 30:
        raise ValueError("Frozen verifier-forensics fixture must contain exactly 30 cases.")
    if set(review_by_case) != {str(case.get("caseId")) for case in fixture_cases}:
        raise ValueError("Provisional review IDs must exactly match frozen fixture IDs.")
    if output_path.exists():
        raise ValueError(f"Forensic output already exists: {output_path}")

    verifier = VerificationCoordinator()
    rows: list[dict[str, Any]] = []
    for index, case in enumerate(fixture_cases, 1):
        segments = [Segment(**item) for item in case["segments"]]
        raw_card = dict(case["card"])
        segment = next((item for item in segments if item.segmentId == raw_card["segmentId"]), None)
        if segment is None:
            raise ValueError(f"Case {case['caseId']!r} references missing segment.")
        raw_card["evidenceSpan"] = resolve_source_span(
            segment.text,
            raw_card["evidenceText"],
        ).to_dict()
        card = Card(**raw_card)
        effective, evaluation = evaluate_production_candidate(card, segments, verifier)
        label = review_by_case[str(case["caseId"])]["provisionalLabel"]
        current = case["systemAssessment"]
        rows.append({
            "index": index,
            "caseId": case["caseId"],
            "sourceId": case["sourceId"],
            "sourceType": _source_type(case),
            "question": card.question,
            "answer": card.answer,
            "cardType": card.cardType,
            "declaredEvidenceIds": [card.segmentId],
            "resolvedEvidenceIds": sorted({
                evidence["segmentId"]
                for claim in evaluation["claimResults"]
                for evidence in claim["supportingEvidence"]
                if evidence.get("segmentId")
            }),
            "relevantSourceText": card.evidenceText,
            "provisionalLabel": label,
            "beforeDisposition": current["publicationDisposition"],
            "beforeReasonCodes": current["reasonCodes"],
            "afterDisposition": evaluation["publicationDisposition"],
            "afterReasonCodes": evaluation["reasonCodes"],
            "claims": evaluation["claimResults"],
            "sourceSpanStatus": raw_card["evidenceSpan"]["status"],
            "sanitization": evaluation.get("sanitization"),
            "effectiveAnswerChanged": effective.answer != card.answer,
        })

    payload = {
        "forensicVersion": FORENSIC_VERSION,
        "referenceType": REFERENCE_TYPE,
        "reviewerType": review["reviewerType"],
        "reviewMethod": review["reviewMethod"],
        "humanConsensus": False,
        "trainingEligibility": "inference-only",
        "caseCount": len(rows),
        "primaryCaseCount": sum(
            row["provisionalLabel"] == "ENTAILED"
            and row["beforeDisposition"] in {"REVIEW", "REJECT"}
            for row in rows
        ),
        "before": _summary(rows, "beforeDisposition"),
        "after": _summary(rows, "afterDisposition"),
        "cases": rows,
    }
    write_json(output_path, payload)
    return output_path


def _summary(rows: list[dict[str, Any]], disposition_field: str) -> dict[str, Any]:
    dispositions = Counter(str(row[disposition_field]) for row in rows)
    matrix: dict[str, Counter[str]] = {}
    for row in rows:
        disposition = str(row[disposition_field])
        matrix.setdefault(disposition, Counter()).update([str(row["provisionalLabel"])])
    publish = [row for row in rows if row[disposition_field] == "PUBLISH"]
    review = [row for row in rows if row[disposition_field] == "REVIEW"]
    reject = [row for row in rows if row[disposition_field] == "REJECT"]
    false_acceptance = [row for row in publish if row["provisionalLabel"] != "ENTAILED"]
    false_rejection = [row for row in reject if row["provisionalLabel"] == "ENTAILED"]
    return {
        "publicationDispositions": dict(sorted(dispositions.items())),
        "dispositionMatrix": {
            key: dict(sorted(value.items()))
            for key, value in sorted(matrix.items())
        },
        "falseAcceptance": _ratio(false_acceptance, publish),
        "falseRejection": _ratio(false_rejection, reject),
        "publishPrecision": _ratio(
            [row for row in publish if row["provisionalLabel"] == "ENTAILED"],
            publish,
        ),
        "reviewEntailedYield": _ratio(
            [row for row in review if row["provisionalLabel"] == "ENTAILED"],
            review,
        ),
        "rejectPrecision": _ratio(
            [row for row in reject if row["provisionalLabel"] in {"UNSUPPORTED", "CONTRADICTED", "BAD_LEARNING_ITEM"}],
            reject,
        ),
        "entailedPublished": sum(
            row["provisionalLabel"] == "ENTAILED" and row[disposition_field] == "PUBLISH"
            for row in rows
        ),
        "numericTable": _numeric_summary(rows, disposition_field),
    }


def _numeric_summary(rows: list[dict[str, Any]], disposition_field: str) -> dict[str, Any]:
    numeric = [row for row in rows if row["sourceId"] in {"P02", "T02"}]
    dispositions = Counter(str(row[disposition_field]) for row in numeric)
    return {
        "caseCount": len(numeric),
        "entailedCount": sum(row["provisionalLabel"] == "ENTAILED" for row in numeric),
        "publicationDispositions": dict(sorted(dispositions.items())),
        "entailedRejected": sum(
            row["provisionalLabel"] == "ENTAILED" and row[disposition_field] == "REJECT"
            for row in numeric
        ),
    }


def _ratio(numerator: list[Any], denominator: list[Any]) -> dict[str, Any]:
    return {
        "count": len(numerator),
        "denominator": len(denominator),
        "rate": (len(numerator) / len(denominator)) if denominator else None,
    }


def _source_type(case: dict[str, Any]) -> str:
    raw = case.get("sourceType")
    if isinstance(raw, str) and raw:
        return raw
    return SOURCE_TYPES.get(str(case.get("sourceId")), "unknown")
