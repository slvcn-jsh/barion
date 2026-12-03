from __future__ import annotations

import json
import logging
import math
from collections import deque
from dataclasses import asdict, dataclass, field
from threading import Lock
from time import monotonic
from typing import Any

logger = logging.getLogger("barion.ai_gateway")
logger.setLevel(logging.INFO)


@dataclass(frozen=True, slots=True)
class TelemetryEvent:
    requestId: str
    operation: str
    provider: str
    model: str
    latencyMs: int
    success: bool
    inputTokens: int | None = None
    outputTokens: int | None = None
    candidateCount: int | None = None
    policyId: str | None = None
    logicalModelId: str | None = None
    promptVersion: str | None = None
    schemaVersion: str | None = None
    policyConfiguration: dict[str, Any] | None = None
    errorCategory: str | None = None
    diagnostics: dict[str, Any] | None = None


@dataclass(slots=True)
class _OperationStats:
    total: int = 0
    succeeded: int = 0
    failed: int = 0
    fallback_used: int = 0
    cooldown_skips: int = 0
    idempotency_hits: int = 0
    streaming_requests: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    latencies_ms: deque[int] = field(default_factory=lambda: deque(maxlen=500))
    error_categories: dict[str, int] = field(default_factory=dict)


def _percentile_ms(samples: deque[int], percentile: float) -> int:
    if not samples:
        return 0
    ordered = sorted(samples)
    index = min(len(ordered) - 1, max(0, math.ceil((len(ordered) - 1) * percentile)))
    return ordered[index]


class GatewayMetricsCollector:
    """Thread-safe bounded aggregator for redacted gateway operational metrics."""

    def __init__(self) -> None:
        self._lock = Lock()
        self._started_at = monotonic()
        self._operations: dict[str, _OperationStats] = {}

    def reset(self) -> None:
        with self._lock:
            self._started_at = monotonic()
            self._operations.clear()

    def observe(self, event: TelemetryEvent) -> None:
        diagnostics = event.diagnostics or {}
        fallback = bool(diagnostics.get("fallbackUsed"))
        cooldown_skipped = bool(diagnostics.get("skippedModels"))
        idempotency_hit = bool(diagnostics.get("idempotencyHit"))
        streaming = bool(diagnostics.get("streaming"))
        with self._lock:
            stats = self._operations.get(event.operation)
            if stats is None:
                stats = _OperationStats()
                self._operations[event.operation] = stats
            stats.total += 1
            if event.success:
                stats.succeeded += 1
            else:
                stats.failed += 1
            if fallback:
                stats.fallback_used += 1
            if cooldown_skipped:
                stats.cooldown_skips += 1
            if idempotency_hit:
                stats.idempotency_hits += 1
            if streaming:
                stats.streaming_requests += 1
            if isinstance(event.inputTokens, int) and event.inputTokens >= 0:
                stats.input_tokens += event.inputTokens
            if isinstance(event.outputTokens, int) and event.outputTokens >= 0:
                stats.output_tokens += event.outputTokens
            if isinstance(event.latencyMs, int) and event.latencyMs >= 0:
                stats.latencies_ms.append(event.latencyMs)
            if event.errorCategory:
                stats.error_categories[event.errorCategory] = stats.error_categories.get(event.errorCategory, 0) + 1

    def snapshot(self) -> dict[str, object]:
        with self._lock:
            uptime_seconds = max(0, int(monotonic() - self._started_at))
            total_requests = 0
            total_succeeded = 0
            total_fallback = 0
            operations_payload: dict[str, object] = {}
            alerts: list[str] = []

            for op_name, stats in sorted(self._operations.items()):
                total_requests += stats.total
                total_succeeded += stats.succeeded
                total_fallback += stats.fallback_used
                fallback_rate = round(stats.fallback_used / stats.total, 4) if stats.total else 0.0
                p50 = _percentile_ms(stats.latencies_ms, 0.50)
                p95 = _percentile_ms(stats.latencies_ms, 0.95)
                operations_payload[op_name] = {
                    "total": stats.total,
                    "succeeded": stats.succeeded,
                    "failed": stats.failed,
                    "fallbackRate": fallback_rate,
                    "cooldownSkips": stats.cooldown_skips,
                    "idempotencyHits": stats.idempotency_hits,
                    "streamingRequests": stats.streaming_requests,
                    "p50LatencyMs": p50,
                    "p95LatencyMs": p95,
                    "inputTokens": stats.input_tokens,
                    "outputTokens": stats.output_tokens,
                    "errorCategories": dict(stats.error_categories),
                }
                if stats.total >= 5 and fallback_rate > 0.30:
                    alerts.append(f"{op_name}:high_fallback_rate")
                if p95 > 10_000:
                    alerts.append(f"{op_name}:high_p95_latency")
                rate_limited = stats.error_categories.get("rate_limited", 0) + stats.error_categories.get("provider_rate_limited", 0)
                if stats.total >= 5 and (rate_limited / stats.total) > 0.05:
                    alerts.append(f"{op_name}:high_rate_limit_errors")

            return {
                "uptimeSeconds": uptime_seconds,
                "totalRequests": total_requests,
                "overallSuccessRate": round(total_succeeded / total_requests, 4) if total_requests else 1.0,
                "overallFallbackRate": round(total_fallback / total_requests, 4) if total_requests else 0.0,
                "operations": operations_payload,
                "alerts": alerts,
            }


_METRICS = GatewayMetricsCollector()


def reset_metrics() -> None:
    """Clear accumulated operational metrics (intended for test isolation)."""
    _METRICS.reset()


def metrics_snapshot() -> dict[str, object]:
    """Return redacted gateway operational metrics across operations."""
    return _METRICS.snapshot()


def record(event: TelemetryEvent) -> None:
    # Deliberately excludes prompts, source content, provider keys, and auth headers.
    _METRICS.observe(event)
    message = json.dumps(asdict(event), separators=(",", ":"))
    sink = _telemetry_sink()
    if event.success:
        sink.info(message)
    else:
        sink.warning(message)


def _telemetry_sink() -> logging.Logger:
    uvicorn_logger = logging.getLogger("uvicorn.error")
    return uvicorn_logger if uvicorn_logger.hasHandlers() else logger
