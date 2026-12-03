"""Shared task-provider construction for the gateway and bounded diagnostics."""
from __future__ import annotations

import httpx

from ..policies import EffectiveTaskPolicy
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
    primary = provider_type(api_key, policy.model_id, policy.timeout_seconds,
                            max_attempts=policy.max_attempts, **common)
    if not policy.fallback_model_id:
        return primary
    fallback = provider_type(api_key, policy.fallback_model_id, policy.timeout_seconds,
                             max_attempts=min(2, policy.max_attempts), **common)
    return FailoverGenerationProvider([primary, fallback])
