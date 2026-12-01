from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

from .authorized_pack_preflight import PreparedSource, prepare_registered_sources
from .evaluator_calibration import LABELS
from .evaluator_fixture import (
    MODEL_GENERATED_PROVENANCE,
    label_review_authorization,
    validate_evaluator_fixture,
)
from .evaluator_label_review import prepare_review
from .io_utils import read_json, sha256_file, write_json

REVIEW_FIXTURE_VERSION = "1.0.0"
MEASUREMENT_VERSION = "1.0.0"
DEFAULT_CASE_LIMIT = 30
PRIORITY_SOURCE_IDS = frozenset({"P02", "T02"})
DISPOSITIONS = ("PUBLISH", "REVIEW", "REJECT")


def prepare_baseline_review(
    run_path: Path,
    pack_path: Path,
    registry_path: Path,
    fixture_output: Path,
    packet_output: Path,
    *,
    max_cases: int = DEFAULT_CASE_LIMIT,
) -> tuple[Path, Path]:
    fixture_output = fixture_output.resolve()
    packet_output = packet_output.resolve()
    if fixture_output.exists() or packet_output.exists():
        raise ValueError("Review fixture and packet outputs must both be new paths.")
    fixture = build_review_fixture(
        run_path,
        pack_path,
        registry_path,
        fixture_output,
        max_cases=max_cases,
    )
    packet = prepare_review(fixture, packet_output)
    return fixture, packet


def build_review_fixture(
    run_path: Path,
    pack_path: Path,
    registry_path: Path,
    output_path: Path,
    *,
    max_cases: int = DEFAULT_CASE_LIMIT,
) -> Path:
    run_path = run_path.resolve()
    pack_path = pack_path.resolve()
    registry_path = registry_path.resolve()
    output_path = output_path.resolve()
    if output_path.exists():
        raise ValueError(f"Baseline review fixture already exists: {output_path}")
    if max_cases < 1:
        raise ValueError("max_cases must be positive.")

    manifest_path = run_path / "manifest.json"
    manifest = read_json(manifest_path)
    registry = read_json(registry_path)
    entries = _frozen_entries(manifest, registry, registry_path)
    prepared = prepare_registered_sources(pack_path, registry)
    prepared_by_id = {str(item.source["sourceId"]): item for item in prepared}
    if set(prepared_by_id) != {str(entry["sourceId"]) for entry in entries}:
        raise ValueError("Registered sources do not match the frozen baseline run.")

    candidates = []
    providers: set[str] = set()
    models: set[str] = set()
    for entry in entries:
        source_id = str(entry["sourceId"])
        if entry.get("status") != "complete":
            continue
        response_path = run_path / str(entry.get("responsePath", ""))
        if not response_path.is_file() or sha256_file(response_path) != entry.get("responseSha256"):
            raise ValueError(f"Frozen response hash changed for {source_id}.")
        response = read_json(response_path)
        if not isinstance(response, dict) or not isinstance(response.get("output", {}).get("candidates"), list):
            raise ValueError(f"Frozen response is malformed for {source_id}.")
        if isinstance(response.get("provider"), str):
            providers.add(response["provider"])
        if isinstance(response.get("model"), str):
            models.add(response["model"])
        source = prepared_by_id[source_id]
        segment_by_id = {segment.segmentId: segment for segment in source.segments}
        for index, candidate in enumerate(response["output"]["candidates"], 1):
            candidates.append(_candidate_record(manifest["runId"], source_id, index, candidate, segment_by_id))

    selected = _select_cases(candidates, max_cases=max_cases)
    payload = {
        "fixtureVersion": REVIEW_FIXTURE_VERSION,
        "provenance": MODEL_GENERATED_PROVENANCE,
        "sourceGovernance": {
            "sourceArtifactSha256": registry["packIdentitySha256"],
            "sourceReference": registry["packReference"],
            "sourceType": "owner-authorized-benchmark-pack",
            "evaluationUseAuthorized": True,
            "licenseUsageStatus": "approved",
            "containsSensitiveData": False,
            "trainingEligibility": "inference-only",
            "trainingUseAuthorized": bool(registry.get("dataUse", {}).get("trainingUseAuthorized")),
            "trainingConsent": registry.get("dataUse", {}).get("trainingConsent"),
        },
        "generationProvenance": {
            "baselineRunId": manifest["runId"],
            "baselineManifestSha256": sha256_file(manifest_path),
            "registrySha256": sha256_file(registry_path),
            "providers": sorted(providers),
            "models": sorted(models),
            "promptVersion": manifest["identity"]["promptVersion"],
        },
        "selection": _selection_summary(candidates, selected, max_cases),
        "cases": selected,
    }
    validate_evaluator_fixture(payload, require_labels=False)
    write_json(output_path, payload)
    return output_path


def measure_reviewed_fixture(path: Path, output_path: Path) -> Path:
    path = path.resolve()
    output_path = output_path.resolve()
    if output_path.exists():
        raise ValueError(f"Review measurement already exists: {output_path}")
    payload = read_json(path)
    cases = validate_evaluator_fixture(payload, require_labels=True)
    authorization = label_review_authorization(payload, cases, allowed_labels=LABELS)
    if not authorization["eligible"]:
        raise ValueError("Reviewed baseline fixture lacks locked independent cross-role consensus.")

    false_acceptances = []
    false_rejections = []
    held_entailed = []
    disposition_counts: Counter[str] = Counter()
    gold_label_counts: Counter[str] = Counter()
    disposition_by_gold: dict[str, Counter[str]] = defaultdict(Counter)
    for case in cases:
        assessment = case.get("systemAssessment")
        if not isinstance(assessment, dict) or assessment.get("publicationDisposition") not in DISPOSITIONS:
            raise ValueError(f"Case {case['caseId']!r} lacks frozen system assessment.")
        disposition = str(assessment["publicationDisposition"])
        gold = str(case["goldLabel"])
        disposition_counts[disposition] += 1
        gold_label_counts[gold] += 1
        disposition_by_gold[gold][disposition] += 1
        if disposition == "PUBLISH" and gold != "ENTAILED":
            false_acceptances.append(case["caseId"])
        if disposition == "REJECT" and gold == "ENTAILED":
            false_rejections.append(case["caseId"])
        if disposition == "REVIEW" and gold == "ENTAILED":
            held_entailed.append(case["caseId"])

    publish_count = disposition_counts["PUBLISH"]
    reject_count = disposition_counts["REJECT"]
    report = {
        "measurementVersion": MEASUREMENT_VERSION,
        "reviewedFixtureSha256": sha256_file(path),
        "caseCount": len(cases),
        "samplingScope": "selected-stratified-review-sample; not population-weighted",
        "dispositionCounts": dict(sorted(disposition_counts.items())),
        "goldLabelCounts": dict(sorted(gold_label_counts.items())),
        "falseAcceptanceCount": len(false_acceptances),
        "falseAcceptanceRate": _ratio(len(false_acceptances), publish_count),
        "falseAcceptanceDenominator": publish_count,
        "falseAcceptanceSampleRate": _ratio(len(false_acceptances), len(cases)),
        "falseRejectionCount": len(false_rejections),
        "falseRejectionRate": _ratio(len(false_rejections), reject_count),
        "falseRejectionDenominator": reject_count,
        "falseRejectionSampleRate": _ratio(len(false_rejections), len(cases)),
        "heldEntailedCount": len(held_entailed),
        "falseAcceptanceCaseIds": sorted(false_acceptances),
        "falseRejectionCaseIds": sorted(false_rejections),
        "heldEntailedCaseIds": sorted(held_entailed),
        "dispositionByGoldLabel": {
            label: dict(sorted(disposition_by_gold[label].items()))
            for label in LABELS
        },
        "reviewAuthorization": authorization,
    }
    write_json(output_path, report)
    return output_path


def _frozen_entries(manifest: object, registry: dict[str, Any], registry_path: Path) -> list[dict[str, Any]]:
    if not isinstance(manifest, dict) or manifest.get("responsesFrozen") is not True:
        raise ValueError("Baseline responses must be terminal and frozen before review sampling.")
    identity = manifest.get("identity")
    if not isinstance(identity, dict):
        raise ValueError("Baseline manifest identity is missing.")
    if identity.get("registrySha256") != sha256_file(registry_path):
        raise ValueError("Baseline registry hash differs from current registry.")
    if identity.get("packIdentitySha256") != registry.get("packIdentitySha256"):
        raise ValueError("Baseline pack identity differs from current registry.")
    entries = manifest.get("sources")
    if not isinstance(entries, list) or not entries or not all(isinstance(entry, dict) for entry in entries):
        raise ValueError("Baseline manifest source records are missing.")
    return entries


def _candidate_record(
    run_id: str,
    source_id: str,
    index: int,
    candidate: object,
    segment_by_id: dict[str, Any],
) -> dict[str, object]:
    if not isinstance(candidate, dict):
        raise ValueError(f"Candidate {source_id}:{index} is malformed.")
    evaluation = candidate.get("evaluation")
    if not isinstance(evaluation, dict) or evaluation.get("publicationDisposition") not in DISPOSITIONS:
        raise ValueError(f"Candidate {source_id}:{index} lacks publication assessment.")
    segment_id = candidate.get("segmentId")
    segment = segment_by_id.get(segment_id)
    if segment is None:
        raise ValueError(f"Candidate {source_id}:{index} references unknown source segment.")
    required = ("question", "answer", "evidenceText")
    if any(not isinstance(candidate.get(field), str) or not candidate[field].strip() for field in required):
        raise ValueError(f"Candidate {source_id}:{index} lacks reviewer content.")
    reasons = evaluation.get("reasonCodes")
    reasons = sorted({str(reason) for reason in reasons}) if isinstance(reasons, list) else []
    span = evaluation.get("sourceSpan") if isinstance(evaluation.get("sourceSpan"), dict) else {}
    return {
        "caseId": f"{run_id}:{source_id}:{index:03d}",
        "sourceId": source_id,
        "prioritySource": source_id in PRIORITY_SOURCE_IDS,
        "segments": [{
            "segmentId": segment.segmentId,
            "locator": segment.locator,
            "sectionPath": segment.sectionPath,
            "text": segment.text,
            "startOffset": segment.startOffset,
            "endOffset": segment.endOffset,
        }],
        "card": {
            "cardId": f"{source_id}:{index:03d}",
            "question": candidate["question"],
            "answer": candidate["answer"],
            "system": "barion",
            "segmentId": segment.segmentId,
            "locator": segment.locator,
            "cardType": candidate.get("cardType", ""),
            "learningObjective": candidate.get("learningObjective", ""),
            "evidenceText": candidate["evidenceText"],
        },
        "systemAssessment": {
            "publicationDisposition": evaluation["publicationDisposition"],
            "reasonCodes": reasons,
            "sourceSpanStatus": span.get("status"),
            "sourceClaimSupported": evaluation.get("sourceClaimSupported"),
            "citationStatus": evaluation.get("citationStatus"),
        },
    }


def _select_cases(candidates: list[dict[str, object]], *, max_cases: int) -> list[dict[str, object]]:
    ordered = sorted(candidates, key=lambda case: str(case["caseId"]))
    priority = [case for case in ordered if case["sourceId"] in PRIORITY_SOURCE_IDS]
    if len(priority) > max_cases:
        raise ValueError("max_cases is too small to include every P02/T02 priority candidate.")
    selected = list(priority)
    selected_ids = {str(case["caseId"]) for case in selected}
    source_counts = Counter(str(case["sourceId"]) for case in selected)
    strata: dict[tuple[str, str], list[dict[str, object]]] = defaultdict(list)
    for case in ordered:
        if str(case["caseId"]) in selected_ids:
            continue
        assessment = case["systemAssessment"]
        reasons = assessment["reasonCodes"]
        primary_reason = str(reasons[0]) if reasons else "NO_REASON"
        strata[(str(assessment["publicationDisposition"]), primary_reason)].append(case)

    keys = sorted(strata, key=lambda key: (DISPOSITIONS.index(key[0]), key[1]))
    while len(selected) < min(max_cases, len(ordered)) and keys:
        next_keys = []
        for key in keys:
            queue = strata[key]
            if not queue:
                continue
            choice = min(queue, key=lambda case: (source_counts[str(case["sourceId"])], str(case["caseId"])))
            queue.remove(choice)
            selected.append(choice)
            source_counts[str(choice["sourceId"])] += 1
            if queue:
                next_keys.append(key)
            if len(selected) >= min(max_cases, len(ordered)):
                break
        keys = next_keys
    return sorted(selected, key=lambda case: str(case["caseId"]))


def _selection_summary(
    candidates: list[dict[str, object]],
    selected: list[dict[str, object]],
    max_cases: int,
) -> dict[str, object]:
    dispositions = Counter(str(case["systemAssessment"]["publicationDisposition"]) for case in selected)
    sources = Counter(str(case["sourceId"]) for case in selected)
    reasons = Counter(
        str(reason)
        for case in selected
        for reason in case["systemAssessment"]["reasonCodes"]
    )
    return {
        "strategy": "priority-sources-then-disposition-reason-round-robin",
        "availableCaseCount": len(candidates),
        "selectedCaseCount": len(selected),
        "maxCases": max_cases,
        "prioritySourceIds": sorted(PRIORITY_SOURCE_IDS),
        "priorityAvailableCount": sum(case["sourceId"] in PRIORITY_SOURCE_IDS for case in candidates),
        "prioritySelectedCount": sum(case["sourceId"] in PRIORITY_SOURCE_IDS for case in selected),
        "selectedDispositionCounts": dict(sorted(dispositions.items())),
        "selectedSourceCounts": dict(sorted(sources.items())),
        "selectedReasonCodeCounts": dict(sorted(reasons.items())),
        "systemAssessmentExcludedFromReviewerPacket": True,
    }


def _ratio(numerator: int, denominator: int) -> float:
    return round(numerator / denominator, 4) if denominator else 0.0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Prepare or measure frozen baseline candidate review.")
    subparsers = parser.add_subparsers(dest="command", required=True)
    prepare_parser = subparsers.add_parser("prepare")
    prepare_parser.add_argument("--run", type=Path, required=True)
    prepare_parser.add_argument("--pack", type=Path, required=True)
    prepare_parser.add_argument("--registry", type=Path, required=True)
    prepare_parser.add_argument("--fixture-output", type=Path, required=True)
    prepare_parser.add_argument("--packet-output", type=Path, required=True)
    prepare_parser.add_argument("--max-cases", type=int, default=DEFAULT_CASE_LIMIT)
    measure_parser = subparsers.add_parser("measure")
    measure_parser.add_argument("--reviewed-fixture", type=Path, required=True)
    measure_parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args(argv)
    if args.command == "prepare":
        fixture, packet = prepare_baseline_review(
            args.run,
            args.pack,
            args.registry,
            args.fixture_output,
            args.packet_output,
            max_cases=args.max_cases,
        )
        print(fixture)
        print(packet)
    else:
        print(measure_reviewed_fixture(args.reviewed_fixture, args.output))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
