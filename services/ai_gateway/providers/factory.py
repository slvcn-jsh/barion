"""Shared task-provider construction for the gateway and bounded diagnostics."""
from __future__ import annotations

import httpx

from ..policies import EffectiveTaskPolicy, provider_attempt_limits
from .failover import FailoverGenerationProvider
from .gemini import GeminiGenerationProvider


def build_task_provider(api_key: str, policy: EffectiveTaskPolicy, *,
                        client: httpx.AsyncClient | None = None,
                        output_token_cap: int | None = None,
                        provider_type=GeminiGenerationProvider):
    common = {
        "retry_base_delay_seconds": policy.retry_base_delay_seconds,
        "retry_max_delay_seconds": policy.retry_max_delay_seconds,
        "temperature": policy.temperature, "thinking_level": policy.thinking,
    }
    if client is not None:
        common["client"] = client
    if output_token_cap is not None:
        common["max_output_tokens"] = output_token_cap
    fallback_models = policy.fallback_model_ids
    attempt_limits = provider_attempt_limits(policy.max_attempts, len(fallback_models))
    primary = provider_type(api_key, policy.model_id, policy.timeout_seconds,
                            max_attempts=attempt_limits[0], **common)
    if not fallback_models:
        return primary
    chain = [primary]
    for fallback_model, attempts in zip(fallback_models, attempt_limits[1:]):
        chain.append(
            provider_type(api_key, fallback_model, policy.timeout_seconds, max_attempts=attempts, **common)
        )
    return FailoverGenerationProvider(chain)
