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

  it('falls back to EXPO_PUBLIC_BARION_AI_GATEWAY_URL when EXPO_PUBLIC_BARION_INGESTION_URL is unset', async () => {
    const prevIng = process.env.EXPO_PUBLIC_BARION_INGESTION_URL;
    const prevGw = process.env.EXPO_PUBLIC_BARION_AI_GATEWAY_URL;
    delete process.env.EXPO_PUBLIC_BARION_INGESTION_URL;
    process.env.EXPO_PUBLIC_BARION_AI_GATEWAY_URL = 'https://barion.onrender.com/';
    try {
      const fetchMock = jest.fn().mockResolvedValueOnce({
        status: 200,
        ok: true,
        json: async () => ({
          filename: 'slide.png',
          pageCount: 1,
          pages: [{ locator: 'Slide 1', text: 'Furosemide inhibits NKCC2 cotransporter.' }],
        }),
      });

      const res = await extractTextFromSlideImage(
        { name: 'slide.png', mimeType: 'image/png', uri: 'file:///slide.png' },
        {
          requireConsent: async () => undefined,
          accessTokenProvider: async () => 'jwt-token',
          fetchImplementation: fetchMock as unknown as typeof fetch,
        },
      );

      expect(fetchMock).toHaveBeenCalledWith(
        'https://barion.onrender.com/v1/extract-image',
        expect.objectContaining({ method: 'POST' }),
      );
      expect(res.pages[0].locator).toBe('Slide 1');
    } finally {
      if (prevIng === undefined) delete process.env.EXPO_PUBLIC_BARION_INGESTION_URL;
      else process.env.EXPO_PUBLIC_BARION_INGESTION_URL = prevIng;
      if (prevGw === undefined) delete process.env.EXPO_PUBLIC_BARION_AI_GATEWAY_URL;
      else process.env.EXPO_PUBLIC_BARION_AI_GATEWAY_URL = prevGw;
    }
  });
});
