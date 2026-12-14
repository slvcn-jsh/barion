from __future__ import annotations

import os
import math
from dataclasses import dataclass
from urllib.parse import urlsplit

from .errors import GatewayError
from .policies import (
    BARI_CHAT_POLICY,
    CARD_GENERATION_POLICY,
    DEFAULT_GENERATION_MODEL,
    EffectiveTaskPolicy,
    provider_attempt_limits,
    resolve_task_policy,
)

MAX_CLIENT_GENERATION_DEADLINE_SECONDS = 120
GATEWAY_COMPLETION_MARGIN_SECONDS = 5


@dataclass(frozen=True, slots=True)
class GatewaySettings:
    auth_mode: str
    auth_token: str | None
    supabase_issuer: str | None
    supabase_jwks_url: str | None
    jwt_audience: str
    max_access_token_lifetime_seconds: int
    allowed_origins: tuple[str, ...]
    generation_provider: str
    generation_model: str
    gemini_api_key: str | None
    provider_timeout_seconds: float
    provider_max_attempts: int
    provider_retry_base_delay_seconds: float
    provider_retry_max_delay_seconds: float
    max_request_bytes: int
    max_input_characters: int
    fallback_generation_model: str | None = None
    secondary_fallback_generation_model: str | None = None
    embedding_provider: str = "gemini"
    embedding_model: str = "gemini-embedding-001"
    chat_model: str | None = None
    fallback_chat_model: str | None = None
    secondary_fallback_chat_model: str | None = None
    chat_provider_timeout_seconds: float | None = None
    chat_provider_max_attempts: int | None = None
    chat_provider_retry_base_delay_seconds: float | None = None
    chat_provider_retry_max_delay_seconds: float | None = None
    environment: str = "development"
    rate_limit_requests: int = 30
    rate_limit_window_seconds: int = 60
    daily_request_limit: int = 200

    @property
    def card_generation_policy(self) -> EffectiveTaskPolicy:
        return resolve_task_policy(
            CARD_GENERATION_POLICY,
            provider=self.generation_provider,
            model_id=self.generation_model,
            fallback_model_id=self.fallback_generation_model,
            secondary_fallback_model_id=self.secondary_fallback_generation_model,
            timeout_seconds=self.provider_timeout_seconds,
            max_attempts=self.provider_max_attempts,
            retry_base_delay_seconds=self.provider_retry_base_delay_seconds,
            retry_max_delay_seconds=self.provider_retry_max_delay_seconds,
        )

    @property
    def bari_chat_policy(self) -> EffectiveTaskPolicy:
        return resolve_task_policy(
            BARI_CHAT_POLICY,
            provider=self.generation_provider,
            model_id=self.chat_model or self.generation_model,
            fallback_model_id=(
                self.fallback_chat_model
                if self.fallback_chat_model is not None
                else self.fallback_generation_model
            ),
            secondary_fallback_model_id=(
                self.secondary_fallback_chat_model
                if self.secondary_fallback_chat_model is not None
                else self.secondary_fallback_generation_model
            ),
            timeout_seconds=self.chat_provider_timeout_seconds or self.provider_timeout_seconds,
            max_attempts=self.chat_provider_max_attempts or self.provider_max_attempts,
            retry_base_delay_seconds=(
                self.chat_provider_retry_base_delay_seconds
                if self.chat_provider_retry_base_delay_seconds is not None
                else self.provider_retry_base_delay_seconds
            ),
            retry_max_delay_seconds=(
                self.chat_provider_retry_max_delay_seconds
                if self.chat_provider_retry_max_delay_seconds is not None
                else self.provider_retry_max_delay_seconds
            ),
        )

    @classmethod
    def from_env(cls) -> "GatewaySettings":
        environment = os.getenv("BARION_ENV", "development").strip().lower() or "development"
        is_production = environment in {"production", "prod"}
        auth_mode = os.getenv("BARION_AI_AUTH_MODE", "static").strip().lower()
        if auth_mode not in {"static", "supabase"}:
            raise GatewayError("configuration_error", "BARION_AI_AUTH_MODE must be static or supabase.", 503)
        if is_production and auth_mode != "supabase":
            raise GatewayError("configuration_error", "Production AI gateway requires BARION_AI_AUTH_MODE=supabase.", 503)

        auth_token = os.getenv("BARION_AI_GATEWAY_AUTH_TOKEN", "").strip() or None
        supabase_url = os.getenv("SUPABASE_URL", "").strip().rstrip("/") or None
        if auth_mode == "static" and not auth_token:
            raise GatewayError("configuration_error", "BARION_AI_GATEWAY_AUTH_TOKEN is required in static auth mode.", 503)
        if auth_mode == "supabase" and not _valid_supabase_url(supabase_url):
            raise GatewayError("configuration_error", "Valid HTTPS SUPABASE_URL is required in supabase auth mode.", 503)

        provider = os.getenv("PRIMARY_GENERATION_PROVIDER", "gemini").strip().lower()
        if provider != "gemini":
            raise GatewayError("configuration_error", f"Unsupported generation provider: {provider}.", 503)

        model = os.getenv("PRIMARY_GENERATION_MODEL", DEFAULT_GENERATION_MODEL).strip()
        if not model:
            raise GatewayError("configuration_error", "PRIMARY_GENERATION_MODEL is required.", 503)
        fallback_model = os.getenv("FALLBACK_GENERATION_MODEL", "").strip() or None
        if fallback_model == model:
            raise GatewayError(
                "configuration_error",
                "FALLBACK_GENERATION_MODEL must differ from PRIMARY_GENERATION_MODEL.",
                503,
            )
        if fallback_model and len(fallback_model) > 200:
            raise GatewayError(
                "configuration_error",
                "FALLBACK_GENERATION_MODEL must not exceed 200 characters.",
                503,
            )
        secondary_fallback_model = os.getenv("SECONDARY_FALLBACK_GENERATION_MODEL", "").strip() or None
        if secondary_fallback_model and (
            len(secondary_fallback_model) > 200
            or any(ch.isspace() for ch in secondary_fallback_model)
            or "://" in secondary_fallback_model
        ):
            raise GatewayError(
                "configuration_error",
                "SECONDARY_FALLBACK_GENERATION_MODEL must be a valid model identifier within 200 characters.",
                503,
            )
        if secondary_fallback_model and secondary_fallback_model in {model, fallback_model}:
            raise GatewayError(
                "configuration_error",
                "SECONDARY_FALLBACK_GENERATION_MODEL must differ from PRIMARY_GENERATION_MODEL and FALLBACK_GENERATION_MODEL.",
                503,
            )
        chat_model = os.getenv("BARI_CHAT_MODEL", model).strip() or model
        fallback_chat_model = os.getenv(
            "BARI_CHAT_FALLBACK_MODEL",
            fallback_model or "",
        ).strip() or None
        if fallback_chat_model == chat_model:
            raise GatewayError(
                "configuration_error",
                "BARI_CHAT_FALLBACK_MODEL must differ from BARI_CHAT_MODEL.",
                503,
            )
        secondary_fallback_chat_model = os.getenv(
            "BARI_CHAT_SECONDARY_FALLBACK_MODEL",
            secondary_fallback_model or "",
        ).strip() or None
        if len(chat_model) > 200 or (fallback_chat_model and len(fallback_chat_model) > 200) or (
            secondary_fallback_chat_model
            and (
                len(secondary_fallback_chat_model) > 200
                or any(ch.isspace() for ch in secondary_fallback_chat_model)
                or "://" in secondary_fallback_chat_model
            )
        ):
            raise GatewayError("configuration_error", "Bari Chat model IDs must not exceed 200 characters.", 503)
        if secondary_fallback_chat_model and secondary_fallback_chat_model in {chat_model, fallback_chat_model}:
            raise GatewayError(
                "configuration_error",
                "BARI_CHAT_SECONDARY_FALLBACK_MODEL must differ from BARI_CHAT_MODEL and BARI_CHAT_FALLBACK_MODEL.",
                503,
            )

        embedding_provider = os.getenv("PRIMARY_EMBEDDING_PROVIDER", "gemini").strip().lower()
        embedding_model = os.getenv("PRIMARY_EMBEDDING_MODEL", "gemini-embedding-001").strip() or "gemini-embedding-001"

        raw_origins = os.getenv("BARION_AI_ALLOWED_ORIGINS")
        if is_production:
            allowed_origins = tuple(
                origin.strip() for origin in (raw_origins or "").split(",") if origin.strip()
            )
            if not allowed_origins or not all(_valid_https_origin(origin) for origin in allowed_origins):
                raise GatewayError(
                    "configuration_error",
                    "Production BARION_AI_ALLOWED_ORIGINS must list explicit HTTPS origins.",
                    503,
                )
        else:
            allowed_origins = tuple(
                origin.strip()
                for origin in (
                    raw_origins
                    or "http://localhost:8081,http://127.0.0.1:8081,http://localhost:8082,http://127.0.0.1:8082,http://localhost:19006,http://127.0.0.1:19006"
                ).split(",")
                if origin.strip()
            )
        retry_base_delay_seconds = _bounded_float(
            "BARION_AI_PROVIDER_RETRY_BASE_DELAY_SECONDS", 1, 0, 60
        )
        retry_max_delay_seconds = _bounded_float(
            "BARION_AI_PROVIDER_RETRY_MAX_DELAY_SECONDS", 8, 0, 300
        )
        if retry_base_delay_seconds > retry_max_delay_seconds:
            raise GatewayError(
                "configuration_error",
                "BARION_AI_PROVIDER_RETRY_BASE_DELAY_SECONDS must not exceed BARION_AI_PROVIDER_RETRY_MAX_DELAY_SECONDS.",
                503,
            )
        provider_timeout_seconds = _bounded_float("BARION_AI_PROVIDER_TIMEOUT_SECONDS", 35, 1, 120)
        provider_max_attempts = _bounded_int("BARION_AI_PROVIDER_MAX_ATTEMPTS", 2, 1, 10)
        chat_timeout_seconds = _bounded_float(
            "BARI_CHAT_PROVIDER_TIMEOUT_SECONDS", provider_timeout_seconds, 1, 120
        )
        chat_max_attempts = _bounded_int(
            "BARI_CHAT_PROVIDER_MAX_ATTEMPTS", provider_max_attempts, 1, 10
        )
        chat_retry_base_delay_seconds = _bounded_float(
            "BARI_CHAT_PROVIDER_RETRY_BASE_DELAY_SECONDS", retry_base_delay_seconds, 0, 60
        )
        chat_retry_max_delay_seconds = _bounded_float(
            "BARI_CHAT_PROVIDER_RETRY_MAX_DELAY_SECONDS", retry_max_delay_seconds, 0, 300
        )
        if chat_retry_base_delay_seconds > chat_retry_max_delay_seconds:
            raise GatewayError(
                "configuration_error",
                "BARI_CHAT_PROVIDER_RETRY_BASE_DELAY_SECONDS must not exceed BARI_CHAT_PROVIDER_RETRY_MAX_DELAY_SECONDS.",
                503,
            )
        issuer = f"{supabase_url}/auth/v1" if supabase_url else None
        settings = cls(
            auth_mode=auth_mode,
            auth_token=auth_token,
            supabase_issuer=issuer,
            supabase_jwks_url=f"{issuer}/.well-known/jwks.json" if issuer else None,
            jwt_audience=os.getenv("BARION_AI_JWT_AUDIENCE", "authenticated").strip() or "authenticated",
            max_access_token_lifetime_seconds=_bounded_int(
                "BARION_AI_MAX_ACCESS_TOKEN_LIFETIME_SECONDS", 3600, 300, 3600
            ),
            allowed_origins=allowed_origins,
            generation_provider=provider,
            generation_model=model,
            fallback_generation_model=fallback_model,
            secondary_fallback_generation_model=secondary_fallback_model,
            embedding_provider=embedding_provider,
            embedding_model=embedding_model,
            chat_model=chat_model,
            fallback_chat_model=fallback_chat_model,
            secondary_fallback_chat_model=secondary_fallback_chat_model,
            chat_provider_timeout_seconds=chat_timeout_seconds,
            chat_provider_max_attempts=chat_max_attempts,
            chat_provider_retry_base_delay_seconds=chat_retry_base_delay_seconds,
            chat_provider_retry_max_delay_seconds=chat_retry_max_delay_seconds,
            gemini_api_key=os.getenv("GEMINI_API_KEY", "").strip() or None,
            provider_timeout_seconds=provider_timeout_seconds,
            provider_max_attempts=provider_max_attempts,
            provider_retry_base_delay_seconds=retry_base_delay_seconds,
            provider_retry_max_delay_seconds=retry_max_delay_seconds,
            max_request_bytes=_bounded_int("BARION_AI_MAX_REQUEST_BYTES", 300_000, 10_000, 2_000_000),
            max_input_characters=_bounded_int("BARION_AI_MAX_INPUT_CHARACTERS", 180_000, 10_000, 500_000),
            environment=environment,
            rate_limit_requests=_bounded_int("BARION_AI_RATE_LIMIT_REQUESTS", 30, 1, 600),
            rate_limit_window_seconds=_bounded_int("BARION_AI_RATE_LIMIT_WINDOW_SECONDS", 60, 10, 3600),
            daily_request_limit=_bounded_int("BARION_AI_DAILY_REQUEST_LIMIT", 200, 1, 10_000),
        )
        # Validate the resolved policies consumed by the factory, including inherited
        # fallbacks when chat-specific environment variables are blank or absent.
        for label, policy in (
            ("Provider", settings.card_generation_policy),
            ("Bari Chat provider", settings.bari_chat_policy),
        ):
            _validate_deadline(
                label,
                policy.timeout_seconds,
                policy.max_attempts,
                policy.retry_max_delay_seconds,
                policy.fallback_model_ids,
            )
        return settings


def _validate_deadline(
    label: str,
    timeout_seconds: float,
    max_attempts: int,
    retry_max_delay_seconds: float,
    fallback_models: str | tuple[str, ...] | None,
) -> None:
    if isinstance(fallback_models, str):
        fallback_count = 1 if fallback_models else 0
    else:
        fallback_count = len(fallback_models or ())
    maximum_seconds = sum(
        timeout_seconds * attempts + retry_max_delay_seconds * (attempts - 1)
        for attempts in provider_attempt_limits(max_attempts, fallback_count)
    )
    if maximum_seconds > MAX_CLIENT_GENERATION_DEADLINE_SECONDS - GATEWAY_COMPLETION_MARGIN_SECONDS:
        raise GatewayError(
            "configuration_error",
            f"{label} timeout and retry settings must fit 115 seconds of the 120-second client generation deadline.",
            503,
        )


def _valid_supabase_url(value: str | None) -> bool:
    if not value:
        return False
    parsed = urlsplit(value)
    return (
        parsed.scheme == "https"
        and bool(parsed.hostname)
        and not parsed.username
        and not parsed.password
        and not parsed.query
        and not parsed.fragment
        and parsed.path in {"", "/"}
    )


def _valid_https_origin(value: str) -> bool:
    parsed = urlsplit(value)
    return (
        parsed.scheme == "https"
        and bool(parsed.hostname)
        and "*" not in parsed.hostname
        and not parsed.username
        and not parsed.password
        and parsed.path == ""
        and not parsed.query
        and not parsed.fragment
    )


def _bounded_int(name: str, default: int, minimum: int, maximum: int) -> int:
    try:
        value = int(os.getenv(name, str(default)))
    except ValueError as error:
        raise GatewayError("configuration_error", f"{name} must be an integer.", 503) from error
    if not math.isfinite(value) or value < minimum or value > maximum:
        raise GatewayError("configuration_error", f"{name} must be between {minimum} and {maximum}.", 503)
    return value


def _bounded_float(name: str, default: float, minimum: float, maximum: float) -> float:
    try:
        value = float(os.getenv(name, str(default)))
    except ValueError as error:
        raise GatewayError("configuration_error", f"{name} must be numeric.", 503) from error
    if not math.isfinite(value) or value < minimum or value > maximum:
        raise GatewayError("configuration_error", f"{name} must be between {minimum} and {maximum}.", 503)
    return value
