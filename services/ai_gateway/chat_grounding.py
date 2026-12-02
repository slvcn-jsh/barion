"""Fail-closed source-strict presentation without unsupported generated claims."""
from __future__ import annotations

import re

from services.source_span import resolve_source_span, slice_utf16, utf16_length

from .models import SourceSegment
from .providers.base import BariChatResult

INSUFFICIENT_SUPPORT = "I couldn't find enough support for that in your selected material. Select a source or add relevant evidence."

_ALLOWED_SPAN_STATUSES = frozenset({"exact", "normalized"})
_BULLET_MARKER_RE = re.compile(r"(?:^|\n)[ \t]*(?:[-•*–—·▪▸]|\(?\d{1,3}[.)]|\(?[A-Za-z][.)])$")
_HEADING_COLON_RE = re.compile(r"(?:^|\n)([^.\n!?:]{1,50}):$")
_CLOSING_SENTENCE_END_RE = re.compile(r"[.!?][\"')\]”’]$")
_LEADING_RISK_KEYWORD_RE = re.compile(
    r"\b(?:not|never|no|avoid|without|except|unless|contraindicated|do not|does not|only)\b",
    re.I,
)
_INLINE_DELIMITER_RE = re.compile(r"^[ \t]*[•▪▸|][ \t]+")


def verified_source_reply(
    result: BariChatResult, evidence: list[SourceSegment],
) -> tuple[str, list[dict[str, object]], list[str]]:
    """Only display verified complete excerpts located in supplied segments.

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
        if span.status not in _ALLOWED_SPAN_STATUSES or span.startOffset is None or span.endOffset is None:
            return INSUFFICIENT_SUPPORT, [], ["insufficient-source-support"]
        canonical = slice_utf16(segment.text, span.startOffset, span.endOffset)
        if not isinstance(canonical, str):
            return INSUFFICIENT_SUPPORT, [], ["insufficient-source-support"]
        canonical = canonical.strip()
        if not 12 <= len(canonical) <= 2_000:
            return INSUFFICIENT_SUPPORT, [], ["insufficient-source-support"]
        if not _complete_span_excerpt(segment.text, span.startOffset, span.endOffset, canonical):
            return INSUFFICIENT_SUPPORT, [], ["insufficient-source-support"]
        citations.append({
            "segmentId": segment.segmentId,
            "locator": segment.locator,
            "sectionPath": segment.sectionPath,
            "evidenceText": canonical,
            "evidenceSpan": span.to_dict(),
        })
        excerpts.append(f"{canonical}\n({segment.locator})")
    return "Selected source excerpts:\n\n" + "\n\n".join(excerpts), citations, ["source-excerpts-only"]


def _complete_span_excerpt(source: str, start_u16: int, end_u16: int, canonical: str) -> bool:
    """Reject mid-sentence/mid-number fragments that can drop negation or qualification."""
    raw_excerpt = slice_utf16(source, start_u16, end_u16)
    if raw_excerpt is None or raw_excerpt != raw_excerpt.strip():
        return False

    raw_before = slice_utf16(source, 0, start_u16) or ""
    after = slice_utf16(source, end_u16, utf16_length(source)) or ""

    if raw_before:
        if not raw_before[-1].isspace():
            return False
        before = raw_before.rstrip(" \t\r")
        if before:
            sentence_boundary = before[-1] in ".!?\n" or bool(_CLOSING_SENTENCE_END_RE.search(before))
            bullet_boundary = bool(_BULLET_MARKER_RE.search(before))
            heading_match = _HEADING_COLON_RE.search(before)
            heading_boundary = bool(heading_match and not _LEADING_RISK_KEYWORD_RE.search(heading_match.group(1)))
            if not (sentence_boundary or bullet_boundary or heading_boundary):
                return False

    if after:
        if after.lstrip(" \t\r").startswith("\n"):
            return True
        if canonical[-1] in ".!?" and after[0].isspace():
            return True
        if _INLINE_DELIMITER_RE.match(after):
            return True
        return False

    return True
