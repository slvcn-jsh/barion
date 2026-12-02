from __future__ import annotations

import argparse
from collections import Counter
import json
from pathlib import Path
import sys
from typing import Any

ACCURACY_VALUES = ("accurate", "inaccurate", "ambiguous")
SUPPORT_VALUES = ("supported", "unsupported", "contradicted")


def _extract_review(item: dict[str, Any]) -> dict[str, Any]:
    review = item.get("review")
    if isinstance(review, dict):
        return review
    template = item.get("reviewerTemplate")
    if isinstance(template, dict):
        return template
    return {}


def _is_reviewed(review: dict[str, Any]) -> bool:
    return (
        review.get("clinicalAccuracy") in ACCURACY_VALUES
        and review.get("evidenceSupport") in SUPPORT_VALUES
    )


def _compute_cohens_kappa(pairs: list[tuple[str, str]]) -> float:
    total = len(pairs)
    if total == 0:
        return 0.0
    observed = sum(1 for left, right in pairs if left == right) / total
    left_counts = Counter(left for left, _ in pairs)
    right_counts = Counter(right for _, right in pairs)
    expected = sum((left_counts[label] / total) * (right_counts[label] / total) for label in ACCURACY_VALUES)
    if expected >= 1.0:
        return 1.0 if observed >= 1.0 else 0.0
    return round((observed - expected) / (1.0 - expected), 4)


def score_adjudication_packets(
    primary_packet: dict[str, Any],
    secondary_packet: dict[str, Any] | None = None,
    *,
    min_accuracy: float = 0.90,
    min_support: float = 0.90,
) -> dict[str, Any]:
    """Score clinical pilot adjudication packets and optional dual-reviewer agreement."""
    raw_items = primary_packet.get("items")
    if not isinstance(raw_items, list):
        raise ValueError("Adjudication packet must contain an 'items' list.")

    reviewed_by_id: dict[str, dict[str, Any]] = {}
    unreviewed_count = 0
    accurate_count = 0
    supported_count = 0
    safety_hazard_count = 0

    for entry in raw_items:
        if not isinstance(entry, dict):
            continue
        item_id = str(entry.get("itemId") or "").strip()
        review = _extract_review(entry)
        if not _is_reviewed(review):
            unreviewed_count += 1
            continue
        if item_id:
            reviewed_by_id[item_id] = review
        if review.get("clinicalAccuracy") == "accurate":
            accurate_count += 1
        if review.get("evidenceSupport") == "supported":
            supported_count += 1
        if bool(review.get("safetyHazard")):
            safety_hazard_count += 1

    total_reviewed = len(reviewed_by_id) if reviewed_by_id else (
        sum(1 for entry in raw_items if isinstance(entry, dict) and _is_reviewed(_extract_review(entry)))
    )
    clinical_accuracy_rate = round(accurate_count / total_reviewed, 4) if total_reviewed else 0.0
    evidence_support_rate = round(supported_count / total_reviewed, 4) if total_reviewed else 0.0

    ready_for_pilot = (
        total_reviewed > 0
        and safety_hazard_count == 0
        and clinical_accuracy_rate >= min_accuracy
        and evidence_support_rate >= min_support
    )

    inter_rater: dict[str, Any] | None = None
    if secondary_packet is not None:
        sec_items = secondary_packet.get("items")
        if not isinstance(sec_items, list):
            raise ValueError("Secondary adjudication packet must contain an 'items' list.")

        accuracy_pairs: list[tuple[str, str]] = []
        exact_matches = 0
        for entry in sec_items:
            if not isinstance(entry, dict):
                continue
            item_id = str(entry.get("itemId") or "").strip()
            if not item_id or item_id not in reviewed_by_id:
                continue
            sec_review = _extract_review(entry)
            if not _is_reviewed(sec_review):
                continue
            pri_review = reviewed_by_id[item_id]
            accuracy_pairs.append((str(pri_review["clinicalAccuracy"]), str(sec_review["clinicalAccuracy"])))
            if (
                pri_review["clinicalAccuracy"] == sec_review["clinicalAccuracy"]
                and pri_review["evidenceSupport"] == sec_review["evidenceSupport"]
                and bool(pri_review.get("safetyHazard")) == bool(sec_review.get("safetyHazard"))
            ):
                exact_matches += 1

        paired_count = len(accuracy_pairs)
        inter_rater = {
            "pairedCount": paired_count,
            "exactAgreementRate": round(exact_matches / paired_count, 4) if paired_count else 0.0,
            "cohensKappa": _compute_cohens_kappa(accuracy_pairs),
        }

    return {
        "schemaVersion": str(primary_packet.get("schemaVersion") or "unknown"),
        "totalItems": len(raw_items),
        "totalReviewed": total_reviewed,
        "unreviewedCount": unreviewed_count,
        "clinicalAccuracyRate": clinical_accuracy_rate,
        "evidenceSupportRate": evidence_support_rate,
        "safetyHazardCount": safety_hazard_count,
        "thresholds": {
            "minAccuracy": min_accuracy,
            "minSupport": min_support,
        },
        "readyForPilot": ready_for_pilot,
        "interRater": inter_rater,
    }


def render_adjudication_markdown(summary: dict[str, Any]) -> str:
    """Format a scored clinical pilot adjudication summary as a Markdown report."""
    verdict = "PASS" if summary.get("readyForPilot") else "HOLD"
    accuracy_pct = f"{float(summary.get('clinicalAccuracyRate', 0.0)) * 100:.1f}%"
    support_pct = f"{float(summary.get('evidenceSupportRate', 0.0)) * 100:.1f}%"
    lines = [
        "# Barion Clinical Pilot Adjudication Summary",
        "",
        f"- **Verdict:** {verdict}",
        f"- **Reviewed Items:** {summary.get('totalReviewed', 0)} / {summary.get('totalItems', 0)} (Unreviewed: {summary.get('unreviewedCount', 0)})",
        f"- **Clinical Accuracy:** {accuracy_pct}",
        f"- **Evidence Support:** {support_pct}",
        f"- **Safety Hazards:** {summary.get('safetyHazardCount', 0)}",
    ]
    inter_rater = summary.get("interRater")
    if isinstance(inter_rater, dict):
        agreement_pct = f"{float(inter_rater.get('exactAgreementRate', 0.0)) * 100:.1f}%"
        lines.append(
            f"- **Inter-Rater Agreement ({inter_rater.get('pairedCount', 0)} pairs):** {agreement_pct} (Cohen's kappa = {inter_rater.get('cohensKappa', 0.0)})"
        )
    return "\n".join(lines) + "\n"


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Score clinical review adjudication packets for pilot readiness.")
    parser.add_argument("primary", type=Path, help="Path to primary clinician adjudication packet JSON.")
    parser.add_argument("--secondary", type=Path, default=None, help="Optional second-reviewer packet JSON.")
    parser.add_argument("--out", type=Path, default=None, help="Optional JSON output path.")
    parser.add_argument("--markdown-out", type=Path, default=None, help="Optional Markdown summary output path.")
    parser.add_argument("--min-accuracy", type=float, default=0.90)
    parser.add_argument("--min-support", type=float, default=0.90)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    primary_packet = json.loads(args.primary.read_text(encoding="utf-8"))
    secondary_packet = json.loads(args.secondary.read_text(encoding="utf-8")) if args.secondary else None
    summary = score_adjudication_packets(
        primary_packet,
        secondary_packet,
        min_accuracy=args.min_accuracy,
        min_support=args.min_support,
    )
    rendered = json.dumps(summary, indent=2)
    if args.out is not None:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(rendered + "\n", encoding="utf-8")
    else:
        print(rendered)
    if args.markdown_out is not None:
        args.markdown_out.parent.mkdir(parents=True, exist_ok=True)
        args.markdown_out.write_text(render_adjudication_markdown(summary), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
