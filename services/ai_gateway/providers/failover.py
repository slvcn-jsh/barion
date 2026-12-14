from __future__ import annotations

import logging
import asyncio
from collections.abc import AsyncIterator, Callable, Sequence
from time import monotonic
from dataclasses import replace

from ..errors import GatewayError
from ..models import BariChatRequest, CardGenerationRequest, ClinicalVignetteRequest, StudyGuideRequest
from .base import BariChatResult, GenerationProvider, ProviderResult, StudyGuideResult, VignetteResult
from ..request_context import ACTIVE_BUDGET, RequestBudget, use_budget

logger = logging.getLogger(__name__)

RECOVERABLE_ERROR_CODES = {
    "provider_unavailable",
    "provider_timeout",
    "provider_rate_limited",
    "invalid_provider_response",
}

_COOLDOWN_ERROR_CODES = frozenset({
    "provider_unavailable",
    "provider_rate_limited",
    "provider_timeout",
    "provider_rejected_request",
})

_REJECTED_NOT_FOUND_COOLDOWN_SECONDS = 300.0


class FailoverGenerationProvider:
    """
    Composes multiple providers in priority order.
    If the primary provider hits a recoverable error (e.g. 429 quota exhaustion,
    503 model demand spike, or network timeout), execution seamlessly cascades
    to the next provider and places the degraded provider on a temporary cooldown.
    """

    def __init__(
        self,
        providers: Sequence[GenerationProvider],
        *,
        cooldown_seconds: float = 45.0,
        clock: Callable[[], float] = monotonic,
    ) -> None:
        if not providers:
            raise ValueError("FailoverGenerationProvider requires at least one provider.")
        if cooldown_seconds < 0:
            raise ValueError("cooldown_seconds must be non-negative.")
        self.providers = list(providers)
        self.primary = self.providers[0]
        self.id = self.primary.id
        self.model = self.primary.model
        self.cooldown_seconds = float(cooldown_seconds)
        self._clock = clock
        self._cooldowns: dict[int, tuple[float, str]] = {}

    async def generate_cards(self, request: CardGenerationRequest) -> ProviderResult:
        return await self._execute(lambda provider: provider.generate_cards(request), request.requestId)

    async def bari_chat(self, request: BariChatRequest, conversation_history: list[dict[str, str]]) -> BariChatResult:
        return await self._execute(lambda provider: provider.bari_chat(request, conversation_history), request.requestId or "chat")

    async def generate_vignettes(self, request: ClinicalVignetteRequest) -> VignetteResult:
        return await self._execute(lambda provider: provider.generate_vignettes(request), request.requestId)

    async def generate_study_guide(self, request: StudyGuideRequest) -> StudyGuideResult:
        return await self._execute(lambda provider: provider.generate_study_guide(request), request.requestId)

    async def stream_bari_chat(
        self,
        request: BariChatRequest,
        conversation_history: list[dict[str, str]],
    ) -> AsyncIterator[dict[str, object]]:
        total = ACTIVE_BUDGET.get() or RequestBudget(request.requestId or "chat-stream", self._clock() + 105, self._clock)
        now = self._clock()
        for idx, (expires_at, _) in list(self._cooldowns.items()):
            if expires_at <= now:
                del self._cooldowns[idx]

        active_indices = [idx for idx in range(len(self.providers)) if idx not in self._cooldowns]
        cooled_indices = [idx for idx in range(len(self.providers)) if idx in self._cooldowns]
        skipped_models = [self.providers[idx].model for idx in cooled_indices] if active_indices else []
        skipped_reason = self._cooldowns[cooled_indices[0]][1] if (active_indices and cooled_indices) else None
        attempt_order = active_indices + cooled_indices if active_indices else list(range(len(self.providers)))

        last_error: GatewayError | None = None
        attempted_models: list[str] = []
        for attempt_pos, idx in enumerate(attempt_order):
            provider = self.providers[idx]
            remaining = total.remaining()
            if remaining <= .001:
                raise last_error or GatewayError("provider_timeout", "Provider chain deadline exceeded.", 504, True,
                    diagnostics={"requestId": total.request_id})
            later_indices = attempt_order[attempt_pos + 1:]
            later = [self.providers[later_idx] for later_idx in later_indices]
            requested_reserve = _reserve_seconds(self.providers, later_indices, self._cooldowns)
            reserve = min(requested_reserve, remaining / 2) if later and requested_reserve > 0 else 0
            stage = RequestBudget(total.request_id, total.clock() + remaining - reserve, total.clock)
            attempted_models.append(provider.model)
            emitted_delta = False
            try:
                if hasattr(provider, "stream_bari_chat"):
                    stream = _stream_with_budget(provider, request, conversation_history, stage)
                    try:
                        async for event in stream:
                            if event.get("type") == "delta":
                                if isinstance(event.get("text"), str) and event["text"]:
                                    emitted_delta = True
                                yield event
                            elif event.get("type") == "done":
                                self._cooldowns.pop(idx, None)
                                effective_skipped = skipped_models if idx not in cooled_indices else []
                                yield {
                                    **event,
                                    "provider": event.get("provider") or provider.id,
                                    "model": event.get("model") or provider.model,
                                    "diagnostics": _success_failover_diagnostics(
                                        event.get("diagnostics") if isinstance(event.get("diagnostics"), dict) else None,
                                        attempted_models,
                                        attempt_pos,
                                        last_error,
                                        skipped_models=effective_skipped,
                                        skipped_reason=skipped_reason if effective_skipped else None,
                                    ),
                                }
                                return
                    finally:
                        await stream.aclose()
                else:
                    with use_budget(stage):
                        result = await asyncio.wait_for(
                            provider.bari_chat(request, conversation_history),
                            timeout=max(.001, stage.remaining()),
                        )
                    self._cooldowns.pop(idx, None)
                    effective_skipped = skipped_models if idx not in cooled_indices else []
                    if result.message:
                        emitted_delta = True
                        yield {"type": "delta", "text": result.message}
                    yield {
                        "type": "done",
                        "provider": result.provider_id or provider.id,
                        "model": result.model_id or provider.model,
                        "requestId": result.request_id,
                        "usage": result.usage,
                        "diagnostics": _success_failover_diagnostics(
                            result.diagnostics,
                            attempted_models,
                            attempt_pos,
                            last_error,
                            skipped_models=effective_skipped,
                            skipped_reason=skipped_reason if effective_skipped else None,
                        ),
                    }
                    return
            except TimeoutError as error:
                normalized = GatewayError(
                    "provider_timeout",
                    "Provider stage deadline exceeded.",
                    504,
                    not emitted_delta,
                    provider.id,
                    {"requestId": total.request_id, "model": provider.model, "timeoutPhase": "provider-budget"},
                )
                last_error = normalized
                self._maybe_cooldown(idx, normalized)
                _attach_failover_diagnostics(normalized, provider.model, attempted_models)
                if emitted_delta or not later:
                    if emitted_delta:
                        normalized.diagnostics["partialStream"] = True
                    raise normalized from error
                logger.warning("Streaming provider %s (%s) timed out; trying configured fallback.",
                               provider.id, provider.model)
            except GatewayError as error:
                last_error = error
                self._maybe_cooldown(idx, error)
                _attach_failover_diagnostics(error, provider.model, attempted_models)
                can_failover = bool(later) and (
                    error.code == "provider_rejected_request"
                    or (error.recoverable and error.code in RECOVERABLE_ERROR_CODES)
                )
                if emitted_delta or not can_failover:
                    if emitted_delta:
                        error.diagnostics["partialStream"] = True
                        error.recoverable = False
                    raise
                logger.warning("Streaming provider %s (%s) failed with %s; trying configured fallback.",
                               provider.id, provider.model, error.code)
        raise last_error or RuntimeError("No provider succeeded.")

    async def _execute(self, invoke, request_id: str):
        total = ACTIVE_BUDGET.get() or RequestBudget(request_id, self._clock() + 105, self._clock)
        now = self._clock()
        for idx, (expires_at, _) in list(self._cooldowns.items()):
            if expires_at <= now:
                del self._cooldowns[idx]

        active_indices = [idx for idx in range(len(self.providers)) if idx not in self._cooldowns]
        cooled_indices = [idx for idx in range(len(self.providers)) if idx in self._cooldowns]
        skipped_models = [self.providers[idx].model for idx in cooled_indices] if active_indices else []
        skipped_reason = self._cooldowns[cooled_indices[0]][1] if (active_indices and cooled_indices) else None
        attempt_order = active_indices + cooled_indices if active_indices else list(range(len(self.providers)))

        last_error: GatewayError | None = None
        attempted_models: list[str] = []
        for attempt_pos, idx in enumerate(attempt_order):
            provider = self.providers[idx]
            remaining = total.remaining()
            if remaining <= .001:
                raise last_error or GatewayError("provider_timeout", "Provider chain deadline exceeded.", 504, True,
                    diagnostics={"requestId": total.request_id})
            later_indices = attempt_order[attempt_pos + 1:]
            later = [self.providers[later_idx] for later_idx in later_indices]
            requested_reserve = _reserve_seconds(self.providers, later_indices, self._cooldowns)
            reserve = min(requested_reserve, remaining / 2) if later and requested_reserve > 0 else 0
            stage = RequestBudget(total.request_id, total.clock() + remaining - reserve, total.clock)
            attempted_models.append(provider.model)
            try:
                with use_budget(stage):
                    try:
                        result = await asyncio.wait_for(invoke(provider), timeout=max(.001, stage.remaining()))
                    except TimeoutError as error:
                        raise GatewayError("provider_timeout", "Provider stage deadline exceeded.", 504, True, provider.id,
                            {"requestId": total.request_id, "model": provider.model, "timeoutPhase": "provider-budget"}) from error
                if stage.remaining() <= 0:
                    raise GatewayError("provider_timeout", "Provider stage deadline exceeded.", 504, True, provider.id,
                        {"requestId": total.request_id, "model": provider.model})
                self._cooldowns.pop(idx, None)
                effective_skipped = skipped_models if idx not in cooled_indices else []
                return replace(
                    result,
                    provider_id=result.provider_id or provider.id,
                    model_id=result.model_id or provider.model,
                    diagnostics=_success_failover_diagnostics(
                        result.diagnostics,
                        attempted_models,
                        attempt_pos,
                        last_error,
                        skipped_models=effective_skipped,
                        skipped_reason=skipped_reason if effective_skipped else None,
                    ),
                )
            except GatewayError as error:
                last_error = error
                self._maybe_cooldown(idx, error)
                _attach_failover_diagnostics(error, provider.model, attempted_models)
                can_failover = bool(later) and (
                    error.code == "provider_rejected_request"
                    or (error.recoverable and error.code in RECOVERABLE_ERROR_CODES)
                )
                if not can_failover:
                    raise
                logger.warning("Provider %s (%s) failed with %s; trying configured fallback.",
                               provider.id, provider.model, error.code)
        raise last_error or RuntimeError("No provider succeeded.")

    def _maybe_cooldown(self, idx: int, error: GatewayError) -> None:
        if error.code in _COOLDOWN_ERROR_CODES and len(self.providers) > 1 and self.cooldown_seconds > 0:
            self._cooldowns[idx] = (self._clock() + _cooldown_duration(error, self.cooldown_seconds), error.code)

    async def close(self) -> None:
        for provider in self.providers:
            if hasattr(provider, "close"):
                await provider.close()


async def _stream_with_budget(
    provider: GenerationProvider,
    request: BariChatRequest,
    history: list[dict[str, str]],
    stage: RequestBudget,
) -> AsyncIterator[dict[str, object]]:
    stream = provider.stream_bari_chat(request, history).__aiter__()
    try:
        while True:
            remaining = stage.remaining()
            if remaining <= .001:
                raise TimeoutError("Provider stage deadline exceeded.")
            try:
                # Scope context to each read: anext/aclose may run in different tasks.
                with use_budget(stage):
                    event = await asyncio.wait_for(stream.__anext__(), timeout=remaining)
            except StopAsyncIteration:
                return
            yield event
    finally:
        close = getattr(stream, "aclose", None)
        if close is not None:
            await close()


def _cooldown_duration(error: GatewayError, base_cooldown: float) -> float:
    if error.code == "provider_rejected_request" and (error.diagnostics or {}).get("providerStatus") == 404:
        return max(base_cooldown, _REJECTED_NOT_FOUND_COOLDOWN_SECONDS)
    return base_cooldown


def _reserve_seconds(
    providers: Sequence[GenerationProvider],
    later_indices: Sequence[int],
    cooldowns: dict[int, tuple[float, str]],
) -> float:
    return sum(
        float(getattr(providers[later_idx], "timeout_seconds", 20))
        for later_idx in later_indices
        if cooldowns.get(later_idx, (0.0, ""))[1] != "provider_rejected_request"
    )


def _attach_failover_diagnostics(
    error: Exception,
    failed_model: str,
    attempted_models: list[str],
) -> None:
    if not isinstance(error, GatewayError):
        return
    error.diagnostics = {
        **(error.diagnostics or {}),
        "failedModel": failed_model,
        "model": failed_model,
        "attemptedModels": list(attempted_models),
    }


def _success_failover_diagnostics(
    diagnostics: dict[str, object] | None,
    attempted_models: list[str],
    provider_index: int,
    previous_error: Exception | None,
    *,
    skipped_models: list[str] | None = None,
    skipped_reason: str | None = None,
) -> dict[str, object]:
    payload: dict[str, object] = {
        **(diagnostics or {}),
        "attemptedModels": list(attempted_models),
        "fallbackUsed": provider_index > 0 or bool(skipped_models),
    }
    if provider_index > 0 and previous_error is not None:
        payload["fallbackReason"] = getattr(previous_error, "code", type(previous_error).__name__)
    elif skipped_models and skipped_reason:
        payload["fallbackReason"] = f"cooldown:{skipped_reason}"
        payload["skippedModels"] = list(skipped_models)
    return payload
