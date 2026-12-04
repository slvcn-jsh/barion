from __future__ import annotations

from services.source_span import resolve_source_span

from .errors import GatewayError
from .models import SourceSegment, StudyGuideOutput


def validate_study_guide_citations(guide: StudyGuideOutput, segments: list[SourceSegment]) -> None:
    """Resolve guide references against supplied text, never a model-invented page.

    Citation integrity is not a clinical truth check or a completeness guarantee.
    Flashcards still require their independent claim and publication evaluation.
    """
    by_id = {segment.segmentId: segment for segment in segments}
    for collection in (guide.outline, guide.quickReference, guide.discussionQuestions):
        if len({item.id for item in collection}) != len(collection):
            raise GatewayError("invalid_provider_response", "Study guide contains duplicate item identifiers.", 502, True)
        for item in collection:
            segment = by_id.get(item.segmentId)
            if segment is None or item.locator != segment.locator:
                raise GatewayError("invalid_provider_response", "Study guide citation does not match supplied source.", 502, True)
            span = resolve_source_span(segment.text, item.evidenceText)
            if span.status not in {"exact", "normalized", "context-disambiguated"}:
                raise GatewayError("invalid_provider_response", "Study guide excerpt could not be resolved uniquely.", 502, True)
