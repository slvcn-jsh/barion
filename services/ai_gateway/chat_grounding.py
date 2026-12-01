"""Fail-closed source-strict presentation without unsupported generated claims."""
from __future__ import annotations

from services.source_span import resolve_source_span

from .models import SourceSegment
from .providers.base import BariChatResult

INSUFFICIENT_SUPPORT = "I couldn't find enough support for that in your selected material. Select a source or add relevant evidence."


def verified_source_reply(
    result: BariChatResult, evidence: list[SourceSegment],
) -> tuple[str, list[dict[str, object]], list[str]]:
    """Only display exact, uniquely located provider-selected excerpts.

    Locator mentions and free-form prose never authorize a citation. This is a
    source fidelity check, not an independent claim of medical correctness.
    """
    quotes = result.source_quotes
    by_id = {segment.segmentId: segment for segment in evidence}
    if (result.cannot_answer or not isinstance(quotes, list) or not quotes
            or len(quotes) > 5 or len(by_id) != len(evidence)):
        return INSUFFICIENT_SUPPORT, [], ["insufficient-source-support"]
    citations: list[dict[str, object]] = []
    excerpts: list[str] = []
    for quote in quotes:
        if not isinstance(quote, dict):
            return INSUFFICIENT_SUPPORT, [], ["insufficient-source-support"]
        segment = by_id.get(quote.get("segmentId", ""))
        text = quote.get("text")
        if segment is None or not isinstance(text, str) or not 12 <= len(text) <= 2_000:
            return INSUFFICIENT_SUPPORT, [], ["insufficient-source-support"]
        span = resolve_source_span(segment.text, text)
        if span.status != "exact" or not _complete_excerpt(segment.text, text):
            return INSUFFICIENT_SUPPORT, [], ["insufficient-source-support"]
        citations.append({"segmentId": segment.segmentId, "locator": segment.locator,
                          "sectionPath": segment.sectionPath, "evidenceText": text,
                          "evidenceSpan": span.to_dict()})
        excerpts.append(f"{text}\n({segment.locator})")
    return "Selected source excerpts:\n\n" + "\n\n".join(excerpts), citations, ["source-excerpts-only"]


def _complete_excerpt(source: str, quote: str) -> bool:
    """Reject sentence fragments that can drop a negation or qualification."""
    start = source.find(quote)
    raw_before = source[:start]
    before = raw_before.rstrip(" \t\r")
    after = source[start + len(quote):]
    return (quote == quote.strip()
            and (not raw_before or raw_before[-1].isspace())
            and (not before or before[-1] in ".!?\n")
            and (not after or after.lstrip(" \t\r").startswith("\n")
                 or (quote[-1] in ".!?" and after[0].isspace())))
