"""Bounded synthetic provider proof. Never resets its cumulative eight-request ledger."""
from __future__ import annotations

import argparse
import asyncio
from contextlib import contextmanager
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import sys
import time
from uuid import uuid4

HARD_REQUEST_LIMIT = 8
ROOT = Path(__file__).resolve().parents[1]


class BudgetExhausted(RuntimeError):
    pass


class CanaryBudget:
    """Reserve before transport. A crash can waste allowance, never grant it twice."""

    def __init__(self, path: Path):
        self.path = path.resolve()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.lock_path = self.path.with_suffix(self.path.suffix + ".lock")

    @contextmanager
    def _locked(self):
        with self.lock_path.open("a+b") as lock:
            if lock.seek(0, 2) == 0:
                lock.write(b" ")
                lock.flush()
            lock.seek(0)
            if os.name == "nt":
                import msvcrt
                deadline = time.monotonic() + 5
                while True:
                    try:
                        msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                        break
                    except OSError:
                        if time.monotonic() >= deadline:
                            raise RuntimeError("Canary budget is locked; no request was made.") from None
                        time.sleep(.025)
                try:
                    yield
                finally:
                    lock.seek(0)
                    msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock, fcntl.LOCK_EX)
                try:
                    yield
                finally:
                    fcntl.flock(lock, fcntl.LOCK_UN)

    def _read(self) -> dict:
        if not self.path.exists():
            return {"version": 1, "maximumRequests": HARD_REQUEST_LIMIT, "requests": []}
        try:
            payload = json.loads(self.path.read_text(encoding="utf-8"))
            if (payload.get("version") != 1 or payload.get("maximumRequests") != HARD_REQUEST_LIMIT
                    or not isinstance(payload.get("requests"), list)
                    or len(payload["requests"]) > HARD_REQUEST_LIMIT
                    or any(item.get("sequence") != index + 1 for index, item in enumerate(payload["requests"]))):
                raise ValueError("Invalid ledger shape")
            return payload
        except (ValueError, TypeError, AttributeError):
            raise RuntimeError("Canary budget is invalid; refusing to reset or send requests.") from None

    def _write(self, payload: dict) -> None:
        temporary = self.path.with_name(self.path.name + f".{uuid4().hex}.tmp")
        try:
            with temporary.open("x", encoding="utf-8") as output:
                json.dump(payload, output, indent=2, allow_nan=False)
                output.flush()
                os.fsync(output.fileno())
            os.replace(temporary, self.path)
        finally:
            if temporary.exists():
                temporary.unlink()

    def snapshot(self) -> dict:
        with self._locked():
            return self._read()

    def claim(self, operation: str, model: str, request_id: str) -> int:
        with self._locked():
            payload = self._read()
            if len(payload["requests"]) >= HARD_REQUEST_LIMIT:
                raise BudgetExhausted("Cumulative eight-request canary budget exhausted. No automatic reset is permitted.")
            sequence = len(payload["requests"]) + 1
            payload["requests"].append({"sequence": sequence, "operation": operation, "model": model,
                "requestId": request_id, "reservedAt": datetime.now(timezone.utc).isoformat(), "httpStatus": None})
            self._write(payload)
            return sequence

    def complete(self, sequence: int, *, status: int | None, provider_request_id: str | None = None) -> None:
        with self._locked():
            payload = self._read()
            item = payload["requests"][sequence - 1]
            item["httpStatus"] = status
            if provider_request_id:
                item["providerRequestId"] = provider_request_id[:256]
            self._write(payload)


def budgeted_transport(budget: CanaryBudget, per_run_limit: int, transport=None):
    import httpx
    from services.ai_gateway.errors import GatewayError
    from services.ai_gateway.request_context import logical_request_id

    class BudgetedTransport(httpx.AsyncBaseTransport):
        def __init__(self):
            self.used = 0
            self.inner = transport or httpx.AsyncHTTPTransport(retries=0)

        async def handle_async_request(self, request):
            if (request.method != "POST" or request.url.scheme != "https"
                    or request.url.host != "generativelanguage.googleapis.com"
                    or request.url.port not in {None, 443}
                    or request.url.query or request.url.username or request.url.password
                    or request.url.path.rsplit(":", 1)[-1] not in {"generateContent", "batchEmbedContents"}):
                raise GatewayError("canary_endpoint_rejected", "Canary refused an unexpected endpoint.", 422, False)
            if self.used >= per_run_limit:
                raise GatewayError("canary_budget_exhausted", "This run's request allowance is exhausted.", 429, False)
            operation = request.url.path.rsplit(":", 1)[-1]
            model = request.url.path.split("/models/", 1)[-1].rsplit(":", 1)[0]
            try:
                sequence = budget.claim(operation, model, logical_request_id() or "canary")
            except BudgetExhausted as error:
                raise GatewayError("canary_budget_exhausted", str(error), 429, False) from error
            self.used += 1
            response = await self.inner.handle_async_request(request)
            budget.complete(sequence, status=response.status_code, provider_request_id=next(
                (response.headers.get(name) for name in ("x-request-id", "x-goog-request-id", "x-guploader-uploadid")
                 if response.headers.get(name)), None))
            return response

        async def aclose(self):
            await self.inner.aclose()

    return BudgetedTransport()


def safe_diagnostics(error: Exception) -> dict:
    raw = getattr(error, "diagnostics", None) or {}
    allowed = {"requestId", "providerRequestId", "model", "failedModel", "providerStatus", "providerErrorStatus",
               "retryAfterSeconds", "quotaCategory", "finishReason", "blockReason", "timeoutPhase", "attempt",
               "maxAttempts", "retryCount", "retryDeferred", "attemptedModels", "elapsedMs", "inputTokens", "outputTokens"}
    return {key: value for key, value in raw.items() if key in allowed and isinstance(value, (str, int, float, bool, list))}


async def run_canary(settings, budget: CanaryBudget, *, operation="cards", max_requests=4, output_token_cap=1024,
                     transport=None) -> dict:
    import httpx
    from services.ai_gateway.models import BariChatRequest, CardGenerationRequest, SourceSegment
    from services.ai_gateway.orchestration import GenerationOrchestrator
    from services.ai_gateway.prompts import CARD_GENERATION_SYSTEM_PROMPT
    from services.ai_gateway.providers.factory import build_task_provider
    from services.card_evaluation.verification import VerificationCoordinator

    if not 1 <= max_requests <= HARD_REQUEST_LIMIT or not 128 <= output_token_cap <= 2048:
        raise ValueError("Canary requests must be 1–8 and output token cap 128–2048.")
    bounded = budgeted_transport(budget, max_requests, transport)
    before = len(budget.snapshot()["requests"])
    results = []
    async with httpx.AsyncClient(transport=bounded, follow_redirects=False) as client:
        card = build_task_provider(settings.gemini_api_key or "", settings.card_generation_policy,
                                   client=client, output_token_cap=output_token_cap)
        chat = build_task_provider(settings.gemini_api_key or "", settings.bari_chat_policy,
                                   client=client, output_token_cap=min(1024, output_token_cap))
        gateway = GenerationOrchestrator(card, chat_provider=chat, verifier=VerificationCoordinator([]),
            card_policy=settings.card_generation_policy, chat_policy=settings.bari_chat_policy)
        segment = SourceSegment(segmentId="synthetic-heart-chambers", locator="Synthetic fixture", sectionPath="Anatomy",
            text="The adult human heart consists of two atria and two ventricles.")
        operations = ["cards", "chat"] if operation == "all" else [operation]
        for current in operations:
            request_id = "canary-" + uuid4().hex
            started = time.monotonic()
            try:
                if current == "cards":
                    request = CardGenerationRequest(requestId=request_id, promptId="grounded-card-generation",
                        promptVersion="1.4.0", systemPrompt=CARD_GENERATION_SYSTEM_PROMPT,
                        userPrompt=json.dumps({"segments": [segment.model_dump()], "targetCandidates": 1, "minCandidates": 1}),
                        maxCandidates=1, minCandidates=1, model=settings.generation_model)
                    response = await gateway.generate_cards(request)
                    candidates = response.output.candidates
                    dispositions: dict[str, int] = {}
                    for candidate in candidates:
                        disposition = candidate.evaluation.publicationDisposition if candidate.evaluation else "UNEVALUATED"
                        dispositions[disposition] = dispositions.get(disposition, 0) + 1
                    results.append({"operation": current, "success": bool(candidates), "requestId": response.requestId,
                        "providerRequestId": response.providerRequestId, "model": response.model,
                        "candidateCount": len(candidates), "publicationCounts": dispositions,
                        "inputTokens": response.usage.inputTokens if response.usage else None,
                        "outputTokens": response.usage.outputTokens if response.usage else None})
                else:
                    response = await gateway.bari_chat(BariChatRequest(requestId=request_id, message=
                        "Which chambers make up the adult human heart? Quote the complete supporting sentence.",
                        mode="source-strict", evidence=[segment]), "synthetic-canary")
                    results.append({"operation": current, "success": bool(response.citations),
                        "requestId": response.generation.requestId, "providerRequestId": response.generation.providerRequestId,
                        "model": response.generation.model, "citationCount": len(response.citations)})
            except Exception as error:
                results.append({"operation": current, "success": False, "requestId": request_id,
                    "errorCategory": getattr(error, "code", type(error).__name__),
                    "recoverable": bool(getattr(error, "recoverable", False)), "diagnostics": safe_diagnostics(error)})
            results[-1]["latencyMs"] = round((time.monotonic() - started) * 1000)
            if results[-1].get("errorCategory") in {"provider_billing_required", "provider_quota_exhausted",
                    "provider_authentication_error", "canary_budget_exhausted"}:
                break
    snapshot = budget.snapshot()
    return {"syntheticOnly": True, "maximumCumulativeRequests": HARD_REQUEST_LIMIT,
        "cumulativeReservedRequests": len(snapshot["requests"]), "requestsReservedThisRun": len(snapshot["requests"]) - before,
        "transportAttemptsThisRun": bounded.used, "outputTokenCap": output_token_cap,
        "billingTierVerified": False, "sustainedAvailabilityVerified": False,
        "results": results, "requests": snapshot["requests"]}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--operation", choices=["cards", "chat", "all"], default="cards")
    parser.add_argument("--max-requests", type=int, choices=range(1, 9), default=4)
    parser.add_argument("--output-token-cap", type=int, default=1024)
    parser.add_argument("--budget-file", type=Path, default=ROOT / "tmp" / "provider-canary-budget.json")
    parser.add_argument("--report", type=Path, default=ROOT / "tmp" / "provider-canary-report.json")
    parser.add_argument("--env-file", type=Path, default=ROOT / "services" / "ai_gateway" / ".env")
    args = parser.parse_args()
    if args.budget_file.resolve() == args.report.resolve():
        parser.error("Report must not overwrite the cumulative budget.")
    try:
        from dotenv import dotenv_values
        from services.ai_gateway.config import GatewaySettings
        for name, value in dotenv_values(args.env_file).items():
            if value is not None:
                os.environ[name] = value
        settings = GatewaySettings.from_env()
        if not settings.gemini_api_key:
            raise ValueError("Provider credential is not configured.")
        report = asyncio.run(run_canary(settings, CanaryBudget(args.budget_file), operation=args.operation,
            max_requests=args.max_requests, output_token_cap=args.output_token_cap))
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps(report, indent=2, allow_nan=False), encoding="utf-8")
        print(json.dumps(report, indent=2, allow_nan=False))
        return 0 if report["results"] and all(item["success"] for item in report["results"]) else 1
    except Exception as error:
        print(json.dumps({"success": False, "errorCategory": getattr(error, "code", type(error).__name__),
                          "message": "Canary could not complete. Check configuration, budget and local report access."}))
        return 1


if __name__ == "__main__":
    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))
    raise SystemExit(main())
