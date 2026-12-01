import { readGatewayFailure } from '@/ai/gatewayErrors';

test.each([
  ['provider_quota_exhausted', 'quota_exhausted'],
  ['provider_billing_required', 'billing_required'],
  ['provider_output_truncated', 'output_truncated'],
  ['provider_safety_refusal', 'safety_refusal'],
])('permanent %s retains trace and never schedules retries', async (code, expected) => {
  const response = { status: 429, json: async () => ({ error: { code, recoverable: true, requestId: 'logical', providerRequestId: 'upstream' } }) } as Response;
  const failure = await readGatewayFailure(response, 'model');
  expect(failure).toMatchObject({ code: expected, recoverable: false, requestId: 'logical', providerRequestId: 'upstream' });
});

test('transient rate limit retains safe wait duration', async () => {
  const response = { status: 429, json: async () => ({ error: { code: 'provider_rate_limited', retryAfterSeconds: 30 } }) } as Response;
  expect(await readGatewayFailure(response, 'model')).toMatchObject({ code: 'rate_limited', recoverable: true, retryAfterSeconds: 30 });
});
