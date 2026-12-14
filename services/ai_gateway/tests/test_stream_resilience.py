from __future__ import annotations

import asyncio
import json
import os

import httpx
import pytest

os.environ.setdefault("BARION_AI_GATEWAY_AUTH_TOKEN", "module-test-token")

from services.ai_gateway.config import GatewaySettings
from services.ai_gateway.errors import GatewayError
from services.ai_gateway.models import BariChatRequest, SourceSegment
from services.ai_gateway.orchestration import GenerationOrchestrator
from services.ai_gateway.providers.factory import build_task_provider
from services.ai_gateway.providers.failover import FailoverGenerationProvider
from services.ai_gateway.providers.gemini import GeminiGenerationProvider


EVIDENCE = SourceSegment(
    segmentId="seg-resilience",
    locator="Page 1",
    sectionPath="Pharmacology",
    text="Loop diuretics inhibit NKCC2 in the thick ascending limb of the loop of Henle.",
)


class _ChunkByteStream(httpx.AsyncByteStream):
    def __init__(self, chunks: list[bytes], *, mid_stream_error: Exception | None = None) -> None:
        self._chunks = chunks
        self._mid_stream_error = mid_stream_error

    async def __aiter__(self):
        for chunk in self._chunks:
            yield chunk
        if self._mid_stream_error is not None:
            raise self._mid_stream_error


def _chat_request(conversation_id: str | None = "conv-resilience") -> BariChatRequest:
    return BariChatRequest(
        requestId="req-stream-resilience",
        conversationId=conversation_id,
        message="Explain loop diuretics.",
        mode="explain",
        evidence=[EVIDENCE],
    )


def _sse_response(*texts: str, status: int = 200) -> httpx.Response:
    chunks = [
        f'data: {json.dumps({"candidates": [{"content": {"parts": [{"text": text}]}}]})}\n\n'.encode("utf-8")
        for text in texts
    ]
    chunks.append(
        b'data: {"candidates":[{"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":6}}\n\n'
    )
    return httpx.Response(status, headers={"content-type": "text/event-stream"}, stream=_ChunkByteStream(chunks))


@pytest.mark.asyncio
async def test_stream_bari_chat_retries_pre_delta_503_and_emits_no_duplicate_deltas() -> None:
    attempts = 0
    sleep_delays: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        sleep_delays.append(seconds)

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(503, json={"error": {"message": "Temporary overload"}})
        return _sse_response("NKCC2 inhibition ", "promotes diuresis.")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        provider = GeminiGenerationProvider(
            "synthetic-key",
            "gemini-3.8-flash",
            10.0,
            client,
            max_attempts=3,
            retry_base_delay_seconds=0.5,
            retry_max_delay_seconds=4.0,
            sleep=fake_sleep,
            random_value=lambda: 0.5,
        )
        events = [event async for event in provider.stream_bari_chat(_chat_request(), [])]

    assert attempts == 2
    assert sleep_delays == [0.25]
    deltas = [event["text"] for event in events if event.get("type") == "delta"]
    assert deltas == ["NKCC2 inhibition ", "promotes diuresis."]
    done = next(event for event in events if event.get("type") == "done")
    assert done["diagnostics"]["attempt"] == 2
    assert done["diagnostics"]["retryCount"] == 1
    assert done["diagnostics"]["retriesExhausted"] is False


@pytest.mark.asyncio
async def test_stream_bari_chat_honors_bounded_429_retry_after_and_defers_excessive_wait() -> None:
    attempts = 0
    sleep_delays: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        sleep_delays.append(seconds)

    def recover_handler(_request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(
                429,
                headers={"Retry-After": "1.5"},
                json={"error": {"status": "RESOURCE_EXHAUSTED", "message": "Rate limit"}},
            )
        return _sse_response("Recovered after 429.")

    async with httpx.AsyncClient(transport=httpx.MockTransport(recover_handler)) as client:
        provider = GeminiGenerationProvider(
            "synthetic-key",
            "gemini-3.8-flash",
            10.0,
            client,
            max_attempts=2,
            retry_base_delay_seconds=0.5,
            retry_max_delay_seconds=5.0,
            sleep=fake_sleep,
        )
        events = [event async for event in provider.stream_bari_chat(_chat_request(), [])]

    assert attempts == 2
    assert sleep_delays == [1.5]
    assert "".join(e["text"] for e in events if e["type"] == "delta") == "Recovered after 429."

    deferred_attempts = 0
    deferred_sleeps: list[float] = []

    async def no_sleep(seconds: float) -> None:
        deferred_sleeps.append(seconds)

    def defer_handler(_request: httpx.Request) -> httpx.Response:
        nonlocal deferred_attempts
        deferred_attempts += 1
        return httpx.Response(
            429,
            headers={"Retry-After": "30"},
            json={"error": {"status": "RESOURCE_EXHAUSTED", "message": "Rate limit"}},
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(defer_handler)) as client:
        provider = GeminiGenerationProvider(
            "synthetic-key",
            "gemini-3.8-flash",
            10.0,
            client,
            max_attempts=3,
            retry_base_delay_seconds=0.5,
            retry_max_delay_seconds=5.0,
            sleep=no_sleep,
        )
        with pytest.raises(GatewayError) as exc_info:
            async for _ in provider.stream_bari_chat(_chat_request(), []):
                pass

    assert deferred_attempts == 1
    assert deferred_sleeps == []
    assert exc_info.value.code == "provider_rate_limited"
    assert exc_info.value.diagnostics["retryDeferred"] is True


@pytest.mark.asyncio
async def test_stream_bari_chat_retries_transport_timeout_then_reports_exhaustion() -> None:
    recover_attempts = 0

    async def no_sleep(_seconds: float) -> None:
        return None

    def timeout_then_ok(request: httpx.Request) -> httpx.Response:
        nonlocal recover_attempts
        recover_attempts += 1
        if recover_attempts == 1:
            raise httpx.ReadTimeout("Transient read timeout", request=request)
        return _sse_response("Recovered after timeout.")

    async with httpx.AsyncClient(transport=httpx.MockTransport(timeout_then_ok)) as client:
        provider = GeminiGenerationProvider(
            "synthetic-key",
            "gemini-3.8-flash",
            10.0,
            client,
            max_attempts=2,
            retry_base_delay_seconds=0.1,
            retry_max_delay_seconds=1.0,
            sleep=no_sleep,
            random_value=lambda: 0.5,
        )
        events = [event async for event in provider.stream_bari_chat(_chat_request(), [])]
    assert recover_attempts == 2
    assert any(event.get("type") == "done" for event in events)

    exhaust_attempts = 0

    def always_timeout(request: httpx.Request) -> httpx.Response:
        nonlocal exhaust_attempts
        exhaust_attempts += 1
        raise httpx.ReadTimeout("Persistent timeout", request=request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(always_timeout)) as client:
        provider = GeminiGenerationProvider(
            "synthetic-key",
            "gemini-3.8-flash",
            10.0,
            client,
            max_attempts=2,
            retry_base_delay_seconds=0.1,
            retry_max_delay_seconds=1.0,
            sleep=no_sleep,
            random_value=lambda: 0.5,
        )
        with pytest.raises(GatewayError) as exc_info:
            async for _ in provider.stream_bari_chat(_chat_request(), []):
                pass

    assert exhaust_attempts == 2
    assert exc_info.value.code == "provider_timeout"
    assert exc_info.value.diagnostics["retriesExhausted"] is True
    assert exc_info.value.diagnostics["retryCount"] == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "body", "expected_code"),
    [
        (401, {"error": {"message": "Invalid API key"}}, "provider_authentication_error"),
        (402, {"error": {"status": "PAYMENT_REQUIRED", "message": "Billing required"}}, "provider_billing_required"),
        (
            429,
            {
                "error": {
                    "status": "QUOTA_EXCEEDED",
                    "details": [{"violations": [{"quotaMetric": "requests_per_day", "quotaValue": "0"}]}],
                }
            },
            "provider_quota_exhausted",
        ),
        (
            200,
            {"promptFeedback": {"blockReason": "SAFETY"}, "candidates": []},
            "provider_safety_refusal",
        ),
    ],
)
async def test_stream_bari_chat_never_retries_or_fails_over_on_terminal_errors(
    status: int,
    body: dict,
    expected_code: str,
) -> None:
    primary_attempts = 0
    fallback_attempts = 0

    async def no_sleep(_seconds: float) -> None:
        return None

    def primary_handler(_request: httpx.Request) -> httpx.Response:
        nonlocal primary_attempts
        primary_attempts += 1
        if status == 200:
            return httpx.Response(
                200,
                headers={"content-type": "text/event-stream"},
                stream=_ChunkByteStream([f"data: {json.dumps(body)}\n\n".encode("utf-8")]),
            )
        return httpx.Response(status, json=body)

    def fallback_handler(_request: httpx.Request) -> httpx.Response:
        nonlocal fallback_attempts
        fallback_attempts += 1
        return _sse_response("Fallback should never execute.")

    async with (
        httpx.AsyncClient(transport=httpx.MockTransport(primary_handler)) as c1,
        httpx.AsyncClient(transport=httpx.MockTransport(fallback_handler)) as c2,
    ):
        primary = GeminiGenerationProvider("synthetic-key", "gemini-3.8-flash", 10.0, c1, max_attempts=3, sleep=no_sleep)
        fallback = GeminiGenerationProvider("synthetic-key", "gemini-2.5-flash", 10.0, c2, max_attempts=2, sleep=no_sleep)
        chain = FailoverGenerationProvider([primary, fallback])

        with pytest.raises(GatewayError) as exc_info:
            async for _ in chain.stream_bari_chat(_chat_request(), []):
                pass

    assert exc_info.value.code == expected_code
    assert exc_info.value.recoverable is False
    assert primary_attempts == 1
    assert fallback_attempts == 0


@pytest.mark.asyncio
async def test_partial_stream_failure_never_retries_or_fails_over_or_pollutes_conversation() -> None:
    primary_attempts = 0
    fallback_attempts = 0

    async def no_sleep(_seconds: float) -> None:
        return None

    def primary_handler(request: httpx.Request) -> httpx.Response:
        nonlocal primary_attempts
        primary_attempts += 1
        first_chunk = b'data: {"candidates":[{"content":{"parts":[{"text":"Partial explanation "}]}}]}\n\n'
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            stream=_ChunkByteStream(
                [first_chunk],
                mid_stream_error=httpx.ReadTimeout("Mid-stream stall", request=request),
            ),
        )

    def fallback_handler(_request: httpx.Request) -> httpx.Response:
        nonlocal fallback_attempts
        fallback_attempts += 1
        return _sse_response("Fallback duplicate output")

    async with (
        httpx.AsyncClient(transport=httpx.MockTransport(primary_handler)) as c1,
        httpx.AsyncClient(transport=httpx.MockTransport(fallback_handler)) as c2,
    ):
        primary = GeminiGenerationProvider("synthetic-key", "gemini-3.8-flash", 10.0, c1, max_attempts=3, sleep=no_sleep)
        fallback = GeminiGenerationProvider("synthetic-key", "gemini-2.5-flash", 10.0, c2, max_attempts=2, sleep=no_sleep)
        orchestrator = GenerationOrchestrator(FailoverGenerationProvider([primary, fallback]))

        emitted = [
            frame
            async for frame in orchestrator.stream_bari_chat(_chat_request("conv-partial"), "user-1")
        ]

    assert primary_attempts == 1
    assert fallback_attempts == 0
    assert [name for name, _ in emitted] == ["meta", "delta", "error"]
    assert emitted[1][1]["text"] == "Partial explanation "
    error_frame = emitted[2][1]
    assert error_frame["code"] == "provider_timeout"
    assert error_frame["partialStream"] is True
    assert error_frame["recoverable"] is False
    assert ("user-1", "conv-partial") not in orchestrator._conversations


@pytest.mark.asyncio
async def test_cancellation_during_retry_backoff_stops_before_second_attempt() -> None:
    attempts = 0
    sleep_started = asyncio.Event()
    never_finish = asyncio.Event()

    async def cancelable_sleep(_seconds: float) -> None:
        sleep_started.set()
        await never_finish.wait()

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        return httpx.Response(503, json={"error": {"message": "Retryable 503"}})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        provider = GeminiGenerationProvider(
            "synthetic-key",
            "gemini-3.8-flash",
            10.0,
            client,
            max_attempts=3,
            retry_base_delay_seconds=2.0,
            retry_max_delay_seconds=5.0,
            sleep=cancelable_sleep,
            random_value=lambda: 1.0,
        )
        fallback_calls = 0

        class _UnusedFallback:
            id = "gemini"
            model = "gemini-2.5-flash"
            timeout_seconds = 10.0

            async def stream_bari_chat(self, _req, _hist):
                nonlocal fallback_calls
                fallback_calls += 1
                yield {"type": "delta", "text": "unused"}

        orchestrator = GenerationOrchestrator(FailoverGenerationProvider([provider, _UnusedFallback()]))

        async def consume():
            async for _ in orchestrator.stream_bari_chat(_chat_request("conv-cancel"), "user-1"):
                pass

        task = asyncio.create_task(consume())
        await asyncio.wait_for(sleep_started.wait(), timeout=2.0)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    assert attempts == 1
    assert fallback_calls == 0
    assert ("user-1", "conv-cancel") not in orchestrator._conversations


@pytest.mark.asyncio
async def test_three_tier_same_provider_cross_family_chat_fallback_policy(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("BARION_AI_AUTH_MODE", "static")
    monkeypatch.setenv("BARION_AI_GATEWAY_AUTH_TOKEN", "test-token")
    monkeypatch.setenv("PRIMARY_GENERATION_PROVIDER", "gemini")
    monkeypatch.setenv("PRIMARY_GENERATION_MODEL", "gemini-3.8-flash")
    monkeypatch.setenv("FALLBACK_GENERATION_MODEL", "gemini-3.5-flash-lite")
    monkeypatch.setenv("BARI_CHAT_MODEL", "gemini-3.8-flash")
    monkeypatch.setenv("BARI_CHAT_FALLBACK_MODEL", "gemini-3.5-flash-lite")
    monkeypatch.setenv("BARI_CHAT_SECONDARY_FALLBACK_MODEL", "gemini-2.5-flash")
    monkeypatch.setenv("BARI_CHAT_PROVIDER_TIMEOUT_SECONDS", "25")
    monkeypatch.setenv("BARI_CHAT_PROVIDER_MAX_ATTEMPTS", "2")
    monkeypatch.setenv("BARI_CHAT_PROVIDER_RETRY_MAX_DELAY_SECONDS", "5")
    monkeypatch.setenv("BARION_AI_PROVIDER_TIMEOUT_SECONDS", "35")
    monkeypatch.setenv("BARION_AI_PROVIDER_MAX_ATTEMPTS", "2")
    monkeypatch.setenv("BARION_AI_PROVIDER_RETRY_MAX_DELAY_SECONDS", "8")

    settings = GatewaySettings.from_env()
    chat_policy = settings.bari_chat_policy
    assert chat_policy.fallback_model_ids == ("gemini-3.5-flash-lite", "gemini-2.5-flash")
    assert chat_policy.secondary_fallback_logical_model_id == "gemini-2.5-flash/base"

    requested_models: list[str] = []
    captured_thinking: list[dict | None] = []

    def handler(request: httpx.Request) -> httpx.Response:
        model = request.url.path.split("/models/")[-1].split(":")[0]
        requested_models.append(model)
        payload = json.loads(request.content)
        captured_thinking.append(payload["generationConfig"].get("thinkingConfig"))
        if model in {"gemini-3.8-flash", "gemini-3.5-flash-lite"}:
            return httpx.Response(503, json={"error": {"message": "3.x overloaded"}})
        return _sse_response("Cross-family Gemini 2.5 Flash succeeded.")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as shared_client:
        chain = build_task_provider("synthetic-key", chat_policy, client=shared_client)
        for member in chain.providers:
            member._sleep = lambda _s: asyncio.sleep(0)
        orchestrator = GenerationOrchestrator(chain, chat_policy=chat_policy)
        frames = [
            frame
            async for frame in orchestrator.stream_bari_chat(_chat_request("conv-cross-family"), "user-1")
        ]

    assert requested_models == [
        "gemini-3.8-flash",
        "gemini-3.8-flash",
        "gemini-3.5-flash-lite",
        "gemini-2.5-flash",
    ]
    assert captured_thinking[-1] == {"thinkingBudget": 0}
    done = next(payload for name, payload in frames if name == "done")
    assert done["generation"]["provider"] == "gemini"
    assert done["generation"]["model"] == "gemini-2.5-flash"
    assert "Cross-family Gemini 2.5 Flash succeeded." in done["message"]


def test_config_rejects_unauthorized_non_gemini_provider_or_budget_overrun_with_secondary_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("BARION_AI_AUTH_MODE", "static")
    monkeypatch.setenv("BARION_AI_GATEWAY_AUTH_TOKEN", "test-token")
    monkeypatch.setenv("PRIMARY_GENERATION_PROVIDER", "openai")
    with pytest.raises(GatewayError, match="Unsupported generation provider"):
        GatewaySettings.from_env()

    monkeypatch.setenv("PRIMARY_GENERATION_PROVIDER", "gemini")
    monkeypatch.setenv("BARI_CHAT_FALLBACK_MODEL", "gemini-3.5-flash-lite")
    monkeypatch.setenv("BARI_CHAT_SECONDARY_FALLBACK_MODEL", "gemini-2.5-flash")
    monkeypatch.setenv("BARI_CHAT_PROVIDER_TIMEOUT_SECONDS", "35")
    monkeypatch.setenv("BARI_CHAT_PROVIDER_MAX_ATTEMPTS", "2")
    monkeypatch.setenv("BARI_CHAT_PROVIDER_RETRY_MAX_DELAY_SECONDS", "8")
    with pytest.raises(GatewayError, match="120-second client generation deadline"):
        GatewaySettings.from_env()
