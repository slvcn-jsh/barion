from __future__ import annotations

import math
import re
from collections import Counter, OrderedDict
from hashlib import sha256
from time import monotonic
from typing import Protocol
from urllib.parse import quote

import httpx

from .models import BariChatRequest, SourceSegment


class SourceRetriever(Protocol):
    """Protocol for retrieving relevant source segments."""

    async def retrieve_evidence(
        self,
        request: BariChatRequest,
        max_segments: int = 5,
    ) -> list[SourceSegment]:
        """Retrieve relevant source segments for a chat request."""
        ...


class EmbeddingProvider(Protocol):
    """Protocol for generating vector embeddings."""

    async def embed_texts(self, texts: list[str], *, task_type: str = "RETRIEVAL_DOCUMENT") -> list[list[float]]: ...


class MockEmbeddingProvider:
    """Deterministic, lightweight character/ngram embedding for testing and offline fallback."""

    def __init__(self, dimension: int = 64):
        self.dimension = dimension

    async def embed_texts(self, texts: list[str], *, task_type: str = "RETRIEVAL_DOCUMENT") -> list[list[float]]:
        embeddings: list[list[float]] = []
        for text in texts:
            vec = [0.0] * self.dimension
            tokens = [t.lower() for t in re.findall(r"\b\w+\b", text)]
            for t in tokens:
                h = hash(t) % self.dimension
                vec[h] += 1.0
            norm = math.sqrt(sum(x * x for x in vec))
            if norm > 0:
                vec = [x / norm for x in vec]
            embeddings.append(vec)
        return embeddings


class GeminiEmbeddingProvider:
    """Semantic vectors with bounded hash-keyed cache and explicit keyword fallback."""

    def __init__(
        self,
        api_key: str,
        model: str = "gemini-embedding-001",
        timeout_seconds: float = 15.0,
        dimension: int = 768,
        client: httpx.AsyncClient | None = None,
        max_batch_size: int = 100,
        max_cache_entries: int = 512,
        cache_ttl_seconds: float = 300,
    ) -> None:
        if dimension < 1 or max_batch_size < 1 or max_cache_entries < 1 or cache_ttl_seconds <= 0:
            raise ValueError("Embedding dimensions, batch and cache limits must be positive.")
        self.api_key = api_key
        self.model = model.removeprefix("models/")
        self.timeout_seconds = timeout_seconds
        self.dimension = dimension
        self.max_batch_size = min(100, max_batch_size)
        self.max_cache_entries = max_cache_entries
        self.cache_ttl_seconds = cache_ttl_seconds
        self._owns_client = client is None
        self._client = client or httpx.AsyncClient(timeout=timeout_seconds)
        self._cache: OrderedDict[tuple[str, int, str, str], tuple[float, list[float]]] = OrderedDict()
        self.status = "not-tested"
        self.last_error: str | None = None

    def diagnostics(self) -> dict[str, object]:
        return {"status": self.status, "model": self.model, "dimensions": self.dimension,
                "cacheEntries": len(self._cache), "lastError": self.last_error,
                "fallback": "keyword-only" if self.status == "degraded" else None}

    async def close(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    async def embed_texts(self, texts: list[str], *, task_type: str = "RETRIEVAL_DOCUMENT") -> list[list[float]]:
        if not texts:
            return []
        if task_type not in {"RETRIEVAL_DOCUMENT", "RETRIEVAL_QUERY"}:
            raise ValueError("Unsupported retrieval embedding task.")
        for key, (expires, _) in list(self._cache.items()):
            if expires <= monotonic():
                del self._cache[key]
        keys = [(self.model, self.dimension, task_type, sha256(text.encode()).hexdigest()) for text in texts]
        results: list[list[float]] = [[] for _ in texts]
        missing: dict[tuple[str, int, str, str], list[int]] = {}
        for index, key in enumerate(keys):
            cached = self._cache.get(key)
            if cached:
                self._cache.move_to_end(key)
                results[index] = list(cached[1])
            else:
                missing.setdefault(key, []).append(index)
        missing_items = list(missing.items())
        clean_model = self.model.removeprefix("models/")
        url = (
            "https://generativelanguage.googleapis.com/v1beta/models/"
            f"{quote(clean_model, safe='')}:batchEmbedContents"
        )

        failed = False
        for batch_start in range(0, len(missing_items), self.max_batch_size):
            batch = missing_items[batch_start : batch_start + self.max_batch_size]
            try:
                requests_payload = [
                    {
                        "model": f"models/{clean_model}",
                        "content": {"parts": [{"text": texts[indices[0]] or " "}]},
                        # Developer API batch items follow google-genai's
                        # _EmbedContentConfig_to_mldev wire format. The common
                        # nested config is ignored by this endpoint/model.
                        "outputDimensionality": self.dimension,
                        "taskType": task_type,
                    }
                    for _, indices in batch
                ]
                resp = await self._client.post(
                    url,
                    headers={
                        "Content-Type": "application/json",
                        "x-goog-api-key": self.api_key,
                    },
                    json={"requests": requests_payload},
                    timeout=self.timeout_seconds,
                )
                resp.raise_for_status()
                raw = resp.json().get("embeddings")
                if not isinstance(raw, list) or len(raw) != len(batch):
                    raise ValueError("Embedding response count mismatch.")
                vectors = [self._validated_vector(item) for item in raw]
                for (key, indices), vector in zip(batch, vectors):
                    self._cache[key] = (monotonic() + self.cache_ttl_seconds, vector)
                    self._cache.move_to_end(key)
                    while len(self._cache) > self.max_cache_entries:
                        self._cache.popitem(last=False)
                    for index in indices:
                        results[index] = list(vector)
            except (httpx.HTTPError, ValueError, TypeError, AttributeError, OverflowError):
                # Empty vectors signal unavailable semantic retrieval. Do not cache
                # failures or put deterministic fallback into the semantic space.
                failed = True
        if missing_items:
            self.status = "degraded" if failed else "ready"
            self.last_error = "embedding_unavailable" if failed else None
        return results

    def _validated_vector(self, item: object) -> list[float]:
        values = item.get("values") if isinstance(item, dict) else None
        if (not isinstance(values, list) or len(values) != self.dimension
                or not all(type(value) in {int, float} and math.isfinite(value) for value in values)):
            raise ValueError("Invalid semantic embedding vector.")
        norm = math.sqrt(sum(value * value for value in values))
        if not math.isfinite(norm) or norm <= 0:
            raise ValueError("Invalid semantic embedding norm.")
        return [value / norm for value in values]


_RETRIEVAL_STOPWORDS = frozenset({
    "the", "and", "for", "with", "that", "this", "from", "into", "what", "when",
    "where", "which", "why", "how", "are", "was", "were", "can", "does", "about",
    "your", "have", "has", "had", "not", "but", "all", "use", "used", "using",
    "more", "explain", "elaborate", "clarify", "please",
})

_CLINICAL_SHORT_TOKENS = frozenset({
    "mi", "hf", "pe", "bp", "iv", "im", "sc", "po", "af", "tb", "dm", "ph",
    "o2", "ct", "hr", "rr", "na", "ca", "fe", "gi", "gu", "ra", "ed", "tx",
    "dx", "hx", "rx", "b1", "b6",
})


def _effective_retrieval_query(request: BariChatRequest, tokenize_fn) -> tuple[str, list[str]]:
    """Augment short follow-up queries ('why?', 'explain more') with the latest user turn."""
    message = request.message or ""
    tokens = tokenize_fn(message)
    if len(tokens) < 2 and request.history:
        for msg in reversed(request.history):
            if msg.role == "user" and msg.text.strip():
                combined = f"{msg.text.strip()} {message}".strip()
                combined_tokens = tokenize_fn(combined)
                if combined_tokens:
                    return combined, combined_tokens
                break
    return message, tokens


def _stem_retrieval_token(token: str) -> str:
    lower = token.lower()
    for suffix, repl in (
        ("ations", ""),
        ("ation", ""),
        ("ities", "y"),
        ("ity", ""),
        ("ments", ""),
        ("ment", ""),
        ("ness", ""),
        ("ings", ""),
        ("ing", ""),
        ("ied", "y"),
        ("ies", "y"),
        ("es", ""),
        ("ed", ""),
        ("s", ""),
    ):
        if len(lower) >= len(suffix) + 3 and lower.endswith(suffix):
            return lower[: -len(suffix)] + repl
    return lower


class BM25Retriever:
    """BM25 keyword-based text retrieval with morphological stemming and section awareness."""

    def __init__(self, k1: float = 1.5, b: float = 0.75):
        self.k1 = k1
        self.b = b
        self._documents: dict[str, SourceSegment] = {}
        self._doc_term_counts: dict[str, Counter[str]] = {}
        self._doc_lengths: dict[str, int] = {}
        self._avg_doc_length: float = 0.0
        self._idf_cache: dict[str, float] = {}

    def index_segments(self, segments: list[SourceSegment]) -> None:
        """Index source segments for retrieval."""
        self._documents = {seg.segmentId: seg for seg in segments}
        self._doc_term_counts = {}
        self._doc_lengths = {}
        for seg in segments:
            tokens = self._index_tokens(f"{seg.sectionPath} {seg.locator} {seg.text}")
            self._doc_term_counts[seg.segmentId] = Counter(tokens)
            self._doc_lengths[seg.segmentId] = len(tokens)
        total_length = sum(self._doc_lengths.values())
        self._avg_doc_length = total_length / len(segments) if segments else 0.0
        self._compute_idf()

    def _tokenize(self, text: str) -> list[str]:
        """Simple tokenization - lowercase and split on non-alphanumeric."""
        return [
            token.lower()
            for token in re.findall(r"\b\w+\b", text)
            if len(token) > 2
        ]

    def _index_tokens(self, text: str) -> list[str]:
        """Filter stopwords, stem tokens, and retain 2-char clinical abbreviations for BM25."""
        tokens = [
            _stem_retrieval_token(token)
            for token in self._tokenize(text)
            if token not in _RETRIEVAL_STOPWORDS
        ]
        short_clinical = [
            token
            for token in re.findall(r"\b[a-z0-9]{2}\b", text.lower())
            if token in _CLINICAL_SHORT_TOKENS
        ]
        return [*tokens, *short_clinical]

    def _compute_idf(self) -> None:
        """Compute IDF scores for all terms."""
        term_doc_counts: dict[str, int] = {}
        for counts in self._doc_term_counts.values():
            for term in counts:
                term_doc_counts[term] = term_doc_counts.get(term, 0) + 1

        num_docs = len(self._documents)
        self._idf_cache = {
            term: math.log((num_docs - count + 0.5) / (count + 0.5) + 1.0)
            for term, count in term_doc_counts.items()
        }

    def bm25_score(self, query_tokens: list[str], doc_id: str) -> float:
        """Calculate BM25 score for a document using cached token counts."""
        doc_term_counts = self._doc_term_counts.get(doc_id)
        if doc_term_counts is None:
            segment = self._documents[doc_id]
            doc_term_counts = Counter(self._index_tokens(f"{segment.sectionPath} {segment.locator} {segment.text}"))
            self._doc_term_counts[doc_id] = doc_term_counts
        doc_length = self._doc_lengths[doc_id] or 1

        query_term_counts = Counter(query_tokens)

        score = 0.0
        for term, _ in query_term_counts.items():
            if term not in doc_term_counts:
                continue

            idf = self._idf_cache.get(term, 0.0)
            tf = doc_term_counts[term]

            numerator = tf * (self.k1 + 1)
            denominator = tf + self.k1 * (
                1 - self.b + self.b * (doc_length / self._avg_doc_length)
            )
            score += idf * (numerator / denominator)

        return score

    async def retrieve_evidence(
        self,
        request: BariChatRequest,
        max_segments: int = 5,
    ) -> list[SourceSegment]:
        """Retrieve top-k relevant segments based on BM25 ranking."""
        if not self._documents:
            return []

        _, query_tokens = _effective_retrieval_query(request, self._index_tokens)
        if not query_tokens:
            return []

        scored_docs = [
            (doc_id, self.bm25_score(query_tokens, doc_id))
            for doc_id in self._documents
        ]

        scored_docs.sort(key=lambda x: x[1], reverse=True)
        top_doc_ids = [doc_id for doc_id, score in scored_docs if score > 0][:max_segments]
        return [self._documents[doc_id] for doc_id in top_doc_ids]


def cosine_similarity(v1: list[float], v2: list[float]) -> float:
    """Compute cosine similarity between two unit vectors."""
    if not v1 or not v2 or len(v1) != len(v2):
        return 0.0
    dot = sum(a * b for a, b in zip(v1, v2))
    return max(0.0, min(1.0, dot))


class HybridRetriever:
    """Hybrid Retriever combining BM25 keyword matching and dense vector embeddings."""

    def __init__(
        self,
        embedding_provider: EmbeddingProvider | None = None,
        alpha: float = 0.5,
        k1: float = 1.5,
        b: float = 0.75,
    ):
        self.bm25 = BM25Retriever(k1=k1, b=b)
        self.embedding_provider = embedding_provider or MockEmbeddingProvider()
        self.alpha = alpha  # Weight for BM25 vs Dense (0.0 = all dense, 1.0 = all BM25)
        self._doc_embeddings: dict[str, list[float]] = {}
        self._documents: dict[str, SourceSegment] = {}

    async def index_segments(self, segments: list[SourceSegment]) -> None:
        """Index segments for both BM25 and vector search."""
        self._documents = {seg.segmentId: seg for seg in segments}
        self.bm25.index_segments(segments)

        if segments:
            texts = [seg.text for seg in segments]
            vectors = await self.embedding_provider.embed_texts(texts, task_type="RETRIEVAL_DOCUMENT")
            self._doc_embeddings = {
                seg.segmentId: vec
                for seg, vec in zip(segments, vectors)
            }
        else:
            self._doc_embeddings = {}

    async def retrieve_evidence(
        self,
        request: BariChatRequest,
        max_segments: int = 5,
    ) -> list[SourceSegment]:
        """Retrieve top-k segments using Reciprocal Rank Fusion (RRF) of BM25 + dense vectors."""
        if not self._documents:
            return []

        query_text, query_tokens = _effective_retrieval_query(request, self.bm25._index_tokens)
        if not query_tokens:
            return []

        # 1. BM25 scores
        bm25_scores = {
            doc_id: self.bm25.bm25_score(query_tokens, doc_id)
            for doc_id in self._documents
        }
        sorted_bm25 = sorted(
            [doc_id for doc_id, s in bm25_scores.items() if s > 0],
            key=lambda d: bm25_scores[d],
            reverse=True,
        )

        # 2. Dense Embedding scores
        query_vectors = await self.embedding_provider.embed_texts([query_text], task_type="RETRIEVAL_QUERY")
        query_vec = query_vectors[0] if query_vectors else []

        dense_scores: dict[str, float] = {}
        if query_vec:
            for doc_id, doc_vec in self._doc_embeddings.items():
                sim = cosine_similarity(query_vec, doc_vec)
                dense_scores[doc_id] = sim

        sorted_dense = sorted(
            [doc_id for doc_id, s in dense_scores.items() if s > 0.05],
            key=lambda d: dense_scores[d],
            reverse=True,
        )

        # 3. Reciprocal Rank Fusion (RRF, k=60)
        rrf_k = 60
        rrf_scores: dict[str, float] = {}
        for rank, doc_id in enumerate(sorted_bm25):
            rrf_scores[doc_id] = rrf_scores.get(doc_id, 0.0) + self.alpha / (rrf_k + rank + 1)

        for rank, doc_id in enumerate(sorted_dense):
            rrf_scores[doc_id] = rrf_scores.get(doc_id, 0.0) + (1.0 - self.alpha) / (rrf_k + rank + 1)

        final_ranked = sorted(
            [doc_id for doc_id, s in rrf_scores.items() if s > 0],
            key=lambda d: rrf_scores[d],
            reverse=True,
        )

        return [self._documents[doc_id] for doc_id in final_ranked[:max_segments]]


class NoOpRetriever:
    """Retriever that returns no results - for testing or when RAG is disabled."""

    async def retrieve_evidence(
        self,
        request: BariChatRequest,
        max_segments: int = 5,
    ) -> list[SourceSegment]:
        return []
