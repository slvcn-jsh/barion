from __future__ import annotations

import re

from .models import ClinicalVignetteRequest, GeneratedVignette, VignetteCardInput

_NEGATION_RE = re.compile(r"\b(?:no|not|never|avoid|contraindicated|without)\b", re.I)
_NUMBER_RE = re.compile(r"\b\d+(?:\.\d+)?\b")
_ANSWER_PREFIX_RE = re.compile(r"^answer:\s*", re.I)


def _normalize(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", value.lower()).strip()


def _content_tokens(value: str) -> set[str]:
    return {token for token in _normalize(value).split() if len(token) > 2}


def _clean_answer(answer: str) -> str:
    first_line = answer.strip().splitlines()[0] if answer.strip() else ""
    return _ANSWER_PREFIX_RE.sub("", first_line).strip()


def _is_vignette_grounded(card: VignetteCardInput, vignette: GeneratedVignette) -> bool:
    norm_evidence = _normalize(card.evidenceText)
    norm_quote = _normalize(vignette.evidenceQuote)
    if not norm_quote or norm_quote not in norm_evidence:
        return False

    allowed_numbers = set(_NUMBER_RE.findall(f"{card.evidenceText} {card.prompt} {card.answer}"))
    generated_numbers = set(_NUMBER_RE.findall(f"{vignette.vignetteStem} {vignette.rationale}"))
    if not generated_numbers.issubset(allowed_numbers):
        return False

    clean_card_answer = _clean_answer(card.answer)
    if _NEGATION_RE.search(clean_card_answer) and not _NEGATION_RE.search(vignette.correctAnswer):
        return False

    norm_card_answer = _normalize(clean_card_answer)
    norm_gen_answer = _normalize(vignette.correctAnswer)
    if not norm_gen_answer:
        return False
    if norm_card_answer not in norm_gen_answer and norm_gen_answer not in norm_card_answer:
        expected_tokens = _content_tokens(clean_card_answer)
        actual_tokens = _content_tokens(vignette.correctAnswer)
        if expected_tokens:
            overlap = len(expected_tokens & actual_tokens) / len(expected_tokens)
            if overlap < 0.5:
                return False

    answer_words = norm_card_answer.split()
    if len(answer_words) >= 3 and norm_card_answer in _normalize(vignette.vignetteStem):
        return False

    return True


def validate_clinical_vignettes(
    request: ClinicalVignetteRequest,
    candidates: list[GeneratedVignette],
) -> tuple[list[GeneratedVignette], list[str]]:
    cards_by_id = {card.cardId: card for card in request.cards}
    seen_ids: set[str] = set()
    accepted: list[GeneratedVignette] = []
    accepted_ids: set[str] = set()

    for item in candidates:
        card = cards_by_id.get(item.cardId)
        if card is None or item.cardId in seen_ids:
            continue
        seen_ids.add(item.cardId)
        if not _is_vignette_grounded(card, item):
            continue
        accepted.append(
            item.model_copy(
                update={
                    "locator": card.locator,
                    "sourceTitle": card.sourceTitle,
                }
            )
        )
        accepted_ids.add(item.cardId)

    rejected = [card.cardId for card in request.cards if card.cardId not in accepted_ids]
    return accepted, rejected
