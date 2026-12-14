import asyncio
from types import SimpleNamespace

import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from services.ai_gateway.errors import GatewayError
from services.ingestion_api import service


def local_app(monkeypatch):
    monkeypatch.setenv("BARION_INGESTION_AUTH_MODE", "local")
    monkeypatch.setenv("BARION_ENV", "development")
    return service.create_app()


def test_non_loopback_cannot_use_local_extraction_or_spoof_forwarded_host(monkeypatch):
    app = local_app(monkeypatch)
    client = TestClient(app, client=("192.0.2.5", 1234))
    response = client.post("/v1/extract", headers={"X-Forwarded-For": "127.0.0.1"},
                           files={"file": ("x.pdf", b"fake", "application/pdf")})
    assert response.status_code == 401


def test_production_without_auth_configuration_fails_closed(monkeypatch):
    app = local_app(monkeypatch)
    app.state.production = True
    client = TestClient(app, client=("127.0.0.1", 1234))
    assert client.get("/health").json()["status"] == "misconfigured"
    assert client.post("/v1/extract", files={"file": ("x.pdf", b"fake")}).status_code == 503


def test_ingestion_environment_modes_are_normalized(monkeypatch):
    monkeypatch.setenv("BARION_INGESTION_AUTH_MODE", " LOCAL ")
    monkeypatch.setenv("BARION_ENV", " Production ")
    app = service.create_app()
    assert app.state.production is True
    assert TestClient(app).get("/health").json()["status"] == "misconfigured"


def test_supabase_mode_requires_valid_bearer_before_parsing(monkeypatch):
    app = local_app(monkeypatch)
    app.state.auth_mode = "supabase"
    class Authenticator:
        def authenticate(self, token):
            if token != "valid-session":
                raise GatewayError("authentication_error", "Invalid session.", 401)
            return SimpleNamespace(subject="user-id")
    app.state.authenticator = Authenticator()
    calls = []
    async def extract(content, timeout):
        calls.append(content)
        return {"pages": [{"locator": "Page 1", "text": "Supported text"}], "pageCount": 1}
    monkeypatch.setattr(service, "_run_extractor", extract)
    client = TestClient(app, client=("192.0.2.5", 1234))
    for headers in [{}, {"Authorization": "Bearer bad-session"}]:
        assert client.post("/v1/extract", headers=headers, files={"file": ("x.pdf", b"fake")}).status_code == 401
    assert calls == []
    response = client.post("/v1/extract", headers={"Authorization": "Bearer valid-session"},
                           files={"file": ("x.pdf", b"fake")})
    assert response.status_code == 200
    assert calls == [b"fake"]


def test_ingestion_rejects_raw_body_before_multipart_processing(monkeypatch):
    app = local_app(monkeypatch)
    client = TestClient(app, client=("127.0.0.1", 1234))
    assert client.post("/v1/extract", content=b"bad", headers={"Content-Length": str(service.MAX_BODY_BYTES + 1)}).status_code == 413


def test_untrusted_browser_origin_cannot_spend_local_extraction_capacity(monkeypatch):
    client = TestClient(local_app(monkeypatch), client=("127.0.0.1", 1234))
    response = client.post("/v1/extract", headers={"Origin": "https://untrusted.example"},
                           files={"file": ("x.pdf", b"fake")})
    assert response.status_code == 403


@pytest.mark.asyncio
async def test_extraction_concurrency_is_bounded_and_health_stays_responsive(monkeypatch):
    monkeypatch.setenv("BARION_INGESTION_MAX_CONCURRENT", "1")
    app = local_app(monkeypatch)
    started = asyncio.Event()
    complete = asyncio.Event()
    async def extract(content, timeout):
        started.set()
        await complete.wait()
        return {"pages": [], "pageCount": 1}
    monkeypatch.setattr(service, "_run_extractor", extract)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app, client=("127.0.0.1", 1234)), base_url="http://test") as client:
        first = asyncio.create_task(client.post("/v1/extract", files={"file": ("x.pdf", b"fake")}))
        await asyncio.wait_for(started.wait(), 2)
        assert (await client.get("/health")).status_code == 200
        second = await client.post("/v1/extract", files={"file": ("x.pdf", b"fake")})
        assert second.status_code == 503
        complete.set()
        assert (await first).status_code == 200


@pytest.mark.asyncio
async def test_timeout_terminates_worker_before_releasing_extraction_capacity(monkeypatch):
    class Process:
        returncode = None
        killed = False
        calls = 0
        async def communicate(self, content=None):
            self.calls += 1
            if self.calls == 1:
                await asyncio.sleep(2)
            return b"", None
        def kill(self):
            self.killed = True
            self.returncode = -9
    process = Process()
    async def spawn(*args, **kwargs):
        assert "GEMINI_API_KEY" not in kwargs["env"]
        return process
    monkeypatch.setattr(asyncio, "create_subprocess_exec", spawn)
    with pytest.raises(HTTPException) as error:
        await service._run_extractor(b"fake", .01)
    assert error.value.status_code == 504
    assert process.killed
    assert process.calls == 2


def test_production_supabase_ingestion_requires_explicit_https_origins_and_sets_headers(monkeypatch):
    monkeypatch.setenv("BARION_ENV", "production")
    monkeypatch.setenv("BARION_INGESTION_AUTH_MODE", "supabase")
    monkeypatch.setenv("SUPABASE_URL", "https://barion.supabase.co")

    for bad_origins in ("", "*", "http://barion.vercel.app", "https://*.vercel.app"):
        monkeypatch.setenv("BARION_ALLOWED_ORIGINS", bad_origins)
        with pytest.raises(ValueError):
            service.create_app()

    monkeypatch.setenv("BARION_ALLOWED_ORIGINS", "https://barion.vercel.app")
    app = service.create_app()
    client = TestClient(app)
    health = client.get("/health")
    assert health.status_code == 200
    assert health.headers["x-content-type-options"] == "nosniff"
    assert health.headers["cache-control"] == "no-store"
    assert health.headers["x-request-id"]


def test_ingestion_propagates_request_id_www_authenticate_and_daily_quota_headers(monkeypatch):
    monkeypatch.setenv("BARION_INGESTION_RATE_LIMIT_REQUESTS", "5")
    monkeypatch.setenv("BARION_INGESTION_DAILY_REQUEST_LIMIT", "1")
    app = local_app(monkeypatch)
    app.state.auth_mode = "supabase"

    class Authenticator:
        def authenticate(self, token):
            if token != "valid-session":
                raise GatewayError("authentication_error", "Invalid session.", 401)
            return SimpleNamespace(subject="quota-user")

    app.state.authenticator = Authenticator()

    async def extract(content, timeout):
        return {"pages": [{"locator": "Page 1", "text": "Supported text"}], "pageCount": 1}

    monkeypatch.setattr(service, "_run_extractor", extract)
    client = TestClient(app, client=("192.0.2.5", 1234))

    unauth = client.post("/v1/extract", headers={"X-Request-ID": "req-ing-401"}, files={"file": ("x.pdf", b"fake")})
    assert unauth.status_code == 401
    assert unauth.headers["www-authenticate"] == "Bearer"
    assert unauth.headers["x-request-id"] == "req-ing-401"

    first = client.post(
        "/v1/extract",
        headers={"Authorization": "Bearer valid-session", "X-Request-ID": "req-ing-200"},
        files={"file": ("x.pdf", b"fake")},
    )
    assert first.status_code == 200
    assert first.headers["x-request-id"] == "req-ing-200"
    assert first.headers["x-ratelimit-limit"] == "5"
    assert first.headers["x-ratelimit-remaining"] == "4"
    assert first.headers["x-ratelimit-daily-limit"] == "1"
    assert first.headers["x-ratelimit-daily-remaining"] == "0"

    second = client.post(
        "/v1/extract",
        headers={"Authorization": "Bearer valid-session", "X-Request-ID": "req-ing-429"},
        files={"file": ("x.pdf", b"fake")},
    )
    assert second.status_code == 429
    assert second.headers["x-request-id"] == "req-ing-429"
    assert int(second.headers["retry-after"]) >= 1


@pytest.mark.parametrize(
    "malformed_host",
    [
        "evil.example/health?bypass=1",
        "evil.example/health#frag",
        "evil.example@internal",
    ],
)
def test_ingestion_auth_origin_and_size_limits_ignore_malformed_host_headers(monkeypatch, malformed_host: str):
    app = local_app(monkeypatch)
    app.state.auth_mode = "supabase"

    class Authenticator:
        def authenticate(self, token):
            raise GatewayError("authentication_error", "Invalid session.", 401)

    app.state.authenticator = Authenticator()
    called = []

    async def extract(content, timeout):
        called.append(content)
        return {"pages": [{"locator": "Page 1", "text": "Should not run"}], "pageCount": 1}

    monkeypatch.setattr(service, "_run_extractor", extract)
    client = TestClient(app, client=("192.0.2.5", 1234))

    for route in ("/v1/extract", "/v1/extract-image"):
        unauth = client.post(
            route,
            headers={"Host": malformed_host},
            files={"file": ("x.pdf", b"fake")},
        )
        assert unauth.status_code == 401

        bad_origin = client.post(
            route,
            headers={"Host": malformed_host, "Origin": "https://untrusted.example"},
            files={"file": ("x.pdf", b"fake")},
        )
        assert bad_origin.status_code == 403

    assert called == []


def test_ingestion_trailing_slash_does_not_redirect_or_allow_extraction(monkeypatch):
    app = local_app(monkeypatch)
    app.state.auth_mode = "supabase"

    class Authenticator:
        def authenticate(self, token):
            raise GatewayError("authentication_error", "Invalid session.", 401)

    app.state.authenticator = Authenticator()
    client = TestClient(app, client=("192.0.2.5", 1234))

    for route in ("/v1/extract/", "/v1/extract-image/"):
        response = client.post(
            route,
            files={"file": ("x.pdf", b"fake")},
            follow_redirects=False,
        )
        assert response.status_code == 401


@pytest.mark.asyncio
async def test_route_level_dependency_enforces_auth_without_middleware_and_avoids_double_quota(monkeypatch):
    from starlette.requests import Request

    monkeypatch.setenv("BARION_INGESTION_RATE_LIMIT_REQUESTS", "2")
    app = local_app(monkeypatch)
    app.state.auth_mode = "supabase"

    class Authenticator:
        def authenticate(self, token):
            if token != "valid-session":
                raise GatewayError("authentication_error", "Invalid session.", 401)
            return SimpleNamespace(subject="direct-user")

    app.state.authenticator = Authenticator()

    unauth_request = Request({
        "type": "http",
        "asgi": {"version": "3.0"},
        "method": "POST",
        "path": "/v1/extract",
        "headers": [],
        "app": app,
        "client": ("192.0.2.5", 1234),
    })
    with pytest.raises(HTTPException) as unauth_error:
        await service._require_extraction_subject(unauth_request)
    assert unauth_error.value.status_code == 401

    bad_origin_request = Request({
        "type": "http",
        "asgi": {"version": "3.0"},
        "method": "POST",
        "path": "/v1/extract",
        "headers": [(b"origin", b"https://untrusted.example"), (b"authorization", b"Bearer valid-session")],
        "app": app,
        "client": ("192.0.2.5", 1234),
    })
    with pytest.raises(HTTPException) as origin_error:
        await service._require_extraction_subject(bad_origin_request)
    assert origin_error.value.status_code == 403

    async def extract(content, timeout):
        return {"pages": [{"locator": "Page 1", "text": "Supported text"}], "pageCount": 1}

    monkeypatch.setattr(service, "_run_extractor", extract)
    client = TestClient(app, client=("192.0.2.5", 1234))
    response = client.post(
        "/v1/extract",
        headers={"Authorization": "Bearer valid-session"},
        files={"file": ("x.pdf", b"fake")},
    )
    assert response.status_code == 200
    assert response.headers["x-ratelimit-remaining"] == "1"


def test_ingestion_rejects_negative_content_length_and_streaming_overflow(monkeypatch):
    app = local_app(monkeypatch)
    client = TestClient(app, client=("127.0.0.1", 1234))
    negative = client.post("/v1/extract", content=b"bad", headers={"Content-Length": "-5"})
    assert negative.status_code == 400

    monkeypatch.setattr(service, "MAX_BODY_BYTES", 64)
    oversized = client.post("/v1/extract", content=b"x" * 128)
    assert oversized.status_code == 413
