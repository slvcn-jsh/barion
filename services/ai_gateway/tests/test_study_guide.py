from __future__ import annotations

from copy import deepcopy
import asyncio
import json

from fastapi.testclient import TestClient
import httpx
import pytest

from ..errors import GatewayError
from ..main import create_app
from ..models import SourceSegment, StudyGuideOutput, StudyGuideRequest
from ..orchestration import GenerationOrchestrator
from ..providers.base import StudyGuideResult
from ..providers.failover import FailoverGenerationProvider
from ..providers.gemini import GeminiGenerationProvider
from .. import orchestration as gateway_orchestration
from ..study_guide_grounding import partial_study_guide_overview, sanitize_study_guide_citations, validate_study_guide_citations
from .test_gateway import FakeProvider, settings


EVIDENCE = "Delirium has sudden onset and reversible neuronal impairment."
AUTH = {"Authorization": "Bearer test-token"}
REQUEST = {
    "requestId": "guide-test",
    "sourceTitle": "Psychiatric.pdf",
    "segments": [{"segmentId": "s1", "locator": "Page 11", "sectionPath": "Cognition", "text": EVIDENCE}],
}
GUIDE = {
    "title": "Cognitive disorders",
    "overview": "Review of the supplied cognitive disorder notes.",
    "outline": [{
        "id": "outline-1", "title": "Delirium", "bullets": ["Delirium has sudden onset."],
        "emphasis": "clinical", "segmentId": "s1", "locator": "Page 11", "evidenceText": EVIDENCE,
    }],
    "quickReference": [], "discussionQuestions": [],
}


class GuideProvider(FakeProvider):
    def __init__(self, guide=None, error=None):
        self.guide = guide or deepcopy(GUIDE)
        self.error = error
        self.calls = 0

    async def generate_study_guide(self, request):
        self.calls += 1
        if self.error:
            raise self.error
        return StudyGuideResult(request_id=request.requestId, output=StudyGuideOutput.model_validate(self.guide), usage=None)


@pytest.mark.parametrize("invalid", [
    {"segmentId": "missing"},
    {"locator": "Page 999"},
    {"evidenceText": "This excerpt was invented."},
])
def test_study_guide_rejects_unresolved_provider_citations(invalid):
    guide = deepcopy(GUIDE)
    guide["outline"][0].update(invalid)
    client = TestClient(create_app(settings(), GenerationOrchestrator(GuideProvider(guide))))
    response = client.post("/v1/study-guide", json=REQUEST, headers=AUTH)
    assert response.status_code == 502
    assert response.json()["error"]["code"] == "invalid_provider_response"


def test_study_guide_rejects_duplicate_source_ids_before_provider_call():
    provider = GuideProvider()
    client = TestClient(create_app(settings(), GenerationOrchestrator(provider)))
    response = client.post("/v1/study-guide", json={**REQUEST, "segments": REQUEST["segments"] * 2}, headers=AUTH)
    assert response.status_code == 422
    assert provider.calls == 0


def test_study_guide_rejects_oversized_input_before_provider_call():
    provider = GuideProvider()
    client = TestClient(create_app(settings(max_input_characters=10), GenerationOrchestrator(provider)))
    response = client.post("/v1/study-guide", json=REQUEST, headers=AUTH)
    assert response.status_code == 413
    assert provider.calls == 0


def test_study_guide_omits_duplicate_output_ids_without_losing_valid_outline():
    guide = deepcopy(GUIDE)
    guide["outline"] *= 2
    client = TestClient(create_app(settings(), GenerationOrchestrator(GuideProvider(guide))))
    response = client.post("/v1/study-guide", json=REQUEST, headers=AUTH)
    assert response.status_code == 200
    assert len(response.json()["guide"]["outline"]) == 1
    assert response.json()["omittedItemCount"] == 1
    assert response.json()["citationIssues"] == [{"collection": "outline", "index": 1, "reason": "duplicate_id"}]
    with pytest.raises(GatewayError):
        validate_study_guide_citations(StudyGuideOutput.model_validate(guide), [SourceSegment.model_validate(REQUEST["segments"][0])])


def test_study_guide_uses_configured_provider_fallback():
    primary = GuideProvider(error=GatewayError("provider_unavailable", "Unavailable", 503, True))
    fallback = GuideProvider()
    fallback.model = "fallback-model"
    provider = FailoverGenerationProvider([primary, fallback])
    client = TestClient(create_app(settings(), GenerationOrchestrator(provider)))
    response = client.post("/v1/study-guide", json=REQUEST, headers=AUTH)
    assert response.status_code == 200
    assert response.json()["model"] == "fallback-model"
    assert response.json()["omittedItemCount"] == 0
    assert response.json()["citationIssues"] == []
    assert primary.calls == fallback.calls == 1


def test_gemini_study_guide_retries_on_invalid_citation_using_fallback():
    async def run():
        attempted = []

        async def handler(request):
            attempted.append(request.url.path)
            body = json.loads(request.content)
            schema = body["generationConfig"]["responseJsonSchema"]
            assert "evidenceText" in schema["properties"]["outline"]["items"]["required"]
            guide = deepcopy(GUIDE)
            if len(attempted) == 1:
                guide["outline"][0]["evidenceText"] = "Invented provider evidence."
            return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": json.dumps(guide)}]}}]})

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
            provider = FailoverGenerationProvider([
                GeminiGenerationProvider("test-secret", "gemini-3.8-flash", 35, http_client, max_attempts=1),
                GeminiGenerationProvider("test-secret", "gemini-3.5-flash-lite", 35, http_client, max_attempts=1),
            ])
            result = await provider.generate_study_guide(StudyGuideRequest.model_validate(REQUEST))
            assert result.model_id == "gemini-3.5-flash-lite"
            assert result.output.outline[0].evidenceText == EVIDENCE
            assert len(attempted) == 2

    asyncio.run(run())


def test_study_guide_omits_spliced_table_quote_and_retains_independent_valid_items():
    table_source = "FIRST_COLUMN SECOND_COLUMN\nDo not skip the observation protocol while discussing the first condition and its separate treatment.\nThe second condition develops slowly with repeated exposure."
    table_segment = {"segmentId": "s2", "locator": "Page 2", "sectionPath": "Comparison", "text": table_source}
    valid_quote = "The second condition develops slowly with repeated exposure."
    invalid_quote = "SECOND_COLUMN\nThe second condition develops slowly with repeated exposure."
    guide = deepcopy(GUIDE)
    guide["overview"] = "A" * 1500
    guide["quickReference"] = [
        {"id": "valid-ref", "term": "Topic B", "detail": "Develops slowly.", "segmentId": "s2", "locator": "Page 2", "evidenceText": valid_quote},
        {"id": "invalid-ref", "term": "Topic B", "detail": "Develops slowly.", "segmentId": "s2", "locator": "Page 2", "evidenceText": invalid_quote},
    ]
    request = {**REQUEST, "segments": [*REQUEST["segments"], table_segment]}
    client = TestClient(create_app(settings(), GenerationOrchestrator(GuideProvider(guide))))
    response = client.post("/v1/study-guide", json=request, headers=AUTH)
    assert response.status_code == 200
    body = response.json()
    assert len(body["guide"]["outline"]) == 1
    assert [item["id"] for item in body["guide"]["quickReference"]] == ["valid-ref"]
    assert body["omittedItemCount"] == 1
    assert body["citationIssues"] == [{"collection": "quickReference", "index": 1, "reason": "unresolved_excerpt"}]
    assert len(body["guide"]["overview"]) <= 1500
    assert body["guide"]["overview"].count("Partial study guide:") == 1
    assert "1 item was omitted" in body["guide"]["overview"]
    assert "evidenceText" not in json.dumps(body["citationIssues"])
    segments = [SourceSegment.model_validate(item) for item in request["segments"]]
    with pytest.raises(GatewayError):
        validate_study_guide_citations(StudyGuideOutput.model_validate(guide), segments)
    filtered = sanitize_study_guide_citations(StudyGuideOutput.model_validate(guide), segments)
    validate_study_guide_citations(filtered.guide, segments)
    repeated = sanitize_study_guide_citations(filtered.guide, segments)
    assert repeated.omitted_item_count == 0
    assert repeated.guide.overview == filtered.guide.overview


def test_study_guide_still_fails_without_any_valid_outline_even_with_valid_glossary():
    guide = deepcopy(GUIDE)
    guide["outline"][0]["evidenceText"] = "Fabricated outline text."
    guide["quickReference"] = [{
        "id": "valid-ref", "term": "Delirium", "detail": "Sudden onset.",
        "segmentId": "s1", "locator": "Page 11", "evidenceText": EVIDENCE,
    }]
    client = TestClient(create_app(settings(), GenerationOrchestrator(GuideProvider(guide))))
    response = client.post("/v1/study-guide", json=REQUEST, headers=AUTH)
    assert response.status_code == 502
    assert response.json()["error"]["code"] == "invalid_provider_response"


def test_study_guide_retains_exact_and_normalized_source_quotes():
    source = EVIDENCE.replace("sudden onset", "sudden\n  onset")
    segment = SourceSegment.model_validate({**REQUEST["segments"][0], "text": source})
    guide = StudyGuideOutput.model_validate(GUIDE)
    filtered = sanitize_study_guide_citations(guide, [segment])
    assert filtered.omitted_item_count == 0
    assert filtered.guide == guide
    assert sanitize_study_guide_citations(guide, [SourceSegment.model_validate(REQUEST["segments"][0])]).omitted_item_count == 0


def test_partial_overview_is_bounded_and_idempotent():
    overview = partial_study_guide_overview("Review of supplied lecture notes. " * 70, 1)
    assert len(overview) <= 1500
    assert partial_study_guide_overview(overview, 1) == overview
    updated = partial_study_guide_overview(overview, 2)
    assert updated.count("Partial study guide:") == 1
    assert "2 items were omitted" in updated


def test_gemini_partial_guide_preserves_usage_model_retry_diagnostics_and_omission_count(monkeypatch):
    events = []
    monkeypatch.setattr(gateway_orchestration, "record", events.append)

    async def run():
        calls = []

        async def handler(request):
            calls.append(request.url.path)
            guide = deepcopy(GUIDE)
            guide["quickReference"] = [{
                "id": "invalid-ref", "term": "Another finding", "detail": "Unsupported detail.",
                "segmentId": "s1", "locator": "Page 11", "evidenceText": "Fabricated reference text.",
            }]
            return httpx.Response(200, headers={"x-goog-request-id": "partial-guide-provider"}, json={
                "candidates": [{"content": {"parts": [{"text": json.dumps(guide)}]}}],
                "usageMetadata": {"promptTokenCount": 123, "candidatesTokenCount": 45},
            })

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
            provider = GeminiGenerationProvider("test-secret", "gemini-3.5-flash-lite", 35, http_client, max_attempts=1)
            response = await GenerationOrchestrator(provider).generate_study_guide(StudyGuideRequest.model_validate(REQUEST))
            assert response.model == "gemini-3.5-flash-lite"
            assert response.providerRequestId == "partial-guide-provider"
            assert response.usage.inputTokens == 123
            assert response.usage.outputTokens == 45
            assert response.omittedItemCount == 1
            assert len(response.citationIssues) == 1
            assert response.guide.overview.count("Partial study guide:") == 1
            assert len(calls) == 1

    asyncio.run(run())
    assert events[-1].promptVersion == "1.0.1"
    assert events[-1].diagnostics["retryCount"] == 0
    assert events[-1].diagnostics["omittedItemCount"] == 1
    assert events[-1].diagnostics["citationIssues"] == [{"collection": "quickReference", "index": 0, "reason": "unresolved_excerpt"}]
