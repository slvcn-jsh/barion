from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import json
import logging
import math
import random
import re
from time import monotonic
from typing import Any
from urllib.parse import quote
from uuid import uuid4

import httpx
from pydantic import ValidationError

from ..errors import GatewayError
from ..models import (
    BariChatRequest,
    BariGroundedAnswer,
    CardGenerationRequest,
    ClinicalVignetteOutput,
    ClinicalVignetteRequest,
    GeneratedCard,
    GeneratedCardOutput,
    ProviderUsage,
    StudyGuideOutput,
    StudyGuideRequest,
)
from ..prompts import (
    BARI_CHAT_SYSTEM_PROMPT,
    BARI_EXPLAIN_CHAT_SYSTEM_PROMPT,
    CARD_GENERATION_SYSTEM_PROMPT,
    CLINICAL_VIGNETTE_SYSTEM_PROMPT,
    STUDY_GUIDE_SYSTEM_PROMPT,
)
from ..request_context import logical_request_id, remaining_seconds
from ..study_guide_grounding import sanitize_study_guide_citations
from .base import BariChatResult, ProviderResult, StudyGuideResult, VignetteResult

logger = logging.getLogger(__name__)

CARD_GENERATION_MAX_OUTPUT_TOKENS = 32_768
CARD_GENERATION_THINKING_LEVEL = "low"
_GEMINI_25_THINKING_BUDGET: dict[str, int] = {
    "none": 0,
    "off": 0,
    "minimal": 512,
    "low": 1024,
    "medium": 2048,
    "high": 4096,
}


def _thinking_config(model: str, thinking_level: str) -> dict[str, Any] | None:
    normalized = (model or "").strip().lower()
    if "gemini-2.5" in normalized:
        budget = _GEMINI_25_THINKING_BUDGET.get((thinking_level or "low").strip().lower(), 1024)
        return {"thinkingBudget": budget}
    if "gemini-2.0" in normalized or "gemini-1." in normalized:
        return None
    return {"thinkingLevel": thinking_level}


_BARI_GROUNDED_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "required": ["quotes", "cannotAnswer"],
    "properties": {
        "quotes": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["segmentId", "text"],
                "properties": {
                    "segmentId": {"type": "string"},
                    "text": {"type": "string"},
                },
            },
        },
        "cannotAnswer": {"type": "boolean"},
    },
}
DEFAULT_MAX_ATTEMPTS = 3
DEFAULT_RETRY_BASE_DELAY_SECONDS = 1.0
DEFAULT_RETRY_MAX_DELAY_SECONDS = 16.0
_RETRYABLE_STATUS_CODES = frozenset({429, 500, 502, 503, 504})


_CARD_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "required": ["candidates"],
    "properties": {
        "candidates": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": [
                    "segmentId",
                    "cardType",
                    "learningObjective",
                    "question",
                    "answer",
                    "evidenceText",
                ],
                "properties": {
                    "targetId": {"type": "string"},
                    "frontStyle": {"type": "string", "enum": ["term", "question"]},
                    "segmentId": {"type": "string"},
                    "cardType": {"type": "string"},
                    "learningObjective": {"type": "string"},
                    "question": {"type": "string"},
                    "answer": {"type": "string"},
                    "evidenceText": {"type": "string"},
                },
            },
        }
    },
}


def _card_schema(_request: CardGenerationRequest) -> dict[str, Any]:
    # Gemini rejects large minItems/maxItems constraints for this nested response.
    # Quantity remains explicit in the prompt and is enforced after generation.
    return _CARD_SCHEMA


_VIGNETTE_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "required": ["vignettes"],
    "properties": {
        "vignettes": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": [
                    "cardId",
                    "vignetteStem",
                    "leadInQuestion",
                    "correctAnswer",
                    "distractors",
                    "evidenceQuote",
                    "locator",
                    "rationale",
                ],
                "properties": {
                    "cardId": {"type": "string"},
                    "vignetteStem": {"type": "string"},
                    "leadInQuestion": {"type": "string"},
                    "correctAnswer": {"type": "string"},
                    "distractors": {"type": "array", "items": {"type": "string"}},
                    "evidenceQuote": {"type": "string"},
                    "locator": {"type": "string"},
                    "sourceTitle": {"type": "string"},
                    "rationale": {"type": "string"},
                },
            },
        }
    },
}

_STUDY_GUIDE_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "required": ["title", "overview", "outline", "quickReference", "discussionQuestions"],
    "properties": {
        "title": {"type": "string"},
        "overview": {"type": "string"},
        "outline": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["id", "title", "bullets", "emphasis", "locator", "segmentId", "evidenceText"],
                "properties": {
                    "id": {"type": "string"},
                    "title": {"type": "string"},
                    "bullets": {"type": "array", "items": {"type": "string"}},
                    "segmentId": {"type": "string"},
                    "evidenceText": {"type": "string"},
                    "emphasis": {"type": "string", "enum": ["overview", "definition", "clinical", "treatment", "safety"]},
                    "locator": {"type": "string"},
                },
            },
        },
        "quickReference": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["id", "term", "detail", "locator", "segmentId", "evidenceText"],
                "properties": {
                    "id": {"type": "string"},
                    "term": {"type": "string"},
                    "detail": {"type": "string"},
                    "segmentId": {"type": "string"},
                    "evidenceText": {"type": "string"},
                    "locator": {"type": "string"},
                },
            },
        },
        "discussionQuestions": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["id", "prompt", "answer", "difficulty", "locator", "segmentId", "evidenceText"],
                "properties": {
                    "id": {"type": "string"},
                    "prompt": {"type": "string"},
                    "answer": {"type": "string"},
                    "difficulty": {"type": "string", "enum": ["Easy", "Medium", "Hard"]},
                    "locator": {"type": "string"},
                    "segmentId": {"type": "string"},
                    "evidenceText": {"type": "string"},
                },
            },
        },
    },
}


class GeminiGenerationProvider:
    id = "gemini"

    def __init__(
        self,
        api_key: str,
        model: str,
        timeout_seconds: float,
        client: httpx.AsyncClient | None = None,
        *,
        max_attempts: int = DEFAULT_MAX_ATTEMPTS,
        retry_base_delay_seconds: float = DEFAULT_RETRY_BASE_DELAY_SECONDS,
        retry_max_delay_seconds: float = DEFAULT_RETRY_MAX_DELAY_SECONDS,
        temperature: float = 0.2,
        thinking_level: str = CARD_GENERATION_THINKING_LEVEL,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        random_value: Callable[[], float] = random.random,
        max_output_tokens: int | None = None,
    ) -> None:
        if not math.isfinite(timeout_seconds) or timeout_seconds <= 0:
            raise ValueError("Provider attempt timeout must be positive and finite.")
        if max_output_tokens is not None and not 128 <= max_output_tokens <= 32_768:
            raise ValueError("Output token cap must be between 128 and 32768.")
        if max_attempts < 1:
            raise ValueError("max_attempts must be positive.")
        if retry_base_delay_seconds < 0 or retry_max_delay_seconds < 0:
            raise ValueError("Retry delays must be non-negative.")
        if retry_base_delay_seconds > retry_max_delay_seconds:
            raise ValueError("retry_base_delay_seconds must not exceed retry_max_delay_seconds.")
        if not 0 <= temperature <= 2:
            raise ValueError("temperature must be between 0 and 2.")
        if not thinking_level:
            raise ValueError("thinking_level must be non-empty.")
        self.model = model
        self.timeout_seconds = timeout_seconds
        self.max_output_tokens = max_output_tokens
        self._api_key = api_key
        self._owns_client = client is None
        self._client = client or httpx.AsyncClient(timeout=timeout_seconds)
        self._max_attempts = max_attempts
        self._retry_base_delay_seconds = retry_base_delay_seconds
        self._retry_max_delay_seconds = retry_max_delay_seconds
        self._temperature = temperature
        self._thinking_level = thinking_level
        self._sleep = sleep
        self._random_value = random_value

    async def close(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    async def _post_with_retry(
        self,
        url: str,
        body: dict[str, Any],
        started: float,
        timeout_message: str,
        unavailable_message: str,
    ) -> tuple[httpx.Response, int, list[dict[str, Any]]]:
        retry_history: list[dict[str, Any]] = []
        for attempt in range(1, self._max_attempts + 1):
            remaining = remaining_seconds()
            if remaining is not None and remaining <= .001:
                raise GatewayError("provider_timeout", timeout_message, 504, True, self.id,
                    {"requestId": logical_request_id(), "model": self.model, "timeoutPhase": "provider-budget"})
            timeout = min(self.timeout_seconds, remaining) if remaining is not None else self.timeout_seconds
            try:
                response = await asyncio.wait_for(self._client.post(
                    url,
                    headers={
                        "Content-Type": "application/json",
                        "x-goog-api-key": self._api_key,
                    },
                    json=body,
                    timeout=timeout,
                ), timeout=timeout)
            except (httpx.TimeoutException, TimeoutError) as error:
                if attempt < self._max_attempts:
                    delay = self._retry_delay(attempt)
                    remaining = remaining_seconds()
                    if remaining is not None and delay + .001 >= remaining:
                        raise GatewayError("provider_timeout", timeout_message, 504, True, self.id,
                            {**_transport_diagnostics(error, started, attempt), "model": self.model,
                             "requestId": logical_request_id(), "retryDeferred": True}) from error
                    retry_history.append(_transport_retry_record(error, attempt, delay))
                    await self._sleep(delay)
                    continue
                diagnostics = _transport_diagnostics(error, started, attempt)
                _add_retry_diagnostics(diagnostics, self._max_attempts, retry_history, True)
                raise GatewayError(
                    "provider_timeout", timeout_message, 504, True, self.id, diagnostics,
                ) from error
            except httpx.TransportError as error:
                if attempt < self._max_attempts:
                    delay = self._retry_delay(attempt)
                    remaining = remaining_seconds()
                    if remaining is not None and delay + .001 >= remaining:
                        raise GatewayError("provider_unavailable", unavailable_message, 503, True, self.id,
                            {**_transport_diagnostics(error, started, attempt), "model": self.model,
                             "requestId": logical_request_id(), "retryDeferred": True}) from error
                    retry_history.append(_transport_retry_record(error, attempt, delay))
                    await self._sleep(delay)
                    continue
                diagnostics = _transport_diagnostics(error, started, attempt)
                _add_retry_diagnostics(diagnostics, self._max_attempts, retry_history, True)
                raise GatewayError(
                    "provider_unavailable", unavailable_message, 503, True, self.id, diagnostics,
                ) from error

            if response.status_code in _RETRYABLE_STATUS_CODES and attempt < self._max_attempts:
                normalized = _provider_http_error(response, started, attempt)
                if not normalized.recoverable:
                    return response, attempt, retry_history
                delay = self._retry_delay(attempt, response)
                remaining = remaining_seconds()
                if delay > self._retry_max_delay_seconds or (remaining is not None and delay + .001 >= remaining):
                    normalized.diagnostics.update({"retryDeferred": True, "retryAfterSeconds": math.ceil(delay)})
                    _add_retry_diagnostics(normalized.diagnostics, self._max_attempts, retry_history, False)
                    raise normalized
                retry_history.append(_response_retry_record(response, attempt, delay))
                await self._sleep(delay)
                continue
            return response, attempt, retry_history

        raise AssertionError("Retry loop exited without response or error.")

    def _retry_delay(self, attempt: int, response: httpx.Response | None = None) -> float:
        server_delay = _server_retry_delay(response) if response is not None else None
        if server_delay is not None:
            # Do not retry earlier than an explicit provider instruction. If this
            # wait cannot fit, the retry loop returns a deferred failure instead.
            return server_delay
        ceiling = min(
            self._retry_max_delay_seconds,
            self._retry_base_delay_seconds * (2 ** (attempt - 1)),
        )
        return ceiling * self._random_value()

    async def generate_cards(self, request: CardGenerationRequest) -> ProviderResult:
        url = (
            "https://generativelanguage.googleapis.com/v1beta/models/"
            f"{quote(self.model, safe='')}:generateContent"
        )
        started = monotonic()
        generation_config: dict[str, Any] = {
            "temperature": self._temperature,
            "maxOutputTokens": self.max_output_tokens or CARD_GENERATION_MAX_OUTPUT_TOKENS,
            "responseMimeType": "application/json",
            "responseJsonSchema": _card_schema(request),
        }
        thinking = _thinking_config(self.model, self._thinking_level)
        if thinking is not None:
            generation_config["thinkingConfig"] = thinking
        response, attempt, retry_history = await self._post_with_retry(
            url,
            {
                "systemInstruction": {"parts": [{"text": CARD_GENERATION_SYSTEM_PROMPT}]},
                "contents": [{"role": "user", "parts": [{"text": request.userPrompt}]}],
                "generationConfig": generation_config,
            },
            started,
            "Generation provider timed out.",
            "Generation provider is unavailable.",
        )

        if not response.is_success:
            error = _provider_http_error(response, started, attempt)
            _add_retry_diagnostics(
                error.diagnostics,
                self._max_attempts,
                retry_history,
                response.status_code in _RETRYABLE_STATUS_CODES,
            )
            raise error

        payload: dict[str, Any] = {}
        raw_output: object = None
        try:
            decoded_payload = response.json()
            if not isinstance(decoded_payload, dict):
                raise TypeError("Provider payload must be an object.")
            payload = decoded_payload
            _raise_for_generation_stop(payload, response, started, attempt)
            text = _response_text(payload)
            raw_output = json.loads(text)
            output = _parse_card_output(raw_output)
        except (ValueError, KeyError, TypeError, ValidationError) as error:
            raise GatewayError(
                "invalid_provider_response",
                "Generation provider returned invalid structured output.",
                502,
                True,
                self.id,
                _generation_response_diagnostics(response, request, payload, raw_output, self.model),
            ) from error

        usage = _provider_usage(payload)
        return ProviderResult(
            request_id=_first_header(response.headers, "x-request-id", "x-goog-request-id", "x-guploader-uploadid") or request.requestId,
            output=output,
            usage=usage,
            provider_id=self.id,
            model_id=self.model,
            diagnostics=_success_retry_diagnostics(
                attempt,
                self._max_attempts,
                retry_history,
            ),
        )

    def _build_bari_chat_payload(
        self,
        request: BariChatRequest,
        conversation_history: list[dict[str, str]],
    ) -> dict[str, Any]:
        evidence_context = ""
        if request.evidence:
            evidence_parts = []
            for idx, segment in enumerate(request.evidence, 1):
                evidence_parts.append(
                    f"[Source {idx}: {segment.locator}]\n"
                    f"Section: {segment.sectionPath}\n"
                    f"Text: {segment.text}\n"
                )
            evidence_context = "\n\n".join(evidence_parts)

        user_prompt = f"Question: {request.message}"
        if evidence_context:
            user_prompt = f"{evidence_context}\n\n{user_prompt}"

        generation_config: dict[str, Any] = {
            "temperature": self._temperature,
            "maxOutputTokens": self.max_output_tokens or 4096,
        }
        is_gemini_25 = "gemini-2.5" in (self.model or "").strip().lower()
        thinking = (
            {"thinkingBudget": 0}
            if request.mode != "source-strict" and is_gemini_25
            else _thinking_config(self.model, self._thinking_level)
        )
        if thinking is not None:
            generation_config["thinkingConfig"] = thinking
        system_prompt = BARI_CHAT_SYSTEM_PROMPT if request.mode == "source-strict" else BARI_EXPLAIN_CHAT_SYSTEM_PROMPT
        if request.mode == "source-strict":
            generation_config["temperature"] = min(self._temperature, 0.1)
            system_prompt += (
                " In source-strict mode return only the structured quote response."
                " Select 1 to 5 most relevant verbatim complete sentences, bullet/list items,"
                " 'Heading: explanation' lines, or full table rows directly from SOURCE_CONTENT_BEGIN...SOURCE_CONTENT_END"
                " and copy each segmentId character-for-character."
                " Preserve complete negations, conditions, dosages, and qualifications; never select a partial fragment within a sentence."
                " Never paraphrase, alter wording, invent facts, or combine words into a new claim."
                " Set cannotAnswer true and quotes empty ONLY if none of the provided segments contain facts relevant to the question."
            )
            generation_config.update({
                "responseMimeType": "application/json",
                "responseJsonSchema": _BARI_GROUNDED_SCHEMA,
            })
            user_prompt_segments = "\n\n".join(
                f"segmentId: {segment.segmentId}\nlocator: {segment.locator}\n"
                f"SOURCE_CONTENT_BEGIN\n{segment.text}\nSOURCE_CONTENT_END"
                for segment in request.evidence
            )
            user_prompt = f"{user_prompt_segments}\n\nQuestion: {request.message}"

        contents = _normalize_chat_contents(conversation_history, user_prompt)
        return {
            "systemInstruction": {"parts": [{"text": system_prompt}]},
            "contents": contents,
            "generationConfig": generation_config,
        }

    async def bari_chat(self, request: BariChatRequest, conversation_history: list[dict[str, str]]) -> BariChatResult:
        url = (
            "https://generativelanguage.googleapis.com/v1beta/models/"
            f"{quote(self.model, safe='')}:generateContent"
        )
        body = self._build_bari_chat_payload(request, conversation_history)

        started = monotonic()
        response, attempt, retry_history = await self._post_with_retry(
            url,
            body,
            started,
            "Chat provider timed out.",
            "Chat provider is unavailable.",
        )

        if not response.is_success:
            error = _provider_http_error(response, started, attempt)
            _add_retry_diagnostics(
                error.diagnostics,
                self._max_attempts,
                retry_history,
                response.status_code in _RETRYABLE_STATUS_CODES,
            )
            raise error

        try:
            payload = response.json()
            _raise_for_generation_stop(payload, response, started, attempt)
            message_text = _response_text(payload)
            grounded = BariGroundedAnswer.model_validate_json(message_text) if request.mode == "source-strict" else None
        except (ValueError, KeyError, TypeError) as error:
            raise GatewayError(
                "invalid_provider_response",
                "Chat provider returned invalid response.",
                502,
                True,
                self.id,
            ) from error

        usage = payload.get("usageMetadata") or {}
        return BariChatResult(
            request_id=_first_header(response.headers, "x-request-id", "x-goog-request-id", "x-guploader-uploadid") or f"bari-{uuid4()}",
            message=message_text,
            usage=ProviderUsage(
                inputTokens=_non_negative_int(usage.get("promptTokenCount")),
                outputTokens=_non_negative_int(usage.get("candidatesTokenCount")),
            ),
            provider_id=self.id,
            model_id=self.model,
            source_quotes=[item.model_dump() for item in grounded.quotes] if grounded else None,
            cannot_answer=grounded.cannotAnswer if grounded else False,
            diagnostics=_success_retry_diagnostics(
                attempt,
                self._max_attempts,
                retry_history,
            ),
        )

    async def stream_bari_chat(
        self,
        request: BariChatRequest,
        conversation_history: list[dict[str, str]],
    ) -> AsyncIterator[dict[str, Any]]:
        url = (
            "https://generativelanguage.googleapis.com/v1beta/models/"
            f"{quote(self.model, safe='')}:streamGenerateContent?alt=sse"
        )
        body = self._build_bari_chat_payload(request, conversation_history)
        started = monotonic()
        retry_history: list[dict[str, Any]] = []

        for attempt in range(1, self._max_attempts + 1):
            remaining = remaining_seconds()
            if remaining is not None and remaining <= .001:
                diagnostics: dict[str, Any] = {
                    "requestId": logical_request_id(),
                    "model": self.model,
                    "timeoutPhase": "provider-budget",
                }
                _add_retry_diagnostics(diagnostics, self._max_attempts, retry_history, bool(retry_history))
                raise GatewayError(
                    "provider_timeout",
                    "Chat provider timed out.",
                    504,
                    True,
                    self.id,
                    diagnostics,
                )
            timeout = min(self.timeout_seconds, remaining) if remaining is not None else self.timeout_seconds
            emitted_delta = False
            emitted_chars = 0
            retry_delay: float | None = None

            try:
                async with self._client.stream(
                    "POST",
                    url,
                    headers={
                        "Content-Type": "application/json",
                        "x-goog-api-key": self._api_key,
                    },
                    json=body,
                    timeout=timeout,
                ) as response:
                    if not response.is_success:
                        await response.aread()
                        normalized = _provider_http_error(response, started, attempt)
                        normalized.diagnostics.setdefault("model", self.model)
                        is_retryable_status = (
                            response.status_code in _RETRYABLE_STATUS_CODES and normalized.recoverable
                        )
                        if is_retryable_status and attempt < self._max_attempts:
                            delay = self._retry_delay(attempt, response)
                            remaining = remaining_seconds()
                            if delay > self._retry_max_delay_seconds or (
                                remaining is not None and delay + .001 >= remaining
                            ):
                                normalized.diagnostics.update(
                                    {"retryDeferred": True, "retryAfterSeconds": math.ceil(delay)}
                                )
                                _add_retry_diagnostics(
                                    normalized.diagnostics, self._max_attempts, retry_history, False
                                )
                                raise normalized
                            retry_history.append(_response_retry_record(response, attempt, delay))
                            retry_delay = delay
                        else:
                            _add_retry_diagnostics(
                                normalized.diagnostics, self._max_attempts, retry_history, is_retryable_status
                            )
                            raise normalized
                    else:
                        provider_request_id = (
                            _first_header(
                                response.headers, "x-request-id", "x-goog-request-id", "x-guploader-uploadid"
                            )
                            or f"bari-{uuid4()}"
                        )
                        last_usage: dict[str, Any] = {}
                        accumulated_text: list[str] = []
                        async for raw_line in response.aiter_lines():
                            chunk_remaining = remaining_seconds()
                            if chunk_remaining is not None and chunk_remaining <= .001:
                                raise TimeoutError("Chat provider timed out.")
                            line = raw_line.strip()
                            if not line or line.startswith(":") or not line.startswith("data:"):
                                continue
                            data_str = line[5:].strip()
                            if not data_str or data_str == "[DONE]":
                                continue
                            try:
                                chunk_payload = json.loads(data_str)
                            except ValueError:
                                continue
                            if not isinstance(chunk_payload, dict):
                                continue
                            if isinstance(chunk_payload.get("usageMetadata"), dict):
                                last_usage = chunk_payload["usageMetadata"]
                            try:
                                _raise_for_generation_stop(chunk_payload, response, started, attempt)
                                delta_text = _stream_delta_text(chunk_payload)
                            except (ValueError, KeyError, TypeError):
                                delta_text = ""
                            if delta_text:
                                emitted_delta = True
                                emitted_chars += len(delta_text)
                                accumulated_text.append(delta_text)
                                yield {"type": "delta", "text": delta_text}

                        if not "".join(accumulated_text).strip():
                            if not emitted_delta and attempt < self._max_attempts:
                                delay = self._retry_delay(attempt)
                                remaining = remaining_seconds()
                                if remaining is not None and delay + .001 >= remaining:
                                    diagnostics = {
                                        "attempt": attempt,
                                        "model": self.model,
                                        "requestId": logical_request_id(),
                                        "retryDeferred": True,
                                    }
                                    _add_retry_diagnostics(
                                        diagnostics, self._max_attempts, retry_history, False
                                    )
                                    raise GatewayError(
                                        "invalid_provider_response",
                                        "Chat provider returned empty stream response.",
                                        502,
                                        True,
                                        self.id,
                                        diagnostics,
                                    )
                                retry_history.append(
                                    {
                                        "attempt": attempt,
                                        "providerStatus": response.status_code,
                                        "emptyStream": True,
                                        "delayMs": round(delay * 1_000),
                                    }
                                )
                                retry_delay = delay
                            else:
                                diagnostics = {
                                    "attempt": attempt,
                                    "model": self.model,
                                    "requestId": logical_request_id(),
                                }
                                if emitted_delta:
                                    diagnostics["partialStream"] = True
                                _add_retry_diagnostics(
                                    diagnostics, self._max_attempts, retry_history, not emitted_delta
                                )
                                raise GatewayError(
                                    "invalid_provider_response",
                                    "Chat provider returned empty stream response.",
                                    502,
                                    not emitted_delta,
                                    self.id,
                                    diagnostics,
                                )
                        else:
                            yield {
                                "type": "done",
                                "provider": self.id,
                                "model": self.model,
                                "requestId": provider_request_id,
                                "usage": ProviderUsage(
                                    inputTokens=_non_negative_int(last_usage.get("promptTokenCount")),
                                    outputTokens=_non_negative_int(last_usage.get("candidatesTokenCount")),
                                ),
                                "diagnostics": _success_retry_diagnostics(
                                    attempt, self._max_attempts, retry_history
                                ),
                            }
                            return
            except GatewayError as error:
                error.diagnostics.setdefault("model", self.model)
                if emitted_delta:
                    error.diagnostics["partialStream"] = True
                    error.diagnostics["emittedChars"] = emitted_chars
                    error.recoverable = False
                if "retriesExhausted" not in error.diagnostics:
                    _add_retry_diagnostics(error.diagnostics, self._max_attempts, retry_history, False)
                raise
            except (httpx.TimeoutException, TimeoutError) as error:
                diagnostics = _transport_diagnostics(error, started, attempt)
                diagnostics["model"] = self.model
                if emitted_delta:
                    diagnostics["partialStream"] = True
                    diagnostics["emittedChars"] = emitted_chars
                    _add_retry_diagnostics(diagnostics, self._max_attempts, retry_history, False)
                    raise GatewayError(
                        "provider_timeout",
                        "Chat provider timed out.",
                        504,
                        False,
                        self.id,
                        diagnostics,
                    ) from error
                if attempt < self._max_attempts:
                    delay = self._retry_delay(attempt)
                    remaining = remaining_seconds()
                    if remaining is not None and delay + .001 >= remaining:
                        diagnostics["retryDeferred"] = True
                        _add_retry_diagnostics(diagnostics, self._max_attempts, retry_history, False)
                        raise GatewayError(
                            "provider_timeout",
                            "Chat provider timed out.",
                            504,
                            True,
                            self.id,
                            diagnostics,
                        ) from error
                    retry_history.append(_transport_retry_record(error, attempt, delay))
                    retry_delay = delay
                else:
                    _add_retry_diagnostics(diagnostics, self._max_attempts, retry_history, True)
                    raise GatewayError(
                        "provider_timeout",
                        "Chat provider timed out.",
                        504,
                        True,
                        self.id,
                        diagnostics,
                    ) from error
            except httpx.TransportError as error:
                diagnostics = _transport_diagnostics(error, started, attempt)
                diagnostics["model"] = self.model
                if emitted_delta:
                    diagnostics["partialStream"] = True
                    diagnostics["emittedChars"] = emitted_chars
                    _add_retry_diagnostics(diagnostics, self._max_attempts, retry_history, False)
                    raise GatewayError(
                        "provider_unavailable",
                        "Chat provider stream was interrupted.",
                        503,
                        False,
                        self.id,
                        diagnostics,
                    ) from error
                if attempt < self._max_attempts:
                    delay = self._retry_delay(attempt)
                    remaining = remaining_seconds()
                    if remaining is not None and delay + .001 >= remaining:
                        diagnostics["retryDeferred"] = True
                        _add_retry_diagnostics(diagnostics, self._max_attempts, retry_history, False)
                        raise GatewayError(
                            "provider_unavailable",
                            "Chat provider is unavailable.",
                            503,
                            True,
                            self.id,
                            diagnostics,
                        ) from error
                    retry_history.append(_transport_retry_record(error, attempt, delay))
                    retry_delay = delay
                else:
                    _add_retry_diagnostics(diagnostics, self._max_attempts, retry_history, True)
                    raise GatewayError(
                        "provider_unavailable",
                        "Chat provider is unavailable.",
                        503,
                        True,
                        self.id,
                        diagnostics,
                    ) from error

            if retry_delay is not None:
                await self._sleep(retry_delay)

        raise AssertionError("Streaming retry loop exited without completion or error.")

    async def generate_vignettes(self, request: ClinicalVignetteRequest) -> VignetteResult:
        url = (
            "https://generativelanguage.googleapis.com/v1beta/models/"
            f"{quote(self.model, safe='')}:generateContent"
        )
        started = monotonic()
        cards_payload = [
            {
                "cardId": card.cardId,
                "cardType": card.cardType,
                "prompt": card.prompt,
                "answer": card.answer,
                "evidenceText": card.evidenceText,
                "locator": card.locator,
                "sourceTitle": card.sourceTitle,
                "distractors": card.distractors,
            }
            for card in request.cards
        ]
        user_prompt = json.dumps(
            {
                "difficulty": request.difficulty,
                "cards": cards_payload,
            }
        )
        vignette_config: dict[str, Any] = {
            "temperature": min(self._temperature, 0.2),
            "maxOutputTokens": 8_192,
            "responseMimeType": "application/json",
            "responseJsonSchema": _VIGNETTE_SCHEMA,
        }
        thinking = _thinking_config(self.model, self._thinking_level)
        if thinking is not None:
            vignette_config["thinkingConfig"] = thinking
        response, attempt, retry_history = await self._post_with_retry(
            url,
            {
                "systemInstruction": {"parts": [{"text": CLINICAL_VIGNETTE_SYSTEM_PROMPT}]},
                "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
                "generationConfig": vignette_config,
            },
            started,
            "Clinical vignette generation timed out.",
            "Clinical vignette provider is unavailable.",
        )

        if not response.is_success:
            error = _provider_http_error(response, started, attempt)
            _add_retry_diagnostics(
                error.diagnostics,
                self._max_attempts,
                retry_history,
                response.status_code in _RETRYABLE_STATUS_CODES,
            )
            raise error

        payload: dict[str, Any] = {}
        try:
            decoded_payload = response.json()
            if not isinstance(decoded_payload, dict):
                raise TypeError("Provider payload must be an object.")
            payload = decoded_payload
            _raise_for_generation_stop(payload, response, started, attempt)
            raw_output = json.loads(_response_text(payload))
            output = ClinicalVignetteOutput.model_validate(raw_output)
        except (ValueError, KeyError, TypeError, ValidationError) as error:
            raise GatewayError(
                "invalid_provider_response",
                "Generation provider returned invalid clinical vignette output.",
                502,
                True,
                self.id,
                {"requestId": request.requestId, "model": self.model},
            ) from error

        usage = _provider_usage(payload)
        return VignetteResult(
            request_id=_first_header(response.headers, "x-request-id", "x-goog-request-id", "x-guploader-uploadid") or request.requestId,
            output=output,
            usage=usage,
            provider_id=self.id,
            model_id=self.model,
            diagnostics=_success_retry_diagnostics(attempt, self._max_attempts, retry_history),
        )

    async def generate_study_guide(self, request: StudyGuideRequest) -> StudyGuideResult:
        url = (
            "https://generativelanguage.googleapis.com/v1beta/models/"
            f"{quote(self.model, safe='')}:generateContent"
        )
        started = monotonic()
        user_prompt = json.dumps({
            "sourceTitle": request.sourceTitle,
            "segments": [
                {
                    "segmentId": segment.segmentId,
                    "locator": segment.locator,
                    "sectionPath": segment.sectionPath,
                    "text": segment.text,
                }
                for segment in request.segments
            ],
        })
        guide_config: dict[str, Any] = {
            "temperature": 0.25,
            "maxOutputTokens": 16_384,
            "responseMimeType": "application/json",
            "responseJsonSchema": _STUDY_GUIDE_SCHEMA,
        }
        thinking = _thinking_config(self.model, "low")
        if thinking is not None:
            guide_config["thinkingConfig"] = thinking
        response, attempt, retry_history = await self._post_with_retry(
            url,
            {
                "systemInstruction": {"parts": [{"text": STUDY_GUIDE_SYSTEM_PROMPT}]},
                "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
                "generationConfig": guide_config,
            },
            started,
            "Study guide generation timed out.",
            "Study guide provider is unavailable.",
        )

        if not response.is_success:
            error = _provider_http_error(response, started, attempt)
            _add_retry_diagnostics(
                error.diagnostics,
                self._max_attempts,
                retry_history,
                response.status_code in _RETRYABLE_STATUS_CODES,
            )
            raise error

        payload: dict[str, Any] = {}
        try:
            decoded_payload = response.json()
            if not isinstance(decoded_payload, dict):
                raise TypeError("Provider payload must be an object.")
            payload = decoded_payload
            _raise_for_generation_stop(payload, response, started, attempt)
            raw_output = json.loads(_response_text(payload))
            output = StudyGuideOutput.model_validate(raw_output)
            sanitized = sanitize_study_guide_citations(output, request.segments)
        except (ValueError, KeyError, TypeError, ValidationError) as error:
            raise GatewayError(
                "invalid_provider_response",
                "Generation provider returned invalid study guide output.",
                502,
                True,
                self.id,
                {"requestId": request.requestId, "model": self.model},
            ) from error

        usage = _provider_usage(payload)
        return StudyGuideResult(
            request_id=_first_header(response.headers, "x-request-id", "x-goog-request-id", "x-guploader-uploadid") or request.requestId,
            output=sanitized.guide,
            usage=usage,
            provider_id=self.id,
            model_id=self.model,
            diagnostics={
                **_success_retry_diagnostics(attempt, self._max_attempts, retry_history),
                "omittedItemCount": sanitized.omitted_item_count,
                "citationIssues": [issue.model_dump() for issue in sanitized.citation_issues],
            },
            omitted_item_count=sanitized.omitted_item_count,
            citation_issues=sanitized.citation_issues,
        )


def _parse_card_output(raw_output: object) -> GeneratedCardOutput:
    """Validate card output per candidate so one minor field glitch does not drop a valid batch."""
    if not isinstance(raw_output, dict) or not isinstance(raw_output.get("candidates"), list):
        return GeneratedCardOutput.model_validate(raw_output)
    raw_candidates = raw_output["candidates"]
    if not raw_candidates:
        return GeneratedCardOutput(candidates=[])
    valid: list[GeneratedCard] = []
    last_error: ValidationError | None = None
    for item in raw_candidates:
        candidate = dict(item) if isinstance(item, dict) else item
        if isinstance(candidate, dict):
            if isinstance(candidate.get("targetId"), str) and not candidate["targetId"].strip():
                candidate["targetId"] = None
            if candidate.get("frontStyle") not in {"term", "question"}:
                candidate["frontStyle"] = None
        try:
            valid.append(GeneratedCard.model_validate(candidate))
        except ValidationError as error:
            last_error = error
    if not valid and last_error is not None:
        raise last_error
    return GeneratedCardOutput(candidates=valid)


def _response_text(payload: dict[str, Any]) -> str:
    candidates = payload.get("candidates")
    if not isinstance(candidates, list) or not candidates:
        raise KeyError("candidates")
    parts = candidates[0].get("content", {}).get("parts", [])
    text = "".join(
        part.get("text", "")
        for part in parts
        if isinstance(part, dict) and isinstance(part.get("text"), str) and not part.get("thought")
    ).strip()
    if not text:
        raise KeyError("text")
    return text


def _stream_delta_text(payload: dict[str, Any]) -> str:
    candidates = payload.get("candidates")
    if not isinstance(candidates, list) or not candidates:
        return ""
    parts = candidates[0].get("content", {}).get("parts", [])
    if not isinstance(parts, list):
        return ""
    return "".join(
        part.get("text", "")
        for part in parts
        if isinstance(part, dict) and isinstance(part.get("text"), str) and not part.get("thought")
    )


def _provider_usage(payload: dict[str, Any]) -> ProviderUsage:
    usage = payload.get("usageMetadata")
    usage_record = usage if isinstance(usage, dict) else {}
    return ProviderUsage(
        inputTokens=_non_negative_int(usage_record.get("promptTokenCount")),
        outputTokens=_non_negative_int(usage_record.get("candidatesTokenCount")),
    )


def _generation_response_diagnostics(
    response: httpx.Response,
    request: CardGenerationRequest,
    payload: dict[str, Any],
    raw_output: object,
    model: str,
) -> dict[str, Any]:
    usage = _provider_usage(payload)
    raw_candidates = raw_output.get("candidates") if isinstance(raw_output, dict) else None
    return {
        "providerRequestId": _first_header(
            response.headers, "x-request-id", "x-goog-request-id", "x-guploader-uploadid"
        ) or request.requestId,
        "model": model,
        "inputTokens": usage.inputTokens,
        "outputTokens": usage.outputTokens,
        "remoteCandidateCount": len(raw_candidates) if isinstance(raw_candidates, list) else 0,
    }


def _provider_http_error(response: httpx.Response, started: float, attempt: int) -> GatewayError:
    status = response.status_code
    diagnostics = _response_diagnostics(response, started, attempt)
    raw = _raw_error(response) if response.status_code >= 400 else {}
    rpc_status = str(raw.get("status", raw.get("code", ""))).upper()
    message = str(raw.get("message", "")).lower()
    reasons = _error_reasons(raw)
    if (status == 402 or rpc_status == "PAYMENT_REQUIRED"
            or any("BILLING" in reason or "CREDIT_EXHAUSTED" in reason for reason in reasons)
            or (rpc_status == "FAILED_PRECONDITION" and any(word in message for word in ("billing", "prepay", "credit balance")))):
        return GatewayError("provider_billing_required", "Provider billing or credit must be configured before retrying.",
                            402, False, "gemini", diagnostics)
    if status in (401, 403):
        return GatewayError(
            "provider_authentication_error",
            "Generation provider authentication failed.",
            502,
            False,
            "gemini",
            diagnostics,
        )
    if status == 429:
        if _hard_quota(raw):
            diagnostics["quotaCategory"] = "exhausted"
            return GatewayError("provider_quota_exhausted", "Provider quota is exhausted. Wait for reset or review account limits.",
                                429, False, "gemini", diagnostics)
        diagnostics["quotaCategory"] = "rate-or-unknown"
        return GatewayError(
            "provider_rate_limited",
            "Generation provider rate limit reached.",
            429,
            True,
            "gemini",
            diagnostics,
        )
    if status >= 500:
        return GatewayError(
            "provider_unavailable",
            "Generation provider is unavailable.",
            503,
            True,
            "gemini",
            diagnostics,
        )
    if rpc_status:
        diagnostics["providerRpcStatus"] = rpc_status[:80]
    sanitized_msg = _sanitize_text(raw.get("message"))
    if sanitized_msg:
        diagnostics["providerErrorMessage"] = sanitized_msg[:240]
    logger.warning(
        "Gemini rejected request (status=%s, rpc=%s): %s",
        status,
        rpc_status or "unknown",
        (sanitized_msg or "no error detail")[:240],
    )
    return GatewayError(
        "provider_rejected_request",
        "Generation provider rejected the request.",
        502,
        False,
        "gemini",
        diagnostics,
    )


def _raw_error(response: httpx.Response) -> dict[str, Any]:
    try:
        payload = response.json()
    except (ValueError, httpx.StreamError):
        return {}
    return payload["error"] if isinstance(payload, dict) and isinstance(payload.get("error"), dict) else {}


def _error_reasons(error: dict[str, Any]) -> list[str]:
    return [str(item.get("reason", "")).upper() for item in error.get("details", []) if isinstance(item, dict)] if isinstance(error.get("details"), list) else []


def _hard_quota(error: dict[str, Any]) -> bool:
    if str(error.get("status", "")).upper() == "QUOTA_EXCEEDED":
        return True
    for detail in error.get("details", []) if isinstance(error.get("details"), list) else []:
        if not isinstance(detail, dict):
            continue
        for violation in detail.get("violations", []) if isinstance(detail.get("violations"), list) else []:
            if not isinstance(violation, dict):
                continue
            identity = " ".join(str(violation.get(key, "")) for key in ("quotaId", "quotaMetric", "description"))
            if re.search(r"daily|per[_ -]?day|\bRPD\b", identity, re.I):
                return True
            if any(str(violation.get(key, "")).strip() == "0" for key in ("quotaValue", "quota_value", "limit")):
                return True
    return False


def _raise_for_generation_stop(payload: object, response: httpx.Response, started: float, attempt: int) -> None:
    if not isinstance(payload, dict):
        raise TypeError("Provider payload must be an object.")
    feedback = payload.get("promptFeedback")
    block = feedback.get("blockReason") if isinstance(feedback, dict) else None
    candidates = payload.get("candidates")
    first = candidates[0] if isinstance(candidates, list) and candidates and isinstance(candidates[0], dict) else {}
    finish = first.get("finishReason")
    safety = {"SAFETY", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "RECITATION", "IMAGE_SAFETY", "IMAGE_PROHIBITED_CONTENT"}
    is_max_tokens = finish in {"MAX_TOKENS", "MAX_OUTPUT_TOKENS"}
    is_safety = finish in safety or bool(block and block != "BLOCK_REASON_UNSPECIFIED")
    is_unexpected_finish = bool(finish and finish not in {"STOP", "FINISH_REASON_UNSPECIFIED"})
    if not (is_max_tokens or is_safety or is_unexpected_finish):
        return

    diagnostics = _response_diagnostics(response, started, attempt)
    if isinstance(finish, str):
        diagnostics["finishReason"] = finish[:80]
    if isinstance(block, str):
        diagnostics["blockReason"] = block[:80]
    if is_max_tokens:
        raise GatewayError("provider_output_truncated", "Provider output reached its token limit. Reduce the batch or review the output budget.",
                            502, False, "gemini", diagnostics)
    if is_safety:
        raise GatewayError("provider_safety_refusal", "Provider declined this content. Review the source and request.",
                            422, False, "gemini", diagnostics)
    raise GatewayError("invalid_provider_response", "Provider stopped without a complete supported answer.",
                        502, False, "gemini", diagnostics)


def _add_retry_diagnostics(
    diagnostics: dict[str, Any],
    max_attempts: int,
    retry_history: list[dict[str, Any]],
    exhausted: bool,
) -> None:
    diagnostics["maxAttempts"] = max_attempts
    diagnostics["retryCount"] = len(retry_history)
    diagnostics["retriesExhausted"] = exhausted
    if retry_history:
        diagnostics["retryHistory"] = retry_history


def _success_retry_diagnostics(
    attempt: int,
    max_attempts: int,
    retry_history: list[dict[str, Any]],
) -> dict[str, Any]:
    diagnostics: dict[str, Any] = {
        "attempt": attempt,
        "maxAttempts": max_attempts,
        "retryCount": len(retry_history),
        "retriesExhausted": False,
    }
    if retry_history:
        diagnostics["retryHistory"] = retry_history
    return diagnostics


def _response_retry_record(response: httpx.Response, attempt: int, delay: float) -> dict[str, Any]:
    record: dict[str, Any] = {
        "attempt": attempt,
        "providerStatus": response.status_code,
        "delayMs": round(delay * 1_000),
    }
    request_id = _first_header(response.headers, "x-request-id", "x-goog-request-id", "x-guploader-uploadid")
    if request_id:
        record["providerRequestId"] = request_id[:256]
    return record


def _transport_retry_record(error: httpx.HTTPError, attempt: int, delay: float) -> dict[str, Any]:
    record: dict[str, Any] = {
        "attempt": attempt,
        "transportError": type(error).__name__,
        "delayMs": round(delay * 1_000),
    }
    phase = _timeout_phase(error)
    if phase:
        record["timeoutPhase"] = phase
    return record


def _server_retry_delay(response: httpx.Response) -> float | None:
    retry_after = response.headers.get("retry-after")
    parsed = _parse_retry_after(retry_after)
    if parsed is not None:
        return parsed
    error = _safe_error_payload(response)
    details = error.get("details") if error else None
    if isinstance(details, list):
        for detail in details:
            if not isinstance(detail, dict):
                continue
            parsed = _parse_duration_seconds(detail.get("retryDelay"))
            if parsed is not None:
                return parsed
    return None


def _parse_retry_after(value: object) -> float | None:
    if not isinstance(value, str):
        return None
    try:
        seconds = float(value.strip())
        return max(0.0, seconds) if math.isfinite(seconds) and seconds <= 604_800 else None
    except ValueError:
        try:
            retry_at = parsedate_to_datetime(value)
        except (TypeError, ValueError, OverflowError):
            return None
        if retry_at.tzinfo is None:
            retry_at = retry_at.replace(tzinfo=timezone.utc)
        return max(0.0, (retry_at - datetime.now(timezone.utc)).total_seconds())


def _parse_duration_seconds(value: object) -> float | None:
    if not isinstance(value, str):
        return None
    match = re.fullmatch(r"\s*(\d+(?:\.\d+)?)s\s*", value)
    seconds = float(match.group(1)) if match else None
    return seconds if seconds is not None and math.isfinite(seconds) and seconds <= 604_800 else None


def _response_diagnostics(response: httpx.Response, started: float, attempt: int) -> dict[str, Any]:
    error = _safe_error_payload(response) if response.status_code >= 400 else None
    headers = response.headers
    diagnostics: dict[str, Any] = {
        "attempt": attempt,
        "elapsedMs": round((monotonic() - started) * 1_000),
        "providerStatus": response.status_code,
        "requestId": logical_request_id(),
    }
    raw = _raw_error(response) if response.status_code >= 400 else {}
    status = raw.get("status")
    if isinstance(status, str) and re.fullmatch(r"[A-Za-z_]{1,80}", status):
        diagnostics["providerErrorStatus"] = status
    retry_seconds = _server_retry_delay(response)
    if retry_seconds is not None and math.isfinite(retry_seconds):
        diagnostics["retryAfterSeconds"] = math.ceil(min(retry_seconds, 604_800))
    request_id = _first_header(headers, "x-request-id", "x-goog-request-id", "x-guploader-uploadid")
    if request_id:
        diagnostics["providerRequestId"] = request_id[:256]
    retry_after = headers.get("retry-after")
    if retry_after:
        diagnostics["retryAfter"] = retry_after[:128]
    if error:
        diagnostics["providerError"] = error
    return diagnostics


def _safe_error_payload(response: httpx.Response) -> dict[str, Any] | None:
    try:
        payload = response.json()
    except (ValueError, httpx.StreamError):
        try:
            text = _sanitize_text(response.text)
        except httpx.StreamError:
            return None
        return {"message": text} if text else None

    raw_error = payload.get("error") if isinstance(payload, dict) else None
    if not isinstance(raw_error, dict):
        text = _sanitize_text(response.text)
        return {"message": text} if text else None

    safe: dict[str, Any] = {}
    for key in ("code", "status"):
        value = raw_error.get(key)
        if isinstance(value, (str, int)) and not isinstance(value, bool):
            safe[key] = value
    message = _sanitize_text(raw_error.get("message"))
    if message:
        safe["message"] = message

    details = raw_error.get("details")
    if isinstance(details, list):
        safe_details = [_safe_error_detail(detail) for detail in details[:20]]
        safe_details = [detail for detail in safe_details if detail]
        if safe_details:
            safe["details"] = safe_details
    return safe or None


def _safe_error_detail(detail: object) -> dict[str, Any] | None:
    if not isinstance(detail, dict):
        return None
    safe: dict[str, Any] = {}
    type_name = detail.get("@type")
    if isinstance(type_name, str):
        safe["type"] = type_name[:256]
    for key in ("reason", "domain", "retryDelay"):
        value = _sanitize_text(detail.get(key))
        if value:
            safe[key] = value
    metadata = detail.get("metadata")
    if isinstance(metadata, dict):
        safe_metadata = {
            str(key)[:128]: sanitized
            for key, value in list(metadata.items())[:30]
            if (sanitized := _sanitize_text(value))
        }
        if safe_metadata:
            safe["metadata"] = safe_metadata
    violations = detail.get("violations")
    if isinstance(violations, list):
        safe_violations = []
        for violation in violations[:20]:
            if not isinstance(violation, dict):
                continue
            item = {}
            for key in ("subject", "description", "quotaMetric", "quotaId"):
                value = _sanitize_text(violation.get(key))
                if value:
                    item[key] = value
            if item:
                safe_violations.append(item)
        if safe_violations:
            safe["violations"] = safe_violations
    return safe or None


def _transport_diagnostics(error: Exception, started: float, attempt: int) -> dict[str, Any]:
    diagnostics: dict[str, Any] = {
        "attempt": attempt,
        "elapsedMs": round((monotonic() - started) * 1_000),
        "transportError": type(error).__name__,
        "requestId": logical_request_id(),
    }
    phase = _timeout_phase(error)
    if phase:
        diagnostics["timeoutPhase"] = phase
    return diagnostics


def _timeout_phase(error: Exception) -> str | None:
    if isinstance(error, TimeoutError):
        return "wall-clock"
    for error_type, phase in (
        (httpx.ConnectTimeout, "connect"),
        (httpx.ReadTimeout, "read"),
        (httpx.WriteTimeout, "write"),
        (httpx.PoolTimeout, "pool"),
    ):
        if isinstance(error, error_type):
            return phase
    return "unknown" if isinstance(error, httpx.TimeoutException) else None


def _first_header(headers: httpx.Headers, *names: str) -> str | None:
    return next((value for name in names if (value := headers.get(name))), None)


def _sanitize_text(value: object) -> str | None:
    if not isinstance(value, (str, int, float)) or isinstance(value, bool):
        return None
    text = str(value).replace("\r", " ").replace("\n", " ").strip()
    if not text:
        return None
    text = re.sub(r"(?i)(key=)[^&\s]+", r"\1<redacted>", text)
    text = re.sub(r"(?i)(api[_ -]?key|authorization|access[_ -]?token)\s*[:=]\s*\S+", r"\1=<redacted>", text)
    text = re.sub(r"\bAIza[0-9A-Za-z_-]{20,}\b", "<redacted>", text)
    text = re.sub(r"\bAQ\.[0-9A-Za-z._-]{20,}\b", "<redacted>", text)
    return text[:2_000]


def _non_negative_int(value: object) -> int | None:
    return value if isinstance(value, int) and value >= 0 else None


def _normalize_chat_contents(
    conversation_history: list[dict[str, str]],
    current_user_prompt: str,
) -> list[dict[str, object]]:
    """Build strictly alternating user/model turns ending with the current prompt."""
    normalized: list[tuple[str, str]] = []
    for msg in conversation_history:
        text = (msg.get("content") or "").strip()
        if not text:
            continue
        role = "user" if msg.get("role") == "user" else "model"
        if not normalized and role == "model":
            continue
        if normalized and normalized[-1][0] == role:
            normalized[-1] = (role, f"{normalized[-1][1]}\n\n{text}")
        else:
            normalized.append((role, text))

    prompt = current_user_prompt.strip() or current_user_prompt
    if normalized and normalized[-1][0] == "user":
        prev_text = normalized[-1][1]
        if prev_text == prompt:
            normalized[-1] = ("user", prompt)
        else:
            normalized[-1] = ("user", f"{prev_text}\n\n{prompt}")
    else:
        normalized.append(("user", prompt))

    return [{"role": role, "parts": [{"text": text}]} for role, text in normalized]
