import asyncio
import json
from time import monotonic

import httpx
import pytest

from services.ai_gateway import orchestration, security, retrieval
from services.ai_gateway.errors import GatewayError
from services.ai_gateway.models import BariChatRequest, CardGenerationRequest, GeneratedCardOutput, SourceSegment
from services.ai_gateway.orchestration import GenerationOrchestrator
from services.ai_gateway.providers.base import BariChatResult, ProviderResult
from services.ai_gateway.providers.gemini import GeminiGenerationProvider
from services.ai_gateway.retrieval import GeminiEmbeddingProvider, HybridRetriever


EVIDENCE = SourceSegment(segmentId="one", locator="Page 1", sectionPath="Mechanism",
                         text="Metformin reduces hepatic glucose production.")


class Provider:
    id = "fake"
    model = "test-model"

    def __init__(self, quotes=None, message="Invented unsupported advice.", delay=0):
        self.quotes = quotes
        self.message = message
        self.delay = delay
        self.calls = 0
        self.histories = []

    async def bari_chat(self, request, history):
        self.calls += 1
        self.histories.append(history)
        await asyncio.sleep(self.delay)
        return BariChatResult("fake-chat", self.message, None, source_quotes=self.quotes)

    async def generate_cards(self, request):
        self.calls += 1
        await asyncio.sleep(self.delay)
        return ProviderResult("fake-generation", GeneratedCardOutput(candidates=[]), None)


def generation_request(user_prompt=None):
    return CardGenerationRequest(requestId="test", promptId="grounded-card-generation", promptVersion="1.4.0",
        systemPrompt="Source only", userPrompt=user_prompt or json.dumps({"segments": [EVIDENCE.model_dump()]}),
        maxCandidates=2, model="test-model")


@pytest.mark.asyncio
async def test_strict_chat_without_corpus_refuses_before_provider():
    provider = Provider()
    result = await GenerationOrchestrator(provider).bari_chat(
        BariChatRequest(message="Explain this", documentIds=["not-an-index"]), "user")
    assert provider.calls == 0
    assert result.citations == []
    assert result.generation.provider is None
    assert result.warnings == ["insufficient-source-support"]


@pytest.mark.asyncio
async def test_chat_retrieval_shares_wallclock_deadline_without_provider_call():
    class SlowRetriever:
        async def retrieve_evidence(self, request, max_segments):
            await asyncio.sleep(1)
    provider = Provider()
    with pytest.raises(GatewayError) as error:
        await GenerationOrchestrator(provider, retriever=SlowRetriever(), request_budget_seconds=.02).bari_chat(
            BariChatRequest(message="Explain"), "user")
    assert error.value.code == "provider_timeout"
    assert provider.calls == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("quotes", [None, [{"segmentId": "one", "text": "Metformin increases hepatic glucose production."}],
    [{"segmentId": "wrong", "text": EVIDENCE.text}],
    [{"segmentId": "one", "text": EVIDENCE.text}, {"segmentId": "one", "text": "Take 900 mg immediately."}]])
async def test_unsupported_strict_claims_never_receive_single_source_citation(quotes):
    provider = Provider(quotes=quotes, message="Dangerous statement. [Source 1: Page 1]")
    result = await GenerationOrchestrator(provider).bari_chat(BariChatRequest(message="Explain", evidence=[EVIDENCE]), "user")
    assert result.citations == []
    assert "Dangerous" not in result.message
    assert "insufficient-source-support" in result.warnings


@pytest.mark.asyncio
async def test_strict_chat_displays_only_verified_source_excerpts_and_span():
    provider = Provider(quotes=[{"segmentId": "one", "text": EVIDENCE.text}], message="Also take an invented medicine.")
    result = await GenerationOrchestrator(provider).bari_chat(BariChatRequest(message="Explain", evidence=[EVIDENCE]), "user")
    assert EVIDENCE.text in result.message
    assert "invented" not in result.message
    assert result.citations[0]["evidenceSpan"]["status"] == "exact"
    assert result.citations[0]["segmentId"] == "one"
    assert result.warnings == ["source-excerpts-only"]


@pytest.mark.asyncio
async def test_gemini_strict_adapter_requests_structured_quotes_and_gateway_validates_them():
    def respond(request):
        payload = json.loads(request.content)
        assert payload["generationConfig"]["responseMimeType"] == "application/json"
        assert "quotes" in payload["generationConfig"]["responseJsonSchema"]["properties"]
        assert "SOURCE_CONTENT_BEGIN" in payload["contents"][-1]["parts"][0]["text"]
        output = {"quotes": [{"segmentId": "one", "text": EVIDENCE.text}], "cannotAnswer": False}
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": json.dumps(output)}]}}]})
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        provider = GeminiGenerationProvider("synthetic-key", "test-model", 1, client)
        response = await GenerationOrchestrator(provider).bari_chat(
            BariChatRequest(message="How does metformin work?", evidence=[EVIDENCE]), "user")
        assert response.citations[0]["evidenceText"] == EVIDENCE.text
        assert response.generation.provider == "gemini"
        assert response.message.startswith("Selected source excerpts:")


@pytest.mark.asyncio
async def test_strict_quote_cannot_omit_leading_negation_or_trailing_condition():
    for source, fragment in [
        ("Never take this medicine during pregnancy.", "take this medicine during pregnancy."),
        ("Metformin reduces glucose only when the specified conditions apply.", "Metformin reduces glucose"),
        ("The experimental dose is 15.0 mg once daily.", "0 mg once daily."),
        ("The experimental dose is 15.0 mg once daily.", "The experimental dose is 15."),
    ]:
        evidence = EVIDENCE.model_copy(update={"text": source})
        provider = Provider(quotes=[{"segmentId": "one", "text": fragment}])
        result = await GenerationOrchestrator(provider).bari_chat(BariChatRequest(message="Explain", evidence=[evidence]), "user")
        assert result.citations == []
        assert result.warnings == ["insufficient-source-support"]


@pytest.mark.asyncio
async def test_generation_validates_sources_before_provider_cost():
    provider = Provider()
    with pytest.raises(GatewayError) as error:
        await GenerationOrchestrator(provider).generate_cards(generation_request('{"segments": [1]}'))
    assert error.value.status_code == 422
    assert provider.calls == 0


@pytest.mark.asyncio
async def test_generation_wallclock_caps_slow_provider_and_reserves_validation_time(monkeypatch):
    provider = Provider(delay=.15)
    with pytest.raises(GatewayError) as error:
        await GenerationOrchestrator(provider, request_budget_seconds=.05).generate_cards(generation_request())
    assert error.value.code == "provider_timeout"
    clock = [100.0]
    monkeypatch.setattr(orchestration, "monotonic", lambda: clock[0])
    class SuccessfulProvider(Provider):
        async def generate_cards(self, request):
            clock[0] += .03
            return ProviderResult("completed", GeneratedCardOutput(candidates=[]), None)
    deadlines = []
    def validate(request, output, verifier, *, verification_deadline):
        deadlines.append(verification_deadline - clock[0])
        return output
    monkeypatch.setattr(orchestration, "validate_grounded_output", validate)
    await GenerationOrchestrator(SuccessfulProvider(), request_budget_seconds=.15).generate_cards(generation_request())
    assert deadlines[0] == pytest.approx(.12)


@pytest.mark.asyncio
async def test_completed_validation_after_deadline_is_not_returned_for_publication(monkeypatch):
    clock = [100.0]
    monkeypatch.setattr(orchestration, "monotonic", lambda: clock[0])
    def late_validation(request, output, verifier, *, verification_deadline):
        clock[0] = verification_deadline + 1
        return output
    monkeypatch.setattr(orchestration, "validate_grounded_output", late_validation)
    with pytest.raises(GatewayError) as error:
        await GenerationOrchestrator(Provider()).generate_cards(generation_request())
    assert error.value.code == "provider_timeout"


@pytest.mark.asyncio
async def test_conversations_expire_and_capacity_is_bounded(monkeypatch):
    provider = Provider()
    gateway = GenerationOrchestrator(provider, max_conversations=2, conversation_ttl_seconds=1)
    for key in ["a", "b", "c"]:
        await gateway.bari_chat(BariChatRequest(conversationId=key, message="Example", mode="explain"), "user")
    assert len(gateway._conversations) == 2
    assert ("user", "a") not in gateway._conversations
    for key, (_, history) in gateway._conversations.items():
        gateway._conversations[key] = (0, history)
    await gateway.bari_chat(BariChatRequest(conversationId="c", message="New", mode="explain"), "user")
    assert provider.histories[-1] == []


def test_rate_limiter_expires_identities_and_keeps_live_limits(monkeypatch):
    clock = [100.0]
    monkeypatch.setattr(security, "monotonic", lambda: clock[0])
    limiter = security.InMemoryRateLimiter(limit=1, max_identities=2)
    limiter.check("a")
    limiter.check("b")
    with pytest.raises(GatewayError):
        limiter.check("c")
    with pytest.raises(GatewayError):
        limiter.check("a")
    clock[0] += 61
    limiter.check("c")
    assert list(limiter._requests) == ["c"]


@pytest.mark.asyncio
async def test_embedding_failure_is_not_cached_and_recovers_without_vector_space_mix():
    requests = []
    def respond(request):
        requests.append(json.loads(request.content))
        return httpx.Response(404) if len(requests) == 1 else httpx.Response(200, json={"embeddings": [{"values": [1, 2, 3]}]})
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        provider = GeminiEmbeddingProvider("test", dimension=3, client=client)
        assert await provider.embed_texts(["same source"]) == [[]]
        assert len(provider._cache) == 0
        assert provider.diagnostics()["fallback"] == "keyword-only"
        assert len((await provider.embed_texts(["same source"]))[0]) == 3
        assert provider.status == "ready"
        await provider.embed_texts(["same source"], task_type="RETRIEVAL_QUERY")
        assert len(requests) == 3
        assert requests[-1]["requests"][0]["taskType"] == "RETRIEVAL_QUERY"


@pytest.mark.asyncio
async def test_developer_api_batch_wire_shape_matches_official_sdk_2_28():
    # Contract captured from google-genai 2.28.0 models.py:
    # _EmbedContentConfig_to_mldev writes config to requests[].taskType and
    # requests[].outputDimensionality, unlike its Vertex EMBED_CONTENT mapping.
    expected = {"requests": [{
        "model": "models/gemini-embedding-001",
        "content": {"parts": [{"text": "Synthetic retrieval document."}]},
        "outputDimensionality": 768,
        "taskType": "RETRIEVAL_DOCUMENT",
    }]}
    def respond(request):
        assert json.loads(request.content) == expected
        return httpx.Response(200, json={"embeddings": [{"values": [1.0] + [0.0] * 767}]})
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        provider = GeminiEmbeddingProvider("synthetic-key", client=client)
        result = await provider.embed_texts(["Synthetic retrieval document."])
        assert len(result[0]) == 768
        assert provider.status == "ready"


@pytest.mark.asyncio
@pytest.mark.parametrize("values", [[1], [0, 0], [1, float("inf")], [True, 1]])
async def test_embedding_rejects_invalid_vectors(values):
    async with httpx.AsyncClient(transport=httpx.MockTransport(
        lambda request: httpx.Response(200, content=json.dumps({"embeddings": [{"values": values}]})),
    )) as client:
        provider = GeminiEmbeddingProvider("test", dimension=2, client=client)
        assert await provider.embed_texts(["source"]) == [[]]
        assert not provider._cache


@pytest.mark.asyncio
async def test_embedding_cache_is_bounded_ttl_and_keyword_fallback_remains_useful(monkeypatch):
    clock = [100.0]
    monkeypatch.setattr(retrieval, "monotonic", lambda: clock[0])
    calls = []
    def respond(request):
        payload = json.loads(request.content)
        calls.append(payload)
        return httpx.Response(200, json={"embeddings": [{"values": [1, 0]} for _ in payload["requests"]]})
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        provider = GeminiEmbeddingProvider("test", dimension=2, client=client, max_cache_entries=1, cache_ttl_seconds=1)
        await provider.embed_texts(["a", "b"])
        assert len(provider._cache) == 1
        clock[0] += 2
        await provider.embed_texts(["b"])
        assert len(calls) == 2
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda request: httpx.Response(503))) as client:
        provider = GeminiEmbeddingProvider("test", dimension=2, client=client)
        hybrid = HybridRetriever(provider)
        await hybrid.index_segments([EVIDENCE])
        result = await hybrid.retrieve_evidence(BariChatRequest(message="metformin hepatic"))
        assert result == [EVIDENCE]
        assert hybrid._doc_embeddings["one"] == []


@pytest.mark.asyncio
async def test_strict_chat_accepts_pdf_bullets_colons_and_normalized_whitespace_while_blocking_risky_fragments():
    slide_segment = EVIDENCE.model_copy(update={
        "text": (
            "Pharmacology Overview\n"
            "• Metformin  inhibits hepatic gluconeogenesis and improves\n"
            "  insulin sensitivity\n"
            "Mechanism: Activates AMPK to decrease liver glucose output.\n"
            "Avoid: Do not use in severe renal impairment with eGFR below 30."
        ),
    })

    for quote in (
        "Metformin inhibits hepatic gluconeogenesis and improves insulin sensitivity",
        "Activates AMPK to decrease liver glucose output.",
    ):
        result = await GenerationOrchestrator(Provider(quotes=[{"segmentId": "one", "text": quote}])).bari_chat(
            BariChatRequest(message="How does metformin work?", evidence=[slide_segment]), "user"
        )
        assert result.warnings == ["source-excerpts-only"]
        assert len(result.citations) == 1
        assert result.citations[0]["evidenceSpan"]["status"] in {"exact", "normalized"}

    risky = await GenerationOrchestrator(
        Provider(quotes=[{"segmentId": "one", "text": "Do not use in severe renal impairment with eGFR below 30."}])
    ).bari_chat(BariChatRequest(message="Renal rule?", evidence=[slide_segment]), "user")
    assert risky.citations == []
    assert risky.warnings == ["insufficient-source-support"]


@pytest.mark.asyncio
async def test_gemini_strict_chat_uses_deterministic_temperature():
    captured_temperatures = []

    def respond(request):
        payload = json.loads(request.content)
        captured_temperatures.append(payload["generationConfig"]["temperature"])
        output = {"quotes": [{"segmentId": "one", "text": EVIDENCE.text}], "cannotAnswer": False}
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": json.dumps(output)}]}}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        provider = GeminiGenerationProvider("synthetic-key", "test-model", 1, client, temperature=0.7)
        response = await GenerationOrchestrator(provider).bari_chat(
            BariChatRequest(message="How does metformin work?", evidence=[EVIDENCE]), "user"
        )
        assert response.warnings == ["source-excerpts-only"]
        assert captured_temperatures == [0.1]


@pytest.mark.asyncio
async def test_bm25_matches_morphology_and_section_and_chat_falls_back_when_embeddings_stall():
    from ..retrieval import BM25Retriever

    segments = [
        SourceSegment(
            segmentId=f"seg-{idx}",
            locator=f"Slide {idx}",
            sectionPath="Renal Contraindications" if idx == 4 else f"Topic {idx}",
            text="Avoid therapy when eGFR is below 30." if idx == 4 else f"General physiology note {idx}.",
        )
        for idx in range(1, 7)
    ]

    bm25 = BM25Retriever()
    bm25.index_segments(segments)
    ranked = await bm25.retrieve_evidence(BariChatRequest(message="Is treatment contraindicated in renal disease?"), max_segments=2)
    assert ranked[0].segmentId == "seg-4"

    class HangingEmbeddingRetriever:
        class _Embedder:
            async def embed_texts(self, texts, *, task_type="RETRIEVAL_DOCUMENT"):
                await asyncio.sleep(2.0)
                return [[] for _ in texts]

        embedding_provider = _Embedder()

    class CapturingProvider(Provider):
        def __init__(self):
            super().__init__(quotes=[{"segmentId": "seg-4", "text": "Avoid therapy when eGFR is below 30."}])
            self.seen_segment_ids = []

        async def bari_chat(self, request, conversation_history):
            self.seen_segment_ids = [seg.segmentId for seg in request.evidence]
            return await super().bari_chat(request, conversation_history)

    provider = CapturingProvider()
    orchestrator = GenerationOrchestrator(provider, retriever=HangingEmbeddingRetriever(), request_budget_seconds=1.0)
    response = await orchestrator.bari_chat(
        BariChatRequest(message="Renal contraindicated eGFR threshold?", evidence=segments),
        "user",
    )
    assert "seg-4" in provider.seen_segment_ids
    assert response.warnings == ["source-excerpts-only"]


@pytest.mark.asyncio
async def test_bm25_uses_prior_user_turn_for_short_followup_and_matches_short_clinical_tokens():
    from services.ai_gateway.retrieval import BM25Retriever

    segments = [
        SourceSegment(
            segmentId="seg-mi",
            locator="Slide 2",
            sectionPath="Cardiology",
            text="Acute MI is treated with dual antiplatelet therapy and rapid reperfusion.",
        ),
        SourceSegment(
            segmentId="seg-other",
            locator="Slide 9",
            sectionPath="General",
            text="Routine health maintenance screening schedule for adults.",
        ),
    ]
    bm25 = BM25Retriever()
    bm25.index_segments(segments)

    followup_ranked = await bm25.retrieve_evidence(
        BariChatRequest(
            message="Why?",
            history=[{"role": "user", "text": "How is MI managed?"}],
        ),
        max_segments=1,
    )
    assert [seg.segmentId for seg in followup_ranked] == ["seg-mi"]


@pytest.mark.asyncio
async def test_gemini_bari_chat_normalizes_consecutive_user_turns_into_alternating_contents():
    captured = {}

    def respond(request):
        captured["payload"] = json.loads(request.content)
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": "Concise mechanism explanation."}]}}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        provider = GeminiGenerationProvider("synthetic-key", "test-model", 2.0, client)
        result = await provider.bari_chat(
            BariChatRequest(message="Follow up question", mode="explain", evidence=[EVIDENCE]),
            [
                {"role": "model", "content": "Stray leading greeting"},
                {"role": "user", "content": "First failed attempt"},
                {"role": "user", "content": "Second question"},
                {"role": "model", "content": "Prior model answer"},
                {"role": "user", "content": "Cancelled turn"},
            ],
        )

    assert result.message == "Concise mechanism explanation."
    roles = [item["role"] for item in captured["payload"]["contents"]]
    assert roles == ["user", "model", "user"]
    assert "First failed attempt" in captured["payload"]["contents"][0]["parts"][0]["text"]
    assert "Cancelled turn" in captured["payload"]["contents"][2]["parts"][0]["text"]
    assert "Follow up question" in captured["payload"]["contents"][2]["parts"][0]["text"]


def _parse_sse_frames(raw_text: str) -> list[tuple[str, dict]]:
    frames: list[tuple[str, dict]] = []
    for block in raw_text.replace("\r\n", "\n").split("\n\n"):
        block = block.strip()
        if not block:
            continue
        event_name = "message"
        data_lines: list[str] = []
        for line in block.split("\n"):
            if line.startswith("event:"):
                event_name = line[6:].strip()
            elif line.startswith("data:"):
                data_lines.append(line[5:].strip())
        if data_lines:
            frames.append((event_name, json.loads("\n".join(data_lines))))
    return frames


def test_bari_chat_stream_sse_explain_and_strict_fail_closed():
    from fastapi.testclient import TestClient
    from services.ai_gateway.config import GatewaySettings
    from services.ai_gateway.main import create_app

    class _StreamingProvider(Provider):
        async def stream_bari_chat(self, request, history):
            self.calls += 1
            yield {"type": "delta", "text": "Loop diuretics "}
            yield {"type": "delta", "text": "inhibit NKCC2."}
            yield {
                "type": "done",
                "result": BariChatResult(
                    request_id=request.requestId or "fake-stream",
                    message="Loop diuretics inhibit NKCC2.",
                    usage=None,
                    provider_id=self.id,
                    model_id=self.model,
                ),
            }

    provider = _StreamingProvider()
    settings = GatewaySettings(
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
        rate_limit_requests=20,
        rate_limit_window_seconds=60,
        daily_request_limit=20,
    )
    app = create_app(settings, GenerationOrchestrator(provider))
    client = TestClient(app)

    explain_resp = client.post(
        "/v1/bari/chat/stream",
        headers={"Authorization": "Bearer test-token"},
        json={
            "requestId": "stream-explain-1",
            "message": "How do loop diuretics work?",
            "mode": "explain",
            "evidence": [EVIDENCE.model_dump()],
        },
    )
    assert explain_resp.status_code == 200
    assert "text/event-stream" in explain_resp.headers["content-type"]
    assert explain_resp.headers["cache-control"] == "no-store"
    assert explain_resp.headers["x-accel-buffering"] == "no"

    frames = _parse_sse_frames(explain_resp.text)
    event_names = [name for name, _ in frames]
    assert event_names == ["meta", "delta", "delta", "done"]
    assert frames[1][1]["text"] == "Loop diuretics "
    assert frames[2][1]["text"] == "inhibit NKCC2."
    assert frames[3][1]["message"] == "Loop diuretics inhibit NKCC2."
    assert provider.calls == 1

    strict_resp = client.post(
        "/v1/bari/chat/stream",
        headers={"Authorization": "Bearer test-token"},
        json={
            "requestId": "stream-strict-empty",
            "message": "What is the contraindication?",
            "mode": "source-strict",
            "evidence": [],
        },
    )
    assert strict_resp.status_code == 200
    strict_frames = _parse_sse_frames(strict_resp.text)
    meta_frame = next(payload for name, payload in strict_frames if name == "meta")
    done_frame = next(payload for name, payload in strict_frames if name == "done")
    assert meta_frame["mode"] == "source-strict"
    assert done_frame["citations"] == []
    assert done_frame["evidence"] == []
    assert "Select a source" in done_frame["message"] or "relevant evidence" in done_frame["message"]
    assert provider.calls == 1


@pytest.mark.asyncio
async def test_generate_cards_coalesces_inflight_and_caches_duplicate_request_id():
    from services.ai_gateway.models import GeneratedCard
    from services.ai_gateway.telemetry import metrics_snapshot, reset_metrics

    class _CoalescingProvider(Provider):
        async def generate_cards(self, request):
            self.calls += 1
            await asyncio.sleep(self.delay)
            return ProviderResult(
                "fake-generation",
                GeneratedCardOutput(
                    candidates=[
                        GeneratedCard(
                            segmentId="one",
                            cardType="cloze-recall",
                            learningObjective="Recall metformin hepatic action.",
                            question="Metformin reduces {{c1::hepatic glucose production}}.",
                            answer="hepatic glucose production",
                            evidenceText="Metformin reduces hepatic glucose production.",
                        )
                    ]
                ),
                None,
            )

    reset_metrics()
    provider = _CoalescingProvider(delay=0.05)
    orchestrator = GenerationOrchestrator(provider)
    req = generation_request()

    first, second = await asyncio.gather(
        orchestrator.generate_cards(req),
        orchestrator.generate_cards(req),
    )
    assert provider.calls == 1
    assert first == second

    third = await orchestrator.generate_cards(req)
    assert provider.calls == 1
    assert third == first
    assert metrics_snapshot()["operations"]["card-generation"]["idempotencyHits"] == 1



@pytest.mark.asyncio
async def test_gemini_thinking_config_adapts_per_model_family():
    captured_configs = []

    def respond(request):
        body = json.loads(request.content)
        captured_configs.append(body["generationConfig"])
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": json.dumps({"candidates": []})}]}}]})

    req = generation_request()
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        for model_name in ("gemini-2.5-flash", "gemini-2.0-flash", "gemini-3.8-flash"):
            provider = GeminiGenerationProvider("synthetic-key", model_name, 5.0, client, thinking_level="medium")
            await provider.generate_cards(req)

    assert captured_configs[0]["thinkingConfig"] == {"thinkingBudget": 2048}
    assert captured_configs[1].get("thinkingConfig") is None
    assert "thinkingConfig" not in captured_configs[1]
    assert captured_configs[2]["thinkingConfig"] == {"thinkingLevel": "medium"}


@pytest.mark.asyncio
async def test_gemini_chat_payload_uses_flat_strict_schema_and_explain_prompt():
    captured_bodies = []

    def respond(request):
        body = json.loads(request.content)
        captured_bodies.append(body)
        text = json.dumps({"quotes": [], "cannotAnswer": True}) if len(captured_bodies) == 1 else "Helpful tutor walkthrough."
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": text}]}}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        provider = GeminiGenerationProvider("synthetic-key", "gemini-2.5-flash", 5.0, client, temperature=0.7)
        await provider.bari_chat(
            BariChatRequest(message="How does metformin work?", mode="source-strict", evidence=[EVIDENCE]),
            [],
        )
        await provider.bari_chat(
            BariChatRequest(message="Explain metformin simply", mode="explain", evidence=[EVIDENCE]),
            [],
        )

    strict_schema_json = json.dumps(captured_bodies[0]["generationConfig"]["responseJsonSchema"])
    assert "$defs" not in strict_schema_json
    assert "$ref" not in strict_schema_json
    assert captured_bodies[0]["generationConfig"]["thinkingConfig"] == {"thinkingBudget": 1024}
    assert captured_bodies[0]["generationConfig"]["maxOutputTokens"] == 4096
    assert captured_bodies[1]["generationConfig"]["thinkingConfig"] == {"thinkingBudget": 0}
    assert captured_bodies[1]["generationConfig"]["maxOutputTokens"] == 4096
    assert "AI study tutor" in captured_bodies[1]["systemInstruction"]["parts"][0]["text"]


@pytest.mark.asyncio
async def test_failover_cascades_on_provider_rejected_request_400():
    from services.ai_gateway.providers.failover import FailoverGenerationProvider

    class _RejectedPrimary(Provider):
        model = "gemini-3.8-flash"

        async def generate_cards(self, request):
            self.calls += 1
            raise GatewayError("provider_rejected_request", "Unsupported parameter for model.", 502, False, "gemini")

    class _HealthyFallback(Provider):
        model = "gemini-3.5-flash-lite"

        async def generate_cards(self, request):
            self.calls += 1
            return ProviderResult("fallback-ok", GeneratedCardOutput(candidates=[]), None, "gemini", self.model)

    primary = _RejectedPrimary()
    fallback = _HealthyFallback()
    chain = FailoverGenerationProvider([primary, fallback])
    res = await chain.generate_cards(generation_request())
    assert primary.calls == 1
    assert fallback.calls == 1
    assert res.model_id == "gemini-3.5-flash-lite"
    assert res.diagnostics["fallbackUsed"] is True
    assert res.diagnostics["fallbackReason"] == "provider_rejected_request"


@pytest.mark.asyncio
async def test_gemini_stream_bari_chat_skips_thought_parts_and_avoids_response_not_read():
    class _SseByteStream(httpx.AsyncByteStream):
        def __init__(self, chunks):
            self._chunks = chunks

        async def __aiter__(self):
            for chunk in self._chunks:
                yield chunk

    sse_chunks = [
        b'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"Internal reasoning tokens"}]}}]}\n\n',
        b'data: {"candidates":[{"content":{"parts":[{"text":"Metformin "}]}}]}\n\n',
        b'data: {"candidates":[{"content":{"parts":[{"text":"reduces glucose."}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":12,"candidatesTokenCount":5}}\n\n',
    ]

    def respond(_request):
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=_SseByteStream(sse_chunks))

    events = []
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        provider = GeminiGenerationProvider("synthetic-key", "gemini-2.5-flash", 5.0, client, temperature=0.7)
        async for event in provider.stream_bari_chat(
            BariChatRequest(message="How does metformin work?", mode="explain", evidence=[EVIDENCE]),
            [],
        ):
            events.append(event)

    deltas = [event["text"] for event in events if event.get("type") == "delta"]
    assert "".join(deltas) == "Metformin reduces glucose."
    assert all("Internal reasoning" not in delta for delta in deltas)
    done = next(event for event in events if event.get("type") == "done")
    assert done["model"] == "gemini-2.5-flash"
    assert done["usage"].outputTokens == 5


@pytest.mark.asyncio
async def test_gemini_generate_cards_ignores_thought_parts():
    card_payload = {
        "candidates": [
            {
                "segmentId": EVIDENCE.segmentId,
                "cardType": "mechanism",
                "learningObjective": "Explain how metformin lowers blood glucose.",
                "question": "How does metformin lower hepatic glucose output?",
                "answer": "Answer: Metformin reduces hepatic glucose production.",
                "evidenceText": EVIDENCE.text,
            }
        ]
    }

    def respond(_request):
        return httpx.Response(
            200,
            json={
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {"thought": True, "text": "Let me analyze the best card candidate first."},
                                {"text": json.dumps(card_payload)},
                            ]
                        },
                        "finishReason": "STOP",
                    }
                ]
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        provider = GeminiGenerationProvider("synthetic-key", "gemini-2.5-flash", 5.0, client, thinking_level="medium")
        result = await provider.generate_cards(generation_request())

    assert len(result.output.candidates) == 1
    assert result.output.candidates[0].question == "How does metformin lower hepatic glucose output?"
