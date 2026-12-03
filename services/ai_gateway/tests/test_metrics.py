from __future__ import annotations

from fastapi.testclient import TestClient

from services.ai_gateway.config import GatewaySettings
from services.ai_gateway.main import create_app
from services.ai_gateway.orchestration import GenerationOrchestrator
from services.ai_gateway.telemetry import TelemetryEvent, metrics_snapshot, record, reset_metrics


class _IdleProvider:
    id = "gemini"
    model = "gemini-3.8-flash"


def _settings() -> GatewaySettings:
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
        rate_limit_requests=5,
        rate_limit_window_seconds=60,
        daily_request_limit=5,
    )


def test_metrics_requires_auth_and_does_not_consume_quota():
    reset_metrics()
    app = create_app(_settings(), GenerationOrchestrator(_IdleProvider()))
    client = TestClient(app)

    unauth = client.get("/v1/metrics")
    assert unauth.status_code == 401

    headers = {"Authorization": "Bearer test-token"}
    authed = client.get("/v1/metrics", headers=headers)
    assert authed.status_code == 200
    assert authed.json()["status"] == "ok"
    assert authed.json()["totalRequests"] == 0
    assert authed.json()["alerts"] == []

    quota = client.get("/v1/quota", headers=headers)
    assert quota.json()["burst"]["remaining"] == 5
    assert quota.json()["daily"]["remaining"] == 5


def test_record_telemetry_updates_percentiles_fallback_rates_and_alerts():
    reset_metrics()
    for idx, latency in enumerate((200, 400, 600, 12_000, 800)):
        record(
            TelemetryEvent(
                requestId=f"req-{idx}",
                operation="card-generation",
                provider="gemini",
                model="gemini-3.8-flash",
                latencyMs=latency,
                success=idx != 3,
                inputTokens=100,
                outputTokens=40,
                errorCategory="rate_limited" if idx == 3 else None,
                diagnostics={"fallbackUsed": idx in {1, 3}},
            )
        )

    snap = metrics_snapshot()
    assert snap["totalRequests"] == 5
    assert snap["overallSuccessRate"] == 0.8
    assert snap["overallFallbackRate"] == 0.4

    op = snap["operations"]["card-generation"]
    assert op["total"] == 5
    assert op["succeeded"] == 4
    assert op["failed"] == 1
    assert op["fallbackRate"] == 0.4
    assert op["p50LatencyMs"] == 600
    assert op["p95LatencyMs"] == 12_000
    assert op["inputTokens"] == 500
    assert op["outputTokens"] == 200
    assert op["errorCategories"] == {"rate_limited": 1}

    assert set(snap["alerts"]) == {
        "card-generation:high_fallback_rate",
        "card-generation:high_p95_latency",
        "card-generation:high_rate_limit_errors",
    }
    assert "prompt" not in str(snap).lower()


def test_metrics_tracks_cooldown_idempotency_and_streaming_counters():
    reset_metrics()
    record(
        TelemetryEvent(
            requestId="req-stream-1",
            operation="bari-chat",
            provider="gemini",
            model="gemini-3.5-flash-lite",
            latencyMs=120,
            success=True,
            diagnostics={
                "streaming": True,
                "skippedModels": ["gemini-3.8-flash"],
            },
        )
    )
    record(
        TelemetryEvent(
            requestId="req-gen-dup",
            operation="card-generation",
            provider="gemini",
            model="gemini-3.5-flash-lite",
            latencyMs=3,
            success=True,
            diagnostics={"idempotencyHit": True},
        )
    )
    snap = metrics_snapshot()["operations"]
    assert snap["bari-chat"]["streamingRequests"] == 1
    assert snap["bari-chat"]["cooldownSkips"] == 1
    assert snap["card-generation"]["idempotencyHits"] == 1
