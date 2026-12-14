import { sendBariChatMessageStream } from '@/ai/bariChat';
import type { PublicGatewayConfig } from '@/ai/config';

jest.mock('@/privacy/preferences', () => ({ requireCloudTransmission: jest.fn(async () => undefined) }));

const config: PublicGatewayConfig = {
  gatewayUrl: 'http://gateway.test', model: 'gemini-test', timeoutMs: 1000, accessToken: 'synthetic-token',
};
const payload = { message: 'Explain source.', mode: 'explain' as const, evidence: [] };
const failure = (status: number) => ({
  ok: false, status, json: async () => ({ error: { code: 'provider_unavailable', recoverable: true } }),
}) as unknown as Response;

describe('Bari stream deadline and request bounds', () => {
  afterEach(() => jest.useRealTimers());

  it('shares one signal and deadline with a single JSON compatibility request', async () => {
    jest.useFakeTimers();
    const signals: (AbortSignal | null | undefined)[] = [];
    const mockFetch = jest.fn((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      signals.push(init?.signal);
      if (String(input).endsWith('/stream')) {
        return new Promise((resolve) => setTimeout(() => resolve(failure(404)), 700));
      }
      // Simulate a transport that does not implement AbortSignal.
      return new Promise(() => undefined);
    });
    const pending = sendBariChatMessageStream(payload, { config, fetchImplementation: mockFetch, allowFallback: false });
    const assertion = expect(pending).rejects.toMatchObject({ code: 'timeout_error' });
    await jest.advanceTimersByTimeAsync(700);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(signals[0]).toBe(signals[1]);
    await jest.advanceTimersByTimeAsync(300);
    await assertion;
    expect(signals[1]?.aborted).toBe(true);
    await jest.advanceTimersByTimeAsync(2000);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(jest.getTimerCount()).toBe(0);
  });

  it.each([404, 405])('never retries JSON compatibility after route %s and provider exhaustion', async (status) => {
    const mockFetch = jest.fn().mockResolvedValueOnce(failure(status)).mockResolvedValue(failure(503));
    await expect(sendBariChatMessageStream(payload, {
      config, fetchImplementation: mockFetch, allowFallback: false,
    })).rejects.toMatchObject({ code: 'provider_unavailable' });
    expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([
      'http://gateway.test/v1/bari/chat/stream', 'http://gateway.test/v1/bari/chat',
    ]);
  });

  it('does not begin compatibility fallback after its deadline', async () => {
    jest.useFakeTimers();
    const mockFetch = jest.fn(() => new Promise<Response>((resolve) => setTimeout(() => resolve(failure(404)), 1000)));
    const pending = sendBariChatMessageStream(payload, { config, fetchImplementation: mockFetch, allowFallback: false });
    const assertion = expect(pending).rejects.toMatchObject({ code: 'timeout_error' });
    await jest.advanceTimersByTimeAsync(1000);
    await assertion;
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it.each([502, 503, 504])('never replays ambiguous HTTP %s failures', async (status) => {
    const mockFetch = jest.fn().mockResolvedValue(failure(status));
    const result = await sendBariChatMessageStream(payload, { config, fetchImplementation: mockFetch });
    expect(result.generation.provider).toBe('local-fallback');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('never replays an ambiguous transport failure', async () => {
    const mockFetch = jest.fn().mockRejectedValue(new TypeError('Connection lost'));
    const result = await sendBariChatMessageStream(payload, { config, fetchImplementation: mockFetch });
    expect(result.warnings).toContain('fallback_reason:network_error');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('does not acquire a reader before consuming a JSON response on the stream route', async () => {
    const getReader = jest.fn();
    const mockFetch = jest.fn().mockResolvedValue({
      ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), body: { getReader },
      json: async () => ({ message: 'Direct JSON answer.', generation: { requestId: 'json-result' } }),
    });
    const result = await sendBariChatMessageStream(payload, { config, fetchImplementation: mockFetch });
    expect(result.message).toBe('Direct JSON answer.');
    expect(getReader).not.toHaveBeenCalled();
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it.each(['deadline', 'cancel', 'done', 'error', 'malformed', 'eof'])('cancels and releases reader on %s', async (reason) => {
    jest.useFakeTimers();
    const outer = new AbortController();
    const frames: Record<string, string> = {
      done: 'event: done\ndata: {"message":"Finished","generation":{}}\n\n',
      error: 'event: error\ndata: {"code":"provider_unavailable","recoverable":true}\n\n',
      malformed: 'event: delta\ndata: invalid-json\n\n',
    };
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        if (frames[reason]) controller.enqueue(new TextEncoder().encode(frames[reason]));
        if (reason === 'eof') controller.close();
      },
    });
    const reader = body.getReader();
    const cancel = jest.spyOn(reader, 'cancel');
    const release = jest.spyOn(reader, 'releaseLock');
    const mockFetch = jest.fn().mockResolvedValue({
      ok: true, status: 200, headers: new Headers({ 'content-type': 'text/event-stream' }),
      body: { getReader: () => reader },
    });
    const pending = sendBariChatMessageStream(payload, { config, fetchImplementation: mockFetch, signal: outer.signal });
    if (reason === 'cancel') {
      const assertion = expect(pending).rejects.toMatchObject({ code: 'cancelled' });
      await jest.advanceTimersByTimeAsync(0);
      outer.abort();
      await assertion;
    } else {
      await jest.advanceTimersByTimeAsync(reason === 'deadline' ? 1000 : 0);
      const result = await pending;
      if (reason === 'deadline') expect(result.warnings).toContain('fallback_reason:timeout_error');
      if (reason === 'done') expect(result.message).toBe('Finished');
    }
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('does not send a request when token resolution finishes after timeout', async () => {
    jest.useFakeTimers();
    let resolveToken!: (value: string) => void;
    const tokenProvider = jest.fn(() => new Promise<string>((resolve) => { resolveToken = resolve; }));
    const mockFetch = jest.fn();
    const pending = sendBariChatMessageStream(payload, {
      config: { ...config, accessToken: undefined }, fetchImplementation: mockFetch, accessTokenProvider: tokenProvider,
    });
    await jest.advanceTimersByTimeAsync(1000);
    expect((await pending).warnings).toContain('fallback_reason:timeout_error');
    resolveToken('synthetic-late-token');
    await jest.advanceTimersByTimeAsync(0);
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
