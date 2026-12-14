from __future__ import annotations

import asyncio
import ipaddress
import json
import os
from pathlib import Path
import subprocess
import sys
from uuid import uuid4

from fastapi import Depends, FastAPI, File, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from services.ai_gateway.errors import GatewayError
from services.ai_gateway.security import (
    InMemoryRateLimiter,
    SupabaseJWTAuthenticator,
    normalized_scope_path,
)
from .ocr import (
    ALLOWED_IMAGE_EXTENSIONS,
    ALLOWED_IMAGE_TYPES,
    MAX_IMAGE_BYTES,
    OcrUnavailableError,
    extract_image_text,
)
from .worker import MAX_PDF_BYTES, MAX_PDF_PAGES

MAX_BODY_BYTES = MAX_PDF_BYTES + 1024 * 1024


def _bound(name: str, default: int, minimum: int, maximum: int) -> int:
    try:
        value = int(os.getenv(name, str(default)))
    except ValueError as error:
        raise ValueError(f"{name} must be an integer.") from error
    if not minimum <= value <= maximum:
        raise ValueError(f"{name} is outside its supported bounds.")
    return value


def create_app() -> FastAPI:
    app = FastAPI(
        title="Barion Ingestion API",
        version="1.0.0",
        description="Stateless bounded PDF extraction for Barion mobile imports.",
        redirect_slashes=False,
    )
    app.state.slots = asyncio.Semaphore(_bound("BARION_INGESTION_MAX_CONCURRENT", 2, 1, 8))
    app.state.timeout_seconds = _bound("BARION_INGESTION_TIMEOUT_SECONDS", 45, 1, 120)
    app.state.rate_limiter = InMemoryRateLimiter(
        limit=_bound("BARION_INGESTION_RATE_LIMIT_REQUESTS", 15, 1, 300),
        window_seconds=_bound("BARION_INGESTION_RATE_LIMIT_WINDOW_SECONDS", 60, 1, 3600),
        daily_limit=_bound("BARION_INGESTION_DAILY_REQUEST_LIMIT", 100, 1, 5000),
    )
    app.state.auth_mode = os.getenv("BARION_INGESTION_AUTH_MODE", "local").strip().lower()
    app.state.production = os.getenv("BARION_ENV", "development").strip().lower() in {"production", "prod"}
    app.state.authenticator = None
    if app.state.auth_mode == "supabase":
        url = os.getenv("SUPABASE_URL", "").strip().rstrip("/")
        from services.ai_gateway.config import _valid_supabase_url
        if not _valid_supabase_url(url):
            raise ValueError("Valid HTTPS SUPABASE_URL is required for ingestion authentication.")
        app.state.authenticator = SupabaseJWTAuthenticator(
            f"{url}/auth/v1", os.getenv("BARION_AI_JWT_AUDIENCE", "authenticated"),
            f"{url}/auth/v1/.well-known/jwks.json",
            _bound("BARION_AI_MAX_ACCESS_TOKEN_LIFETIME_SECONDS", 3600, 300, 3600),
        )
    if app.state.auth_mode not in {"local", "supabase"}:
        raise ValueError("BARION_INGESTION_AUTH_MODE must be local or supabase.")

    @app.exception_handler(GatewayError)
    async def gateway_error_handler(request: Request, error: GatewayError) -> JSONResponse:
        request_id = getattr(request.state, "logical_request_id", str(uuid4()))
        headers = {
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
            "X-Request-ID": request_id,
        }
        if error.status_code == 401:
            headers["WWW-Authenticate"] = "Bearer"
        retry_after = (error.diagnostics or {}).get("retryAfterSeconds")
        if isinstance(retry_after, (int, float)):
            headers["Retry-After"] = str(retry_after)
        return JSONResponse(
            {"detail": error.message},
            status_code=error.status_code,
            headers=headers,
        )

    @app.middleware("http")
    async def protect_extraction(request: Request, call_next):
        supplied_id = request.headers.get("x-request-id", "")
        request_id = supplied_id if supplied_id and len(supplied_id) <= 200 and all(
            ch.isalnum() or ch in "-_.:" for ch in supplied_id
        ) else str(uuid4())
        request.state.logical_request_id = request_id
        scope_path = normalized_scope_path(request)

        try:
            if request.method == "POST":
                _validate_origin(request)
            if request.method != "POST" or scope_path not in {"/v1/extract", "/v1/extract-image"}:
                response = await call_next(request)
                response.headers.setdefault("X-Content-Type-Options", "nosniff")
                response.headers.setdefault("Cache-Control", "no-store")
                response.headers.setdefault("X-Request-ID", request_id)
                return response

            subject = await _authenticate(request)
            snapshot = app.state.rate_limiter.check(subject)
            request.state.authenticated_subject = subject
            request.state.rate_limit_snapshot = snapshot
            if app.state.slots.locked():
                raise HTTPException(503, "Extraction is busy. Try again shortly.")
            async with app.state.slots:
                length = request.headers.get("content-length")
                if length is not None:
                    try:
                        parsed_length = int(length)
                    except ValueError:
                        raise HTTPException(400, "Invalid Content-Length.") from None
                    if parsed_length < 0:
                        raise HTTPException(400, "Invalid Content-Length.")
                    if parsed_length > MAX_BODY_BYTES:
                        raise HTTPException(413, "PDF upload is larger than the request limit.")
                async with asyncio.timeout(10):
                    chunks: list[bytes] = []
                    size = 0
                    async for chunk in request.stream():
                        size += len(chunk)
                        if size > MAX_BODY_BYTES:
                            raise HTTPException(413, "PDF upload is larger than the request limit.")
                        chunks.append(chunk)
                    request._body = b"".join(chunks)
                response = await call_next(request)
                response.headers.setdefault("X-Content-Type-Options", "nosniff")
                response.headers.setdefault("Cache-Control", "no-store")
                response.headers.setdefault("X-Request-ID", request_id)
                response.headers["X-RateLimit-Limit"] = str(snapshot.limit)
                response.headers["X-RateLimit-Remaining"] = str(snapshot.remaining)
                if snapshot.daily_limit is not None and snapshot.daily_remaining is not None:
                    response.headers["X-RateLimit-Daily-Limit"] = str(snapshot.daily_limit)
                    response.headers["X-RateLimit-Daily-Remaining"] = str(snapshot.daily_remaining)
                return response
        except TimeoutError:
            return JSONResponse(
                {"detail": "PDF upload timed out."},
                status_code=408,
                headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", "X-Request-ID": request_id},
            )
        except HTTPException as error:
            headers = {"X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", "X-Request-ID": request_id}
            if error.status_code == 401:
                headers["WWW-Authenticate"] = "Bearer"
            return JSONResponse(
                {"detail": error.detail},
                status_code=error.status_code,
                headers=headers,
            )
        except GatewayError as error:
            headers = {"X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", "X-Request-ID": request_id}
            if error.status_code == 401:
                headers["WWW-Authenticate"] = "Bearer"
            retry_after = (error.diagnostics or {}).get("retryAfterSeconds")
            if isinstance(retry_after, (int, float)):
                headers["Retry-After"] = str(retry_after)
            return JSONResponse(
                {"detail": error.message},
                status_code=error.status_code,
                headers=headers,
            )

    @app.get("/health")
    async def health() -> dict[str, str]:
        configured = not (app.state.production and app.state.auth_mode == "local")
        return {"status": "ok" if configured else "misconfigured", "authMode": app.state.auth_mode}

    @app.post("/v1/extract", dependencies=[Depends(_require_extraction_subject)])
    async def extract_pdf(file: UploadFile = File(...)) -> dict[str, object]:
        filename = file.filename or "source.pdf"
        try:
            if file.content_type != "application/pdf" and not filename.lower().endswith(".pdf"):
                raise HTTPException(415, "Only PDF files are accepted by this endpoint.")
            chunks: list[bytes] = []
            size = 0
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_PDF_BYTES:
                    raise HTTPException(413, "This PDF is larger than 30 MB. Split it into smaller chapters.")
                chunks.append(chunk)
        finally:
            await file.close()
        result = await _run_extractor(b"".join(chunks), app.state.timeout_seconds)
        return {"filename": filename, **result}

    @app.post("/v1/extract-image", dependencies=[Depends(_require_extraction_subject)])
    async def extract_image(file: UploadFile = File(...)) -> dict[str, object]:
        filename = file.filename or "slide.png"
        lowered = filename.lower()
        has_allowed_ext = any(lowered.endswith(ext) for ext in ALLOWED_IMAGE_EXTENSIONS)
        try:
            if file.content_type not in ALLOWED_IMAGE_TYPES and not has_allowed_ext:
                raise HTTPException(415, "Only PNG, JPEG, or WEBP slide images are accepted by this endpoint.")
            chunks: list[bytes] = []
            size = 0
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_IMAGE_BYTES:
                    raise HTTPException(413, "This image is larger than 15 MB. Upload a smaller image.")
                chunks.append(chunk)
        finally:
            await file.close()
        try:
            return await asyncio.to_thread(
                extract_image_text,
                b"".join(chunks),
                filename,
                timeout_seconds=min(float(app.state.timeout_seconds), 30.0),
            )
        except OcrUnavailableError as error:
            raise HTTPException(503, str(error)) from error
        except OverflowError as error:
            raise HTTPException(413, str(error)) from error
        except TypeError as error:
            raise HTTPException(415, str(error)) from error
        except TimeoutError as error:
            raise HTTPException(504, str(error)) from error
        except ValueError as error:
            raise HTTPException(422, str(error)) from error

    raw_origins = os.getenv("BARION_ALLOWED_ORIGINS")
    if app.state.production and app.state.auth_mode == "supabase":
        from services.ai_gateway.config import _valid_https_origin
        app.state.allowed_origins = [
            value.strip() for value in (raw_origins or "").split(",") if value.strip()
        ]
        if not app.state.allowed_origins or not all(
            _valid_https_origin(origin) for origin in app.state.allowed_origins
        ):
            raise ValueError("Production BARION_ALLOWED_ORIGINS must list explicit HTTPS origins.")
    else:
        app.state.allowed_origins = [
            value.strip()
            for value in (raw_origins or "http://localhost:8081,http://127.0.0.1:8081").split(",")
            if value.strip()
        ]
    app.add_middleware(
        CORSMiddleware, allow_origins=app.state.allowed_origins,
        allow_credentials=False, allow_methods=["GET", "POST"],
        allow_headers=["Content-Type", "Authorization", "X-Request-ID"],
        expose_headers=[
            "X-Request-ID",
            "Retry-After",
            "X-RateLimit-Limit",
            "X-RateLimit-Remaining",
            "X-RateLimit-Daily-Limit",
            "X-RateLimit-Daily-Remaining",
        ],
    )
    return app


def _validate_origin(request: Request) -> None:
    origin = request.headers.get("origin")
    if origin and origin not in request.app.state.allowed_origins:
        raise HTTPException(403, "This web origin is not allowed.")


async def _require_extraction_subject(request: Request) -> str:
    """Route-level defense-in-depth origin and authentication check for extraction endpoints."""
    _validate_origin(request)
    existing = getattr(request.state, "authenticated_subject", None)
    if existing is not None:
        return existing
    subject = await _authenticate(request)
    request.state.rate_limit_snapshot = request.app.state.rate_limiter.check(subject)
    request.state.authenticated_subject = subject
    return subject


async def _authenticate(request: Request) -> str:
    state = request.app.state
    if state.auth_mode == "local":
        if state.production:
            raise HTTPException(503, "Production extraction requires authenticated service configuration.")
        try:
            address = ipaddress.ip_address(request.client.host) if request.client else None
            mapped = getattr(address, "ipv4_mapped", None)
            loopback = address is not None and (address.is_loopback or bool(mapped and mapped.is_loopback))
        except ValueError:
            loopback = False
        if not loopback:
            raise HTTPException(401, "Local extraction accepts loopback clients only. Configure authenticated HTTPS extraction.")
        return "local-development-client"
    scheme, _, token = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise HTTPException(401, "Extraction authentication required.")
    identity = await asyncio.to_thread(state.authenticator.authenticate, token)
    return identity.subject


async def _run_extractor(content: bytes, timeout_seconds: float) -> dict[str, object]:
    # PyMuPDF does not support concurrent threads. Separate processes also keep
    # expensive native parsing off the web event loop and can be terminated.
    process = await asyncio.create_subprocess_exec(
        sys.executable, "-m", "services.ingestion_api.worker",
        cwd=Path(__file__).resolve().parents[2],
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        env={key: value for key, value in os.environ.items() if key.upper() in {
            "PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "PYTHONHOME", "PYTHONPATH",
            "USERPROFILE", "APPDATA", "LOCALAPPDATA", "LANG",
        }},
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    try:
        output, _ = await asyncio.wait_for(process.communicate(content), timeout=timeout_seconds)
    except (TimeoutError, asyncio.CancelledError) as error:
        if process.returncode is None:
            try:
                process.kill()
            except ProcessLookupError:
                pass
        await process.communicate()
        if isinstance(error, asyncio.CancelledError):
            raise
        raise HTTPException(504, "PDF extraction timed out. Split it into smaller chapters.") from error
    if process.returncode:
        raise HTTPException(422, "The PDF could not be processed safely.")
    try:
        result = json.loads(output)
    except (ValueError, UnicodeDecodeError) as error:
        raise HTTPException(502, "Extraction worker returned an invalid response.") from error
    if "error" in result:
        raise HTTPException(result["status"], result["error"])
    return result
