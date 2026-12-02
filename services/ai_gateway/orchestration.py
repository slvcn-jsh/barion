from __future__ import annotations

import asyncio
from collections import OrderedDict
from time import monotonic
from uuid import uuid4

from services.card_evaluation.verification import VerificationCoordinator

from .errors import GatewayError
from .chat_grounding import INSUFFICIENT_SUPPORT, verified_source_reply
from .models import (
    BariChatRequest,
    BariChatResponse,
    BariGeneration,
    CardGenerationRequest,
    CardGenerationResponse,
    ClinicalVignetteRequest,
    ClinicalVignetteResponse,
)
from .vignette_grounding import validate_clinical_vignettes
from .policies import (
    BARI_CHAT_POLICY,
    CARD_GENERATION_POLICY,
    EffectiveTaskPolicy,
    logical_model_id,
    resolve_task_policy,
)
from .providers.base import GenerationProvider, ProviderResult
from .retrieval import BM25Retriever, HybridRetriever, NoOpRetriever, SourceRetriever
from .telemetry import TelemetryEvent, record
from .validation import validate_grounded_output, validate_source_request
from .request_context import RequestBudget, use_budget

DEFAULT_REQUEST_BUDGET_SECONDS = 115.0


class GenerationOrchestrator:
    def __init__(
        self,
        provider: GenerationProvider,
        chat_provider: GenerationProvider | None = None,
        retriever: SourceRetriever | None = None,
        verifier: VerificationCoordinator | None = None,
        request_budget_seconds: float = DEFAULT_REQUEST_BUDGET_SECONDS,
        card_policy: EffectiveTaskPolicy | None = None,
        chat_policy: EffectiveTaskPolicy | None = None,
        max_conversations: int = 256,
        conversation_ttl_seconds: float = 1_800,
    ) -> None:
        if request_budget_seconds <= 0 or max_conversations < 1 or conversation_ttl_seconds <= 0:
            raise ValueError("Request and conversation bounds must be positive.")
        self.provider = provider
        self.chat_provider = chat_provider or provider
        self.card_policy = card_policy or _provider_policy(CARD_GENERATION_POLICY, provider)
        self.chat_policy = chat_policy or _provider_policy(BARI_CHAT_POLICY, self.chat_provider)
        self.retriever = retriever or NoOpRetriever()
        self.verifier = verifier or VerificationCoordinator()
        self.request_budget_seconds = request_budget_seconds
        self.max_conversations = max_conversations
        self.conversation_ttl_seconds = conversation_ttl_seconds
        self._conversations: OrderedDict[tuple[str, str], tuple[float, list[dict[str, str]]]] = OrderedDict()

    async def generate_cards(self, request: CardGenerationRequest) -> CardGenerationResponse:
        started = monotonic()
        deadline = started + self.request_budget_seconds
        result = None
        try:
            validate_source_request(request)
            reserve = min(10.0, self.request_budget_seconds * .2)
            with use_budget(RequestBudget(request.requestId, deadline - reserve, monotonic)):
                result = await asyncio.wait_for(
                    self.provider.generate_cards(request),
                    timeout=max(.001, deadline - monotonic() - reserve),
                )
            provider_id = result.provider_id or self.provider.id
            model_id = result.model_id or self.provider.model
            if monotonic() >= deadline:
                raise GatewayError("provider_timeout", "Generation deadline exceeded.", 504, True, provider_id)
            try:
                output = await asyncio.wait_for(asyncio.to_thread(
                    validate_grounded_output,
                    request,
                    result.output,
                    self.verifier,
                    verification_deadline=deadline,
                ), timeout=max(.001, deadline - monotonic()))
            except GatewayError as error:
                _attach_result_diagnostics(error, result, model_id)
                raise
            if monotonic() >= deadline:
                raise GatewayError("provider_timeout", "Verification deadline exceeded.", 504, True, provider_id)
            record(TelemetryEvent(
                requestId=request.requestId,
                operation="card-generation",
                provider=provider_id,
                model=model_id,
                latencyMs=round((monotonic() - started) * 1_000),
                success=True,
                inputTokens=result.usage.inputTokens if result.usage else None,
                outputTokens=result.usage.outputTokens if result.usage else None,
                candidateCount=len(output.candidates),
                policyId=self.card_policy.policy_id,
                logicalModelId=logical_model_id(provider_id, model_id),
                promptVersion=request.promptVersion,
                schemaVersion=self.card_policy.schema_version,
                policyConfiguration=_policy_configuration(self.card_policy),
                diagnostics=result.diagnostics,
            ))
            return CardGenerationResponse(
                requestId=request.requestId,
                providerRequestId=result.request_id,
                provider=provider_id,
                model=model_id,
                output=output,
                usage=result.usage,
            )
        except Exception as error:
            if isinstance(error, TimeoutError):
                error = GatewayError("provider_timeout", "Generation deadline exceeded.", 504, True, self.provider.id)
            if not isinstance(error, GatewayError):
                error = GatewayError("internal_error", "AI service could not complete this request.", 500, False, self.provider.id,
                    {"exceptionType": type(error).__name__})
            error.diagnostics["requestId"] = request.requestId
            error.diagnostics.setdefault("model", _error_model(error, self.provider.model))
            if result is not None:
                _attach_result_diagnostics(error, result, result.model_id or self.provider.model)
            diagnostics = error.diagnostics
            record(TelemetryEvent(
                requestId=request.requestId,
                operation="card-generation",
                provider=self.provider.id,
                model=_error_model(error, self.provider.model),
                latencyMs=round((monotonic() - started) * 1_000),
                success=False,
                policyId=self.card_policy.policy_id,
                logicalModelId=logical_model_id(self.provider.id, _error_model(error, self.provider.model)),
                promptVersion=request.promptVersion,
                schemaVersion=self.card_policy.schema_version,
                policyConfiguration=_policy_configuration(self.card_policy),
                errorCategory=getattr(error, "code", "internal_error"),
                diagnostics=diagnostics,
            ))
            raise error
    async def bari_chat(self, request: BariChatRequest, identity_subject: str) -> BariChatResponse:
        started = monotonic()
        request_id = request.requestId or f"chat-{uuid4()}"

        # Get or initialize conversation history
        conversation_id = request.conversationId or ""
        conversation_key = (identity_subject, conversation_id)
        for key, (expires, _) in list(self._conversations.items()):
            if expires <= started:
                del self._conversations[key]

        # Prefer client-supplied history (canonical from local SQLite)
        if request.history:
            history = [{"role": "user" if m.role == "user" else "model", "content": m.text} for m in request.history]
        else:
            cached = self._conversations.get(conversation_key)
            history = list(cached[1]) if cached else []

        # Limit history to last 10 exchanges (20 messages) to manage context window
        if len(history) > 20:
            history = history[-20:]

        if len({segment.segmentId for segment in request.evidence}) != len(request.evidence):
            raise GatewayError("invalid_request", "Chat source segment identifiers must be unique.", 422)
        try:
            evidence = await asyncio.wait_for(
                self._select_chat_evidence(request), timeout=self.request_budget_seconds,
            )
        except TimeoutError as error:
            raise GatewayError("provider_timeout", "Chat retrieval deadline exceeded.", 504, True) from error

        if request.mode == "source-strict" and not evidence:
            return BariChatResponse(
                message=INSUFFICIENT_SUPPORT, warnings=["insufficient-source-support"],
                generation=BariGeneration(requestId=request_id),
            )

        # Create enriched request with retrieved evidence
        enriched_request = BariChatRequest(
            requestId=request_id,
            conversationId=request.conversationId,
            message=request.message,
            mode=request.mode,
            sourceScope=request.sourceScope,
            courseId=request.courseId,
            deckId=request.deckId,
            documentIds=request.documentIds,
            evidence=evidence,
            history=request.history,
        )

        try:
            with use_budget(RequestBudget(request_id, started + self.request_budget_seconds, monotonic)):
                result = await asyncio.wait_for(
                    self.chat_provider.bari_chat(enriched_request, history),
                    timeout=max(.001, started + self.request_budget_seconds - monotonic()),
                )
            provider_id = result.provider_id or self.chat_provider.id
            model_id = result.model_id or self.chat_provider.model
            if monotonic() >= started + self.request_budget_seconds:
                raise GatewayError("provider_timeout", "Chat deadline exceeded.", 504, True, provider_id)
            message = result.message
            citations: list[dict[str, object]] = []
            warnings: list[str] = []
            if request.mode == "source-strict":
                message, citations, warnings = verified_source_reply(result, evidence)
            else:
                warnings = ["unverified-explanation"]

            # Update conversation history
            if conversation_id:
                cached_history = list(history)
                cached_history.append({"role": "user", "content": request.message})
                cached_history.append({"role": "model", "content": message})
                if len(cached_history) > 20:
                    cached_history = cached_history[-20:]
                self._conversations[conversation_key] = (monotonic() + self.conversation_ttl_seconds, cached_history)
                self._conversations.move_to_end(conversation_key)
                while len(self._conversations) > self.max_conversations:
                    self._conversations.popitem(last=False)

            record(TelemetryEvent(
                requestId=request_id,
                operation="bari-chat",
                provider=provider_id,
                model=model_id,
                latencyMs=round((monotonic() - started) * 1_000),
                success=True,
                inputTokens=result.usage.inputTokens if result.usage else None,
                outputTokens=result.usage.outputTokens if result.usage else None,
                policyId=self.chat_policy.policy_id,
                logicalModelId=logical_model_id(provider_id, model_id),
                promptVersion=self.chat_policy.prompt_version,
                schemaVersion=self.chat_policy.schema_version,
                policyConfiguration=_policy_configuration(self.chat_policy),
                diagnostics=result.diagnostics,
            ))

            return BariChatResponse(
                message=message,
                citations=citations,
                warnings=warnings,
                evidence=evidence,
                generation=BariGeneration(
                    provider=provider_id,
                    model=model_id,
                    requestId=request_id,
                    providerRequestId=result.request_id,
                ),
            )
        except Exception as error:
            if isinstance(error, TimeoutError):
                error = GatewayError("provider_timeout", "Chat deadline exceeded.", 504, True, self.chat_provider.id)
            if not isinstance(error, GatewayError):
                error = GatewayError("internal_error", "AI service could not complete this request.", 500, False, self.chat_provider.id,
                    {"exceptionType": type(error).__name__})
            error.diagnostics["requestId"] = request_id
            error.diagnostics.setdefault("model", _error_model(error, self.chat_provider.model))
            diagnostics = error.diagnostics
            record(TelemetryEvent(
                requestId=request_id,
                operation="bari-chat",
                provider=self.chat_provider.id,
                model=_error_model(error, self.chat_provider.model),
                latencyMs=round((monotonic() - started) * 1_000),
                success=False,
                policyId=self.chat_policy.policy_id,
                logicalModelId=logical_model_id(
                    self.chat_provider.id,
                    _error_model(error, self.chat_provider.model),
                ),
                promptVersion=self.chat_policy.prompt_version,
                schemaVersion=self.chat_policy.schema_version,
                policyConfiguration=_policy_configuration(self.chat_policy),
                errorCategory=getattr(error, "code", "internal_error"),
                diagnostics=diagnostics,
            ))
            raise error

    async def generate_clinical_vignettes(self, request: ClinicalVignetteRequest) -> ClinicalVignetteResponse:
        started = monotonic()
        deadline = started + self.request_budget_seconds
        if not hasattr(self.provider, "generate_vignettes"):
            raise GatewayError("provider_unavailable", "Clinical vignette provider is not enabled.", 503, True)
        try:
            with use_budget(RequestBudget(request.requestId, deadline, monotonic)):
                result = await asyncio.wait_for(
                    self.provider.generate_vignettes(request),
                    timeout=max(.001, deadline - monotonic()),
                )
            provider_id = result.provider_id or self.provider.id
            model_id = result.model_id or self.provider.model
            vignettes, rejected_ids = validate_clinical_vignettes(request, result.output.vignettes)
            record(TelemetryEvent(
                requestId=request.requestId,
                operation="clinical-vignettes",
                provider=provider_id,
                model=model_id,
                latencyMs=round((monotonic() - started) * 1_000),
                success=True,
                inputTokens=result.usage.inputTokens if result.usage else None,
                outputTokens=result.usage.outputTokens if result.usage else None,
                candidateCount=len(vignettes),
                policyId=self.card_policy.policy_id,
                logicalModelId=logical_model_id(provider_id, model_id),
                promptVersion=self.card_policy.prompt_version,
                schemaVersion=self.card_policy.schema_version,
                policyConfiguration=_policy_configuration(self.card_policy),
                diagnostics=result.diagnostics,
            ))
            return ClinicalVignetteResponse(
                requestId=request.requestId,
                providerRequestId=result.request_id,
                provider=provider_id,
                model=model_id,
                vignettes=vignettes,
                rejectedCardIds=rejected_ids,
                usage=result.usage,
            )
        except Exception as error:
            if isinstance(error, TimeoutError):
                error = GatewayError("provider_timeout", "Clinical vignette deadline exceeded.", 504, True, self.provider.id)
            if not isinstance(error, GatewayError):
                error = GatewayError(
                    "internal_error",
                    "AI service could not complete clinical vignettes.",
                    500,
                    False,
                    self.provider.id,
                    {"exceptionType": type(error).__name__},
                )
            error.diagnostics["requestId"] = request.requestId
            error.diagnostics.setdefault("model", _error_model(error, self.provider.model))
            record(TelemetryEvent(
                requestId=request.requestId,
                operation="clinical-vignettes",
                provider=self.provider.id,
                model=_error_model(error, self.provider.model),
                latencyMs=round((monotonic() - started) * 1_000),
                success=False,
                policyId=self.card_policy.policy_id,
                logicalModelId=logical_model_id(
                    self.provider.id,
                    _error_model(error, self.provider.model),
                ),
                promptVersion=self.card_policy.prompt_version,
                schemaVersion=self.card_policy.schema_version,
                policyConfiguration=_policy_configuration(self.card_policy),
                errorCategory=getattr(error, "code", "internal_error"),
                diagnostics=error.diagnostics,
            ))
            raise error

    async def _select_chat_evidence(self, request: BariChatRequest):
        # Evidence is scoped by the client; document IDs cannot populate an empty
        # index. Production never searches another user's stored corpus here.
        if not request.evidence:
            return await self.retriever.retrieve_evidence(request, max_segments=5)
        evidence = request.evidence
        if len(evidence) > 5:
            embed_budget = min(4.0, max(0.5, self.request_budget_seconds * 0.25))
            hybrid = HybridRetriever(embedding_provider=getattr(self.retriever, "embedding_provider", None))
            try:
                async def _run_hybrid():
                    await hybrid.index_segments(evidence)
                    return await hybrid.retrieve_evidence(request, max_segments=5)

                selected = await asyncio.wait_for(_run_hybrid(), timeout=embed_budget)
                if selected:
                    return selected
            except Exception:
                pass
            bm25 = BM25Retriever()
            bm25.index_segments(evidence)
            selected = await bm25.retrieve_evidence(request, max_segments=5)
            return selected or evidence[:5]
        return evidence


def _result_diagnostics(result: ProviderResult, model: str) -> dict[str, object]:
    return {
        "providerRequestId": result.request_id,
        "model": model,
        "inputTokens": result.usage.inputTokens if result.usage else None,
        "outputTokens": result.usage.outputTokens if result.usage else None,
        "remoteCandidateCount": len(result.output.candidates),
    }


def _attach_result_diagnostics(error: GatewayError, result: ProviderResult, model: str) -> None:
    error.diagnostics = {**_result_diagnostics(result, model), **error.diagnostics}


def _error_model(error: Exception, default: str) -> str:
    if isinstance(error, GatewayError) and isinstance(error.diagnostics, dict):
        failed_model = error.diagnostics.get("failedModel")
        if isinstance(failed_model, str) and failed_model:
            return failed_model
    return default


def _provider_policy(policy, provider: GenerationProvider) -> EffectiveTaskPolicy:
    return resolve_task_policy(
        policy,
        provider=provider.id,
        model_id=provider.model,
        fallback_model_id=None,
    )


def _policy_configuration(policy: EffectiveTaskPolicy) -> dict[str, object]:
    return {
        "temperature": policy.temperature,
        "thinking": policy.thinking,
        "timeoutSeconds": policy.timeout_seconds,
        "maxAttempts": policy.max_attempts,
        "retryBaseDelaySeconds": policy.retry_base_delay_seconds,
        "retryMaxDelaySeconds": policy.retry_max_delay_seconds,
        "fallbackLogicalModelId": policy.fallback_logical_model_id,
    }
