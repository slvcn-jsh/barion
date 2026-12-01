import json

from services.card_benchmark.training_readiness import assess_record, build_report, load_records


def _record(**changes):
    value = {
        "exampleId": "example-001",
        "datasetVersion": "bari-cardgen-gold-v1",
        "task": "CARD_GENERATION",
        "sourceType": "project-authored-fixture",
        "sourceReference": "fixture-anatomy",
        "input": {"segments": [{"segmentId": "s1", "text": "The atrium receives blood."}]},
        "expectedOutput": {"candidates": [{"question": "What receives blood?", "answer": "The atrium."}]},
        "qualityStatus": "gold",
        "reviewStatus": "human-approved",
        "provenance": "human-authored",
        "licenseUsageStatus": "approved",
        "createdAt": "2026-09-29T00:00:00Z",
        "promptVersion": "bari-cardgen-v1",
        "modelOrigin": None,
        "humanEdited": False,
        "rejectionReason": None,
        "trainingEligibility": "eligible",
        "trainingConsent": "not-required",
        "sourceUseAuthorized": True,
        "containsSensitiveData": False,
        "split": "train",
    }
    value.update(changes)
    return value


def test_valid_record_is_reported_without_content_exposure():
    result = assess_record(_record())
    assert result["outcome"] == "TRAINING_ELIGIBLE"
    assert result["reasonCode"] == "GOVERNANCE_VALID"
    assert "input" not in result
    assert "expectedOutput" not in result


def test_ai_provisional_record_remains_blocked_even_when_source_is_authorized():
    result = assess_record(_record(
        reviewStatus="ai-provisional",
        reviewerType="AI_EXPERT_PROVISIONAL",
        trainingEligibility="inference-only",
        split="test",
    ))
    assert result["outcome"] == "INFERENCE_ONLY"
    assert result["reasonCode"] == "NOT_MARKED_TRAINING_ELIGIBLE"


def test_ineligible_train_record_is_blocked_with_specific_reason():
    result = assess_record(_record(trainingEligibility="inference-only"))
    assert result["outcome"] == "BLOCKED"
    assert result["reasonCode"] == "INELIGIBLE_TRAINING_SPLIT"


def test_malformed_record_is_blocked_without_crashing_report_generation():
    result = assess_record(_record(reviewStatus=[]))
    assert result["outcome"] == "BLOCKED"
    assert result["reasonCode"] == "HUMAN_REVIEW_REQUIRED"


def test_report_requires_review_and_never_authorizes_provider_training():
    report = build_report([_record(trainingEligibility="inference-only"), _record(
        exampleId="example-002",
        reviewStatus="ai-provisional",
        reviewerType="AI_EXPERT_PROVISIONAL",
        trainingEligibility="inference-only",
        split="test",
    )], "fixture-hash")
    assert report["decision"] == "BLOCKED_NO_TRAINING_ELIGIBLE_RECORDS"
    assert report["humanReviewRequired"] is True
    assert report["providerTrainingAuthorized"] is False
    assert report["trainingEligibleCount"] == 0
    assert report["aiProvisionalCount"] == 1


def test_load_records_supports_jsonl(tmp_path):
    path = tmp_path / "records.jsonl"
    path.write_text("\n".join(json.dumps(item) for item in [_record(), _record(exampleId="example-002")]), encoding="utf-8")
    assert [item["exampleId"] for item in load_records(path)] == ["example-001", "example-002"]
