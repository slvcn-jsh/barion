import { inspectCloudAiReadiness } from '@/ai/cloudReadiness';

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
