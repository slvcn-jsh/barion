import { inspectCloudAiReadiness, probeCloudAiConnection } from '@/ai/cloudReadiness';

describe('inspectCloudAiReadiness', () => {
  it('reports unconfigured when gateway config is absent', async () => {
    const result = await inspectCloudAiReadiness({
      getGatewayConfig: () => null,
      isCloudAllowed: async () => true,
      hasSession: async () => true,
    });

    expect(result.status).toBe('unconfigured');
    expect(result.actionRoute).toBeUndefined();
  });

  it('requires privacy consent before checking sign-in session', async () => {
    const result = await inspectCloudAiReadiness({
      getGatewayConfig: () => ({
        gatewayUrl: 'https://gateway.barion.example',
        model: 'gemini-3.8-flash',
        timeoutMs: 60000,
      }),
      isCloudAllowed: async () => false,
      hasSession: async () => true,
    });

    expect(result.status).toBe('cloud-consent-required');
    expect(result.actionRoute).toBe('/privacy');
    expect(result.actionLabel).toBe('Enable Cloud AI');
  });

  it('requires Supabase sign-in when production config has no static dev token or active session', async () => {
    const result = await inspectCloudAiReadiness({
      getGatewayConfig: () => ({
        gatewayUrl: 'https://gateway.barion.example',
        model: 'gemini-3.8-flash',
        timeoutMs: 60000,
      }),
      isCloudAllowed: async () => true,
      hasSession: async () => false,
    });

    expect(result.status).toBe('sign-in-required');
    expect(result.actionRoute).toBe('/signin');
    expect(result.actionLabel).toBe('Sign in for Cloud AI');
  });

  it('reports ready when static dev token or signed-in session authorizes gateway calls', async () => {
    const withStaticToken = await inspectCloudAiReadiness({
      getGatewayConfig: () => ({
        gatewayUrl: 'http://127.0.0.1:8790',
        model: 'gemini-3.8-flash',
        accessToken: 'dev-static-token',
        timeoutMs: 60000,
      }),
      isCloudAllowed: async () => true,
      hasSession: async () => false,
    });
    const withSession = await inspectCloudAiReadiness({
      getGatewayConfig: () => ({
        gatewayUrl: 'https://gateway.barion.example',
        model: 'gemini-3.8-flash',
        timeoutMs: 60000,
      }),
      isCloudAllowed: async () => true,
      hasSession: async () => true,
    });

    expect(withStaticToken.status).toBe('ready');
    expect(withSession.status).toBe('ready');
  });
});

describe('probeCloudAiConnection', () => {
  it('makes zero network calls when gateway is unconfigured or cloud consent is disabled', async () => {
    const mockFetch = jest.fn();

    const unconfigured = await probeCloudAiConnection({
      getGatewayConfig: () => null,
      isCloudAllowed: async () => true,
      fetchImplementation: mockFetch as unknown as typeof fetch,
    });
    const blocked = await probeCloudAiConnection({
      getGatewayConfig: () => ({
        gatewayUrl: 'https://gateway.barion.example',
        model: 'gemini-3.8-flash',
        timeoutMs: 60000,
      }),
      isCloudAllowed: async () => false,
      fetchImplementation: mockFetch as unknown as typeof fetch,
    });

    expect(unconfigured.gatewayStatus).toBe('blocked');
    expect(blocked.gatewayStatus).toBe('blocked');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('parses gateway health and read-only quota snapshot', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ status: 'ok' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          status: 'ok',
          burst: { limit: 30, remaining: 29, windowSeconds: 60, resetAfterSeconds: 45 },
          daily: { limit: 200, remaining: 198, windowSeconds: 86400, resetAfterSeconds: 86000 },
        }),
      });

    const result = await probeCloudAiConnection({
      getGatewayConfig: () => ({
        gatewayUrl: 'https://gateway.barion.example',
        model: 'gemini-3.8-flash',
        timeoutMs: 60000,
      }),
      isCloudAllowed: async () => true,
      accessTokenProvider: async () => 'jwt-token-1',
      fetchImplementation: mockFetch as unknown as typeof fetch,
    });

    expect(result.reachable).toBe(true);
    expect(result.authVerified).toBe(true);
    expect(result.gatewayStatus).toBe('ok');
    expect(result.quota).toEqual({
      burstLimit: 30,
      burstRemaining: 29,
      burstWindowSeconds: 60,
      dailyLimit: 200,
      dailyRemaining: 198,
      dailyResetAfterSeconds: 86000,
    });
    expect(result.detail).toContain('198 / 200 daily requests remaining');
    expect(mockFetch).toHaveBeenNthCalledWith(
      1,
      'https://gateway.barion.example/v1/health',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(mockFetch).toHaveBeenNthCalledWith(
      2,
      'https://gateway.barion.example/v1/quota',
      expect.objectContaining({ headers: { Authorization: 'Bearer jwt-token-1' } }),
    );
  });

  it('retries quota check once after 401 token refresh', async () => {
    const accessTokenProvider = jest
      .fn()
      .mockResolvedValueOnce('stale-token')
      .mockResolvedValueOnce('fresh-token');
    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ status: 'ok' }) })
      .mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          status: 'ok',
          burst: { limit: 10, remaining: 8, windowSeconds: 60, resetAfterSeconds: 20 },
          daily: { limit: null, remaining: null, windowSeconds: 86400, resetAfterSeconds: null },
        }),
      });

    const result = await probeCloudAiConnection({
      getGatewayConfig: () => ({
        gatewayUrl: 'https://gateway.barion.example',
        model: 'gemini-3.8-flash',
        timeoutMs: 60000,
      }),
      isCloudAllowed: async () => true,
      accessTokenProvider,
      fetchImplementation: mockFetch as unknown as typeof fetch,
    });

    expect(result.authVerified).toBe(true);
    expect(accessTokenProvider).toHaveBeenNthCalledWith(1, false);
    expect(accessTokenProvider).toHaveBeenNthCalledWith(2, true);
    expect(result.detail).toContain('8 / 10 recent requests remaining');
  });

  it('handles unreachable gateway without throwing', async () => {
    const mockFetch = jest.fn().mockRejectedValueOnce(new Error('network down'));

    const result = await probeCloudAiConnection({
      getGatewayConfig: () => ({
        gatewayUrl: 'https://gateway.barion.example',
        model: 'gemini-3.8-flash',
        timeoutMs: 60000,
      }),
      isCloudAllowed: async () => true,
      accessTokenProvider: async () => 'jwt-token',
      fetchImplementation: mockFetch as unknown as typeof fetch,
    });

    expect(result.reachable).toBe(false);
    expect(result.authVerified).toBe(false);
    expect(result.gatewayStatus).toBe('unreachable');
  });
});
