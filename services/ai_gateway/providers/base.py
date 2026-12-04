from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Protocol

from ..models import BariChatRequest, CardGenerationRequest, ClinicalVignetteOutput, GeneratedCardOutput, ProviderUsage, StudyGuideCitationIssue, StudyGuideOutput


@dataclass(frozen=True, slots=True)
class ProviderResult:
    request_id: str
    output: GeneratedCardOutput
    usage: ProviderUsage | None
    provider_id: str | None = None
    model_id: str | None = None
    diagnostics: dict[str, Any] | None = None


@dataclass(frozen=True, slots=True)
class BariChatResult:
    request_id: str
    message: str
    usage: ProviderUsage | None
    provider_id: str | None = None
    model_id: str | None = None
    diagnostics: dict[str, Any] | None = None
    source_quotes: list[dict[str, str]] | None = None
    cannot_answer: bool = False


@dataclass(frozen=True, slots=True)
class VignetteResult:
    request_id: str
    output: ClinicalVignetteOutput
    usage: ProviderUsage | None
    provider_id: str | None = None
    model_id: str | None = None
    diagnostics: dict[str, Any] | None = None


@dataclass(frozen=True, slots=True)
class StudyGuideResult:
    request_id: str
    output: StudyGuideOutput
    usage: ProviderUsage | None
    provider_id: str | None = None
    model_id: str | None = None
    diagnostics: dict[str, Any] | None = None
    omitted_item_count: int = 0
    citation_issues: tuple[StudyGuideCitationIssue, ...] = ()


class GenerationProvider(Protocol):
    id: str
    model: str

    async def generate_cards(self, request: CardGenerationRequest) -> ProviderResult: ...
    async def bari_chat(self, request: BariChatRequest, conversation_history: list[dict[str, str]]) -> BariChatResult: ...
