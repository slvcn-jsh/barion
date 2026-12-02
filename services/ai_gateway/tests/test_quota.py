from __future__ import annotations

import json

from fastapi.testclient import TestClient

from services.ai_gateway.config import GatewaySettings
from services.ai_gateway.main import create_app
from services.ai_gateway.models import GeneratedCard, GeneratedCardOutput, ProviderUsage
from services.ai_gateway.orchestration import GenerationOrchestrator
from services.ai_gateway.providers.base import ProviderResult


class _NoOpProvider:
    id = "gemini"
    model = "gemini-3.8-flash"

    async def generate_cards(self, _request):
        return ProviderResult(
            request_id="req-1",
            output=GeneratedCardOutput(
                candidates=[
                    GeneratedCard(
                        segmentId="seg-1",
                        cardType="mechanism",
                        learningObjective="Understand beta-1 antagonism",
                        question="How does metoprolol lower heart rate?",
                        answer="Selective beta-1 adrenergic receptor blockade.",
                        evidenceText="Metoprolol is a selective beta-1 blocker that lowers heart rate.",
                    )
                ]
            ),
            usage=ProviderUsage(inputTokens=20, outputTokens=15),
        )


def _settings(*, rate_limit_requests: int = 5, daily_request_limit: int = 3) -> GatewaySettings:
    return GatewaySettings(
        auth_mode="static",
        auth_token="test-token",
        supabase_issuer=None,
        supabase_jwks_url=None,
        jwt_audience="authenticated",
        max_access_token_lifetime_seconds=3600,
        allowed_origins=("https://barion.vercel.app",),
        generation_provider="gemini",
        generation_model="gemini-3.8-flash",
        gemini_api_key=None,
        provider_timeout_seconds=20,
        provider_max_attempts=3,
        provider_retry_base_delay_seconds=0.1,
        provider_retry_max_delay_seconds=0.5,
        max_request_bytes=200_000,
        max_input_characters=50_000,
        rate_limit_requests=rate_limit_requests,
        rate_limit_window_seconds=60,
        daily_request_limit=daily_request_limit,
    )


def _card_payload() -> dict[str, object]:
    return {
        "requestId": "req-card-1",
        "promptId": "grounded-card-generation",
        "promptVersion": "1.4.0",
        "systemPrompt": "Generate grounded flashcards.",
        "userPrompt": json.dumps({
            "segments": [
                {
                    "segmentId": "seg-1",
                    "locator": "Page 1",
                    "sectionPath": "Beta Blockers",
                    "text": "Metoprolol is a selective beta-1 blocker that lowers heart rate.",
                }
            ]
        }),
        "maxCandidates": 2,
        "model": "gemini-3.8-flash",
    }


def test_quota_requires_authentication():
    app = create_app(_settings(), GenerationOrchestrator(_NoOpProvider()))
    client = TestClient(app)

    response = client.get("/v1/quota")
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "authentication_error"


def test_quota_endpoint_is_read_only_and_emits_rate_limit_headers():
    app = create_app(_settings(rate_limit_requests=5, daily_request_limit=4), GenerationOrchestrator(_NoOpProvider()))
    client = TestClient(app)
    headers = {"Authorization": "Bearer test-token"}

    first = client.get("/v1/quota", headers=headers)
    second = client.get("/v1/quota", headers=headers)

    assert first.status_code == 200
    assert second.status_code == 200
    assert first.json()["burst"] == {"limit": 5, "remaining": 5, "windowSeconds": 60, "resetAfterSeconds": 0}
    assert first.json()["daily"] == {"limit": 4, "remaining": 4, "windowSeconds": 86400, "resetAfterSeconds": 0}
    assert second.json() == first.json()
    assert second.headers["x-ratelimit-limit"] == "5"
    assert second.headers["x-ratelimit-remaining"] == "5"
    assert second.headers["x-ratelimit-daily-limit"] == "4"
    assert second.headers["x-ratelimit-daily-remaining"] == "4"


def test_generation_decrements_quota_headers_and_daily_limit_enforces_429():
    app = create_app(_settings(rate_limit_requests=5, daily_request_limit=2), GenerationOrchestrator(_NoOpProvider()))
    client = TestClient(app)
    headers = {"Authorization": "Bearer test-token"}

    first_post = client.post("/v1/card-generation", headers=headers, json=_card_payload())
    assert first_post.status_code == 200
    assert first_post.headers["x-ratelimit-limit"] == "5"
    assert first_post.headers["x-ratelimit-remaining"] == "4"
    assert first_post.headers["x-ratelimit-daily-limit"] == "2"
    assert first_post.headers["x-ratelimit-daily-remaining"] == "1"

    second_post = client.post("/v1/card-generation", headers=headers, json=_card_payload())
    assert second_post.status_code == 200
    assert second_post.headers["x-ratelimit-remaining"] == "3"
    assert second_post.headers["x-ratelimit-daily-remaining"] == "0"

    third_post = client.post("/v1/card-generation", headers=headers, json=_card_payload())
    assert third_post.status_code == 429
    assert int(third_post.headers["retry-after"]) >= 1
    assert third_post.json()["error"]["code"] == "rate_limited"

    after_exhausted = client.get("/v1/quota", headers=headers)
    assert after_exhausted.status_code == 200
    assert after_exhausted.json()["daily"]["remaining"] == 0
    assert after_exhausted.json()["burst"]["remaining"] == 3
