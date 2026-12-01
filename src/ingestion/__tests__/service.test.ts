import { requestPdfExtraction, resolveIngestionServiceUrl } from '@/ingestion/service';

jest.mock('@/privacy/preferences', () => ({
  cloudTransmissionAllowed: jest.fn(async () => true),
  requireCloudTransmission: jest.fn(async () => undefined),
}));

const mockTokenProvider = jest.fn();
jest.mock('@/auth/sessionProvider', () => ({ createSupabaseAccessTokenProvider: () => mockTokenProvider }));

describe('PDF extraction service boundary', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; jest.resetAllMocks(); });

  it('accepts HTTPS and loopback only without credential-bearing URLs', () => {
    expect(resolveIngestionServiceUrl('https://example.org/extraction/')).toBe('https://example.org/extraction');
    expect(resolveIngestionServiceUrl('http://127.0.0.1:8787')).toBe('http://127.0.0.1:8787');
    for (const value of [undefined, 'http://192.168.1.1:8787', 'https://user:password@example.org', 'https://example.org?key=private']) expect(() => resolveIngestionServiceUrl(value)).toThrow();
  });

  it('refreshes an expired JWT exactly once and keeps credentials out of the URL', async () => {
    mockTokenProvider.mockResolvedValueOnce('expired-jwt').mockResolvedValueOnce('fresh-jwt');
    const cancel = jest.fn().mockResolvedValue(undefined);
    const response = { status: 200 } as Response;
    const fetchMock = jest.fn().mockResolvedValueOnce({ status: 401, body: { cancel } }).mockResolvedValueOnce(response);
    globalThis.fetch = fetchMock;
    const form = {} as FormData;
    const signal = new AbortController().signal;
    expect(await requestPdfExtraction('https://example.org', form, signal)).toBe(response);
    expect(fetchMock).toHaveBeenNthCalledWith(2, 'https://example.org/v1/extract', expect.objectContaining({ headers: { Authorization: 'Bearer fresh-jwt' }, signal }));
    expect(mockTokenProvider.mock.calls).toEqual([[false], [true]]);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('does not retry when no refreshed session exists', async () => {
    mockTokenProvider.mockResolvedValue(null);
    globalThis.fetch = jest.fn().mockResolvedValue({ status: 401 });
    await expect(requestPdfExtraction('https://example.org', {} as FormData, new AbortController().signal)).rejects.toThrow('Sign in again');
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });
});
