import {
  buildBariCardEvidence,
  buildBariDeckEvidence,
  generateLocalBariFallback,
  sendBariChatMessage,
  sendBariChatMessageStream,
} from '@/ai/bariChat';
import type { PublicGatewayConfig } from '@/ai/config';
import type { StudyCard } from '@/domain/types';

jest.mock('@/privacy/preferences', () => ({
  cloudTransmissionAllowed: jest.fn(async () => true),
  requireCloudTransmission: jest.fn(async () => undefined),
}));

describe('Bari Chat Client', () => {
  const baseConfig: PublicGatewayConfig = {
    gatewayUrl: 'http://gateway.test',
    model: 'gemini-2.5-flash',
    timeoutMs: 1000,
    accessToken: 'test-token',
  };

  const sampleCard: StudyCard = {
    id: 'card-1',
    deckId: 'deck-1',
    deckTitle: 'Cardiology 101',
    prompt: 'What is the first-line treatment for acute heart failure with pulmonary edema?',
    answer: 'Answer: IV Furosemide\nWhy it matters: Rapidly decreases preload\nStudy note: Loop diuretic',
    cardType: 'treatment-reasoning',
    status: 'verified',
    isStarred: false,
    dueAt: '2026-09-24',
    fsrsCardJson: '{}',
  };

  it('successfully queries gateway endpoint with structured response', async () => {
    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        message: 'Furosemide is indicated for acute pulmonary edema (Slide 4).',
        citations: [{ segmentId: 'seg-1', locator: 'Slide 4', sectionPath: 'Cardiology' }],
        evidence: [{ segmentId: 'seg-1', locator: 'Slide 4', sectionPath: 'Cardiology', text: 'IV Furosemide...' }],
        generation: { provider: 'gemini', model: 'gemini-2.5-flash', requestId: 'req-123' },
      }),
    });

    const res = await sendBariChatMessage(
      {
        message: 'Why furosemide?',
        evidence: [{ segmentId: 'seg-1', locator: 'Slide 4', sectionPath: 'Cardiology', text: 'IV Furosemide' }],
      },
      { config: baseConfig, fetchImplementation: mockFetch },
    );

    expect(mockFetch).toHaveBeenCalledWith(
      'http://gateway.test/v1/bari/chat',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(res.message).toContain('Furosemide is indicated');
    expect(res.citations).toHaveLength(1);
    expect(res.generation.requestId).toBe('req-123');
  });

  it('maps gateway evidenceText citation payloads into BariCitation text', async () => {
    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        message: 'Selected source excerpts:\n\nMetformin inhibits hepatic gluconeogenesis.\n(Slide 2)',
        citations: [{
          segmentId: 'seg-1',
          locator: 'Slide 2',
          sectionPath: 'Endocrinology',
          evidenceText: 'Metformin inhibits hepatic gluconeogenesis.',
        }],
        evidence: [],
        generation: { provider: 'gemini', model: 'gemini-2.5-flash', requestId: 'req-cite' },
      }),
    });

    const res = await sendBariChatMessage(
      {
        message: 'Mechanism?',
        evidence: [{ segmentId: 'seg-1', locator: 'Slide 2', sectionPath: 'Endocrinology', text: 'Metformin inhibits hepatic gluconeogenesis.' }],
      },
      { config: baseConfig, fetchImplementation: mockFetch },
    );

    expect(res.citations[0].text).toBe('Metformin inhibits hepatic gluconeogenesis.');
  });

  it('retries once on 401 with refreshed access token', async () => {
    const tokenProvider = jest
      .fn()
      .mockResolvedValueOnce('old-token')
      .mockResolvedValueOnce('refreshed-token');

    let callCount = 0;
    const mockFetch = jest.fn().mockImplementation(() => {
      callCount++;
      if (callCount === 1) {
        return Promise.resolve({ ok: false, status: 401, json: async () => ({}) });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({
          message: 'Authorized response',
          citations: [],
          evidence: [],
          generation: { requestId: 'req-auth' },
        }),
      });
    });

    const configWithoutFixedToken: PublicGatewayConfig = {
      ...baseConfig,
      accessToken: undefined,
    };

    const res = await sendBariChatMessage(
      { message: 'Explain this' },
      {
        config: configWithoutFixedToken,
        fetchImplementation: mockFetch,
        accessTokenProvider: tokenProvider,
      },
    );

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(tokenProvider).toHaveBeenCalledWith(true);
    expect(res.message).toBe('Authorized response');
  });

  it('falls back to local evidence matching when gateway is unreachable', async () => {
    const mockFetch = jest.fn().mockRejectedValue(new Error('Network error'));

    const res = await sendBariChatMessage(
      {
        message: 'What about furosemide?',
        evidence: [
          { segmentId: 'seg-1', locator: 'Lecture 1, Slide 5', sectionPath: 'Pharm', text: 'Furosemide is a loop diuretic that inhibits NKCC2 in the thick ascending limb.' },
        ],
      },
      { config: baseConfig, fetchImplementation: mockFetch, allowFallback: true },
    );

    expect(res.message).toContain('Furosemide is a loop diuretic');
    expect(res.citations[0]?.locator).toBe('Lecture 1, Slide 5');
    expect(res.generation.provider).toBe('local-fallback');
  });

  it('generates clear fallback message when no evidence is available', () => {
    const fallback = generateLocalBariFallback({ message: 'Explain kidneys' });
    expect(fallback.message).toContain('offline mode');
    expect(fallback.citations).toEqual([]);
    expect(fallback.warnings).toContain('offline_fallback_no_evidence');
  });

  it('builds card evidence from snippet or card prompt/answer', () => {
    const snippetEvidence = buildBariCardEvidence(sampleCard, {
      sourceTitle: 'Pharm Guide',
      locator: 'p. 14',
      text: 'Loop diuretics promote diuresis.',
      supportScore: 1,
      verificationStatus: 'exact-source',
    });
    expect(snippetEvidence[0].locator).toBe('p. 14');
    expect(snippetEvidence[0].text).toBe('Loop diuretics promote diuresis.');

    const plainEvidence = buildBariCardEvidence(sampleCard);
    expect(plainEvidence[0].text).toContain('Question: What is the first-line treatment');
  });

  it('builds deck evidence up to limit', () => {
    const segments = [
      { id: 's1', sourceId: 'src-1', locator: 'p. 1', sectionPath: 'Intro', text: 'Text 1', createdAt: '2026-01-01' },
      { id: 's2', sourceId: 'src-1', locator: 'p. 2', sectionPath: 'Detail', text: 'Text 2', createdAt: '2026-01-01' },
    ];
    const deckEvidence = buildBariDeckEvidence(segments, 1);
    expect(deckEvidence).toHaveLength(1);
    expect(deckEvidence[0].segmentId).toBe('s1');
  });

  it('selects best matching segment based on query keywords in offline fallback', () => {
    const evidence = [
      { segmentId: 'seg-1', locator: 'Page 1', sectionPath: 'Beta Blockers', text: 'Metoprolol is a selective beta-1 blocker used in heart failure.' },
      { segmentId: 'seg-2', locator: 'Page 2', sectionPath: 'ACE Inhibitors', text: 'Lisinopril is an ACE inhibitor used in hypertension and heart failure.' },
      { segmentId: 'seg-3', locator: 'Page 3', sectionPath: 'Diuretics', text: 'Spironolactone is an aldosterone antagonist used in heart failure.' },
    ];

    const fallback = generateLocalBariFallback({
      message: 'What is lisinopril and how does it work?',
      evidence,
    });

    expect(fallback.citations[0].locator).toBe('Page 2');
    expect(fallback.message).toContain('Lisinopril is an ACE inhibitor');
  });

  it('handles empty query string and punctuation in offline fallback without crash', () => {
    const evidence = [
      { segmentId: 'seg-1', locator: 'Page 1', sectionPath: 'General', text: 'Aspirin inhibits COX-1 irreversibly.' },
    ];

    const fallback = generateLocalBariFallback({
      message: '??? !!!',
      evidence,
    });

    expect(fallback.citations).toHaveLength(1);
    expect(fallback.citations[0].locator).toBe('Page 1');
    expect(fallback.warnings).toContain('offline_fallback_low_match');
  });

  it('records gateway fallback reason warnings when falling back after rate limit or auth failures', async () => {
    const sampleEvidence = [
      {
        segmentId: 'seg-1',
        locator: 'Page 1',
        sectionPath: 'Pharmacology',
        text: 'Selective beta-1 receptor antagonism lowers heart rate.',
      },
    ];
    const rateLimited = await sendBariChatMessage(
      { conversationId: 'conv-1', message: 'beta receptor', evidence: sampleEvidence },
      {
        config: {
          gatewayUrl: 'https://gateway.barion.example',
          model: 'gemini-3.8-flash',
          timeoutMs: 10000,
        },
        accessTokenProvider: async () => 'jwt-token',
        fetchImplementation: (async () => ({
          ok: false,
          status: 429,
          json: async () => ({ error: { code: 'rate_limited', message: 'Daily quota reached', recoverable: true } }),
        })) as unknown as typeof fetch,
      },
    );

    const authFailed = await sendBariChatMessage(
      { conversationId: 'conv-1', message: 'beta receptor', evidence: sampleEvidence },
      {
        config: {
          gatewayUrl: 'https://gateway.barion.example',
          model: 'gemini-3.8-flash',
          timeoutMs: 10000,
        },
        accessTokenProvider: async () => 'jwt-token',
        fetchImplementation: (async () => ({
          ok: false,
          status: 401,
          json: async () => ({ error: { code: 'authentication_error', message: 'Expired', recoverable: false } }),
        })) as unknown as typeof fetch,
      },
    );

    expect(rateLimited.generation.provider).toBe('local-fallback');
    expect(rateLimited.warnings).toContain('fallback_reason:rate_limited');
    expect(authFailed.generation.provider).toBe('local-fallback');
    expect(authFailed.warnings).toContain('fallback_reason:authentication_error');
  });

  it('sanitizes gateway chat payload to deduplicate segments and obey server bounds', async () => {
    const oversizedEvidence = Array.from({ length: 24 }, (_, idx) => ({
      segmentId: idx === 1 ? 'seg-0' : `seg-${idx}`,
      locator: `Page ${idx}`.repeat(60),
      sectionPath: 'S'.repeat(600),
      text: `Clinical fact ${idx}.`,
    }));
    const longHistory = Array.from({ length: 25 }, (_, idx) => ({
      role: (idx % 2 === 0 ? 'user' : 'bari') as 'user' | 'bari',
      text: `Msg ${idx} ` + 'x'.repeat(8500),
    }));
    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        message: 'Answer',
        citations: [],
        evidence: [],
        generation: { provider: 'gemini', model: 'gemini-3.8-flash', requestId: 'req-cap' },
      }),
    });

    await sendBariChatMessage(
      { message: 'Summarize', evidence: oversizedEvidence, history: longHistory },
      { config: baseConfig, fetchImplementation: mockFetch },
    );

    const body = JSON.parse((mockFetch.mock.calls[0][1] as { body: string }).body);
    expect(body.evidence).toHaveLength(20);
    expect(new Set(body.evidence.map((e: { segmentId: string }) => e.segmentId)).size).toBe(20);
    expect(body.evidence[0].locator.length).toBeLessThanOrEqual(300);
    expect(body.evidence[0].sectionPath.length).toBeLessThanOrEqual(500);
    expect(body.history).toHaveLength(20);
    expect(body.history[0].text.length).toBeLessThanOrEqual(8000);
  });

  it('uses complete sentences, citation text, and prior turn tokens in offline fallback', () => {
    const evidence = [
      {
        segmentId: 'seg-1',
        locator: 'Cardio · Slide 4',
        sectionPath: 'Heart Failure',
        text: 'General introduction to fluid balance. Acute decompensated HF requires IV furosemide 40 mg. Avoid nephrotoxins when possible.',
      },
      {
        segmentId: 'seg-2',
        locator: 'Neuro · Slide 1',
        sectionPath: 'Stroke',
        text: 'Thrombolysis window is strictly monitored.',
      },
    ];

    const fallback = generateLocalBariFallback({
      message: 'Why?',
      history: [{ role: 'user', text: 'What is the treatment for acute HF?' }],
      evidence,
    });

    expect(fallback.citations[0].segmentId).toBe('seg-1');
    expect(fallback.citations[0].text).toContain('Acute decompensated HF requires IV furosemide 40 mg.');
    expect(fallback.message).toContain('Acute decompensated HF requires IV furosemide 40 mg.');
  });

  it('streams progressive SSE meta, delta, and done frames via sendBariChatMessageStream', async () => {
    const evidence = [
      {
        segmentId: 'seg-stream-1',
        locator: 'Renal · Page 4',
        sectionPath: 'Diuretics',
        text: 'Loop diuretics inhibit NKCC2 in the thick ascending limb.',
      },
    ];
    const frames = [
      `event: meta\ndata: ${JSON.stringify({ evidence })}\n\n`,
      `event: delta\ndata: ${JSON.stringify({ text: 'Loop diuretics ' })}\n\n`,
      `event: delta\ndata: ${JSON.stringify({ text: 'inhibit NKCC2.' })}\n\n`,
      `event: done\ndata: ${JSON.stringify({
        message: 'Loop diuretics inhibit NKCC2.',
        citations: evidence,
        provenanceLabel: 'Cloud AI · Explain',
        mode: 'explain',
        generation: { provider: 'gemini', model: 'gemini-2.5-flash', requestId: 'req-stream-1' },
      })}\n\n`,
    ];
    let index = 0;
    const requestedUrls: string[] = [];
    const metaEvents: number[] = [];
    const deltas: string[] = [];

    const mockFetch = async (input: RequestInfo | URL) => {
      requestedUrls.push(String(input));
      return {
        ok: true,
        status: 200,
        headers: {
          get: (name: string) => (name.toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : null),
        },
        body: {
          getReader: () => ({
            read: async () => {
              if (index < frames.length) {
                const value = new Uint8Array(Buffer.from(frames[index++], 'utf-8'));
                return { done: false, value };
              }
              return { done: true, value: undefined };
            },
          }),
        },
      } as unknown as Response;
    };

    const result = await sendBariChatMessageStream(
      {
        message: 'How do loop diuretics work?',
        mode: 'explain',
        evidence,
      },
      {
        config: baseConfig,
        fetchImplementation: mockFetch,
        allowFallback: false,
      },
      {
        onMeta: (segments) => metaEvents.push(segments.length),
        onDelta: (partial) => deltas.push(partial),
      },
    );

    expect(requestedUrls).toEqual(['http://gateway.test/v1/bari/chat/stream']);
    expect(metaEvents).toEqual([1]);
    expect(deltas).toEqual(['Loop diuretics ', 'Loop diuretics inhibit NKCC2.']);
    expect(result.message).toBe('Loop diuretics inhibit NKCC2.');
    expect(result.generation.requestId).toBe('req-stream-1');
  });

  it('falls back to POST /v1/bari/chat when stream endpoint returns 404', async () => {
    const requestedUrls: string[] = [];
    const mockFetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.endsWith('/v1/bari/chat/stream')) {
        return {
          ok: false,
          status: 404,
          json: async () => ({ detail: 'Not Found' }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          message: 'Fallback non-stream answer.',
          citations: [],
          mode: 'explain',
          generation: { provider: 'gemini', model: 'gemini-2.5-flash', requestId: 'req-fallback-1' },
        }),
      } as unknown as Response;
    };

    const result = await sendBariChatMessageStream(
      {
        message: 'Explain preload reduction.',
        mode: 'explain',
        evidence: [],
      },
      {
        config: baseConfig,
        fetchImplementation: mockFetch,
        allowFallback: false,
      },
    );

    expect(requestedUrls).toEqual([
      'http://gateway.test/v1/bari/chat/stream',
      'http://gateway.test/v1/bari/chat',
    ]);
    expect(result.message).toBe('Fallback non-stream answer.');
    expect(result.generation.requestId).toBe('req-fallback-1');
  });

  it('uses local evidence without duplicate cloud requests after HTTP 503', async () => {
    const mockFetch = jest.fn(async () => ({
      ok: false,
      status: 503,
      json: async () => ({ error: { code: 'provider_unavailable', message: 'Upstream busy', recoverable: true } }),
    }) as unknown as Response);
    const result = await sendBariChatMessageStream(
      { message: 'Explain preload reduction.', mode: 'explain', evidence: [] },
      { config: baseConfig, fetchImplementation: mockFetch },
    );
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(result.generation.provider).toBe('local-fallback');
    expect(result.warnings).toContain('fallback_reason:provider_unavailable');
  });

  it('retries once on transient 503 before succeeding', async () => {
    let calls = 0;
    const mockFetch = async () => {
      calls += 1;
      if (calls === 1) {
        return {
          ok: false,
          status: 503,
          json: async () => ({ error: { code: 'provider_unavailable', message: 'Transient 503', recoverable: true } }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          message: 'Recovered on retry.',
          citations: [],
          generation: { provider: 'gemini', model: 'gemini-2.5-flash', requestId: 'req-retry-ok' },
        }),
      } as unknown as Response;
    };

    const result = await sendBariChatMessage(
      { message: 'Explain NKCC2', evidence: [] },
      { config: baseConfig, fetchImplementation: mockFetch, allowFallback: false },
    );

    expect(calls).toBe(2);
    expect(result.message).toBe('Recovered on retry.');
  });

  it('does not replay an SSE internal error through the JSON endpoint', async () => {
    const mockFetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/event-stream' }),
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(
            'event: error\ndata: {"code":"internal_error","message":"Request failed","recoverable":false}\n\n',
          ));
          controller.close();
        },
      }),
    }) as unknown as Response);
    await expect(sendBariChatMessageStream(
      { message: 'Explain furosemide.', mode: 'explain' },
      { config: baseConfig, fetchImplementation: mockFetch, allowFallback: false },
    )).rejects.toMatchObject({ code: 'internal_error' });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['provider_unavailable', 'provider_unavailable'],
    ['provider_timeout', 'timeout_error'],
    ['provider_rate_limited', 'rate_limited'],
    ['provider_quota_exhausted', 'quota_exhausted'],
    ['provider_authentication_error', 'authentication_error'],
    ['provider_billing_required', 'billing_required'],
    ['provider_safety_refusal', 'safety_refusal'],
    ['provider_output_truncated', 'output_truncated'],
    ['provider_rejected_request', 'configuration_error'],
  ])('maps SSE %s directly without firing duplicate fallback chat request', async (streamCode, expectedCode) => {
    const encoder = new TextEncoder();
    const sseBody = [
      'event: meta\ndata: {"requestId":"req-err-map","evidence":[],"mode":"explain"}\n\n',
      `event: error\ndata: ${JSON.stringify({ code: streamCode, message: 'Provider error', recoverable: true })}\n\n`,
    ].join('');

    const requestedUrls: string[] = [];
    const mockFetch = jest.fn(async (input: RequestInfo | URL) => {
      requestedUrls.push(String(input));
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'text/event-stream' }),
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(sseBody));
            controller.close();
          },
        }),
      } as unknown as Response;
    });

    await expect(
      sendBariChatMessageStream(
        { message: 'Explain furosemide.', mode: 'explain', evidence: [] },
        { config: baseConfig, fetchImplementation: mockFetch, allowFallback: false },
      ),
    ).rejects.toMatchObject({ code: expectedCode });

    expect(requestedUrls).toEqual(['http://gateway.test/v1/bari/chat/stream']);
  });

  it('preserves timeout classification and never duplicates request after partial stream failure', async () => {
    const encoder = new TextEncoder();
    const sseBody = [
      'event: meta\ndata: {"requestId":"req-partial","evidence":[],"mode":"explain"}\n\n',
      'event: delta\ndata: {"text":"Partial answer "}\n\n',
      'event: error\ndata: {"code":"provider_timeout","message":"Stream timed out","recoverable":false,"partialStream":true,"retryAfterSeconds":5}\n\n',
    ].join('');

    const mockFetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/event-stream' }),
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(sseBody));
          controller.close();
        },
      }),
    }) as unknown as Response);

    const fallbackResult = await sendBariChatMessageStream(
      {
        message: 'Explain loop diuretics',
        mode: 'explain',
        evidence: [
          {
            segmentId: 'seg-1',
            locator: 'Page 1',
            sectionPath: 'Renal',
            text: 'Loop diuretics inhibit NKCC2 in the thick ascending limb.',
          },
        ],
      },
      { config: baseConfig, fetchImplementation: mockFetch, allowFallback: true },
    );

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(fallbackResult.generation.provider).toBe('local-fallback');
    expect(fallbackResult.warnings).toContain('offline_fallback_partial_stream');
    expect(fallbackResult.warnings).toContain('fallback_reason:timeout_error');
  });

  it('aborts retry backoff immediately when caller cancels without issuing a second request', async () => {
    const controller = new AbortController();
    const mockFetch = jest.fn(async () => {
      setTimeout(() => controller.abort(), 10);
      return {
        ok: false,
        status: 503,
        body: { cancel: async () => undefined },
        json: async () => ({ error: { code: 'provider_unavailable', message: 'Busy', recoverable: true } }),
      } as unknown as Response;
    });

    await expect(
      sendBariChatMessage(
        { message: 'Explain NKCC2', evidence: [] },
        { config: baseConfig, fetchImplementation: mockFetch, signal: controller.signal, allowFallback: true },
      ),
    ).rejects.toMatchObject({ code: 'cancelled' });

    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});
