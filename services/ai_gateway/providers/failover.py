from __future__ import annotations

import logging
import asyncio
from time import monotonic
from dataclasses import replace
from typing import Sequence

from ..errors import GatewayError
from ..models import BariChatRequest, CardGenerationRequest, ClinicalVignetteRequest
from .base import BariChatResult, GenerationProvider, ProviderResult, VignetteResult
from ..request_context import ACTIVE_BUDGET, RequestBudget, use_budget

logger = logging.getLogger(__name__)

RECOVERABLE_ERROR_CODES = {
    "provider_unavailable",
    "provider_timeout",
    "provider_rate_limited",
    "invalid_provider_response",
}


class FailoverGenerationProvider:
    """
    Composes multiple providers in priority order.
    If the primary provider hits a recoverable error (e.g. 429 quota exhaustion,
    503 model demand spike, or network timeout), execution seamlessly cascades
    to the next provider.
    """

    def __init__(self, providers: Sequence[GenerationProvider]) -> None:
        if not providers:
            raise ValueError("FailoverGenerationProvider requires at least one provider.")
        self.providers = list(providers)
        self.primary = self.providers[0]
        self.id = self.primary.id
        self.model = self.primary.model

    async def generate_cards(self, request: CardGenerationRequest) -> ProviderResult:
        return await self._execute(lambda provider: provider.generate_cards(request), request.requestId)

    async def bari_chat(self, request: BariChatRequest, conversation_history: list[dict[str, str]]) -> BariChatResult:
        return await self._execute(lambda provider: provider.bari_chat(request, conversation_history), request.requestId or "chat")

    async def generate_vignettes(self, request: ClinicalVignetteRequest) -> VignetteResult:
        return await self._execute(lambda provider: provider.generate_vignettes(request), request.requestId)

    async def _execute(self, invoke, request_id: str):
        total = ACTIVE_BUDGET.get() or RequestBudget(request_id, monotonic() + 105)
        last_error: GatewayError | None = None
        attempted_models: list[str] = []
        for index, provider in enumerate(self.providers):
            remaining = total.remaining()
            if remaining <= .001:
                raise last_error or GatewayError("provider_timeout", "Provider chain deadline exceeded.", 504, True,
                    diagnostics={"requestId": total.request_id})
            later = self.providers[index + 1:]
            requested_reserve = sum(float(getattr(item, "timeout_seconds", 20)) for item in later)
            reserve = min(requested_reserve, remaining / 2) if later else 0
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
                return replace(result, provider_id=result.provider_id or provider.id,
                    model_id=result.model_id or provider.model,
                    diagnostics=_success_failover_diagnostics(result.diagnostics, attempted_models, index, last_error))
            except GatewayError as error:
                last_error = error
                _attach_failover_diagnostics(error, provider.model, attempted_models)
                if not error.recoverable or error.code not in RECOVERABLE_ERROR_CODES or not later:
                    raise
                logger.warning("Provider %s (%s) failed with %s; trying configured fallback.",
                               provider.id, provider.model, error.code)
        raise last_error or RuntimeError("No provider succeeded.")

    async def close(self) -> None:
        for provider in self.providers:
            if hasattr(provider, "close"):
                await provider.close()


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
) -> dict[str, object]:
    return {
        **(diagnostics or {}),
        "attemptedModels": list(attempted_models),
        "fallbackUsed": provider_index > 0,
        **(
            {"fallbackReason": getattr(previous_error, "code", type(previous_error).__name__)}
            if provider_index > 0 and previous_error is not None
            else {}
        ),
    }
