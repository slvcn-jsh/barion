from __future__ import annotations

import json
from pathlib import Path

import pytest

from services.card_benchmark.dataset_governance import validate_dataset_record
from services.card_benchmark.provisional_expert_review import (
    PROVISIONAL_MEASUREMENT_MODE,
    measure_provisional_review,
    validate_provisional_review,
)
from services.card_benchmark.io_utils import read_json, sha256_file, write_json


def _fixture(tmp_path: Path) -> Path:
    fixture = {
        "fixtureVersion": "1.0.0",
        "provenance": "project-authored",
        "cases": [
            {
                "caseId": "case-publish",
                "sourceId": "P02",
                "segments": [{"segmentId": "seg-1", "text": "Fact one."}],
                "card": {"question": "Q1", "answer": "A1"},
                "systemAssessment": {"publicationDisposition": "PUBLISH", "reasonCodes": []},
            },
            {
                "caseId": "case-review",
                "sourceId": "T02",
                "segments": [{"segmentId": "seg-2", "text": "Fact two."}],
                "card": {"question": "Q2", "answer": "A2"},
                "systemAssessment": {"publicationDisposition": "REVIEW", "reasonCodes": []},
            },
            {
                "caseId": "case-reject",
                "sourceId": "M01",
                "segments": [{"segmentId": "seg-3", "text": "Fact three."}],
                "card": {"question": "Q3", "answer": "A3"},
                "systemAssessment": {"publicationDisposition": "REJECT", "reasonCodes": []},
            },
        ],
    }
    path = tmp_path / "fixture.json"
    write_json(path, fixture)
    return path


def _review(fixture: Path) -> dict:
    return {
        "reviewVersion": "1.0.0",
        "reviewerType": "AI_EXPERT_PROVISIONAL",
        "reviewMethod": "SOURCE_BOUNDED_EXPERT_EVALUATION",
        "evaluatorSystem": "Codex test evaluator",
        "reviewerRole": "",
        "labelContractVersion": "1.1.0",
        "benchmarkVersion": "fixture-v1",
        "reviewTimestamp": "2026-10-01T00:00:00+00:00",
        "trainingEligibility": "inference-only",
        "humanConsensusEligible": False,
        "fixtureSha256": sha256_file(fixture),
        "cases": [
            {
                "caseId": "case-publish",
                "provisionalLabel": "UNSUPPORTED",
                "conciseRationale": "Claim exceeds evidence.",
                "evidenceAssessment": "Material claim is absent.",
                "qualityNotes": [],
            },
            {
                "caseId": "case-review",
                "provisionalLabel": "ENTAILED",
                "conciseRationale": "Faithful paraphrase.",
                "evidenceAssessment": "All material claims are supported.",
                "qualityNotes": [],
            },
            {
                "caseId": "case-reject",
                "provisionalLabel": "ENTAILED",
                "conciseRationale": "Faithful paraphrase.",
                "evidenceAssessment": "All material claims are supported.",
                "qualityNotes": [],
            },
        ],
    }


def test_ai_provisional_review_cannot_masquerade_as_human(tmp_path):
    fixture = _fixture(tmp_path)
    review = _review(fixture)
    review["reviewerRole"] = "clinician"

    with pytest.raises(ValueError, match="cannot claim human role"):
        validate_provisional_review(review)


def test_provisional_measurement_is_not_human_authorization(tmp_path):
    fixture = _fixture(tmp_path)
    review_path = tmp_path / "review.json"
    write_json(review_path, _review(fixture))

    output = measure_provisional_review(fixture, review_path, tmp_path / "measurement.json")
    measurement = read_json(output)

    assert measurement["measurementMode"] == PROVISIONAL_MEASUREMENT_MODE
    assert measurement["humanValidationStatus"] == "NOT_HUMAN_VALIDATED"
    assert measurement["reviewAuthorization"]["eligible"] is False
    assert measurement["reviewAuthorization"]["humanConsensus"] is False
    assert measurement["provisionalMetrics"]["falseAcceptanceCount"] == 1
    assert measurement["provisionalMetrics"]["falseRejectionCount"] == 1
    assert measurement["provisionalMetrics"]["heldEntailedCount"] == 1


def test_provisional_ai_review_cannot_become_training_truth():
    record = {
        "exampleId": "example-1",
        "datasetVersion": "1.0.0",
        "task": "card-generation",
        "sourceType": "benchmark",
        "sourceReference": "fixture",
        "input": {},
        "expectedOutput": {},
        "qualityStatus": "gold",
        "reviewStatus": "expert-approved",
        "reviewerType": "AI_EXPERT_PROVISIONAL",
        "provenance": "expert-reviewed-ai",
        "licenseUsageStatus": "approved",
        "createdAt": "2026-10-01T00:00:00+00:00",
        "promptVersion": "1.0.0",
        "modelOrigin": "test",
        "humanEdited": False,
        "rejectionReason": "",
        "trainingEligibility": "eligible",
        "trainingConsent": "not-required",
        "sourceUseAuthorized": True,
        "containsSensitiveData": False,
        "split": "train",
    }

    with pytest.raises(ValueError, match="cannot become training truth"):
        validate_dataset_record(record)


def test_ai_provisional_labels_cannot_unlock_human_evaluator_gate(monkeypatch):
    from services.card_benchmark import evaluator_calibration

    payload = {
        "fixtureVersion": evaluator_calibration.CALIBRATION_VERSION,
        "provenance": "project-authored",
        "labelReview": {"reviewerType": "AI_EXPERT_PROVISIONAL"},
        "cases": [
            {
                "caseId": "case-1",
                "segments": [{"segmentId": "seg-1", "text": "Fact."}],
                "card": {"question": "Q", "answer": "A"},
                "goldLabel": "ENTAILED",
            }
        ],
    }
    monkeypatch.setattr(evaluator_calibration, "read_json", lambda _: payload)

    with pytest.raises(ValueError, match="cannot enter human-authorized"):
        evaluator_calibration.run_evaluator_calibration(Path("unused.json"))
