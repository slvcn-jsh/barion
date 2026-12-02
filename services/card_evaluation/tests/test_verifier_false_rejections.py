from __future__ import annotations

import pytest
from services.card_evaluation.models import Card, Segment, SourceReference, Claim
from services.card_evaluation.pipeline import evaluate_once, evaluate_production_candidate
from services.card_evaluation.grounding import _contradiction, ground_claims
from services.card_evaluation.normalization import normalize_card
from services.card_evaluation.claims import extract_claims, classify_claim_type, classify_risk
from services.card_evaluation.verification import VerificationCoordinator
from services.source_span import resolve_source_span


def test_window_negation_does_not_falsely_contradict_affirmative_claim():
    """Affirmative claim asserted in source should not be contradicted by a neighboring negation."""
    evidence = (
        "Step 4: Ask whether the other variable is moving in a compensatory direction. "
        "Compensation does not mean the pH is returned entirely to normal."
    )
    card = Card(
        cardId="c-neg-1",
        system="Cardio",
        segmentId="s1",
        locator="Page 1",
        cardType="qa",
        question="What does Step 4 assess?",
        answer="Ask whether the other variable is moving in a compensatory direction.",
        evidenceText=evidence,
    )
    segment = Segment("s1", "Page 1", "Acid-Base", evidence, 0, len(evidence))
    result = evaluate_once(card, [segment])
    policy = result["policy"]
    reasons = policy.reasonCodes
    assert "CONTRADICTED_CORE_CLAIM" not in reasons
    assert "SOURCE_CONTRADICTION" not in reasons
    assert policy.decision in {"PUBLISH", "REVIEW"}


def test_actual_negation_contradiction_remains_blocked():
    """True negation contradiction must still be caught and rejected."""
    evidence = "Drug X does not cause tachycardia in patients."
    card = Card(
        cardId="c-neg-contra",
        system="Pharm",
        segmentId="s1",
        locator="Page 1",
        cardType="qa",
        question="What does Drug X cause?",
        answer="Drug X causes tachycardia in patients.",
        evidenceText=evidence,
    )
    segment = Segment("s1", "Page 1", "Pharm", evidence, 0, len(evidence))
    result = evaluate_once(card, [segment])
    policy = result["policy"]
    assert policy.decision == "REJECT"
    assert "CONTRADICTED_CORE_CLAIM" in policy.reasonCodes or "SOURCE_CONTRADICTION" in policy.reasonCodes


def test_instructional_learning_objective_does_not_reject_grounded_card():
    """Instructional LO like 'State the standard calculation...' must not cause card REJECT."""
    evidence = "anion gap = Na+ - (Cl- + HCO3-)"
    card = Card(
        cardId="c-lo-1",
        system="Renal",
        segmentId="s1",
        locator="Page 1",
        cardType="formula",
        question="What formula represents the serum anion gap?",
        answer="anion gap = Na+ - (Cl- + HCO3-)",
        learningObjective="State the standard calculation for serum anion gap when potassium is omitted.",
        evidenceText=evidence,
    )
    segment = Segment("s1", "Page 1", "Acid-Base", evidence, 0, len(evidence))
    result = evaluate_once(card, [segment])
    policy = result["policy"]
    assert policy.decision != "REJECT"
    assert "UNSUPPORTED_CLAIM" not in policy.reasonCodes


def test_unsupported_core_answer_remains_blocked():
    """Negative control: card with unsupported core claim must remain blocked."""
    evidence = "Bicarbonate is absorbed in the proximal tubule."
    card = Card(
        cardId="c-unsupp-ctrl",
        system="Renal",
        segmentId="s1",
        locator="Page 1",
        cardType="qa",
        question="Where is bicarbonate absorbed?",
        answer="Bicarbonate is synthesized de novo exclusively in the collecting duct.",
        evidenceText=evidence,
    )
    segment = Segment("s1", "Page 1", "Renal", evidence, 0, len(evidence))
    result = evaluate_once(card, [segment])
    policy = result["policy"]
    assert policy.decision in {"REJECT", "REVIEW"}
    assert policy.decision != "PUBLISH"


def test_low_risk_supported_claim_not_held_as_high_risk_unverified():
    """Low risk claim supported by citation should not be held as HIGH_RISK_UNVERIFIED when offline."""
    evidence = "A normal-gap acidosis occurs when bicarbonate is lost and chloride rises to maintain electroneutrality."
    card = Card(
        cardId="c-risk-1",
        system="Renal",
        segmentId="s1",
        locator="Page 1",
        cardType="qa",
        question="What ionic shifts occur in normal-gap acidosis?",
        answer="bicarbonate is lost and chloride rises to maintain electroneutrality.",
        evidenceText=evidence,
    )
    segment = Segment("s1", "Page 1", "Acid-Base", evidence, 0, len(evidence))
    verifier = VerificationCoordinator()
    result = evaluate_once(card, [segment], verifier=verifier)
    policy = result["policy"]
    assert "HIGH_RISK_UNVERIFIED" not in policy.reasonCodes


def test_markdown_asterisks_in_source_resolved_by_source_span():
    """Source with markdown asterisks should resolve evidenceText without asterisks."""
    source = "Key agents: **Fluoride:** shifts the balance toward remineralization and protects teeth."
    evidence = "Fluoride: shifts the balance toward remineralization and protects teeth."
    resolution = resolve_source_span(source, evidence)
    assert resolution.status in {"exact", "normalized"}
    assert resolution.startOffset is not None


def test_medication_timing_not_triggered_by_bare_after():
    """Non-medication biology statement with 'after' should not become medication_timing."""
    claim_type = classify_claim_type(
        "meiosis includes two divisions after one round of DNA replication",
        "core_answer",
        [],
    )
    assert claim_type != "medication_timing"
    risk = classify_risk(
        "meiosis includes two divisions after one round of DNA replication",
        claim_type,
        [],
    )
    assert risk == "low"


def test_numeric_disagreement_remains_blocked():
    """Wrong numeric values must remain blocked."""
    evidence = "The normal arterial pH is 7.35 to 7.45."
    card = Card(
        cardId="c-num-contra",
        system="Renal",
        segmentId="s1",
        locator="Page 1",
        cardType="qa",
        question="What is the normal arterial pH?",
        answer="The normal arterial pH is 7.10 to 7.20.",
        evidenceText=evidence,
    )
    segment = Segment("s1", "Page 1", "Lab", evidence, 0, len(evidence))
    result = evaluate_once(card, [segment])
    policy = result["policy"]
    assert policy.decision == "REJECT"


def test_inequality_synonyms_and_same_polarity_verbs_match_while_opposite_verbs_contradict():
    evidence_threshold = "Metformin is contraindicated when eGFR is below 30 mL/min and when systolic BP is above 140 mmHg."
    seg_threshold = Segment("s1", "Page 2", "Endocrinology", evidence_threshold, 0, len(evidence_threshold))
    res_threshold = evaluate_once(
        Card(
            cardId="c-ineq",
            system="Endo",
            segmentId="s1",
            locator="Page 2",
            cardType="contraindication",
            question="At what eGFR threshold is metformin contraindicated?",
            answer="Metformin is contraindicated when eGFR < 30 mL/min.",
            evidenceText=evidence_threshold,
        ),
        [seg_threshold],
    )
    assert all(g.sourceSupport == "supported_by_citation" for g in res_threshold["grounding"])

    evidence_verb = "Metformin reduces hepatic glucose production."
    seg_verb = Segment("s2", "Page 3", "Endocrinology", evidence_verb, 0, len(evidence_verb))
    same_polarity = evaluate_once(
        Card(
            cardId="c-verb-ok",
            system="Endo",
            segmentId="s2",
            locator="Page 3",
            cardType="mechanism",
            question="How does metformin affect hepatic glucose?",
            answer="Metformin decreases hepatic glucose production.",
            evidenceText=evidence_verb,
        ),
        [seg_verb],
    )
    assert all(g.sourceSupport == "supported_by_citation" for g in same_polarity["grounding"])

    opposite = evaluate_once(
        Card(
            cardId="c-verb-bad",
            system="Endo",
            segmentId="s2",
            locator="Page 3",
            cardType="mechanism",
            question="How does metformin affect hepatic glucose?",
            answer="Metformin increases hepatic glucose production.",
            evidenceText=evidence_verb,
        ),
        [seg_verb],
    )
    assert any(g.sourceSupport == "contradicted" for g in opposite["grounding"])
    assert opposite["policy"].decision == "REJECT"
