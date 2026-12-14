import { requireCloudTransmission } from '@/privacy/preferences';
import { readGatewayFailure } from '@/ai/gatewayErrors';
import type { PublicGatewayConfig } from '@/ai/config';
import { resolvePublicGatewayConfig } from '@/ai/config';
import { type AIErrorCode, BarionAIError } from '@/ai/errors';
import type { GatewayAccessTokenProvider } from '@/ai/gatewayProvider';
import type {
  BariChatRequestPayload,
  BariChatResponsePayload,
  BariChatSourceSegment,
  BariCitation,
} from '@/ai/types';
import type { EvidenceSnippet, SourceSegment, StudyCard } from '@/domain/types';

export type BariChatClientOptions = {
  config?: PublicGatewayConfig;
  fetchImplementation?: typeof fetch;
  accessTokenProvider?: GatewayAccessTokenProvider;
  allowFallback?: boolean;
  signal?: AbortSignal;
};

export type BariChatStreamCallbacks = {
  onDelta?: (partialText: string) => void;
  onMeta?: (evidence: BariChatSourceSegment[]) => void;
};

export async function sendBariChatMessage(
  payload: BariChatRequestPayload,
  options: BariChatClientOptions = {},
): Promise<BariChatResponsePayload> {
  if (options.signal?.aborted) throw new BarionAIError('cancelled', 'Chat cancelled.');
  const config = options.config ?? resolvePublicGatewayConfig();
  const fetchImplementation = options.fetchImplementation ?? fetch;
  const accessTokenProvider = options.accessTokenProvider;
  const allowFallback = options.allowFallback ?? true;

  if (config?.gatewayUrl) {
    try {
      const response = await requestGatewayChat(
        config,
        payload,
        fetchImplementation,
        accessTokenProvider,
        options.signal,
      );
      return response;
    } catch (error) {
      if (!allowFallback || (error instanceof BarionAIError && error.code === 'cancelled')) throw error;
      return generateLocalBariFallback(payload, error);
    }
  }

  if (allowFallback) {
    return generateLocalBariFallback(payload);
  }

  throw new BarionAIError('configuration_error', 'AI gateway URL is not configured.', {
    recoverable: false,
    providerId: 'barion-gateway',
    modelId: config?.model ?? 'unknown',
  });
}

export async function sendBariChatMessageStream(
  payload: BariChatRequestPayload,
  options: BariChatClientOptions = {},
  callbacks: BariChatStreamCallbacks = {},
): Promise<BariChatResponsePayload> {
  if (options.signal?.aborted) throw new BarionAIError('cancelled', 'Chat cancelled.');
  const config = options.config ?? resolvePublicGatewayConfig();
  const fetchImplementation = options.fetchImplementation ?? fetch;
  const accessTokenProvider = options.accessTokenProvider;
  const allowFallback = options.allowFallback ?? true;

  if (payload.mode !== 'explain' || !config?.gatewayUrl) {
    return sendBariChatMessage(payload, options);
  }

  const abortController = new AbortController();
  const deadlineMs = Date.now() + config.timeoutMs;
  const cancel = () => abortController.abort();
  options.signal?.addEventListener('abort', cancel, { once: true });
  if (options.signal?.aborted) cancel();
  const timeout = setTimeout(cancel, config.timeoutMs);
  let receivedDelta = false;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;

  try {
    const response = await withChatAbort(() => postGatewayChatJson(
      `${config.gatewayUrl}/v1/bari/chat/stream`,
      config,
      payload,
      fetchImplementation,
      accessTokenProvider,
      abortController.signal,
      options.signal,
    ), abortController.signal);

    if (response.status === 404 || response.status === 405) {
      // Only an unsupported route proves the streaming handler did not run AI.
      void response.body?.cancel?.().catch(() => undefined);
      if (Date.now() >= deadlineMs) cancel();
      const jsonResponse = await withChatAbort(() => postGatewayChatJson(
        `${config.gatewayUrl}/v1/bari/chat`,
        config,
        payload,
        fetchImplementation,
        accessTokenProvider,
        abortController.signal,
        options.signal,
      ), abortController.signal);
      if (!jsonResponse.ok) {
        throw await withChatAbort(() => readGatewayFailure(jsonResponse, config.model), abortController.signal);
      }
      const data: unknown = await withChatAbort(() => jsonResponse.json(), abortController.signal);
      return parseGatewayChatResponsePayload(data, config.model);
    }
    if (!response.ok) {
      throw await withChatAbort(() => readGatewayFailure(response, config.model), abortController.signal);
    }

    const contentType = response.headers?.get?.('content-type')?.toLowerCase() ?? '';
    if (contentType.includes('application/json')) {
      const data: unknown = await withChatAbort(() => response.json(), abortController.signal);
      return parseGatewayChatResponsePayload(data, config.model);
    }
    reader = contentType.includes('text/event-stream') && typeof response.body?.getReader === 'function'
      ? response.body.getReader()
      : null;

    if (!reader) {
      void response.body?.cancel?.().catch(() => undefined);
      throw new BarionAIError('invalid_provider_response', 'Gateway did not return a readable chat response.', {
        recoverable: false,
      });
    }

    const decoder = new TextDecoder();
    let buffer = '';
    let accumulated = '';
    let finalResult: BariChatResponsePayload | null = null;

    const processBlock = (rawBlock: string) => {
      const lines = rawBlock.split(/\r?\n/);
      let eventName = 'message';
      const dataLines: string[] = [];
      for (const rawLine of lines) {
        if (!rawLine || rawLine.startsWith(':')) continue;
        if (rawLine.startsWith('event:')) {
          eventName = rawLine.slice(6).trim();
        } else if (rawLine.startsWith('data:')) {
          dataLines.push(rawLine.slice(5).trim());
        }
      }
      if (!dataLines.length) return;
      const eventData: unknown = JSON.parse(dataLines.join('\n'));
      if (!isRecord(eventData)) return;
      if (eventName === 'meta' && Array.isArray(eventData.evidence)) {
        const mappedEvidence = mapEvidenceSegments(eventData.evidence);
        callbacks.onMeta?.(mappedEvidence);
      } else if (eventName === 'delta' && typeof eventData.text === 'string') {
        if (eventData.text.length > 0) receivedDelta = true;
        accumulated += eventData.text;
        callbacks.onDelta?.(accumulated);
      } else if (eventName === 'error') {
        if (eventData.partialStream === true) receivedDelta = true;
        const code = normalizeStreamErrorCode(eventData.code);
        const message = typeof eventData.message === 'string' ? eventData.message : 'Streaming chat failed.';
        const retryAfterSeconds = Number.isFinite(eventData.retryAfterSeconds) && Number(eventData.retryAfterSeconds) >= 0
          ? Number(eventData.retryAfterSeconds)
          : undefined;
        throw new BarionAIError(code, message, {
          recoverable: eventData.recoverable !== false && !receivedDelta,
          providerId: 'barion-gateway',
          modelId: config.model,
          retryAfterSeconds,
        });
      } else if (eventName === 'done') {
        finalResult = parseGatewayChatResponsePayload(eventData, config.model);
      }
    };

    while (true) {
      const activeReader = reader;
      const { value, done } = await withChatAbort(() => activeReader.read(), abortController.signal);
      if (value) {
        buffer += decoder.decode(value, { stream: !done });
        const normalized = buffer.replace(/\r\n/g, '\n');
        const parts = normalized.split('\n\n');
        buffer = parts.pop() ?? '';
        for (const block of parts) {
          if (block.trim()) processBlock(block);
          if (abortController.signal.aborted) throw new Error('Chat request aborted.');
          if (finalResult) break;
        }
      }
      if (finalResult) break;
      if (done) {
        if (buffer.trim()) processBlock(buffer);
        break;
      }
    }

    if (!finalResult) {
      throw new BarionAIError('invalid_provider_response', 'Streaming response ended without a completion event.', {
        recoverable: true,
        providerId: 'barion-gateway',
        modelId: config.model,
      });
    }
    return finalResult;
  } catch (error) {
    if (options.signal?.aborted || (error instanceof BarionAIError && error.code === 'cancelled')) {
      throw new BarionAIError('cancelled', 'Chat cancelled.');
    }
    const normalizedError = error instanceof BarionAIError
      ? error
      : abortController.signal.aborted
        ? new BarionAIError('timeout_error', 'Bari chat request timed out.', { recoverable: !receivedDelta, providerId: 'barion-gateway', modelId: config.model })
        : new BarionAIError('network_error', 'Unable to reach Bari AI gateway.', { recoverable: !receivedDelta, providerId: 'barion-gateway', modelId: config.model });
    if (!allowFallback) throw normalizedError;
    return generateLocalBariFallback(payload, normalizedError, { partialStream: receivedDelta });
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener('abort', cancel);
    abortController.abort();
    // Do not let a stalled underlying cancel promise extend the user deadline.
    try {
      void reader?.cancel?.().catch(() => undefined);
    } finally {
      reader?.releaseLock?.();
    }
  }
}

async function withChatAbort<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw new Error('Chat request aborted.');
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('Chat request aborted.'));
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve().then(() => {
      if (signal.aborted) throw new Error('Chat request aborted.');
      return operation();
    }).then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

async function postGatewayChatJson(
  url: string,
  config: PublicGatewayConfig,
  payload: BariChatRequestPayload,
  fetchImplementation: typeof fetch,
  accessTokenProvider: GatewayAccessTokenProvider | undefined,
  requestSignal: AbortSignal,
  outerSignal?: AbortSignal,
): Promise<Response> {
  try { await requireCloudTransmission(); } catch {
    throw new BarionAIError('cloud_disabled', 'Cloud AI is off. Review Privacy and cloud sharing.', { recoverable: false });
  }
  if (outerSignal?.aborted) throw new BarionAIError('cancelled', 'Chat cancelled.');
  const clean = sanitizeGatewayChatPayload(payload);
  const body = JSON.stringify({
    requestId: `chat-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    conversationId: clean.conversationId,
    message: clean.message,
    history: clean.history ?? [],
    mode: clean.mode ?? 'source-strict',
    sourceScope: clean.sourceScope ?? {},
    courseId: clean.courseId,
    deckId: clean.deckId,
    documentIds: clean.documentIds ?? [],
    evidence: clean.evidence ?? [],
  });

  const configuredToken = config.accessToken?.trim() || null;
  let accessToken = configuredToken || (accessTokenProvider ? await accessTokenProvider(false) : null);

  if (outerSignal?.aborted) throw new BarionAIError('cancelled', 'Chat cancelled.');
  if (requestSignal.aborted) throw new Error('Chat request aborted.');
  let response = await fetchImplementation(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body,
    signal: requestSignal,
  });

  if (response.status === 401 && accessTokenProvider && !configuredToken) {
    void response.body?.cancel?.().catch(() => undefined);
    accessToken = await accessTokenProvider(true);
    await requireCloudTransmission();
    if (outerSignal?.aborted) throw new BarionAIError('cancelled', 'Chat cancelled.');
    if (requestSignal.aborted) throw new Error('Chat request aborted.');
    response = await fetchImplementation(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body,
      signal: requestSignal,
    });
  }
  return response;
}

const STREAM_ERROR_CODES: Record<string, AIErrorCode> = {
  cancelled: 'cancelled',
  cloud_disabled: 'cloud_disabled',
  quota_exhausted: 'quota_exhausted',
  provider_quota_exhausted: 'quota_exhausted',
  billing_required: 'billing_required',
  provider_billing_required: 'billing_required',
  output_truncated: 'output_truncated',
  provider_output_truncated: 'output_truncated',
  safety_refusal: 'safety_refusal',
  provider_safety_refusal: 'safety_refusal',
  configuration_error: 'configuration_error',
  model_not_allowed: 'configuration_error',
  invalid_request: 'configuration_error',
  provider_rejected_request: 'configuration_error',
  network_error: 'network_error',
  timeout_error: 'timeout_error',
  provider_timeout: 'timeout_error',
  authentication_error: 'authentication_error',
  provider_authentication_error: 'authentication_error',
  rate_limited: 'rate_limited',
  provider_rate_limited: 'rate_limited',
  request_too_large: 'request_too_large',
  model_unavailable: 'model_unavailable',
  provider_unavailable: 'provider_unavailable',
  invalid_provider_response: 'invalid_provider_response',
  insufficient_evidence: 'insufficient_evidence',
  internal_error: 'internal_error',
};

function normalizeStreamErrorCode(raw: unknown): AIErrorCode {
  if (typeof raw === 'string' && Object.prototype.hasOwnProperty.call(STREAM_ERROR_CODES, raw)) {
    return STREAM_ERROR_CODES[raw];
  }
  return 'provider_unavailable';
}

function mapEvidenceSegments(rawEvidence: unknown[]): BariChatSourceSegment[] {
  return rawEvidence.filter(isRecord).map((e) => ({
    segmentId: String(e.segmentId || ''),
    locator: String(e.locator || ''),
    sectionPath: String(e.sectionPath || ''),
    text: String(e.text || ''),
  }));
}

function parseGatewayChatResponsePayload(data: unknown, model: string): BariChatResponsePayload {
  if (!isRecord(data) || typeof data.message !== 'string') {
    throw new BarionAIError('invalid_provider_response', 'AI gateway returned invalid chat response.', {
      providerId: 'barion-gateway',
      modelId: model,
    });
  }

  const citations: BariCitation[] = Array.isArray(data.citations)
    ? data.citations.filter(isRecord).map((c) => ({
        segmentId: typeof c.segmentId === 'string' ? c.segmentId : undefined,
        locator: typeof c.locator === 'string' ? c.locator : undefined,
        sectionPath: typeof c.sectionPath === 'string' ? c.sectionPath : undefined,
        text: typeof c.evidenceText === 'string'
          ? c.evidenceText
          : typeof c.text === 'string'
            ? c.text
            : undefined,
      }))
    : [];

  const evidence: BariChatSourceSegment[] = Array.isArray(data.evidence)
    ? mapEvidenceSegments(data.evidence)
    : [];

  const generationInfo = isRecord(data.generation)
    ? {
        provider: typeof data.generation.provider === 'string' ? data.generation.provider : undefined,
        model: typeof data.generation.model === 'string' ? data.generation.model : undefined,
        requestId: typeof data.generation.requestId === 'string' ? data.generation.requestId : 'unknown',
      }
    : { requestId: 'unknown' };

  return {
    message: data.message,
    citations,
    evidence,
    actions: Array.isArray(data.actions) ? data.actions.filter(isRecord) : [],
    warnings: Array.isArray(data.warnings) ? data.warnings.filter((w): w is string => typeof w === 'string') : [],
    generation: generationInfo,
  };
}

async function sleepWithSignal(delayMs: number, signal: AbortSignal): Promise<void> {
  if (delayMs <= 0 || signal.aborted) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function requestGatewayChat(
  config: PublicGatewayConfig,
  payload: BariChatRequestPayload,
  fetchImplementation: typeof fetch,
  accessTokenProvider?: GatewayAccessTokenProvider,
  signal?: AbortSignal,
): Promise<BariChatResponsePayload> {
  const abortController = new AbortController();
  const cancel = () => abortController.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) cancel();
  const timeout = setTimeout(cancel, config.timeoutMs);
  const retryDelayMs = Math.min(400, Math.max(50, Math.floor(config.timeoutMs / 5)));

  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await postGatewayChatJson(
          `${config.gatewayUrl}/v1/bari/chat`,
          config,
          payload,
          fetchImplementation,
          accessTokenProvider,
          abortController.signal,
          signal,
        );

        if (
          attempt === 0
          && (response.status === 502 || response.status === 503 || response.status === 504)
          && !abortController.signal.aborted
        ) {
          await response.body?.cancel?.().catch(() => undefined);
          await sleepWithSignal(retryDelayMs, abortController.signal);
          if (signal?.aborted) throw new BarionAIError('cancelled', 'Chat cancelled.');
          if (abortController.signal.aborted) break;
          continue;
        }

        if (!response.ok) {
          throw await readGatewayFailure(response, config.model);
        }

        const data: unknown = await response.json();
        return parseGatewayChatResponsePayload(data, config.model);
      } catch (innerError) {
        if (
          attempt === 0
          && !(innerError instanceof BarionAIError)
          && !signal?.aborted
          && !abortController.signal.aborted
        ) {
          await sleepWithSignal(retryDelayMs, abortController.signal);
          if (signal?.aborted) throw new BarionAIError('cancelled', 'Chat cancelled.');
          if (abortController.signal.aborted) break;
          continue;
        }
        throw innerError;
      }
    }
    throw new BarionAIError('network_error', 'Unable to reach Bari AI gateway.', {
      recoverable: true,
      providerId: 'barion-gateway',
      modelId: config.model,
    });
  } catch (error) {
    if (error instanceof BarionAIError) throw error;
    if (signal?.aborted) throw new BarionAIError('cancelled', 'Chat cancelled.');
    if (abortController.signal.aborted) {
      throw new BarionAIError('timeout_error', 'Bari chat request timed out.', {
        recoverable: true,
        providerId: 'barion-gateway',
        modelId: config.model,
      });
    }
    throw new BarionAIError('network_error', 'Unable to reach Bari AI gateway.', {
      recoverable: true,
      providerId: 'barion-gateway',
      modelId: config.model,
    });
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', cancel);
  }
}

const CHAT_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'what', 'when',
  'where', 'which', 'why', 'how', 'are', 'was', 'were', 'can', 'does', 'about',
  'your', 'have', 'has', 'had', 'not', 'but', 'all', 'use', 'used', 'using',
  'more', 'explain', 'elaborate', 'clarify', 'please', 'tell', 'mean', 'means',
]);

const CLINICAL_SHORT_TOKENS = new Set([
  'mi', 'hf', 'pe', 'bp', 'iv', 'im', 'sc', 'po', 'af', 'tb', 'dm', 'ph',
  'o2', 'ct', 'hr', 'rr', 'na', 'ca', 'fe', 'gi', 'gu', 'ra', 'ed', 'tx',
  'dx', 'hx', 'rx', 'b1', 'b6',
]);

function stemChatToken(token: string): string {
  const lower = token.toLowerCase();
  if (lower.length >= 6 && lower.endsWith('ations')) return lower.slice(0, -6);
  if (lower.length >= 6 && lower.endsWith('ation')) return lower.slice(0, -5);
  if (lower.length >= 5 && lower.endsWith('ies')) return `${lower.slice(0, -3)}y`;
  if (lower.length >= 5 && lower.endsWith('ing')) return lower.slice(0, -3);
  if (lower.length >= 5 && lower.endsWith('es')) return lower.slice(0, -2);
  if (lower.length >= 4 && lower.endsWith('ed')) return lower.slice(0, -2);
  if (lower.length >= 4 && lower.endsWith('s')) return lower.slice(0, -1);
  return lower;
}

function tokenizeChatText(value: string): string[] {
  const raw = value.toLowerCase().match(/[a-z0-9Ͱ-Ͽἀ-῿]{2,}/gi) ?? [];
  const tokens: string[] = [];
  for (const item of raw) {
    const token = item.toLowerCase();
    if (token.length === 2) {
      if (CLINICAL_SHORT_TOKENS.has(token) || /^\d{2}$/.test(token)) {
        tokens.push(token);
      }
      continue;
    }
    if (!CHAT_STOPWORDS.has(token)) {
      tokens.push(stemChatToken(token));
    }
  }
  return [...new Set(tokens)];
}

export function sanitizeGatewayChatPayload(payload: BariChatRequestPayload): BariChatRequestPayload {
  const seenSegments = new Set<string>();
  const evidence: BariChatSourceSegment[] = [];
  for (const item of payload.evidence ?? []) {
    const id = item.segmentId.trim().slice(0, 200);
    const text = item.text.trim().slice(0, 16_000);
    if (!id || !text || seenSegments.has(id)) continue;
    seenSegments.add(id);
    evidence.push({
      segmentId: id,
      locator: (item.locator.trim() || 'Source segment').slice(0, 300),
      sectionPath: (item.sectionPath ?? '').trim().slice(0, 500),
      text,
    });
    if (evidence.length >= 20) break;
  }

  const history = (payload.history ?? [])
    .map((entry) => ({ role: entry.role, text: entry.text.trim().slice(0, 8_000) }))
    .filter((entry) => entry.text.length > 0)
    .slice(-20);

  return {
    ...payload,
    message: payload.message.trim().slice(0, 8_000),
    evidence,
    history,
  };
}

function splitCompleteSentences(text: string): string[] {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];
  const rawParts = normalized
    .split(/(?<=[.!?])\s+|\n+/)
    .map((part) => part.replace(/^[•▪▸\-*]+\s*/, '').trim())
    .filter((part) => part.length > 0);
  return rawParts.length ? rawParts : [normalized];
}

function extractBestCompleteSentences(text: string, queryTokens: string[], maxChars = 450): string {
  const sentences = splitCompleteSentences(text);
  if (!sentences.length) return '';
  if (!queryTokens.length) {
    const picked: string[] = [];
    let total = 0;
    for (const sentence of sentences) {
      if (picked.length > 0 && total + sentence.length + 1 > maxChars) break;
      picked.push(sentence);
      total += sentence.length + 1;
      if (picked.length >= 2) break;
    }
    return picked.join(' ');
  }

  const ranked = sentences.map((sentence, index) => {
    const sentenceTokens = new Set(tokenizeChatText(sentence));
    let score = 0;
    for (const token of queryTokens) {
      if (sentenceTokens.has(token)) score += 1;
    }
    return { index, sentence, score };
  });

  const bestScore = Math.max(...ranked.map((item) => item.score));
  if (bestScore <= 0) {
    return extractBestCompleteSentences(text, [], maxChars);
  }

  const topIndices = ranked
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, 2)
    .sort((a, b) => a.index - b.index);

  const chosen: string[] = [];
  let charCount = 0;
  for (const item of topIndices) {
    if (chosen.length > 0 && charCount + item.sentence.length + 1 > maxChars) break;
    chosen.push(item.sentence);
    charCount += item.sentence.length + 1;
  }
  return chosen.join(' ');
}

function buildFallbackWarnings(
  baseWarnings: string[],
  error?: unknown,
  options?: { partialStream?: boolean },
): string[] {
  const next = [...baseWarnings];
  if (options?.partialStream) {
    next.push('offline_fallback_partial_stream');
  }
  if (error instanceof BarionAIError) {
    next.push(`fallback_reason:${error.code}`);
  }
  return next;
}

export function generateLocalBariFallback(
  payload: BariChatRequestPayload,
  error?: unknown,
  options?: { partialStream?: boolean },
): BariChatResponsePayload {
  const evidence = payload.evidence ?? [];
  let queryTokens = tokenizeChatText(payload.message);
  if (queryTokens.length < 2 && payload.history?.length) {
    for (let i = payload.history.length - 1; i >= 0; i -= 1) {
      const prior = payload.history[i];
      if (prior.role === 'user' && prior.text.trim()) {
        queryTokens = [...new Set([...tokenizeChatText(prior.text), ...queryTokens])];
        break;
      }
    }
  }

  if (!evidence.length) {
    return {
      message:
        "I'm currently working in offline mode. I couldn't find enough support for that in your selected material. Open a study card with linked source notes to ask about specific concepts!",
      citations: [],
      evidence: [],
      actions: [],
      warnings: buildFallbackWarnings(['offline_fallback_no_evidence'], error, options),
      generation: {
        provider: 'local-fallback',
        model: 'deterministic-retrieval',
        requestId: `local-${Date.now()}`,
      },
    };
  }

  const scored = evidence.map((seg, idx) => {
    const bodyTokens = new Set(tokenizeChatText(seg.text));
    const headerTokens = new Set(tokenizeChatText(`${seg.sectionPath} ${seg.locator}`));
    let score = 0;
    for (const token of queryTokens) {
      if (bodyTokens.has(token)) score += 2;
      if (headerTokens.has(token)) score += 1.5;
    }
    return { segment: seg, score, idx };
  });

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  const best = scored[0];

  if (!best || best.score === 0) {
    const primary = evidence[0];
    const excerpt = extractBestCompleteSentences(primary.text, [], 420);
    const leadLine = error instanceof BarionAIError && error.code !== 'cloud_disabled'
      ? `Cloud AI is temporarily unavailable right now. Here is the closest excerpt from ${primary.locator}:`
      : `I'm in offline mode. Here is the relevant note from ${primary.locator}:`;
    return {
      message: `${leadLine}\n\n"${excerpt}"\n\nLet me know if you want to review another topic!`,
      citations: [{ segmentId: primary.segmentId, locator: primary.locator, sectionPath: primary.sectionPath, text: excerpt }],
      evidence: [primary],
      actions: [],
      warnings: buildFallbackWarnings(['offline_fallback_low_match'], error, options),
      generation: {
        provider: 'local-fallback',
        model: 'deterministic-retrieval',
        requestId: `local-${Date.now()}`,
      },
    };
  }

  const selectedMatches = scored
    .filter((entry) => entry.score > 0 && entry.score >= best.score * 0.6)
    .slice(0, 2);

  const excerpts: string[] = [];
  const citations: BariCitation[] = [];
  const matchedSegments: BariChatSourceSegment[] = [];
  for (const item of selectedMatches) {
    const seg = item.segment;
    const excerpt = extractBestCompleteSentences(seg.text, queryTokens, 450);
    excerpts.push(`"${excerpt}" (${seg.locator})`);
    citations.push({
      segmentId: seg.segmentId,
      locator: seg.locator,
      sectionPath: seg.sectionPath,
      text: excerpt,
    });
    matchedSegments.push(seg);
  }

  return {
    message: `Based on your notes (${matchedSegments[0].locator}):\n\n${excerpts.join('\n\n')}`,
    citations,
    evidence: matchedSegments,
    actions: [],
    warnings: buildFallbackWarnings([], error, options),
    generation: {
      provider: 'local-fallback',
      model: 'deterministic-retrieval',
      requestId: `local-${Date.now()}`,
    },
  };
}

export function buildBariCardEvidence(
  card: StudyCard,
  snippet?: EvidenceSnippet,
): BariChatSourceSegment[] {
  const segments: BariChatSourceSegment[] = [];
  if (snippet && snippet.text) {
    segments.push({
      segmentId: `card-${card.id}-evidence`,
      locator: snippet.locator || snippet.sourceTitle || 'Card Source',
      sectionPath: snippet.sourceTitle || 'Card Evidence',
      text: snippet.text,
    });
  } else if (card.prompt || card.answer) {
    segments.push({
      segmentId: `card-${card.id}`,
      locator: 'Card Context',
      sectionPath: 'Current Card',
      text: `Question: ${card.prompt}\nAnswer: ${card.answer}`,
    });
  }
  return segments;
}

export function retrieveRelevantSegmentsForQuery(
  segments: SourceSegment[],
  query: string,
  limit = 5,
): BariChatSourceSegment[] {
  const safeLimit = Math.max(1, Math.min(20, Math.floor(limit)));
  if (!segments.length) return [];
  const queryClean = query.trim().toLowerCase();
  if (!queryClean) {
    return segments.slice(0, safeLimit).map((s) => ({
      segmentId: s.id,
      locator: (s.locator || 'Source segment').slice(0, 300),
      sectionPath: (s.sectionPath || 'Source').slice(0, 500),
      text: s.text.slice(0, 16_000),
    }));
  }

  const queryTokens = tokenizeChatText(query);
  if (!queryTokens.length) {
    return segments.slice(0, safeLimit).map((s) => ({
      segmentId: s.id,
      locator: (s.locator || 'Source segment').slice(0, 300),
      sectionPath: (s.sectionPath || 'Source').slice(0, 500),
      text: s.text.slice(0, 16_000),
    }));
  }

  const scored = segments.map((seg) => {
    const textLower = seg.text.toLowerCase();
    const textTokens = new Set(tokenizeChatText(seg.text));
    const headerTokens = new Set(tokenizeChatText(`${seg.sectionPath || ''} ${seg.locator || ''}`));
    let score = 0;

    if (textLower.includes(queryClean)) {
      score += 15;
    }

    for (const token of queryTokens) {
      if (textTokens.has(token) || textLower.includes(token)) {
        score += 3;
      }
      if (headerTokens.has(token)) {
        score += 2;
      }
    }

    return { seg, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const candidates = scored.filter((s) => s.score > 0);
  const selected = (candidates.length > 0 ? candidates : scored).slice(0, safeLimit);

  return selected.map(({ seg }) => ({
    segmentId: seg.id,
    locator: (seg.locator || 'Source segment').slice(0, 300),
    sectionPath: (seg.sectionPath || 'Source').slice(0, 500),
    text: seg.text.slice(0, 16_000),
  }));
}

export function buildBariDeckEvidence(
  segments: SourceSegment[],
  limit = 10,
  query?: string,
): BariChatSourceSegment[] {
  if (query) {
    return retrieveRelevantSegmentsForQuery(segments, query, limit);
  }
  return segments.slice(0, limit).map((s) => ({
    segmentId: s.id,
    locator: s.locator || 'Source segment',
    sectionPath: s.sectionPath || 'Source',
    text: s.text,
  }));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
