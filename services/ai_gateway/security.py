from __future__ import annotations

import hmac
from collections import OrderedDict, deque
from dataclasses import dataclass
from time import monotonic
from typing import Protocol
from uuid import UUID

import jwt
from fastapi import Header, Request
from jwt import PyJWKClient
from jwt.exceptions import InvalidTokenError, PyJWKClientError

from .errors import GatewayError


@dataclass(frozen=True, slots=True)
class GatewayIdentity:
    subject: str
    session_id: str
    role: str


@dataclass(frozen=True, slots=True)
class RateLimitSnapshot:
    limit: int
    remaining: int
    window_seconds: int
    reset_after_seconds: int
    daily_limit: int | None
    daily_remaining: int | None
    daily_window_seconds: int
    daily_reset_after_seconds: int | None


class GatewayAuthenticator(Protocol):
    def authenticate(self, token: str) -> GatewayIdentity: ...


class StaticTokenAuthenticator:
    def __init__(self, expected_token: str) -> None:
        if not expected_token:
            raise GatewayError("configuration_error", "Static gateway token is required.", 503)
        self.expected_token = expected_token

    def authenticate(self, token: str) -> GatewayIdentity:
        if not hmac.compare_digest(token, self.expected_token):
            raise _authentication_error()
        return GatewayIdentity("local-development-client", "static-token", "development")


class SupabaseJWTAuthenticator:
    def __init__(
        self,
        issuer: str,
        audience: str,
        jwks_url: str,
        maximum_lifetime_seconds: int,
        jwk_client: PyJWKClient | None = None,
    ) -> None:
        self.issuer = issuer
        self.audience = audience
        self.maximum_lifetime_seconds = maximum_lifetime_seconds
        self.jwk_client = jwk_client or PyJWKClient(
            jwks_url,
            cache_keys=True,
            cache_jwk_set=True,
            lifespan=300,
            timeout=5,
        )

    def authenticate(self, token: str) -> GatewayIdentity:
        try:
            signing_key = self.jwk_client.get_signing_key_from_jwt(token)
            claims = jwt.decode(
                token,
                signing_key.key,
                algorithms=["RS256", "ES256"],
                audience=self.audience,
                issuer=self.issuer,
                leeway=30,
                options={"require": ["iss", "aud", "exp", "iat", "sub", "role", "aal", "session_id", "is_anonymous"]},
            )
            subject = _uuid_claim(claims, "sub")
            session_id = _uuid_claim(claims, "session_id")
            issued_at = claims["iat"]
            expires_at = claims["exp"]
            if not isinstance(issued_at, (int, float)) or not isinstance(expires_at, (int, float)):
                raise ValueError("Invalid token timestamps")
            if expires_at <= issued_at or expires_at - issued_at > self.maximum_lifetime_seconds:
                raise ValueError("Access token lifetime is not allowed")
            if claims["role"] != "authenticated" or claims["aal"] not in {"aal1", "aal2"}:
                raise ValueError("Access token role or assurance level is not allowed")
            if claims["is_anonymous"] is not False:
                raise ValueError("Anonymous access is not allowed")
            return GatewayIdentity(subject, session_id, claims["role"])
        except (InvalidTokenError, PyJWKClientError, KeyError, TypeError, ValueError):
            raise _authentication_error() from None


class InMemoryRateLimiter:
    def __init__(
        self,
        limit: int = 30,
        window_seconds: int = 60,
        max_identities: int = 10_000,
        daily_limit: int | None = None,
        daily_window_seconds: int = 86_400,
    ) -> None:
        if min(limit, window_seconds, max_identities) < 1:
            raise ValueError("Rate-limit bounds must be positive.")
        if daily_limit is not None and min(daily_limit, daily_window_seconds) < 1:
            raise ValueError("Daily rate-limit bounds must be positive.")
        self.limit = limit
        self.window_seconds = window_seconds
        self.max_identities = max_identities
        self.daily_limit = daily_limit
        self.daily_window_seconds = daily_window_seconds
        self._requests: OrderedDict[str, deque[float]] = OrderedDict()
        self._daily_requests: OrderedDict[str, deque[float]] = OrderedDict()

    def check(self, key: str) -> RateLimitSnapshot:
        now = monotonic()
        # Last-access ordering lets expired identity buckets leave memory without
        # dropping live rate limits when an attacker fills the identity capacity.
        while self._requests:
            oldest_key, oldest = next(iter(self._requests.items()))
            if oldest and oldest[-1] > now - self.window_seconds:
                break
            del self._requests[oldest_key]
        timestamps = self._requests.get(key)
        if timestamps is None:
            if len(self._requests) >= self.max_identities:
                raise GatewayError("rate_limited", "Gateway rate-limit capacity reached.", 429, True)
            timestamps = self._requests[key] = deque()
        while timestamps and timestamps[0] <= now - self.window_seconds:
            timestamps.popleft()
        if len(timestamps) >= self.limit:
            retry_after = max(1, int(self.window_seconds - (now - timestamps[0])) + 1)
            raise GatewayError(
                "rate_limited",
                "Gateway request limit reached.",
                429,
                True,
                diagnostics={"retryAfterSeconds": retry_after},
            )

        daily_timestamps: deque[float] | None = None
        if self.daily_limit is not None:
            while self._daily_requests:
                oldest_key, oldest = next(iter(self._daily_requests.items()))
                if oldest and oldest[-1] > now - self.daily_window_seconds:
                    break
                del self._daily_requests[oldest_key]
            daily_timestamps = self._daily_requests.get(key)
            if daily_timestamps is None:
                if len(self._daily_requests) >= self.max_identities:
                    raise GatewayError("rate_limited", "Daily rate-limit capacity reached.", 429, True)
                daily_timestamps = self._daily_requests[key] = deque()
            while daily_timestamps and daily_timestamps[0] <= now - self.daily_window_seconds:
                daily_timestamps.popleft()
            if len(daily_timestamps) >= self.daily_limit:
                retry_after = max(1, int(self.daily_window_seconds - (now - daily_timestamps[0])) + 1)
                raise GatewayError(
                    "rate_limited",
                    "Daily AI request limit reached.",
                    429,
                    True,
                    diagnostics={"retryAfterSeconds": retry_after},
                )

        timestamps.append(now)
        self._requests.move_to_end(key)
        if daily_timestamps is not None:
            daily_timestamps.append(now)
            self._daily_requests.move_to_end(key)
        return self._build_snapshot(key, now)

    def snapshot(self, key: str) -> RateLimitSnapshot:
        """Return remaining burst/daily quota for `key` without consuming quota or mutating buckets."""
        return self._build_snapshot(key, monotonic())

    def _build_snapshot(self, key: str, now: float) -> RateLimitSnapshot:
        timestamps = self._requests.get(key)
        if timestamps is not None:
            while timestamps and timestamps[0] <= now - self.window_seconds:
                timestamps.popleft()
        burst_count = len(timestamps) if timestamps is not None else 0
        burst_remaining = max(0, self.limit - burst_count)
        burst_reset = (
            max(1, int(self.window_seconds - (now - timestamps[0])) + 1)
            if timestamps
            else 0
        )

        daily_remaining: int | None = None
        daily_reset: int | None = None
        if self.daily_limit is not None:
            daily_timestamps = self._daily_requests.get(key)
            if daily_timestamps is not None:
                while daily_timestamps and daily_timestamps[0] <= now - self.daily_window_seconds:
                    daily_timestamps.popleft()
            daily_count = len(daily_timestamps) if daily_timestamps is not None else 0
            daily_remaining = max(0, self.daily_limit - daily_count)
            daily_reset = (
                max(1, int(self.daily_window_seconds - (now - daily_timestamps[0])) + 1)
                if daily_timestamps
                else 0
            )

        return RateLimitSnapshot(
            limit=self.limit,
            remaining=burst_remaining,
            window_seconds=self.window_seconds,
            reset_after_seconds=burst_reset,
            daily_limit=self.daily_limit,
            daily_remaining=daily_remaining,
            daily_window_seconds=self.daily_window_seconds,
            daily_reset_after_seconds=daily_reset,
        )


def require_gateway_identity(authenticator: GatewayAuthenticator, *, consume_quota: bool = True):
    async def dependency(request: Request, authorization: str | None = Header(default=None)) -> GatewayIdentity:
        scheme, _, token = (authorization or "").partition(" ")
        if scheme.lower() != "bearer" or not token:
            raise _authentication_error()
        identity = authenticator.authenticate(token)
        request.state.rate_limit_snapshot = (
            request.app.state.rate_limiter.check(identity.subject)
            if consume_quota
            else request.app.state.rate_limiter.snapshot(identity.subject)
        )
        request.state.gateway_identity = identity
        return identity

    return dependency


def _uuid_claim(claims: dict[str, object], name: str) -> str:
    value = claims[name]
    if not isinstance(value, str):
        raise ValueError(f"Invalid {name}")
    UUID(value)
    return value


def normalized_scope_path(request: Request) -> str:
    """Return ASGI request path independent of untrusted Host headers, normalizing trailing slashes."""
    raw = request.scope.get("path") or ""
    if not raw:
        return ""
    stripped = raw.rstrip("/")
    return stripped or "/"


def _authentication_error() -> GatewayError:
    return GatewayError("authentication_error", "Gateway authentication failed.", 401)


async def enforce_body_limit(request: Request, maximum_bytes: int) -> None:
    content_length = request.headers.get("content-length")
    if content_length is not None:
        try:
            parsed_length = int(content_length)
        except ValueError as error:
            raise GatewayError("invalid_request", "Invalid Content-Length header.", 400) from error
        if parsed_length < 0:
            raise GatewayError("invalid_request", "Invalid Content-Length header.", 400)
        if parsed_length > maximum_bytes:
            raise GatewayError("request_too_large", "Request payload is too large.", 413)

    cached_body = getattr(request, "_body", None)
    if cached_body is not None:
        if len(cached_body) > maximum_bytes:
            raise GatewayError("request_too_large", "Request payload is too large.", 413)
        return

    chunks: list[bytes] = []
    size = 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > maximum_bytes:
            raise GatewayError("request_too_large", "Request payload is too large.", 413)
        chunks.append(chunk)
    request._body = b"".join(chunks)
