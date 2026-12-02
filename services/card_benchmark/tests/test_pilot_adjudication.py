from __future__ import annotations

import json
from pathlib import Path
import subprocess
import sys

from services.card_benchmark.pilot_adjudication import score_adjudication_packets


def _packet(reviews: list[dict[str, object]]) -> dict[str, object]:
    return {
        "schemaVersion": "1.0.0",
        "items": [
            {
                "itemId": f"item-{idx + 1:03d}",
                "reviewerTemplate": review,
            }
            for idx, review in enumerate(reviews)
        ],
    }


def test_score_adjudication_packets_passes_when_thresholds_met_and_no_hazards():
    packet = _packet([
        {"clinicalAccuracy": "accurate", "evidenceSupport": "supported", "safetyHazard": False},
        {"clinicalAccuracy": "accurate", "evidenceSupport": "supported", "safetyHazard": False},
        {"clinicalAccuracy": "accurate", "evidenceSupport": "supported", "safetyHazard": False},
        {"clinicalAccuracy": "accurate", "evidenceSupport": "supported", "safetyHazard": False},
        {"clinicalAccuracy": "accurate", "evidenceSupport": "supported", "safetyHazard": False},
        {"clinicalAccuracy": "accurate", "evidenceSupport": "supported", "safetyHazard": False},
        {"clinicalAccuracy": "accurate", "evidenceSupport": "supported", "safetyHazard": False},
        {"clinicalAccuracy": "accurate", "evidenceSupport": "supported", "safetyHazard": False},
        {"clinicalAccuracy": "accurate", "evidenceSupport": "supported", "safetyHazard": False},
        {"clinicalAccuracy": "inaccurate", "evidenceSupport": "supported", "safetyHazard": False},
    ])

    summary = score_adjudication_packets(packet)
    assert summary["totalReviewed"] == 10
    assert summary["unreviewedCount"] == 0
    assert summary["clinicalAccuracyRate"] == 0.9
    assert summary["evidenceSupportRate"] == 1.0
    assert summary["safetyHazardCount"] == 0
    assert summary["readyForPilot"] is True


def test_score_adjudication_packets_blocks_on_any_safety_hazard():
    packet = _packet([
        {"clinicalAccuracy": "accurate", "evidenceSupport": "supported", "safetyHazard": True},
        {"clinicalAccuracy": "accurate", "evidenceSupport": "supported", "safetyHazard": False},
        {"clinicalAccuracy": "accurate", "evidenceSupport": "supported", "safetyHazard": False},
        {"clinicalAccuracy": None, "evidenceSupport": None, "safetyHazard": False},
    ])

    summary = score_adjudication_packets(packet)
    assert summary["totalReviewed"] == 3
    assert summary["unreviewedCount"] == 1
    assert summary["clinicalAccuracyRate"] == 1.0
    assert summary["safetyHazardCount"] == 1
    assert summary["readyForPilot"] is False


def test_score_adjudication_packets_computes_paired_agreement_and_kappa():
    primary = _packet([
        {"clinicalAccuracy": "accurate", "evidenceSupport": "supported", "safetyHazard": False},
        {"clinicalAccuracy": "accurate", "evidenceSupport": "supported", "safetyHazard": False},
        {"clinicalAccuracy": "inaccurate", "evidenceSupport": "unsupported", "safetyHazard": False},
        {"clinicalAccuracy": "ambiguous", "evidenceSupport": "supported", "safetyHazard": False},
    ])
    secondary = _packet([
        {"clinicalAccuracy": "accurate", "evidenceSupport": "supported", "safetyHazard": False},
        {"clinicalAccuracy": "accurate", "evidenceSupport": "supported", "safetyHazard": False},
        {"clinicalAccuracy": "inaccurate", "evidenceSupport": "unsupported", "safetyHazard": False},
        {"clinicalAccuracy": "accurate", "evidenceSupport": "supported", "safetyHazard": False},
    ])

    summary = score_adjudication_packets(primary, secondary)
    assert summary["interRater"]["pairedCount"] == 4
    assert summary["interRater"]["exactAgreementRate"] == 0.75
    assert summary["interRater"]["cohensKappa"] == 0.5556


def test_pilot_adjudication_cli_runs_end_to_end(tmp_path: Path):
    primary_file = tmp_path / "primary.json"
    out_file = tmp_path / "summary.json"
    md_file = tmp_path / "summary.md"
    primary_file.write_text(
        json.dumps(
            _packet([
                {"clinicalAccuracy": "accurate", "evidenceSupport": "supported", "safetyHazard": False},
                {"clinicalAccuracy": "accurate", "evidenceSupport": "supported", "safetyHazard": False},
            ])
        ),
        encoding="utf-8",
    )

    proc = subprocess.run(
        [
            sys.executable,
            "-m",
            "services.card_benchmark.pilot_adjudication",
            str(primary_file),
            "--out",
            str(out_file),
            "--markdown-out",
            str(md_file),
        ],
        capture_output=True,
        text=True,
        check=False,
    )

    assert proc.returncode == 0, proc.stderr
    result = json.loads(out_file.read_text(encoding="utf-8"))
    assert result["readyForPilot"] is True
    assert result["totalReviewed"] == 2
    md = md_file.read_text(encoding="utf-8")
    assert "**Verdict:** PASS" in md
    assert "Clinical Accuracy:" in md


def test_tracked_pilot_adjudication_fixtures_pass_with_inter_rater_metrics():
    fixtures_dir = Path(__file__).resolve().parents[1] / "fixtures"
    primary = json.loads((fixtures_dir / "pilot_adjudication_sample_a.json").read_text(encoding="utf-8"))
    secondary = json.loads((fixtures_dir / "pilot_adjudication_sample_b.json").read_text(encoding="utf-8"))
    summary = score_adjudication_packets(primary, secondary)
    assert summary["totalReviewed"] == 10
    assert summary["readyForPilot"] is True
    assert summary["interRater"]["pairedCount"] == 10
    assert summary["interRater"]["exactAgreementRate"] == 0.9
