from __future__ import annotations

from datetime import datetime, timedelta, timezone
from importlib.metadata import version as package_version
import os
from uuid import uuid4

import fastapi
import jwt
import pytest
import starlette
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from starlette.requests import Request

os.environ.setdefault("BARION_AI_GATEWAY_AUTH_TOKEN", "module-test-token")

from ..config import GatewaySettings
from ..errors import GatewayError
from ..main import create_app
from ..security import SupabaseJWTAuthenticator, enforce_body_limit, normalized_scope_path
from .test_gateway import FakeJWKClient, FakeProvider


def _prod_settings(**changes) -> GatewaySettings:
    values = {
        "auth_mode": "supabase",
        "auth_token": None,
        "supabase_issuer": "https://project-ref.supabase.co/auth/v1",
        "supabase_jwks_url": "https://project-ref.supabase.co/auth/v1/.well-known/jwks.json",
        "jwt_audience": "authenticated",
        "max_access_token_lifetime_seconds": 3600,
        "allowed_origins": ("https://barion-lemon.vercel.app",),
        "generation_provider": "gemini",
        "generation_model": "test-model",
        "gemini_api_key": "provider-secret",
        "provider_timeout_seconds": 30,
        "provider_max_attempts": 4,
        "provider_retry_base_delay_seconds": 1,
        "provider_retry_max_delay_seconds": 16,
        "max_request_bytes": 1024,
        "max_input_characters": 180_000,
        "environment": "production",
    }
    values.update(changes)
    return GatewaySettings(**values)


def _supabase_authenticator():
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    authenticator = SupabaseJWTAuthenticator(
        "https://project-ref.supabase.co/auth/v1",
        "authenticated",
        "https://project-ref.supabase.co/auth/v1/.well-known/jwks.json",
        3600,
        FakeJWKClient(private_key.public_key()),
    )
    return authenticator, private_key


def _parse_version_tuple(raw_version: str) -> tuple[int, ...]:
    parts: list[int] = []
    for segment in raw_version.split(".")[:3]:
        digits = "".join(ch for ch in segment if ch.isdigit())
        parts.append(int(digits or "0"))
    return tuple(parts)


def test_python_runtime_security_dependencies_meet_patched_floors():
    assert _parse_version_tuple(starlette.__version__) >= (1, 3, 1)
    assert _parse_version_tuple(fastapi.__version__) >= (0, 133, 0)
    assert _parse_version_tuple(jwt.__version__) >= (2, 15, 0)
    assert _parse_version_tuple(package_version("python-multipart")) >= (0, 0, 27)


def test_normalized_scope_path_is_independent_of_untrusted_host_header():
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "https",
        "path": "/v1/extract-image/",
        "raw_path": b"/v1/extract-image/",
        "query_string": b"",
        "headers": [(b"host", b"evil.example/v1/health?bypass=1#frag")],
    }
    request = Request(scope)
    assert normalized_scope_path(request) == "/v1/extract-image"


@pytest.mark.parametrize(
    "malformed_host",
    [
        "evil.example/v1/health?x=1",
        "evil.example@internal",
        "evil.example/v1/health#frag",
    ],
)
def test_gateway_controls_cannot_be_bypassed_by_malformed_host_headers(malformed_host: str):
    authenticator, _ = _supabase_authenticator()
    app = create_app(
        settings=_prod_settings(),
        orchestrator=FakeProvider(),
        authenticator=authenticator,
    )
    client = TestClient(app)

    origin_rejected = client.post(
        "/v1/card-generation",
        headers={
            "Host": malformed_host,
            "Origin": "https://untrusted.example",
            "Content-Type": "application/json",
        },
        content=b"{}",
    )
    assert origin_rejected.status_code == 403

    unauth_rejected = client.post(
        "/v1/card-generation",
        headers={
            "Host": malformed_host,
            "Origin": "https://barion-lemon.vercel.app",
            "Content-Type": "application/json",
        },
        content=b"{}",
    )
    assert unauth_rejected.status_code == 401

    oversized_rejected = client.post(
        "/v1/card-generation",
        headers={
            "Host": malformed_host,
            "Origin": "https://barion-lemon.vercel.app",
            "Content-Type": "application/json",
        },
        content=b"x" * 2048,
    )
    assert oversized_rejected.status_code == 413


def test_gateway_trailing_slash_does_not_redirect_or_bypass_origin_controls():
    authenticator, _ = _supabase_authenticator()
    app = create_app(
        settings=_prod_settings(),
        orchestrator=FakeProvider(),
        authenticator=authenticator,
    )
    client = TestClient(app)

    untrusted = client.post(
        "/v1/card-generation/",
        headers={"Origin": "https://untrusted.example", "Content-Type": "application/json"},
        content=b"{}",
        follow_redirects=False,
    )
    assert untrusted.status_code == 403

    trusted = client.post(
        "/v1/extract-image/",
        headers={"Origin": "https://barion-lemon.vercel.app"},
        content=b"small",
        follow_redirects=False,
    )
    assert trusted.status_code == 404


@pytest.mark.asyncio
async def test_enforce_body_limit_rejects_negative_content_length_and_aborts_streaming_overflow():
    negative_scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "method": "POST",
        "path": "/v1/card-generation",
        "headers": [(b"content-length", b"-1")],
    }
    with pytest.raises(GatewayError) as negative_error:
        await enforce_body_limit(Request(negative_scope), 1024)
    assert negative_error.value.status_code == 400

    received_chunks = 0

    async def stream_receive():
        nonlocal received_chunks
        received_chunks += 1
        return {"type": "http.request", "body": b"A" * 600, "more_body": received_chunks < 10}

    streaming_scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "method": "POST",
        "path": "/v1/card-generation",
        "headers": [],
    }
    with pytest.raises(GatewayError) as overflow_error:
        await enforce_body_limit(Request(streaming_scope, receive=stream_receive), 1024)
    assert overflow_error.value.status_code == 413
    assert received_chunks == 2


def test_supabase_authenticator_rejects_unrecognized_jwt_crit_header():
    authenticator, private_key = _supabase_authenticator()
    now = datetime.now(timezone.utc)
    claims = {
        "iss": "https://project-ref.supabase.co/auth/v1",
        "aud": "authenticated",
        "exp": now + timedelta(minutes=15),
        "iat": now,
        "sub": str(uuid4()),
        "role": "authenticated",
        "aal": "aal1",
        "session_id": str(uuid4()),
        "is_anonymous": False,
    }
    token = jwt.encode(
        claims,
        private_key,
        algorithm="RS256",
        headers={"kid": "test-key", "crit": ["x-unknown-policy"], "x-unknown-policy": True},
    )
    with pytest.raises(GatewayError) as auth_error:
        authenticator.authenticate(token)
    assert auth_error.value.status_code == 401
