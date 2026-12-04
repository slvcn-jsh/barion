from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import json
from uuid import uuid4

from fastapi import Depends, FastAPI, File, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse


from services.card_evaluation.adapters.dailymed import DailyMedAdapter
from services.card_evaluation.verification import VerificationCoordinator
from services.ingestion_api.ocr import MAX_IMAGE_BYTES, OcrUnavailableError, extract_image_text

from .config import GatewaySettings
from .errors import GatewayError
from .models import (
    BariChatRequest,
    BariChatResponse,
    BariGeneration,
    CardGenerationRequest,
    CardGenerationResponse,
    ClinicalVignetteRequest,
    ClinicalVignetteResponse,
    StudyGuideRequest,
    StudyGuideResponse,
)
from .orchestration import GenerationOrchestrator
from .policies import EffectiveTaskPolicy, MODEL_REGISTRY, MODEL_REGISTRY_VERSION, TASK_POLICY_REGISTRY_VERSION
from .providers.failover import FailoverGenerationProvider
from .providers.gemini import GeminiGenerationProvider
from .retrieval import GeminiEmbeddingProvider, HybridRetriever
from .security import (
    GatewayAuthenticator,
    GatewayIdentity,
    InMemoryRateLimiter,
    StaticTokenAuthenticator,
    SupabaseJWTAuthenticator,
    enforce_body_limit,
    require_gateway_identity,
)
from .telemetry import metrics_snapshot


def create_app(
    settings: GatewaySettings | None = None,
    orchestrator: GenerationOrchestrator | None = None,
    authenticator: GatewayAuthenticator | None = None,
) -> FastAPI:
    resolved_settings = settings or GatewaySettings.from_env()
    resolved_authenticator = authenticator or _create_authenticator(resolved_settings)
    providers_to_close = []
    embedding_provider = None
    authority_adapter = None
    if orchestrator is None and resolved_settings.gemini_api_key:
        card_policy = resolved_settings.card_generation_policy
        chat_policy = resolved_settings.bari_chat_policy
        card_provider = _create_task_provider(resolved_settings, card_policy)
        chat_provider = _create_task_provider(resolved_settings, chat_policy)
        providers_to_close.extend((card_provider, chat_provider))
        embedding_provider = GeminiEmbeddingProvider(
            resolved_settings.gemini_api_key,
            model=resolved_settings.embedding_model,
            timeout_seconds=resolved_settings.provider_timeout_seconds,
        )
        retriever = HybridRetriever(embedding_provider=embedding_provider)
        authority_adapter = DailyMedAdapter()
        orchestrator = GenerationOrchestrator(
            card_provider,
            chat_provider=chat_provider,
            retriever=retriever,
            verifier=VerificationCoordinator([authority_adapter]),
            card_policy=card_policy,
            chat_policy=chat_policy,
        )

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        yield
        for provider in providers_to_close:
            await provider.close()
        if embedding_provider:
            await embedding_provider.close()
        if authority_adapter:
            authority_adapter.close()

    app = FastAPI(title="Barion AI Gateway", version="1.0.0", lifespan=lifespan)
    app.state.settings = resolved_settings
    app.state.orchestrator = orchestrator
    app.state.rate_limiter = InMemoryRateLimiter(
        limit=resolved_settings.rate_limit_requests,
        window_seconds=resolved_settings.rate_limit_window_seconds,
        daily_limit=resolved_settings.daily_request_limit,
    )
    auth = require_gateway_identity(resolved_authenticator)
    read_only_auth = require_gateway_identity(resolved_authenticator, consume_quota=False)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(resolved_settings.allowed_origins),
        allow_credentials=False,
        allow_methods=["GET", "POST"],
        allow_headers=["Authorization", "Content-Type", "X-Request-ID"],
        expose_headers=[
            "X-Request-ID",
            "Retry-After",
            "X-RateLimit-Limit",
            "X-RateLimit-Remaining",
            "X-RateLimit-Daily-Limit",
            "X-RateLimit-Daily-Remaining",
        ],
    )

    @app.exception_handler(GatewayError)
    async def gateway_error_handler(_request: Request, error: GatewayError) -> JSONResponse:
        if not error.diagnostics.get("requestId"):
            error.diagnostics["requestId"] = getattr(_request.state, "logical_request_id", str(uuid4()))
        return _gateway_error_response(error)

    @app.exception_handler(RequestValidationError)
    async def request_validation_handler(_request: Request, _error: RequestValidationError) -> JSONResponse:
        return JSONResponse(
            status_code=422,
            content={"error": {"code": "invalid_request", "message": "Request payload is invalid.", "recoverable": False}},
        )

    @app.middleware("http")
    async def request_controls(request: Request, call_next):
        supplied_id = request.headers.get("x-request-id", "")
        request.state.logical_request_id = supplied_id if supplied_id and len(supplied_id) <= 200 and all(
            character.isalnum() or character in "-_.:" for character in supplied_id
        ) else str(uuid4())
        if (
            resolved_settings.environment in {"production", "prod"}
            and request.method == "POST"
            and request.url.path in {"/v1/card-generation", "/v1/bari/chat", "/v1/bari/chat/stream", "/v1/clinical-vignettes", "/v1/study-guide", "/v1/extract-image"}
        ):
            origin = request.headers.get("origin")
            if origin and origin not in resolved_settings.allowed_origins:
                response = _gateway_error_response(
                    GatewayError(
                        "origin_not_allowed",
                        "Origin is not allowed by gateway configuration.",
                        403,
                        diagnostics={"requestId": request.state.logical_request_id},
                    )
                )
                response.headers.setdefault("X-Content-Type-Options", "nosniff")
                response.headers.setdefault("Cache-Control", "no-store")
                return response
        try:
            max_body_bytes = (
                max(resolved_settings.max_request_bytes, MAX_IMAGE_BYTES + 256 * 1024)
                if request.url.path == "/v1/extract-image"
                else resolved_settings.max_request_bytes
            )
            await enforce_body_limit(request, max_body_bytes)
        except GatewayError as error:
            response = _gateway_error_response(error)
            response.headers.setdefault("X-Content-Type-Options", "nosniff")
            response.headers.setdefault("Cache-Control", "no-store")
            return response
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Cache-Control", "no-store")
        response.headers.setdefault("X-Request-ID", request.state.logical_request_id)
        snapshot = getattr(request.state, "rate_limit_snapshot", None)
        if snapshot is not None:
            response.headers["X-RateLimit-Limit"] = str(snapshot.limit)
            response.headers["X-RateLimit-Remaining"] = str(snapshot.remaining)
            if snapshot.daily_limit is not None and snapshot.daily_remaining is not None:
                response.headers["X-RateLimit-Daily-Limit"] = str(snapshot.daily_limit)
                response.headers["X-RateLimit-Daily-Remaining"] = str(snapshot.daily_remaining)
        return response

    @app.get("/v1/health")
    async def health() -> dict[str, object]:
        configured = app.state.orchestrator is not None
        has_gemini = bool(resolved_settings.gemini_api_key)
        return {
            "status": "ok" if configured else "degraded",
            "gateway": "ok",
            "database": "not-required",
            "generationProvider": {
                "status": "configured" if configured else "unconfigured",
                "provider": resolved_settings.generation_provider,
                "model": resolved_settings.generation_model,
                "fallbackModel": resolved_settings.fallback_generation_model,
            },
            "embeddingProvider": {
                "status": "configured" if (configured and has_gemini) else "not-configured",
                "provider": resolved_settings.embedding_provider if has_gemini else None,
                "model": resolved_settings.embedding_model if has_gemini else None,
                "readiness": embedding_provider.diagnostics() if embedding_provider else None,
            },
            "validator": "ok",
            "aiPolicy": {
                "modelRegistryVersion": MODEL_REGISTRY_VERSION,
                "taskPolicyRegistryVersion": TASK_POLICY_REGISTRY_VERSION,
                "cardGeneration": _policy_health(resolved_settings.card_generation_policy),
                "bariChat": _policy_health(resolved_settings.bari_chat_policy),
            },
        }

    @app.get("/v1/auth-check", dependencies=[Depends(auth)])
    async def auth_check() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/v1/quota")
    async def quota_status(
        request: Request,
        identity: GatewayIdentity = Depends(read_only_auth),
    ) -> dict[str, object]:
        snapshot = getattr(request.state, "rate_limit_snapshot", None) or app.state.rate_limiter.snapshot(identity.subject)
        return {
            "status": "ok",
            "subject": identity.subject,
            "burst": {
                "limit": snapshot.limit,
                "remaining": snapshot.remaining,
                "windowSeconds": snapshot.window_seconds,
                "resetAfterSeconds": snapshot.reset_after_seconds,
            },
            "daily": {
                "limit": snapshot.daily_limit,
                "remaining": snapshot.daily_remaining,
                "windowSeconds": snapshot.daily_window_seconds,
                "resetAfterSeconds": snapshot.daily_reset_after_seconds,
            },
        }

    @app.get("/v1/metrics", dependencies=[Depends(read_only_auth)])
    async def operational_metrics() -> dict[str, object]:
        return {"status": "ok", **metrics_snapshot()}

    @app.post(
        "/v1/card-generation",
        response_model=CardGenerationResponse,
        dependencies=[Depends(auth)],
    )
    async def card_generation(request: CardGenerationRequest) -> CardGenerationResponse:
        allowed_models = {
            resolved_settings.card_generation_policy.model_id,
            *(
                (resolved_settings.card_generation_policy.fallback_model_id,)
                if resolved_settings.card_generation_policy.fallback_model_id
                else ()
            ),
            resolved_settings.bari_chat_policy.model_id,
            *(
                record.model_id
                for record in MODEL_REGISTRY
                if record.provider == resolved_settings.generation_provider
            ),
            "gemini-2.5-flash",
            "gemini-2.0-flash",
        }
        if request.model not in allowed_models:
            raise GatewayError("model_not_allowed", "Requested model is not enabled.", 422)
        if len(request.systemPrompt) + len(request.userPrompt) > resolved_settings.max_input_characters:
            raise GatewayError("request_too_large", "Generation input is too large.", 413)
        if app.state.orchestrator is None:
            raise GatewayError("provider_unavailable", "Generation provider is not configured.", 503, True)
        return await app.state.orchestrator.generate_cards(request)

    @app.post("/v1/bari/chat", response_model=BariChatResponse)
    async def bari_chat(request: BariChatRequest, identity: GatewayIdentity = Depends(auth)) -> BariChatResponse:
        if app.state.orchestrator is None:
            raise GatewayError("provider_unavailable", "Chat provider is not configured.", 503, True)
        return await app.state.orchestrator.bari_chat(request, identity.subject)

    @app.post("/v1/bari/chat/stream")
    async def bari_chat_stream(request: BariChatRequest, identity: GatewayIdentity = Depends(auth)) -> StreamingResponse:
        if app.state.orchestrator is None:
            raise GatewayError("provider_unavailable", "Chat provider is not configured.", 503, True)

        async def _sse_events():
            async for event_name, payload in app.state.orchestrator.stream_bari_chat(request, identity.subject):
                yield f"event: {event_name}\ndata: {json.dumps(payload, separators=(',', ':'))}\n\n"

        return StreamingResponse(
            _sse_events(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-store",
                "X-Accel-Buffering": "no",
            },
        )

    @app.post("/v1/clinical-vignettes", response_model=ClinicalVignetteResponse, dependencies=[Depends(auth)])
    async def clinical_vignettes(request: ClinicalVignetteRequest) -> ClinicalVignetteResponse:
        if app.state.orchestrator is None:
            raise GatewayError("provider_unavailable", "Clinical vignette provider is not configured.", 503, True)
        return await app.state.orchestrator.generate_clinical_vignettes(request)

    @app.post("/v1/study-guide", response_model=StudyGuideResponse, dependencies=[Depends(auth)])
    async def study_guide(request: StudyGuideRequest) -> StudyGuideResponse:
        total_chars = sum(len(segment.text) for segment in request.segments)
        if total_chars > resolved_settings.max_input_characters:
            raise GatewayError("request_too_large", "Study guide input is too large.", 413)
        if app.state.orchestrator is None:
            raise GatewayError("provider_unavailable", "Study guide provider is not configured.", 503, True)
        return await app.state.orchestrator.generate_study_guide(request)

    @app.post("/v1/extract-image", dependencies=[Depends(auth)])
    async def extract_slide_image(file: UploadFile = File(...)) -> dict[str, object]:
        try:
            payload = await file.read(MAX_IMAGE_BYTES + 1)
        finally:
            await file.close()
        if not payload:
            raise GatewayError("invalid_request", "Uploaded image is empty.", 400)
        if len(payload) > MAX_IMAGE_BYTES:
            raise GatewayError("request_too_large", "Uploaded image exceeds the 15 MB size limit.", 413)
        filename = (file.filename or "slide.png").strip() or "slide.png"
        try:
            return await asyncio.to_thread(extract_image_text, payload, filename)
        except OcrUnavailableError as error:
            raise GatewayError("ocr_unavailable", str(error), 503, True) from error
        except OverflowError as error:
            raise GatewayError("request_too_large", str(error), 413) from error
        except TypeError as error:
            raise GatewayError("unsupported_media_type", str(error), 415) from error
        except TimeoutError as error:
            raise GatewayError("ocr_timeout", str(error), 504, True) from error
        except ValueError as error:
            raise GatewayError("invalid_request", str(error), 422) from error

    return app


def _create_task_provider(settings: GatewaySettings, policy: EffectiveTaskPolicy):
    from .providers.factory import build_task_provider
    return build_task_provider(settings.gemini_api_key or "", policy, provider_type=GeminiGenerationProvider)


def _policy_health(policy: EffectiveTaskPolicy) -> dict[str, object]:
    return {
        "policyId": policy.policy_id,
        "logicalModelId": policy.logical_model_id,
        "provider": policy.provider,
        "model": policy.model_id,
        "fallbackLogicalModelId": policy.fallback_logical_model_id,
        "fallbackModel": policy.fallback_model_id,
        "promptVersion": policy.prompt_version,
        "schemaVersion": policy.schema_version,
        "temperature": policy.temperature,
        "thinking": policy.thinking,
        "timeoutSeconds": policy.timeout_seconds,
        "maxAttempts": policy.max_attempts,
    }


def _create_authenticator(settings: GatewaySettings) -> GatewayAuthenticator:
    if settings.auth_mode == "static":
        return StaticTokenAuthenticator(settings.auth_token or "")
    if not settings.supabase_issuer or not settings.supabase_jwks_url:
        raise GatewayError("configuration_error", "Supabase authentication is not configured.", 503)
    return SupabaseJWTAuthenticator(
        settings.supabase_issuer,
        settings.jwt_audience,
        settings.supabase_jwks_url,
        settings.max_access_token_lifetime_seconds,
    )


def _gateway_error_response(error: GatewayError) -> JSONResponse:
    diagnostics = error.diagnostics or {}
    headers = {"X-Request-ID": str(diagnostics.get("requestId") or uuid4())}
    if error.status_code == 401:
        headers["WWW-Authenticate"] = "Bearer"
    if isinstance(diagnostics.get("retryAfterSeconds"), (int, float)):
        headers["Retry-After"] = str(diagnostics["retryAfterSeconds"])
    return JSONResponse(
        status_code=error.status_code,
        headers=headers,
        content={
            "error": {
                "code": error.code,
                "message": error.message,
                "recoverable": error.recoverable,
                "requestId": headers["X-Request-ID"],
                "provider": error.provider,
                "model": diagnostics.get("model"),
                "providerRequestId": diagnostics.get("providerRequestId"),
                "inputTokens": diagnostics.get("inputTokens"),
                "outputTokens": diagnostics.get("outputTokens"),
                "remoteCandidateCount": diagnostics.get("remoteCandidateCount"),
                **{name: diagnostics[name] for name in (
                    "retryAfterSeconds", "finishReason", "blockReason", "providerStatus", "providerErrorStatus",
                    "quotaCategory", "timeoutPhase", "attempt", "maxAttempts", "retryCount", "retryDeferred",
                    "attemptedModels", "failedModel",
                ) if name in diagnostics},
            }
        },
    )


app = create_app()
