import { extractTextFromSlideImage, MAX_SLIDE_IMAGE_BYTES } from '@/ingestion/ocr';

describe('extractTextFromSlideImage', () => {
  it('rejects unsupported file types and oversized images without network calls', async () => {
    const fetchMock = jest.fn();

    await expect(extractTextFromSlideImage(
      { name: 'notes.pdf', mimeType: 'application/pdf', uri: 'file:///notes.pdf' },
      { serviceUrl: 'https://ing.barion.example', fetchImplementation: fetchMock as unknown as typeof fetch },
    )).rejects.toThrow('PNG, JPEG, or WEBP');

    await expect(extractTextFromSlideImage(
      { name: 'slide.png', mimeType: 'image/png', sizeBytes: MAX_SLIDE_IMAGE_BYTES + 1, uri: 'file:///slide.png' },
      { serviceUrl: 'https://ing.barion.example', fetchImplementation: fetchMock as unknown as typeof fetch },
    )).rejects.toThrow('15 MB');

    await expect(extractTextFromSlideImage(
      { name: 'slide.png', mimeType: 'image/png', uri: 'file:///slide.png' },
      {
        serviceUrl: 'https://ing.barion.example',
        requireConsent: async () => { throw new Error('Remote PDF extraction is off'); },
        fetchImplementation: fetchMock as unknown as typeof fetch,
      },
    )).rejects.toThrow('Remote PDF extraction is off');

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('retries once after 401 token refresh and returns extracted slide pages', async () => {
    const tokenProvider = jest
      .fn()
      .mockResolvedValueOnce('stale-jwt')
      .mockResolvedValueOnce('fresh-jwt');
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({ status: 401, ok: false, json: async () => ({}) })
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        json: async () => ({
          filename: 'lecture-slide.png',
          pageCount: 1,
          pages: [{ locator: 'Slide 1', text: 'Metformin inhibits hepatic gluconeogenesis.' }],
        }),
      });

    const result = await extractTextFromSlideImage(
      { name: 'lecture-slide.png', mimeType: 'image/png', uri: 'file:///slide.png' },
      {
        serviceUrl: 'https://ing.barion.example',
        requireConsent: async () => undefined,
        accessTokenProvider: tokenProvider,
        fetchImplementation: fetchMock as unknown as typeof fetch,
      },
    );

    expect(tokenProvider).toHaveBeenNthCalledWith(1, false);
    expect(tokenProvider).toHaveBeenNthCalledWith(2, true);
    expect(result).toEqual({
      filename: 'lecture-slide.png',
      pageCount: 1,
      extractionMethod: 'ocr',
      pages: [{ locator: 'Slide 1', text: 'Metformin inhibits hepatic gluconeogenesis.' }],
    });
  });

  it('surfaces clean error when OCR engine is unavailable (503)', async () => {
    const fetchMock = jest.fn().mockResolvedValueOnce({
      status: 503,
      ok: false,
      json: async () => ({ detail: 'OCR engine is not available in this deployment.' }),
    });

    await expect(extractTextFromSlideImage(
      { name: 'slide.webp', mimeType: 'image/webp', uri: 'file:///slide.webp' },
      {
        serviceUrl: 'https://ing.barion.example',
        requireConsent: async () => undefined,
        accessTokenProvider: async () => 'jwt-token',
        fetchImplementation: fetchMock as unknown as typeof fetch,
      },
    )).rejects.toThrow('OCR engine is not available');
  });
});
