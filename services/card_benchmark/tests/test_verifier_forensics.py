from __future__ import annotations

import json
from pathlib import Path

import pytest

from services.card_benchmark.verifier_forensics import analyze_frozen_fixture


def test_forensics_replay_preserves_provisional_ai_provenance(tmp_path: Path):
    fixture_path = Path(
        "tmp/barion_quizlet_benchmark_v1/review/"
        "native-default-stratified-v1.fixture.json"
    )
    review_path = Path(
        "tmp/barion_quizlet_benchmark_v1/review/"
        "native-default-stratified-v1.ai-expert-provisional-review.json"
    )
    if not fixture_path.is_file() or not review_path.is_file():
        pytest.skip("Local frozen benchmark artifacts are unavailable.")

    output_path = tmp_path / "verifier-forensics.json"
    analyze_frozen_fixture(fixture_path, review_path, output_path)
    payload = json.loads(output_path.read_text(encoding="utf-8"))

    assert payload["reviewerType"] == "AI_EXPERT_PROVISIONAL"
    assert payload["referenceType"] == "AI_EXPERT_PROVISIONAL_LABEL"
    assert payload["humanConsensus"] is False
    assert payload["trainingEligibility"] == "inference-only"
    assert payload["caseCount"] == 30
    assert payload["primaryCaseCount"] == 20
    assert payload["before"]["falseAcceptance"]["count"] == 0
    assert payload["after"]["falseAcceptance"]["count"] == 0
