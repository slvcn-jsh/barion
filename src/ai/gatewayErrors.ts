import { BarionAIError, type AIErrorCode } from '@/ai/errors';

/** Parse the same safe gateway error contract for card generation and chat. */
export async function readGatewayFailure(response: Response, modelId: string): Promise<BarionAIError> {
  let error: Record<string, unknown> = {};
  try {
    const payload = await response.json();
    if (payload?.error && typeof payload.error === 'object') error = payload.error;
  } catch { /* HTML/proxy responses still retain their HTTP classification. */ }
  const mappings: Record<string, [AIErrorCode, string, boolean]> = {
    provider_unavailable: ['provider_unavailable', 'AI provider is temporarily unavailable.', true],
    provider_timeout: ['timeout_error', 'AI generation timed out.', true],
    provider_rate_limited: ['rate_limited', 'AI provider is busy. Try again after the indicated wait.', true],
    rate_limited: ['rate_limited', 'AI gateway is busy. Try again later.', true],
    provider_quota_exhausted: ['quota_exhausted', 'AI quota is exhausted. Check the provider account before retrying.', false],
    quota_exhausted: ['quota_exhausted', 'AI quota is exhausted. Check the provider account before retrying.', false],
    provider_billing_required: ['billing_required', 'AI provider billing needs attention before generation can continue.', false],
    billing_required: ['billing_required', 'AI provider billing needs attention before generation can continue.', false],
    provider_output_truncated: ['output_truncated', 'AI output was incomplete. Try a smaller source section.', false],
    output_truncated: ['output_truncated', 'AI output was incomplete. Try a smaller source section.', false],
    provider_safety_refusal: ['safety_refusal', 'The provider declined this request. Your local cards remain available.', false],
    safety_refusal: ['safety_refusal', 'The provider declined this request. Your local cards remain available.', false],
    invalid_provider_response: ['invalid_provider_response', 'AI provider returned unusable output.', false],
    insufficient_candidates: ['insufficient_evidence', 'AI output did not contain enough supported cards.', false],
    provider_authentication_error: ['authentication_error', 'AI provider authentication failed.', false],
    authentication_error: ['authentication_error', 'Your session cannot access AI. Sign in again.', false],
    model_not_allowed: ['configuration_error', 'Requested model is not enabled by this gateway.', false],
    invalid_request: ['configuration_error', 'AI gateway rejected the request format.', false],
    configuration_error: ['configuration_error', 'AI gateway configuration needs attention.', false],
    request_too_large: ['request_too_large', 'AI request is too large. Choose a smaller source section.', false],
  };
  const statusFallback: [AIErrorCode, string, boolean] = response.status === 401 || response.status === 403
    ? ['authentication_error', 'AI gateway rejected your session.', false]
    : response.status === 402 ? ['billing_required', 'AI provider billing needs attention.', false]
    : response.status === 413 ? ['request_too_large', 'AI request is too large.', false]
    : response.status === 429 ? ['rate_limited', 'AI gateway is busy. Try again later.', true]
    : response.status === 504 ? ['timeout_error', 'AI generation timed out.', true]
    : ['model_unavailable', 'AI generation is unavailable.', response.status >= 500];
  const [code, message, recoverable] = mappings[String(error.code)] ?? statusFallback;
  const text = (key: string) => typeof error[key] === 'string' ? error[key] as string : undefined;
  const count = (key: string) => Number.isFinite(error[key]) && Number(error[key]) >= 0 ? Number(error[key]) : undefined;
  return new BarionAIError(code, message, {
    recoverable: recoverable && error.recoverable !== false,
    httpStatus: response.status,
    modelId: text('model') ?? modelId,
    providerId: text('provider') ?? 'barion-gateway',
    requestId: text('requestId'),
    providerRequestId: text('providerRequestId'),
    retryAfterSeconds: count('retryAfterSeconds'),
    inputTokens: count('inputTokens'), outputTokens: count('outputTokens'), remoteCandidateCount: count('remoteCandidateCount'),
  });
}
