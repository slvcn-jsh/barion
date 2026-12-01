
import pytest
from services.card_evaluation.models import Card, Segment
from services.card_evaluation.pipeline import evaluate_once

@pytest.fixture
def dummy_segment():
    return Segment(
        segmentId="seg-test-1",
        locator="Page 1",
        sectionPath="General",
        text="Benchmark purpose: clean long-form text. Thyroid axis regulates metabolism. Acid-base physiology is normal.",
        startOffset=0,
        endOffset=120,
    )

def test_quality_gate_rejects_benchmark_metadata(dummy_segment):
    card = Card(
        cardId="bad-meta",
        question="Benchmark purpose",
        answer="Answer: clean, well-structured long-form source designed to test hierarchy preservation.",
        learningObjective="Recall benchmark purpose.",
        cardType="definition",
        locator="Page 1",
        segmentId=dummy_segment.segmentId,
        system="barion", evidenceText="Benchmark purpose: clean long-form text.",
    )
    result = evaluate_once(card, [dummy_segment])
    assert result["policy"].decision == "REJECT"
    assert "LOW_EDUCATIONAL_VALUE" in result["policy"].reasonCodes

def test_quality_gate_rejects_url_only_card(dummy_segment):
    card = Card(
        cardId="bad-url",
        question="https",
        answer="Answer: https://www.ncbi.nlm.nih.gov/pmc/articles/PMC1234567/",
        learningObjective="Recall source URL.",
        cardType="definition",
        locator="Page 1",
        segmentId=dummy_segment.segmentId,
        system="barion", evidenceText="https: //www.ncbi.nlm.nih.gov/...",
    )
    result = evaluate_once(card, [dummy_segment])
    assert result["policy"].decision == "REJECT"
    assert "LOW_EDUCATIONAL_VALUE" in result["policy"].reasonCodes

def test_quality_gate_rejects_document_identifier(dummy_segment):
    card = Card(
        cardId="bad-doc-id",
        question="PDF_INPUT",
        answer="Answer: using the SENSES to sabotage the MIND.",
        learningObjective="Recall document title.",
        cardType="definition",
        locator="Page 1",
        segmentId=dummy_segment.segmentId,
        system="barion", evidenceText="PDF_INPUT: using the SENSES to sabotage the MIND.",
    )
    result = evaluate_once(card, [dummy_segment])
    assert result["policy"].decision == "REJECT"
    assert "LOW_EDUCATIONAL_VALUE" in result["policy"].reasonCodes

def test_quality_gate_rejects_heading_only_retrieval_cue(dummy_segment):
    card = Card(
        cardId="bad-heading",
        question="10. Thyroid axis",
        answer="Answer: The thyroid axis regulates basal metabolic rate and cellular protein synthesis.",
        learningObjective="Recall thyroid axis facts.",
        cardType="definition",
        locator="Page 1",
        segmentId=dummy_segment.segmentId,
        system="barion", evidenceText="Thyroid axis regulates metabolism.",
    )
    result = evaluate_once(card, [dummy_segment])
    assert result["policy"].decision == "REJECT"
    assert "LOW_EDUCATIONAL_VALUE" in result["policy"].reasonCodes

def test_quality_gate_rejects_broken_question_grammar(dummy_segment):
    card = Card(
        cardId="bad-grammar",
        question="Does A normal-range pH prove that acid-base?",
        answer="Answer: A normal-range pH does not prove that acid-base physiology is normal.",
        learningObjective="Recall acid-base facts.",
        cardType="diagnostic-reasoning",
        locator="Page 1",
        segmentId=dummy_segment.segmentId,
        system="barion", evidenceText="Acid-base physiology is normal.",
    )
    result = evaluate_once(card, [dummy_segment])
    assert result["policy"].decision == "REJECT"
    assert "LOW_EDUCATIONAL_VALUE" in result["policy"].reasonCodes
