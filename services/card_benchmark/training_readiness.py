"""Content-free, fail-closed training-readiness assessment.

This module never upgrades records into training truth. It only reports whether
records already satisfy dataset governance, and keeps provisional/behavioral
artifacts explicitly inference-only until independent review exists.
"""

from __future__ import annotations

import argparse
from collections import Counter
from datetime import datetime, timezone
import json
from pathlib import Path
from typing import Any

from .dataset_governance import (
    PROVISIONAL_AI_REVIEW_TYPES,
    TRAINING_REVIEW,
    TRAINING_QUALITY,
    TRAINING_PROVENANCE,
    validate_dataset_record,
)
from .io_utils import sha256_file, sha256_text, write_json


REPORT_VERSION = "1.0.0"
INFERENCE_ONLY = "inference-only"
ELIGIBLE = "eligible"


def load_records(path: Path) -> list[dict[str, Any]]:
    """Load a JSON array/object or JSONL dataset without reading hidden gold."""

    raw = path.read_text(encoding="utf-8")
    if path.suffix.lower() == ".jsonl":
        values = [json.loads(line) for line in raw.splitlines() if line.strip()]
    else:
        payload = json.loads(raw)
        values = payload.get("records") if isinstance(payload, dict) else payload
    if not isinstance(values, list) or any(not isinstance(item, dict) for item in values):
        raise ValueError("Training input must be a JSON array, {\"records\": [...]}, or JSONL objects.")
    return values


def assess_record(record: dict[str, Any]) -> dict[str, Any]:
    """Return a content-free governance disposition for one record."""

    example_id = str(record.get("exampleId", ""))
    result: dict[str, Any] = {
        "exampleIdSha256": sha256_text(example_id) if example_id else None,
        "split": record.get("split"),
        "declaredTrainingEligibility": record.get("trainingEligibility"),
        "reviewStatus": record.get("reviewStatus"),
        "reviewerType": record.get("reviewerType"),
        "outcome": "BLOCKED",
        "reasonCode": "GOVERNANCE_VALIDATION_FAILED",
    }

    try:
        validate_dataset_record(record)
    except (TypeError, ValueError, KeyError) as error:
        result["reasonCode"] = _reason_code(record, str(error))
        return result

    if record.get("trainingEligibility") == ELIGIBLE:
        result.update(outcome="TRAINING_ELIGIBLE", reasonCode="GOVERNANCE_VALID")
        return result

    result.update(outcome="INFERENCE_ONLY", reasonCode="NOT_MARKED_TRAINING_ELIGIBLE")
    return result


def build_report(records: list[dict[str, Any]], input_sha256: str) -> dict[str, Any]:
    assessments = [assess_record(record) for record in records]
    outcomes = Counter(item["outcome"] for item in assessments)
    reasons = Counter(item["reasonCode"] for item in assessments)
    eligible = outcomes.get("TRAINING_ELIGIBLE", 0)
    blocked = outcomes.get("BLOCKED", 0)
    inference_only = outcomes.get("INFERENCE_ONLY", 0)
    provisional = sum(
        _is_provisional_status(item.get("reviewStatus"))
        or _is_provisional_status(item.get("reviewerType"))
        for item in assessments
    )

    # A report can describe eligible records, but automation never declares a
    # provider training run authorized. That decision needs an approved human
    # review and the separate promotion gates.
    if eligible == 0:
        decision = "BLOCKED_NO_TRAINING_ELIGIBLE_RECORDS"
    elif blocked:
        decision = "BLOCKED_INVALID_RECORDS_PRESENT"
    else:
        decision = "REVIEW_REQUIRED_BEFORE_TRAINING"

    return {
        "reportVersion": REPORT_VERSION,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "inputSha256": input_sha256,
        "recordCount": len(records),
        "trainingEligibleCount": eligible,
        "blockedCount": blocked,
        "inferenceOnlyCount": inference_only,
        "aiProvisionalCount": provisional,
        "decision": decision,
        "humanReviewRequired": True,
        "providerTrainingAuthorized": False,
        "outcomeCounts": dict(sorted(outcomes.items())),
        "reasonCounts": dict(sorted(reasons.items())),
        "records": assessments,
    }


def write_report(input_path: Path, output_path: Path) -> Path:
    report = build_report(load_records(input_path), sha256_file(input_path))
    write_json(output_path, report)
    return output_path


def _reason_code(record: dict[str, Any], message: str) -> str:
    lower = message.lower()
    if not record.get("exampleId"):
        return "MISSING_REQUIRED_FIELD"
    if _is_provisional_status(record.get("reviewStatus")):
        return "AI_PROVISIONAL_NOT_TRAINING_TRUTH"
    if _is_provisional_status(record.get("reviewerType")):
        return "AI_PROVISIONAL_NOT_TRAINING_TRUTH"
    if _is_member(record.get("split"), {"train", "validation"}) and record.get("trainingEligibility") != ELIGIBLE:
        return "INELIGIBLE_TRAINING_SPLIT"
    if "human or expert approval" in lower or not _is_member(record.get("reviewStatus"), TRAINING_REVIEW):
        return "HUMAN_REVIEW_REQUIRED"
    if "gold or accepted" in lower or not _is_member(record.get("qualityStatus"), TRAINING_QUALITY):
        return "QUALITY_NOT_ACCEPTED"
    if "provenance" in lower or not _is_member(record.get("provenance"), TRAINING_PROVENANCE):
        return "PROVENANCE_NOT_HIGH_CONFIDENCE"
    if "rights" in lower or record.get("licenseUsageStatus") != "approved" or not record.get("sourceUseAuthorized"):
        return "SOURCE_RIGHTS_NOT_APPROVED"
    if "sensitive" in lower or record.get("containsSensitiveData"):
        return "SENSITIVE_DATA"
    if "consent" in lower or not _is_member(record.get("trainingConsent"), {"explicit", "not-required"}):
        return "CONSENT_NOT_RESOLVED"
    return "GOVERNANCE_VALIDATION_FAILED"


def _is_member(value: Any, choices: set[str] | frozenset[str]) -> bool:
    return isinstance(value, str) and value in choices


def _is_provisional_status(value: Any) -> bool:
    return _is_member(value, {"ai-provisional", "ai-expert-provisional"}) or _is_member(
        value,
        PROVISIONAL_AI_REVIEW_TYPES,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Report fail-closed training readiness without exposing dataset content.")
    parser.add_argument("--input", type=Path, required=True, help="JSON, {records: [...]}, or JSONL dataset")
    parser.add_argument("--output", type=Path, required=True, help="Content-free JSON report path")
    args = parser.parse_args()
    write_report(args.input.resolve(), args.output.resolve())


if __name__ == "__main__":
    main()
