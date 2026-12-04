from __future__ import annotations

from dataclasses import dataclass
import re

from services.source_span import resolve_source_span

from .errors import GatewayError
from .models import SourceSegment, StudyGuideCitation, StudyGuideCitationIssue, StudyGuideOutput

_VALID_SPAN_STATUSES = {"exact", "normalized", "context-disambiguated"}
_OMISSION_NOTICE = re.compile(
    r"^Partial study guide: \d+ (?:item was|items were) omitted because source citations could not be resolved\.\s*"
)


@dataclass(frozen=True, slots=True)
class StudyGuideSanitizationResult:
    guide: StudyGuideOutput
    citation_issues: tuple[StudyGuideCitationIssue, ...]

    @property
    def omitted_item_count(self) -> int:
        return len(self.citation_issues)


def partial_study_guide_overview(overview: str, omitted_item_count: int) -> str:
    """Add one bounded, persistent omission notice without accumulating prefixes."""
    if omitted_item_count <= 0:
        return overview
    item_text = "item was" if omitted_item_count == 1 else "items were"
    notice = f"Partial study guide: {omitted_item_count} {item_text} omitted because source citations could not be resolved."
    body = _OMISSION_NOTICE.sub("", overview, count=1).strip()
    return f"{notice}\n\n{body[:1500 - len(notice) - 2]}"


def sanitize_study_guide_citations(guide: StudyGuideOutput, segments: list[SourceSegment]) -> StudyGuideSanitizationResult:
    """Keep independently source-resolved items; never repair a fabricated quote."""
    by_id = {segment.segmentId: segment for segment in segments}
    filtered = {}
    issues: list[StudyGuideCitationIssue] = []
    for collection_name in ("outline", "quickReference", "discussionQuestions"):
        accepted = []
        seen = set()
        for index, item in enumerate(getattr(guide, collection_name)):
            reason = "duplicate_id" if item.id in seen else _citation_issue(item, by_id)
            if reason:
                issues.append(StudyGuideCitationIssue(collection=collection_name, index=index, reason=reason))
                continue
            seen.add(item.id)
            accepted.append(item)
        filtered[collection_name] = accepted
    if not filtered["outline"]:
        raise GatewayError(
            "invalid_provider_response", "Study guide has no source-resolved outline sections.", 502, True,
            diagnostics={"omittedItemCount": len(issues), "citationIssues": [issue.model_dump() for issue in issues]},
        )
    filtered["overview"] = partial_study_guide_overview(guide.overview, len(issues))
    sanitized = guide.model_copy(update=filtered)
    # Preserve the strict validator as an invariant on the retained output.
    validate_study_guide_citations(sanitized, segments)
    return StudyGuideSanitizationResult(sanitized, tuple(issues))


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
            reason = _citation_issue(item, by_id)
            if reason in {"unknown_segment", "locator_mismatch"}:
                raise GatewayError("invalid_provider_response", "Study guide citation does not match supplied source.", 502, True)
            if reason:
                raise GatewayError("invalid_provider_response", "Study guide excerpt could not be resolved uniquely.", 502, True)


def _citation_issue(item: StudyGuideCitation, by_id: dict[str, SourceSegment]) -> str | None:
    segment = by_id.get(item.segmentId)
    if segment is None:
        return "unknown_segment"
    if item.locator != segment.locator:
        return "locator_mismatch"
    span = resolve_source_span(segment.text, item.evidenceText)
    if span.status in _VALID_SPAN_STATUSES:
        return None
    return "ambiguous_excerpt" if span.status == "ambiguous" else "unresolved_excerpt"
