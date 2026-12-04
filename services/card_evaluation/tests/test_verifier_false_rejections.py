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


def test_frequency_decimal_and_short_clinical_entity_do_not_falsely_reject():
    evidence_freq = "Administer 0.5 mg twice daily or 2 times per day."
    seg_freq = Segment("s-freq", "Page 5", "Dosing", evidence_freq, 0, len(evidence_freq))
    res_freq = evaluate_once(
        Card(
            cardId="c-freq",
            system="Pharm",
            segmentId="s-freq",
            locator="Page 5",
            cardType="treatment-reasoning",
            question="What is the dosing frequency?",
            answer="Administer .5 mg 2 times daily.",
            evidenceText=evidence_freq,
        ),
        [seg_freq],
    )
    assert all(g.sourceSupport == "supported_by_citation" for g in res_freq["grounding"])
    assert res_freq["policy"].decision != "REJECT"

    evidence_mi = "Troponin elevation indicates acute MI."
    seg_mi = Segment("s-mi", "Page 6", "Cardio", evidence_mi, 0, len(evidence_mi))
    res_mi = evaluate_once(
        Card(
            cardId="c-mi",
            system="Cardio",
            segmentId="s-mi",
            locator="Page 6",
            cardType="diagnostic-reasoning",
            question="What condition is indicated by troponin elevation?",
            answer="MI",
            evidenceText=evidence_mi,
        ),
        [seg_mi],
    )
    assert "NO_FACTUAL_CORE_CLAIM" not in res_mi["policy"].reasonCodes

    assert classify_claim_type("Exercise lasts 60 minutes daily.", "core_answer", extract_claims(
        normalize_card(Card("c-dur", "Phys", "s1", "Page 1", "definition", "How long?", "60 minutes", "60 minutes"))
    )[0][0].numericValues) == "duration"


def test_concise_multi_sentence_synthesis_within_evidence_passes():
    evidence = "Metformin inhibits hepatic gluconeogenesis. It also increases peripheral insulin sensitivity."
    seg = Segment("s-multi", "Page 2", "Pharmacology", evidence, 0, len(evidence))
    good = evaluate_once(
        Card(
            cardId="c-multi-ok",
            system="Pharm",
            segmentId="s-multi",
            locator="Page 2",
            cardType="mechanism",
            question="How does metformin lower blood glucose?",
            answer="Metformin inhibits hepatic gluconeogenesis and increases peripheral insulin sensitivity.",
            evidenceText=evidence,
        ),
        [seg],
    )
    assert all(g.sourceSupport == "supported_by_citation" for g in good["grounding"])
    assert good["policy"].decision != "REJECT"

    bad = evaluate_once(
        Card(
            cardId="c-multi-bad",
            system="Pharm",
            segmentId="s-multi",
            locator="Page 2",
            cardType="mechanism",
            question="How does metformin affect insulin sensitivity?",
            answer="Metformin decreases peripheral insulin sensitivity.",
            evidenceText=evidence,
        ),
        [seg],
    )
    assert bad["policy"].decision == "REJECT"


def test_general_pharmacology_cards_publish_while_numeric_doses_remain_held():
    """Mechanism/drug cards without numeric doses or lab thresholds should PUBLISH; literal dose cards must still hold REVIEW."""
    mech_evidence = "Beta blockers are medications that reduce cardiac workload and diagnostic chest pain episodes."
    mech_seg = Segment("s-pharm-mech", "Page 2", "Cardiology", mech_evidence, 0, len(mech_evidence))
    verifier = VerificationCoordinator()
    mech_card = Card(
        cardId="c-pharm-mech",
        system="Cardio",
        segmentId="s-pharm-mech",
        locator="Page 2",
        cardType="mechanism",
        question="How do beta blockers improve symptoms in ischemic heart disease?",
        answer="Answer: Beta blockers are medications that reduce cardiac workload.",
        evidenceText=mech_evidence,
    )
    _effective, mech_eval = evaluate_production_candidate(mech_card, [mech_seg], verifier)
    assert mech_eval["publicationDisposition"] == "PUBLISH"
    assert "HIGH_RISK_UNVERIFIED" not in mech_eval["reasonCodes"]

    dose_evidence = "Lithium dose is 300 mg."
    dose_seg = Segment("s-lithium-dose", "Page 3", "Psychiatry", dose_evidence, 0, len(dose_evidence))
    dose_card = Card(
        cardId="c-lithium-dose",
        system="Psych",
        segmentId="s-lithium-dose",
        locator="Page 3",
        cardType="dose",
        question="What is the lithium dose?",
        answer="Answer: Lithium dose is 300 mg.",
        evidenceText=dose_evidence,
    )
    _effective_dose, dose_eval = evaluate_production_candidate(dose_card, [dose_seg], verifier)
    assert dose_eval["publicationDisposition"] == "REVIEW"
    assert "HIGH_RISK_UNVERIFIED" in dose_eval["reasonCodes"]


def test_clinical_anatomical_synonym_pairs_ground_without_false_rejection():
    evidence = "ACE inhibitors decrease renal efferent arteriolar tone and lower intraglomerular pressure."
    seg = Segment("s-renal", "Page 4", "Pharmacology", evidence, 0, len(evidence))
    card = Card(
        cardId="c-renal-syn",
        system="Renal",
        segmentId="s-renal",
        locator="Page 4",
        cardType="mechanism",
        question="How do ACE inhibitors affect kidney hemodynamics?",
        answer="Answer: ACE inhibitors decrease kidney efferent arteriolar tone.",
        evidenceText=evidence,
    )
    result = evaluate_once(card, [seg])
    assert all(item.sourceSupport == "supported_by_citation" for item in result["grounding"])
    assert result["policy"].decision == "PUBLISH"


def test_telegraphic_nursing_shorthand_arrows_and_abbreviations_publish():
    evidence = "POSITIVE Signs (cause: ↑DOPAMINE). EATING DISORDERS: ↓ SEROTONIN AND NOREPINEPHRINE. BIPOLAR D/O: Flight of ideas."
    seg = Segment("s-psych", "Page 2", "Psychiatric", evidence, 0, len(evidence))
    card = Card(
        cardId="c-psych-arrow",
        system="Psych",
        segmentId="s-psych",
        locator="Page 2",
        cardType="mechanism",
        question="What neurotransmitter imbalance causes positive signs in schizophrenia?",
        answer="Answer: Increased dopamine causes positive signs.",
        evidenceText="POSITIVE Signs (cause: ↑DOPAMINE).",
    )
    result = evaluate_once(card, [seg])
    assert all(item.sourceSupport == "supported_by_citation" for item in result["grounding"])
    assert result["policy"].decision == "PUBLISH"

    eating_card = Card(
        cardId="c-eating-arrow",
        system="Psych",
        segmentId="s-psych",
        locator="Page 2",
        cardType="mechanism",
        question="Which neurotransmitters are decreased in eating disorders?",
        answer="Answer: Eating disorders involve decreased serotonin and norepinephrine.",
        evidenceText="EATING DISORDERS: ↓ SEROTONIN AND NOREPINEPHRINE.",
    )
    eating_result = evaluate_once(eating_card, [seg])
    assert all(item.sourceSupport == "supported_by_citation" for item in eating_result["grounding"])
    assert eating_result["policy"].decision == "PUBLISH"


@pytest.mark.parametrize(
    ("evidence", "answer", "expected"),
    [
        ("Pt w/o nausea.", "The patient has nausea.", "REJECT"),
        ("Pt w/o nausea.", "The patient is without nausea.", "PUBLISH"),
        ("Pt w/ nausea.", "The patient is without nausea.", "REJECT"),
        ("Dopamine → schizophrenia.", "Schizophrenia causes dopamine.", "REVIEW"),
        ("Dopamine → schizophrenia.", "Dopamine causes schizophrenia.", "REVIEW"),
        ("↑Dopamine activity causes positive symptoms.", "Decreased dopamine activity causes positive symptoms.", "REJECT"),
        ("↓Dopamine activity causes negative symptoms.", "Increased dopamine activity causes negative symptoms.", "REJECT"),
    ],
)
def test_clinical_shorthand_preserves_negation_polarity_and_ambiguous_arrows(evidence, answer, expected):
    segment = Segment("s-shorthand", "Page 1", "Psychiatry", evidence, 0, len(evidence))
    card = Card(
        cardId="c-shorthand",
        system="Psych",
        segmentId=segment.segmentId,
        locator=segment.locator,
        cardType="qa",
        question="Which finding is documented?",
        answer=answer,
        evidenceText=evidence,
    )
    effective, evaluation = evaluate_production_candidate(card, [segment], VerificationCoordinator())
    assert evaluation["publicationDisposition"] == expected
    assert effective.evidenceText == evidence
    if expected == "PUBLISH":
        result = evaluate_once(card, [segment])
        for grounding in result["grounding"]:
            for span in grounding.citationSpans:
                assert segment.text[span.startOffset:span.endOffset] == span.text
                assert span.text == evidence
