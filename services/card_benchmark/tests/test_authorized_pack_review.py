from __future__ import annotations

import json
from pathlib import Path

import pytest

from services.card_benchmark.authorized_pack_preflight import prepare_registered_sources
from services.card_benchmark.authorized_pack_review import (
    build_review_fixture,
    measure_reviewed_fixture,
    prepare_baseline_review,
)
from services.card_benchmark.evaluator_label_review import lock_reviews
from services.card_benchmark.io_utils import read_json, sha256_file, sha256_text, write_json


def _artifacts(tmp_path: Path) -> tuple[Path, Path, Path]:
    pack = tmp_path / "pack"
    source_rows = []
    for source_id in ("P01", "P02", "T02"):
        path = pack / "inputs" / "text" / f"{source_id}.txt"
        path.parent.mkdir(parents=True, exist_ok=True)
        text = (
            f"{source_id} benchmark fact one supports a precise medical review statement. "
            f"{source_id} benchmark fact two includes 7.35 and a source-bounded distinction. "
        ) * 3
        path.write_text(text, encoding="utf-8")
        source_rows.append({
            "sourceId": source_id,
            "relativePath": f"inputs/text/{source_id}.txt",
            "format": "TXT",
            "artifactSha256": sha256_file(path),
            "extractedTextSha256": sha256_text(text),
            "extractedCharacterCount": len(text),
            "pageCount": None,
        })
    registry = tmp_path / "registry.json"
    write_json(registry, {
        "registryVersion": "1.0.0",
        "packReference": "fixture-pack",
        "packIdentitySha256": "a" * 64,
        "sourceCount": 3,
        "dataUse": {"trainingUseAuthorized": True, "trainingConsent": "explicit"},
        "invariants": {"rawContentIncluded": False},
        "sources": source_rows,
    })
    prepared = prepare_registered_sources(pack, read_json(registry))
    run = tmp_path / "run"
    responses = run / "responses"
    responses.mkdir(parents=True)
    entries = []
    dispositions = ("PUBLISH", "REVIEW", "REJECT", "PUBLISH")
    reasons = ((), ("CORE_EVIDENCE_UNCERTAIN",), ("UNSUPPORTED_CLAIM",), ("SOURCE_CONTRADICTION",))
    for source in prepared:
        source_id = str(source.source["sourceId"])
        segment = source.segments[0]
        candidates = []
        for index, disposition in enumerate(dispositions, 1):
            evidence = segment.text[:80]
            candidates.append({
                "segmentId": segment.segmentId,
                "cardType": "mechanism",
                "learningObjective": f"Recall {source_id} fact {index}.",
                "question": f"What is {source_id} benchmark fact {index}?",
                "answer": f"Answer: {source_id} benchmark fact {index}.",
                "evidenceText": evidence,
                "evaluation": {
                    "publicationDisposition": disposition,
                    "reasonCodes": list(reasons[index - 1]),
                    "sourceSpan": {"status": "exact"},
                    "sourceClaimSupported": "supported",
                    "citationStatus": "exact",
                },
            })
        response_path = responses / f"{source_id}.json"
        write_json(response_path, {
            "requestId": f"request-{source_id}",
            "provider": "fixture",
            "model": "fixture-model",
            "output": {"candidates": candidates},
        })
        entries.append({
            "sourceId": source_id,
            "artifactSha256": source.source["artifactSha256"],
            "requestId": f"request-{source_id}",
            "status": "complete",
            "responsePath": f"responses/{source_id}.json",
            "responseSha256": sha256_file(response_path),
        })
    write_json(run / "manifest.json", {
        "baselineVersion": "1.0.0",
        "runId": "fixture-run",
        "responsesFrozen": True,
        "identity": {
            "registrySha256": sha256_file(registry),
            "packIdentitySha256": "a" * 64,
            "promptVersion": "1.4.0",
        },
        "sources": entries,
    })
    return pack, registry, run


def test_stratified_fixture_includes_all_priority_cases_and_blinds_packet(tmp_path):
    pack, registry, run = _artifacts(tmp_path)
    fixture_path = tmp_path / "fixture.json"
    packet_path = tmp_path / "packet.json"

    prepare_baseline_review(run, pack, registry, fixture_path, packet_path, max_cases=10)
    fixture = read_json(fixture_path)
    packet = read_json(packet_path)
    packet_text = json.dumps(packet)

    assert fixture["selection"]["selectedCaseCount"] == 10
    assert fixture["selection"]["priorityAvailableCount"] == 8
    assert fixture["selection"]["prioritySelectedCount"] == 8
    assert set(fixture["selection"]["selectedDispositionCounts"]) == {"PUBLISH", "REVIEW", "REJECT"}
    assert all(case["sourceId"] in {"P02", "T02"} for case in fixture["cases"] if case["prioritySource"])
    assert "systemAssessment" not in packet_text
    assert "publicationDisposition" not in packet_text
    assert "CORE_EVIDENCE_UNCERTAIN" not in packet_text
    assert set(packet["labelDefinitions"]) == {
        "ENTAILED",
        "UNSUPPORTED",
        "CONTRADICTED",
        "AMBIGUOUS",
        "BAD_LEARNING_ITEM",
    }
    assert "supplied evidence" in packet["labelDefinitions"]["ENTAILED"]


def test_review_fixture_rejects_incomplete_run_and_response_hash_drift(tmp_path):
    pack, registry, run = _artifacts(tmp_path)
    manifest_path = run / "manifest.json"
    manifest = read_json(manifest_path)
    manifest["responsesFrozen"] = False
    write_json(manifest_path, manifest)

    with pytest.raises(ValueError, match="terminal and frozen"):
        build_review_fixture(run, pack, registry, tmp_path / "fixture.json")

    manifest["responsesFrozen"] = True
    write_json(manifest_path, manifest)
    response = run / "responses" / "P02.json"
    response.write_text(response.read_text(encoding="utf-8") + " ", encoding="utf-8")
    with pytest.raises(ValueError, match="response hash changed"):
        build_review_fixture(run, pack, registry, tmp_path / "fixture.json")


def test_measurement_requires_consensus_and_reports_false_accept_reject(tmp_path):
    pack, registry, run = _artifacts(tmp_path)
    fixture_path = tmp_path / "fixture.json"
    packet_path = tmp_path / "packet.json"
    prepare_baseline_review(run, pack, registry, fixture_path, packet_path, max_cases=10)

    with pytest.raises(ValueError, match="locked gold label"):
        measure_reviewed_fixture(fixture_path, tmp_path / "unreviewed-score.json")

    fixture = read_json(fixture_path)
    packet = read_json(packet_path)
    by_id = {case["caseId"]: case for case in fixture["cases"]}
    published = next(case_id for case_id, case in by_id.items() if case["systemAssessment"]["publicationDisposition"] == "PUBLISH")
    rejected = next(case_id for case_id, case in by_id.items() if case["systemAssessment"]["publicationDisposition"] == "REJECT")
    labels = {
        case_id: (
            "ENTAILED" if case["systemAssessment"]["publicationDisposition"] == "PUBLISH"
            else "AMBIGUOUS" if case["systemAssessment"]["publicationDisposition"] == "REVIEW"
            else "UNSUPPORTED"
        )
        for case_id, case in by_id.items()
    }
    labels[published] = "UNSUPPORTED"
    labels[rejected] = "ENTAILED"
    review_paths = []
    for reviewer_id, role in (("student-1", "medical_student"), ("clinician-1", "clinician")):
        review = json.loads(json.dumps(packet))
        review["reviewerId"] = reviewer_id
        review["reviewerRole"] = role
        for row in review["cases"]:
            row["label"] = labels[row["caseId"]]
        path = tmp_path / f"{reviewer_id}.json"
        write_json(path, review)
        review_paths.append(path)

    reviewed = lock_reviews(fixture_path, review_paths, tmp_path / "reviewed.json")
    output = measure_reviewed_fixture(reviewed, tmp_path / "measurement.json")
    measurement = read_json(output)

    assert measurement["falseAcceptanceCount"] == 1
    assert measurement["falseRejectionCount"] == 1
    assert measurement["samplingScope"] == "selected-stratified-review-sample; not population-weighted"
    assert measurement["falseAcceptanceDenominator"] == measurement["dispositionCounts"]["PUBLISH"]
    assert measurement["falseRejectionDenominator"] == measurement["dispositionCounts"]["REJECT"]
    assert measurement["falseAcceptanceRate"] == round(
        1 / measurement["falseAcceptanceDenominator"], 4
    )
    assert measurement["falseRejectionRate"] == round(
        1 / measurement["falseRejectionDenominator"], 4
    )
    assert measurement["falseAcceptanceSampleRate"] == 0.1
    assert measurement["falseRejectionSampleRate"] == 0.1
    assert published in measurement["falseAcceptanceCaseIds"]
    assert rejected in measurement["falseRejectionCaseIds"]
