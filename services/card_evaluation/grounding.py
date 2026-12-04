from __future__ import annotations

import re
from collections import Counter

from services.source_span import resolve_source_span

from .models import Claim, EvidenceSpan, GroundingResult, NormalizedCard, NumericValue, Segment
from .text import STOP, stem_token, tokens

GROUNDING_VERSION = "1.4.1"
_NEGATION = re.compile(r"\b(no|not|never|without|cannot|can't|does not|is not)\b", re.I)
_EXAMPLE_NEGATION = re.compile(r"\b(?:decides?|chose|chooses?)\s+not\s+to\b|\bno\s+memory\b", re.I)
_NON_PREDICATE_NEGATION = re.compile(r"\bnot\s+using\b", re.I)
_PROHIBITION = re.compile(r"\b(?:avoid(?:ed)?|contraindicated|do not|does not|must not|should not|not recommended)\b", re.I)
_CLINICAL_LIST_CARD_TYPES = {"contraindication", "risk-factor"}
_ANTONYMS = (("increase", "decrease"), ("increases", "decreases"), ("increases", "reduces"), ("high", "low"),
             ("start", "stop"), ("reversible", "irreversible"),
             ("normal", "abnormal"), ("safe", "unsafe"))
_RESOLVED = {"exact", "normalized", "context-disambiguated"}


def ground_claims(card: NormalizedCard, claims: list[Claim], segments: list[Segment]) -> list[GroundingResult]:
    by_id = {segment.segmentId: segment for segment in segments}
    references = card.sourceReferences
    cited_text = "\n".join(reference.evidenceText for reference in references if reference.evidenceText)
    referenced = [by_id[reference.segmentId] for reference in references if reference.segmentId in by_id]
    resolutions = [
        resolve_source_span(
            by_id[reference.segmentId].text, reference.evidenceText,
            expected_source_text_sha256=reference.sourceTextSha256 or None,
        )
        for reference in references
        if reference.evidenceText and reference.segmentId in by_id
    ]
    citation_valid = bool(cited_text and referenced and resolutions and all(item.status in _RESOLVED for item in resolutions))
    single_referenced = referenced[0] if len(referenced) == 1 else None
    referenced_ids = {item.segmentId for item in referenced}
    document_segments = [item for item in segments if item.segmentId not in referenced_ids]

    results: list[GroundingResult] = []
    for claim in claims:
        citation = _assess(
            claim, cited_text, single_referenced, "citation", card.cardType,
        )
        segment = _assess_many(claim, referenced, "segment", card.cardType)
        document = _assess_many(
            claim, document_segments, "document", card.cardType,
        )
        citation_status = _citation_status(card, claim, cited_text, citation_valid, citation, segment, resolutions)
        support, fidelity, contradictions, confidence = _resolve(
            citation, segment, document, bool(references), bool(referenced), citation_valid,
        )
        results.append(GroundingResult(
            claimId=claim.claimId, sourceSupport=support, sourceFidelity=fidelity,
            citationStatus=citation_status, citationSpans=tuple(citation[1]),
            segmentSpans=tuple(segment[1]), documentSpans=tuple(document[1]),
            contradictionEvidence=tuple(contradictions), confidence=confidence,
            diagnostic={"lexicalUnsupportedTokens": _unsupported_tokens(claim.claimText, cited_text)},
            groundingVersion=GROUNDING_VERSION,
        ))
    return results


def _resolve(citation, segment, document, has_reference: bool, segment_found: bool, citation_valid: bool):
    assessments = (("supported_by_citation", citation), ("supported_by_segment", segment),
                   ("supported_elsewhere_in_source", document))
    if citation[0] == "supported":
        contradictions = [
            text for _name, value in assessments for text in value[2]
            if _name == "supported_by_citation" or text.startswith("Relation conflict")
        ]
        if contradictions:
            return "contradicted", "contradicted_by_source", contradictions, 1.0
        return "supported_by_citation", "fully_grounded", (), citation[3]
    contradictions = [text for _name, value in assessments for text in value[2]]
    if contradictions: return "contradicted", "contradicted_by_source", contradictions, 1.0
    for support, assessment in assessments:
        if assessment[0] == "supported":
            fidelity = "fully_grounded" if support == "supported_by_citation" else "partially_grounded"
            return support, fidelity, (), assessment[3]
    if has_reference and not segment_found: return "uncertain", "source_not_found", (), None
    if has_reference and not citation_valid: return "uncertain", "insufficient_evidence", (), None
    if any(value[0] == "uncertain" for _name, value in assessments): return "uncertain", "uncertain", (), None
    return "unsupported", "unsupported", (), 1.0


def _citation_status(card: NormalizedCard, claim: Claim, cited_text: str, valid: bool, citation, segment, resolutions):
    if not card.sourceReferences or not cited_text: return "missing"
    if any(item.status == "stale-source" for item in resolutions): return "stale"
    if not valid: return "wrong_segment"
    if citation[0] == "supported":
        if len(cited_text) > max(800, len(claim.claimText) * 12): return "overbroad"
        return "exact" if _normalized(claim.claimText) in _normalized(cited_text) else "sufficient"
    if segment[0] == "supported": return "partial"
    if citation[0] in {"uncertain", "contradicted"}: return "uncertain"
    return "partial" if _entity_overlap(claim.claimText, cited_text) else "uncertain"


def _assess_many(claim: Claim, segments: list[Segment], tier: str, card_type: str = ""):
    best = ("unsupported", [], [], 0.0)
    supported = None
    contradictions: list[str] = []
    for segment in segments:
        assessment = _assess(claim, segment.text, segment, tier, card_type)
        if assessment[0] == "contradicted":
            contradictions.extend(assessment[2])
            continue
        if assessment[0] == "supported" and (supported is None or assessment[3] > supported[3]):
            supported = assessment
        if assessment[3] > best[3]: best = assessment
    if contradictions:
        return "contradicted", [], contradictions, 1.0
    if supported is not None:
        return supported
    return best


def _assess(
    claim: Claim,
    evidence: str,
    segment: Segment | None = None,
    tier: str = "citation",
    card_type: str = "",
):
    if not evidence.strip(): return "unsupported", [], [], 0.0
    windows = _candidate_windows(evidence)
    best_tuple = max(
        (
            (
                _support_score(claim.claimText, window),
                1 if _negation_agrees(claim, window, card_type) else 0,
                -len(window),
                window,
            )
            for window in windows
        ),
        default=(0.0, 0, 0, ""),
    )
    best_score, best_window = best_tuple[0], best_tuple[3]
    contradiction = _contradiction(claim, best_window or evidence, tier, card_type)
    if contradiction: return "contradicted", [], [contradiction], 1.0
    numbers_match = _numbers_supported(claim.numericValues, best_window)
    negation_match = _negation_agrees(claim, best_window, card_type)
    relation_match = _relation_agrees(claim.relation, best_window)
    extractive_match = _normalized(claim.claimText) in _normalized(best_window)
    structured_match = (
        (best_score == 1.0 or (best_score >= 0.85 and _entity_overlap(claim.claimText, best_window)))
        and relation_match
        and not claim.extractionAmbiguous
        and len(tokens(claim.claimText)) <= 25
    )
    if (extractive_match or structured_match) and numbers_match and negation_match and relation_match:
        start = evidence.find(best_window)
        base = segment.text.find(evidence) if segment and tier == "citation" else 0
        source_start = max(base, 0) + max(start, 0)
        span = EvidenceSpan(segment.segmentId if segment else "", segment.locator if segment else "",
                            source_start, source_start + len(best_window), best_window, tier)
        return "supported", [span], [], 1.0 if extractive_match else round(best_score, 4)
    if best_score >= 0.6 or (claim.numericValues and _entity_overlap(claim.claimText, evidence) and numbers_match):
        return "uncertain", [], [], round(best_score, 4)
    return "unsupported", [], [], round(best_score, 4)


def _candidate_windows(text: str) -> list[str]:
    lines = [part.strip() for part in re.split(r"(?<=[.!?])\s+|\n+|;\s*", text) if part.strip()]
    windows = lines + [f"{lines[index]} {lines[index + 1]}" for index in range(len(lines) - 1)]
    full = text.strip()
    if full and len(full) <= 650 and full not in windows:
        windows.append(full)
    return windows or [text]


_CANONICAL_POLARITY_STEMS: dict[str, str] = {
    "reduc": "decreas",
    "lower": "decreas",
    "diminish": "decreas",
    "suppres": "decreas",
    "suppress": "decreas",
    "decreas": "decreas",
    "elevat": "increas",
    "rais": "increas",
    "stimulat": "increas",
    "enhanc": "increas",
    "increas": "increas",
    "induc": "caus",
    "trigger": "caus",
    "caus": "caus",
    "contraindicat": "avoid",
    "avoid": "avoid",
    "inhibit": "inhibit",
    "inhibi": "inhibit",
    "block": "inhibit",
    "prevent": "prevent",
    "protect": "prevent",
    "treat": "treat",
    "manag": "treat",
    "manifest": "present",
    "present": "present",
    "renal": "kidney",
    "kidney": "kidney",
    "hepatic": "liver",
    "liver": "liver",
    "cardiac": "heart",
    "heart": "heart",
    "pulmonary": "lung",
    "lung": "lung",
    "vascular": "vessel",
    "vessel": "vessel",
    "contrac": "contract",
    "contract": "contract",
    "absorp": "absorb",
    "absorb": "absorb",
    "secre": "secret",
    "secret": "secret",
    "excret": "eliminat",
    "eliminat": "eliminat",
    "synthes": "produc",
    "produc": "produc",
    "toxicit": "toxic",
    "toxic": "toxic",
    "deficien": "defici",
    "defici": "defici",
    "vasodilat": "dilat",
    "dilat": "dilat",
    "vasoconstrict": "constrict",
    "constrict": "constrict",
    "symptom": "sign",
    "sign": "sign",
    "therapy": "treat",
    "intervention": "treat",
    "medication": "drug",
    "drug": "drug",
    "agent": "drug",
    "client": "patient",
    "patient": "patient",
}


_SHORTHAND_REPLACEMENTS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"↑"), " increase "),
    (re.compile(r"↓"), " decrease "),
    # Horizontal arrows can mean sequence, association, or causality. They do
    # not establish a causal relation without explicit supporting source text.
    (re.compile(r"≥"), " at least "),
    (re.compile(r"≤"), " at most "),
    (re.compile(r"\bD/O\b", re.I), " disorder "),
    (re.compile(r"\bw/o\b", re.I), " without "),
    (re.compile(r"(?<!\w)w/(?=\s|$|\w)", re.I), " with "),
    (re.compile(r"\bsx\b", re.I), " symptoms "),
    (re.compile(r"\btx\b", re.I), " treatment "),
    (re.compile(r"\bdx\b", re.I), " diagnosis "),
    (re.compile(r"\bhx\b", re.I), " history "),
    (re.compile(r"\bpts?\b", re.I), " patient "),
)


def _expand_clinical_shorthand(text: str) -> str:
    expanded = text
    for pattern, replacement in _SHORTHAND_REPLACEMENTS:
        expanded = pattern.sub(replacement, expanded)
    return expanded


def _support_stem(token: str) -> str:
    stem = stem_token(token)
    return _CANONICAL_POLARITY_STEMS.get(stem, stem)


def _support_score(claim: str, evidence: str) -> float:
    claim_tokens = [_support_stem(token) for token in tokens(_expand_clinical_shorthand(claim)) if token not in STOP and token not in {"about", "approximately"}]
    evidence_tokens = Counter(_support_stem(token) for token in tokens(_expand_clinical_shorthand(evidence)))
    return sum(evidence_tokens[token] > 0 for token in claim_tokens) / len(claim_tokens) if claim_tokens else 0.0


_UNIT_SURFACE_ALIASES: dict[str, tuple[str, ...]] = {
    "frequency": ("frequency", "timesdaily", "timesperday", "timedaily", "timeperday", "x/day", "daily", "twice", "once"),
    "hour": ("hour", "hours", "hr", "hrs"),
    "minute": ("minute", "minutes", "min", "mins"),
    "day": ("day", "days"),
    "week": ("week", "weeks"),
    "month": ("month", "months"),
    "year": ("year", "years", "y/o"),
}


def _number_in_normalized(value_str: str, normalized: str) -> bool:
    if value_str in normalized:
        return True
    if value_str.startswith("0.") and value_str[1:] in normalized:
        return True
    if value_str.startswith(".") and f"0{value_str}" in normalized:
        return True
    return False


def _unit_in_normalized(unit: str, normalized: str) -> bool:
    if not unit:
        return True
    candidates = _UNIT_SURFACE_ALIASES.get(unit, (unit, unit.replace("hour", "hr")))
    return any(alias in normalized for alias in candidates)


def _numbers_supported(numbers: tuple[NumericValue, ...], evidence: str) -> bool:
    normalized = evidence.lower().replace(" ", "")
    for number in numbers:
        value = f"{number.value:g}"
        if not _number_in_normalized(value, normalized) or not _unit_in_normalized(number.unit, normalized):
            return False
        if number.endValue is not None and not _number_in_normalized(f"{number.endValue:g}", normalized):
            return False
        qualifier = number.qualifier
        lower_evidence = evidence.lower()
        if qualifier in {"<", "less than", "below", "under"} and not any(
            marker in lower_evidence for marker in ("<", "less than", "below", "under")
        ):
            return False
        if qualifier in {">", "more than", "greater than", "above", "exceeds", "over"} and not any(
            marker in lower_evidence for marker in (">", "more than", "greater than", "above", "exceeds", "exceed", "over")
        ):
            return False
        if qualifier in {"<=", "at most", "no more than", "less than or equal"} and not any(
            marker in lower_evidence for marker in ("<=", "≤", "at most", "no more than", "less than or equal", "or less")
        ):
            return False
        if qualifier in {">=", "at least", "no less than", "greater than or equal"} and not any(
            marker in lower_evidence for marker in (">=", "≥", "at least", "no less than", "greater than or equal", "or more")
        ):
            return False
        # Approximation weakens a population percentage range without changing
        # its meaning. Dose and threshold qualifiers remain exacting.
        if (qualifier in {"~", "about", "approximately"}
                and not any(item in lower_evidence for item in ("~", "about", "approximately"))
                and not (number.unit == "%" and number.endValue is not None)):
            return False
    return True


_RELATION_FAMILIES: dict[str, tuple[str, ...]] = {
    "causes": ("caus", "induc", "produc", "trigger", "lead"),
    "cause": ("caus", "induc", "produc", "trigger", "lead"),
    "increases": ("increas", "elevat", "rais", "stimulat", "enhanc"),
    "increase": ("increas", "elevat", "rais", "stimulat", "enhanc"),
    "decreases": ("decreas", "reduc", "lower", "inhibit", "suppress", "diminish"),
    "decrease": ("decreas", "reduc", "lower", "inhibit", "suppress", "diminish"),
    "reduces": ("decreas", "reduc", "lower", "inhibit", "suppress", "diminish"),
    "reduce": ("decreas", "reduc", "lower", "inhibit", "suppress", "diminish"),
    "lowers": ("decreas", "reduc", "lower", "inhibit", "suppress", "diminish"),
    "lower": ("decreas", "reduc", "lower", "inhibit", "suppress", "diminish"),
    "prevents": ("prevent", "block", "inhibit"),
    "prevent": ("prevent", "block", "inhibit"),
    "requires": ("requir",),
    "includes": ("includ",),
    "discontinue": ("discontinu", "stop", "withhold"),
    "wait": ("wait",),
    "avoid": ("avoid", "contraindicat", "do not"),
    "maintain": ("maintain",),
    "monitor": ("monitor",),
}


def _relation_agrees(relation: str, evidence: str) -> bool:
    accepted = _RELATION_FAMILIES.get(relation)
    if not accepted:
        return True
    lower = _expand_clinical_shorthand(evidence).lower()
    return any(stem in lower for stem in accepted)


def _contradiction(claim: Claim, evidence: str, tier: str = "citation", card_type: str = "") -> str:
    lower_claim = _expand_clinical_shorthand(claim.claimText).lower()
    lower_evidence = _expand_clinical_shorthand(evidence).lower()
    if not evidence or not _entity_overlap(lower_claim, lower_evidence): return ""
    if tier in {"segment", "document"} and not _strong_subject_agreement(claim, lower_evidence): return ""
    claim_negated = _has_relevant_negation(lower_claim)
    evidence_negated = _has_relevant_negation(lower_evidence)
    if (claim_negated != evidence_negated
            and not _clinical_prohibition_support(claim, lower_evidence, card_type)
            and _support_score(lower_claim, lower_evidence) >= 0.45):
        clauses = [part.strip() for part in re.split(r"(?<=[.!?])\s+|\n+|;\s*|\s+(?:but|however|whereas|while)\s+", lower_evidence) if part.strip()] or [lower_evidence]
        has_agreeing_clause = any(
            _has_relevant_negation(c) == claim_negated
            and (_normalized(lower_claim) in _normalized(c) or _support_score(lower_claim, c) >= 0.45)
            for c in clauses
        )
        if not has_agreeing_clause:
            return f"Negation mismatch: claim={claim.claimText!r}; source={evidence[:240]!r}"
    claim_words = {_support_stem(token) for token in tokens(lower_claim)}
    evidence_words = {_support_stem(token) for token in tokens(lower_evidence)}
    for left, right in _ANTONYMS:
        left, right = _support_stem(left), _support_stem(right)
        claim_side = left if left in claim_words else (right if right in claim_words else "")
        evidence_side = left if left in evidence_words else (right if right in evidence_words else "")
        if claim_side and evidence_side and claim_side != evidence_side and not ({left, right} <= evidence_words):
            return f"Relation conflict: claim={claim.claimText!r}; source={evidence[:240]!r}"
    source_numbers = re.findall(r"\d+(?:\.\d+)?", evidence)
    if claim.numericValues and source_numbers and not _numbers_supported(claim.numericValues, evidence) and _support_score(lower_claim, lower_evidence) >= 0.45:
        return f"Numeric disagreement: claim={claim.claimText!r}; source={evidence[:240]!r}"
    return ""


def _negation_agrees(claim: Claim, evidence: str, card_type: str) -> bool:
    claim_negated = _has_relevant_negation(claim.claimText)
    evidence_negated = _has_relevant_negation(evidence)
    if claim_negated == evidence_negated or _clinical_prohibition_support(claim, evidence, card_type):
        return True
    clauses = [part.strip() for part in re.split(r"(?<=[.!?])\s+|\n+|;\s*|\s+(?:but|however|whereas|while)\s+", evidence) if part.strip()] or [evidence]
    return any(
        _has_relevant_negation(c) == claim_negated
        and (_normalized(claim.claimText) in _normalized(c) or _support_score(claim.claimText, c) >= 0.45)
        for c in clauses
    )


def _has_relevant_negation(text: str) -> bool:
    normalized = _NON_PREDICATE_NEGATION.sub("using", _expand_clinical_shorthand(text))
    return bool(_NEGATION.search(normalized)) and not bool(_EXAMPLE_NEGATION.search(normalized))


def _clinical_prohibition_support(claim: Claim, evidence: str, card_type: str) -> bool:
    if card_type not in _CLINICAL_LIST_CARD_TYPES or claim.location != "core_answer":
        return False
    if not _PROHIBITION.search(evidence):
        return False
    claim_tokens = {token for token in tokens(claim.claimText) if token not in STOP}
    evidence_tokens = set(tokens(evidence))
    return bool(claim_tokens) and claim_tokens.issubset(evidence_tokens)


def _strong_subject_agreement(claim: Claim, evidence: str) -> bool:
    subject_tokens = {token for token in tokens(claim.subject) if token not in STOP}
    if not subject_tokens:
        return False
    evidence_tokens = set(tokens(evidence))
    if not subject_tokens.issubset(evidence_tokens):
        return False
    shared_context = ({token for token in tokens(claim.claimText) if token not in STOP} & evidence_tokens) - subject_tokens
    return bool(shared_context)


def _entity_overlap(left: str, right: str) -> bool:
    return bool({token for token in tokens(left) if len(token) > 4} & set(tokens(right)))


def _unsupported_tokens(claim: str, evidence: str) -> list[str]:
    return sorted(set(tokens(claim)) - set(tokens(evidence)))


def _normalized(text: str) -> str:
    return " ".join(re.findall(r"[a-z0-9.]+", text.lower()))
