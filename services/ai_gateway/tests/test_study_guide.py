from __future__ import annotations

from copy import deepcopy
import asyncio
import json

from fastapi.testclient import TestClient
import httpx
import pytest

from ..errors import GatewayError
from ..main import create_app
from ..models import StudyGuideOutput, StudyGuideRequest
from ..orchestration import GenerationOrchestrator
from ..providers.base import StudyGuideResult
from ..providers.failover import FailoverGenerationProvider
from ..providers.gemini import GeminiGenerationProvider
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


def test_study_guide_rejects_duplicate_output_ids():
    guide = deepcopy(GUIDE)
    guide["outline"] *= 2
    client = TestClient(create_app(settings(), GenerationOrchestrator(GuideProvider(guide))))
    response = client.post("/v1/study-guide", json=REQUEST, headers=AUTH)
    assert response.status_code == 502


def test_study_guide_uses_configured_provider_fallback():
    primary = GuideProvider(error=GatewayError("provider_unavailable", "Unavailable", 503, True))
    fallback = GuideProvider()
    fallback.model = "fallback-model"
    provider = FailoverGenerationProvider([primary, fallback])
    client = TestClient(create_app(settings(), GenerationOrchestrator(provider)))
    response = client.post("/v1/study-guide", json=REQUEST, headers=AUTH)
    assert response.status_code == 200
    assert response.json()["model"] == "fallback-model"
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
