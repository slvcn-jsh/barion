from __future__ import annotations

import json
from pathlib import Path

import pytest

from services.card_benchmark.authorized_pack_baseline import run_generation, score_generation
from services.card_benchmark.authorized_source_registry import extract_registered_text
from services.card_benchmark.io_utils import sha256_file, sha256_text, write_json


def _fixture(tmp_path: Path) -> tuple[Path, Path]:
    pack = tmp_path / "pack"
    source = pack / "inputs" / "text" / "T01.txt"
    source.parent.mkdir(parents=True)
    source.write_text(
        "Estrogen supports endometrial proliferation. "
        "Progesterone supports secretory endometrial change after ovulation. " * 3,
        encoding="utf-8",
    )
    extracted, page_count = extract_registered_text(source)
    registry = tmp_path / "registry.json"
    write_json(registry, {
        "registryVersion": "1.0.0",
        "packReference": "fixture-pack",
        "packIdentitySha256": "a" * 64,
        "sourceCount": 1,
        "invariants": {"rawContentIncluded": False},
        "sources": [{
            "sourceId": "T01",
            "relativePath": "inputs/text/T01.txt",
            "format": "TXT",
            "artifactSha256": sha256_file(source),
            "extractedTextSha256": sha256_text(extracted),
            "extractedCharacterCount": len(extracted),
            "pageCount": page_count,
        }],
    })
    evaluation = pack / "evaluation"
    evaluation.mkdir()
    (evaluation / "gold_standard.json").write_text("not valid json", encoding="utf-8")
    return pack, registry


def _fake_generator(calls: list[str]):
    def generate(request, output):
        calls.append(request.requestId)
        segment = json.loads(request.userPrompt)["segments"][0]
        payload = {
            "requestId": request.requestId,
            "provider": "fixture",
            "model": request.model,
            "usage": {"inputTokens": 100, "outputTokens": 50},
            "output": {"candidates": [{
                "segmentId": segment["segmentId"],
                "cardType": "mechanism",
                "learningObjective": "Recall estrogen's endometrial effect.",
                "question": "What endometrial effect does estrogen support?",
                "answer": "Answer: Estrogen supports endometrial proliferation.",
                "evidenceText": "Estrogen supports endometrial proliferation.",
                "evaluation": {
                    "publicationDisposition": "PUBLISH",
                    "reasonCodes": [],
                },
            }]},
        }
        write_json(output, payload)
        return [], payload
    return generate


def test_generation_is_explicit_first_pass_resumable_and_does_not_read_gold(tmp_path):
    pack, registry = _fixture(tmp_path)
    calls: list[str] = []

    run = run_generation(
        pack,
        registry,
        tmp_path / "runs",
        allow_remote=True,
        generate_fn=_fake_generator(calls),
        model="fixture-model",
    )
    manifest = json.loads((run / "manifest.json").read_text(encoding="utf-8"))

    assert len(calls) == 1
    assert manifest["responsesFrozen"] is True
    assert manifest["completionStatus"] == "complete"
    assert manifest["generationIsolation"]["hiddenEvaluationDataRead"] is False
    assert manifest["sources"][0]["targetCandidates"] >= 1
    assert manifest["sources"][0]["maxCandidates"] == 18
    completed_at = manifest["completedAt"]

    run_generation(
        pack,
        registry,
        tmp_path / "runs",
        allow_remote=True,
        generate_fn=_fake_generator(calls),
        model="fixture-model",
    )
    assert len(calls) == 1
    resumed = json.loads((run / "manifest.json").read_text(encoding="utf-8"))
    assert resumed["completedAt"] == completed_at


def test_generation_requires_explicit_remote_authorization(tmp_path):
    pack, registry = _fixture(tmp_path)

    with pytest.raises(ValueError, match="explicit allow_remote"):
        run_generation(pack, registry, tmp_path / "runs", allow_remote=False, model="fixture-model")


def test_score_reads_hidden_gold_only_after_responses_are_frozen(tmp_path):
    pack, registry = _fixture(tmp_path)
    run = run_generation(
        pack,
        registry,
        tmp_path / "runs",
        allow_remote=True,
        generate_fn=_fake_generator([]),
        model="fixture-model",
    )
    write_json(pack / "evaluation" / "gold_standard.json", {
        "T01": {
            "title": "Fixture",
            "concepts": [["T01-C01", "Estrogen supports endometrial proliferation."]],
            "traps": ["Do not invent outside facts."],
        },
    })

    output = score_generation(run, pack, tmp_path / "score.json")
    score = json.loads(output.read_text(encoding="utf-8"))

    assert score["successfulSourceCount"] == 1
    assert score["goldConceptRecallDiagnostic"] == 1.0
    assert score["interpretation"]["medicalAccuracyScoreProduced"] is False
    assert score["sources"][0]["publicationDispositions"] == {"PUBLISH": 1}
    assert score["publicationDispositions"] == {"PUBLISH": 1}
    assert score["latencyP50Ms"] is not None
    assert score["inputTokens"] == 100

    manifest_path = run / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["responsesFrozen"] = False
    write_json(manifest_path, manifest)
    with pytest.raises(ValueError, match="terminal and frozen"):
        score_generation(run, pack, tmp_path / "second-score.json")
