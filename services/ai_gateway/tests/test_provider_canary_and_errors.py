from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest

from scripts.provider_canary import CanaryBudget, HARD_REQUEST_LIMIT, run_canary
from services.ai_gateway.config import GatewaySettings
from services.ai_gateway.errors import GatewayError
from services.ai_gateway.models import CardGenerationRequest
from services.ai_gateway.providers.base import ProviderResult
from services.ai_gateway.providers.failover import FailoverGenerationProvider
from services.ai_gateway.providers.gemini import GeminiGenerationProvider


SYNTHETIC_API_KEY = "synthetic-secret-key-do-not-leak"


def _canary_settings(**changes) -> GatewaySettings:
    values = {
        "auth_mode": "static",
        "auth_token": "canary-auth-token",
        "supabase_issuer": None,
        "supabase_jwks_url": None,
        "jwt_audience": "authenticated",
        "max_access_token_lifetime_seconds": 3600,
        "allowed_origins": ("http://localhost:8081",),
        "generation_provider": "gemini",
        "generation_model": "gemini-3.8-flash",
        "gemini_api_key": SYNTHETIC_API_KEY,
        "provider_timeout_seconds": 10.0,
        "provider_max_attempts": 1,
        "provider_retry_base_delay_seconds": 0.0,
        "provider_retry_max_delay_seconds": 0.0,
        "max_request_bytes": 300_000,
        "max_input_characters": 180_000,
    }
    values.update(changes)
    return GatewaySettings(**values)


def _card_request(request_id: str = "req-classify-1") -> CardGenerationRequest:
    return CardGenerationRequest(
        requestId=request_id,
        promptId="grounded-card-generation",
        promptVersion="1.4.0",
        systemPrompt="Source only",
        userPrompt="Generate one card.",
        maxCandidates=2,
        minCandidates=1,
        model="gemini-3.8-flash",
    )


@pytest.mark.asyncio
async def test_canary_reports_valid_cards_and_chat_without_leaking_secrets_or_source(tmp_path: Path) -> None:
    budget_file = tmp_path / "canary-budget.json"
    budget = CanaryBudget(budget_file)

    def respond(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        text_prompt = payload["contents"][-1]["parts"][0]["text"]
        if "Which chambers make up the adult human heart" in text_prompt:
            output = {
                "quotes": [{
                    "segmentId": "synthetic-heart-chambers",
                    "text": "The adult human heart consists of two atria and two ventricles.",
                }],
                "cannotAnswer": False,
            }
            return httpx.Response(
                200,
                headers={"x-goog-request-id": "up-chat-1"},
                json={"candidates": [{"content": {"parts": [{"text": json.dumps(output)}]}, "finishReason": "STOP"}]},
            )
        output = {
            "candidates": [{
                "segmentId": "synthetic-heart-chambers",
                "cardType": "concept",
                "learningObjective": "Identify the four chambers of the adult human heart.",
                "question": "Which four chambers compose the adult human heart?",
                "answer": "Two atria and two ventricles.",
                "evidenceText": "The adult human heart consists of two atria and two ventricles.",
            }]
        }
        return httpx.Response(
            200,
            headers={"x-goog-request-id": "up-cards-1"},
            json={
                "candidates": [{"content": {"parts": [{"text": json.dumps(output)}]}, "finishReason": "STOP"}],
                "usageMetadata": {"promptTokenCount": 42, "candidatesTokenCount": 31},
            },
        )

    report = await run_canary(
        _canary_settings(),
        budget,
        operation="all",
        max_requests=2,
        transport=httpx.MockTransport(respond),
    )

    assert len(report["results"]) == 2
    cards_result, chat_result = report["results"]
    assert cards_result["success"] is True
    assert cards_result["candidateCount"] == 1
    assert cards_result["publicationCounts"] == {"PUBLISH": 1}
    assert cards_result["providerRequestId"] == "up-cards-1"
    assert cards_result["inputTokens"] == 42
    assert cards_result["outputTokens"] == 31
    assert chat_result["success"] is True
    assert chat_result["citationCount"] == 1
    assert chat_result["providerRequestId"] == "up-chat-1"
    assert report["cumulativeReservedRequests"] == 2

    serialized = json.dumps(report)
    assert SYNTHETIC_API_KEY not in serialized
    assert "two atria and two ventricles" not in serialized
    assert "Which chambers make up" not in serialized


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "body", "expected_code"),
    [
        (401, {"error": {"message": "bad key"}}, "provider_authentication_error"),
        (402, {"error": {"status": "PAYMENT_REQUIRED", "message": "billing"}}, "provider_billing_required"),
        (429, {"error": {"status": "QUOTA_EXCEEDED", "message": "quota"}}, "provider_quota_exhausted"),
        (503, {"error": {"message": "overloaded"}}, "provider_unavailable"),
        (
            200,
            {"candidates": [{"content": {"parts": [{"text": "{}"}]}, "finishReason": "MAX_TOKENS"}]},
            "provider_output_truncated",
        ),
        (
            200,
            {"candidates": [{"content": {"parts": []}, "finishReason": "SAFETY"}]},
            "provider_safety_refusal",
        ),
    ],
)
async def test_canary_identifies_injected_failure_layers(
    tmp_path: Path,
    status: int,
    body: dict,
    expected_code: str,
) -> None:
    budget = CanaryBudget(tmp_path / "budget.json")
    report = await run_canary(
        _canary_settings(),
        budget,
        operation="cards",
        max_requests=1,
        transport=httpx.MockTransport(lambda _request: httpx.Response(status, json=body)),
    )
    assert report["results"][0]["success"] is False
    assert report["results"][0]["errorCategory"] == expected_code


@pytest.mark.asyncio
async def test_canary_enforces_cumulative_eight_request_cap_and_endpoint_allowlist(tmp_path: Path) -> None:
    budget_file = tmp_path / "persistent-budget.json"
    first = CanaryBudget(budget_file)
    for idx in range(HARD_REQUEST_LIMIT):
        seq = first.claim("generateContent", "gemini-3.8-flash", f"req-{idx}")
        first.complete(seq, status=200)

    reloaded = CanaryBudget(budget_file)
    report = await run_canary(
        _canary_settings(),
        reloaded,
        operation="cards",
        max_requests=1,
        transport=httpx.MockTransport(lambda _req: httpx.Response(200, json={})),
    )
    assert report["results"][0]["success"] is False
    assert report["results"][0]["errorCategory"] == "canary_budget_exhausted"
    assert report["cumulativeReservedRequests"] == HARD_REQUEST_LIMIT


@pytest.mark.asyncio
async def test_gemini_stops_blind_retries_on_billing_and_quota_and_reports_truncation_and_safety() -> None:
    async def no_sleep(_seconds: float) -> None:
        return None

    async def run_case(response: httpx.Response) -> tuple[GatewayError, int]:
        attempts = 0

        def handler(_request: httpx.Request) -> httpx.Response:
            nonlocal attempts
            attempts += 1
            return response

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            provider = GeminiGenerationProvider(
                SYNTHETIC_API_KEY,
                "gemini-3.8-flash",
                5.0,
                client,
                max_attempts=3,
                retry_base_delay_seconds=0.0,
                retry_max_delay_seconds=0.0,
                sleep=no_sleep,
            )
            with pytest.raises(GatewayError) as exc:
                await provider.generate_cards(_card_request())
            return exc.value, attempts

    billing_err, billing_attempts = await run_case(
        httpx.Response(402, json={"error": {"status": "PAYMENT_REQUIRED", "message": "Add billing"}})
    )
    assert billing_err.code == "provider_billing_required"
    assert billing_err.recoverable is False
    assert billing_attempts == 1

    quota_err, quota_attempts = await run_case(
        httpx.Response(
            429,
            json={
                "error": {
                    "status": "RESOURCE_EXHAUSTED",
                    "details": [{"violations": [{"quotaMetric": "generate_requests_per_day", "quotaValue": "0"}]}],
                }
            },
        )
    )
    assert quota_err.code == "provider_quota_exhausted"
    assert quota_err.recoverable is False
    assert quota_attempts == 1

    trunc_err, trunc_attempts = await run_case(
        httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": "{}"}]}, "finishReason": "MAX_TOKENS"}]})
    )
    assert trunc_err.code == "provider_output_truncated"
    assert trunc_err.recoverable is False
    assert trunc_attempts == 1

    safety_err, safety_attempts = await run_case(
        httpx.Response(200, json={"promptFeedback": {"blockReason": "SAFETY"}, "candidates": []})
    )
    assert safety_err.code == "provider_safety_refusal"
    assert safety_err.recoverable is False
    assert safety_attempts == 1


@pytest.mark.asyncio
async def test_failover_does_not_mask_non_recoverable_or_programming_errors() -> None:
    class FixedProvider:
        def __init__(self, provider_id: str, model: str, error: Exception | None = None) -> None:
            self.id = provider_id
            self.model = model
            self.error = error
            self.calls = 0

        async def generate_cards(self, _request: CardGenerationRequest) -> ProviderResult:
            self.calls += 1
            if self.error is not None:
                raise self.error
            return ProviderResult(request_id="ok", output={"candidates": []}, usage=None)  # type: ignore[arg-type]

    for non_recoverable in (
        GatewayError("provider_billing_required", "Billing required", 402, False),
        GatewayError("provider_quota_exhausted", "Daily quota exhausted", 429, False),
        GatewayError("provider_output_truncated", "Truncated", 502, False),
        GatewayError("provider_safety_refusal", "Refused", 422, False),
    ):
        primary = FixedProvider("gemini", "gemini-primary", error=non_recoverable)
        backup = FixedProvider("gemini", "gemini-backup")
        chain = FailoverGenerationProvider([primary, backup])  # type: ignore[list-item]
        with pytest.raises(GatewayError) as exc:
            await chain.generate_cards(_card_request())
        assert exc.value.code == non_recoverable.code
        assert primary.calls == 1
        assert backup.calls == 0

    bug_primary = FixedProvider("gemini", "gemini-primary", error=ValueError("Programming defect"))
    backup = FixedProvider("gemini", "gemini-backup")
    chain = FailoverGenerationProvider([bug_primary, backup])  # type: ignore[list-item]
    with pytest.raises(ValueError, match="Programming defect"):
        await chain.generate_cards(_card_request())
    assert bug_primary.calls == 1
    assert backup.calls == 0
