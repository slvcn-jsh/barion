from __future__ import annotations

import asyncio
from time import monotonic

import pytest
import httpx

from services.ai_gateway.config import _validate_deadline
from services.ai_gateway.errors import GatewayError
from services.ai_gateway.models import BariChatRequest
from services.ai_gateway.policies import BARI_CHAT_POLICY, resolve_task_policy
from services.ai_gateway.providers.factory import build_task_provider
from services.ai_gateway.providers.failover import FailoverGenerationProvider
from services.ai_gateway.providers.gemini import GeminiGenerationProvider
from services.ai_gateway.request_context import ACTIVE_BUDGET, RequestBudget, use_budget


class TrackingStream:
    id = "gemini"
    timeout_seconds = .1

    def __init__(self, model="primary", *, partial=False, stall=False):
        self.model = model
        self.partial = partial
        self.stall = stall
        self.entered = asyncio.Event()
        self.closed = False
        self.calls = 0

    async def stream_bari_chat(self, request, history):
        self.calls += 1
        try:
            if self.partial:
                yield {"type": "delta", "text": "Visible answer"}
            self.entered.set()
            if self.stall:
                await asyncio.Event().wait()
            yield {"type": "done", "model": self.model}
        finally:
            self.closed = True


REQUEST = BariChatRequest(message="Explain source.", mode="explain")


@pytest.mark.asyncio
async def test_stalled_primary_stage_closes_before_pre_delta_fallback():
    primary = TrackingStream(stall=True)
    fallback = TrackingStream("fallback")
    chain = FailoverGenerationProvider([primary, fallback])
    with use_budget(RequestBudget("stage-stall", monotonic() + .15)):
        events = [event async for event in chain.stream_bari_chat(REQUEST, [])]
    assert primary.closed and fallback.closed
    assert primary.calls == fallback.calls == 1
    assert events[-1]["model"] == "fallback"
    assert events[-1]["diagnostics"]["fallbackReason"] == "provider_timeout"
    assert ACTIVE_BUDGET.get() is None


@pytest.mark.asyncio
async def test_stage_timeout_after_visible_delta_never_fails_over():
    primary = TrackingStream(partial=True, stall=True)
    fallback = TrackingStream("fallback")
    chain = FailoverGenerationProvider([primary, fallback])
    with use_budget(RequestBudget("partial-stall", monotonic() + .15)):
        stream = chain.stream_bari_chat(REQUEST, [])
        assert (await anext(stream))["text"] == "Visible answer"
        with pytest.raises(GatewayError) as caught:
            await anext(stream)
    assert caught.value.code == "provider_timeout"
    assert caught.value.recoverable is False
    assert caught.value.diagnostics["partialStream"] is True
    assert primary.closed
    assert fallback.calls == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("reason", ["complete", "close", "cancel"])
async def test_inner_stream_closes_deterministically_across_anext_tasks(reason):
    primary = TrackingStream(partial=True, stall=reason == "cancel")
    fallback = TrackingStream("fallback")
    chain = FailoverGenerationProvider([primary, fallback])
    stream = chain.stream_bari_chat(REQUEST, [])
    # Orchestration advances streams in separate wait_for tasks.
    assert (await asyncio.wait_for(anext(stream), 1))["type"] == "delta"
    if reason == "complete":
        assert (await asyncio.wait_for(anext(stream), 1))["type"] == "done"
        with pytest.raises(StopAsyncIteration):
            await asyncio.wait_for(anext(stream), 1)
    elif reason == "close":
        await stream.aclose()
    else:
        pending = asyncio.create_task(anext(stream))
        await asyncio.wait_for(primary.entered.wait(), 1)
        pending.cancel()
        with pytest.raises(asyncio.CancelledError):
            await pending
    assert primary.closed
    assert fallback.calls == 0
    assert chain._cooldowns == {}
    assert ACTIVE_BUDGET.get() is None


@pytest.mark.asyncio
async def test_trickling_empty_events_cannot_reset_stage_deadline():
    clock = [0.0]

    class Trickle(TrackingStream):
        async def stream_bari_chat(self, request, history):
            try:
                while True:
                    clock[0] += .1
                    yield {"type": "delta", "text": ""}
            finally:
                self.closed = True

    primary = Trickle()
    fallback = TrackingStream("fallback")
    chain = FailoverGenerationProvider([primary, fallback], clock=lambda: clock[0])
    with use_budget(RequestBudget("trickle", .5, lambda: clock[0])):
        events = [event async for event in chain.stream_bari_chat(REQUEST, [])]
    assert primary.closed
    assert events[-1]["model"] == "fallback"
    assert fallback.calls == 1
    assert clock[0] <= .5


@pytest.mark.parametrize("fallback_count", [0, 1, 2])
@pytest.mark.parametrize("primary_attempts", [1, 2, 3])
def test_factory_attempts_and_validation_have_identical_worst_case(fallback_count, primary_attempts):
    class RecordingProvider:
        id = "gemini"

        def __init__(self, key, model, timeout_seconds, **options):
            self.model = model
            self.timeout_seconds = timeout_seconds
            self.attempts = options["max_attempts"]

    policy = resolve_task_policy(
        BARI_CHAT_POLICY, provider="gemini", model_id="primary",
        fallback_model_id="fallback-1" if fallback_count else None,
        secondary_fallback_model_id="fallback-2" if fallback_count == 2 else None,
        max_attempts=primary_attempts, timeout_seconds=1, retry_max_delay_seconds=5,
    )
    built = build_task_provider("synthetic-key", policy, provider_type=RecordingProvider)
    members = built.providers if fallback_count else [built]
    assert [member.attempts for member in members] == [primary_attempts] + [1] * fallback_count
    actual_attempts = sum(member.attempts for member in members)
    retry_seconds = sum((member.attempts - 1) * 5 for member in members)
    boundary = (115 - retry_seconds) / actual_attempts
    _validate_deadline("test", boundary, primary_attempts, 5, policy.fallback_model_ids)
    with pytest.raises(GatewayError, match="120-second"):
        _validate_deadline("test", boundary + .01, primary_attempts, 5, policy.fallback_model_ids)


def test_live_settings_remain_compatible_but_secondary_requires_staged_env_update():
    _validate_deadline("live card/chat", 35, 2, 8, ("gemini-3.5-flash-lite",))
    with pytest.raises(GatewayError):
        _validate_deadline("unsafe secondary", 35, 2, 8, ("gemini-3.5-flash-lite", "gemini-2.5-flash"))
    _validate_deadline("staged chat", 25, 2, 5, ("gemini-3.5-flash-lite", "gemini-2.5-flash"))


@pytest.mark.asyncio
@pytest.mark.parametrize("reason", ["close", "cancel", "timeout"])
async def test_actual_http_stream_is_closed_without_gc_on_termination(reason):
    class Upstream(httpx.AsyncByteStream):
        closed = False

        def __init__(self):
            self.waiting = asyncio.Event()

        async def __aiter__(self):
            yield b'data: {"candidates":[{"content":{"parts":[{"text":"Partial"}]}}]}\n\n'
            self.waiting.set()
            await asyncio.Event().wait()

        async def aclose(self):
            self.closed = True

    upstream = Upstream()
    async with httpx.AsyncClient(transport=httpx.MockTransport(
        lambda request: httpx.Response(200, stream=upstream)
    )) as client:
        provider = GeminiGenerationProvider("synthetic-key", "gemini-2.5-flash", 1, client, max_attempts=2)
        fallback = TrackingStream("unused")
        chain = FailoverGenerationProvider([provider, fallback])
        with use_budget(RequestBudget("http-cleanup", monotonic() + .15)):
            stream = chain.stream_bari_chat(REQUEST, [])
            assert (await anext(stream))["text"] == "Partial"
            if reason == "close":
                await stream.aclose()
            elif reason == "timeout":
                with pytest.raises(GatewayError, match="deadline"):
                    await anext(stream)
            else:
                pending = asyncio.create_task(anext(stream))
                await asyncio.wait_for(upstream.waiting.wait(), 1)
                pending.cancel()
                with pytest.raises(asyncio.CancelledError):
                    await pending
        assert upstream.closed
        assert fallback.calls == 0
