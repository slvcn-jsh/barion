import { extractTextFromSlideImage } from '@/ingestion/ocr';
import { readSourceAsset } from '@/ingestion/readSource.web';
import { SourceActionRequiredError } from '@/ingestion/types';

jest.mock('@/ingestion/ocr', () => ({
  extractTextFromSlideImage: jest.fn(),
}));

jest.mock('@/storage/files', () => ({
  readPersistedSourceBytes: jest.fn(),
}));

const mockedExtractImage = extractTextFromSlideImage as jest.MockedFunction<typeof extractTextFromSlideImage>;

describe('readSourceAsset (web slide image OCR)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('routes PNG/WEBP slide images through extractTextFromSlideImage and returns extracted pages', async () => {
    mockedExtractImage.mockResolvedValue({
      filename: 'renal-slide.webp',
      pageCount: 1,
      extractionMethod: 'ocr',
      pages: [{ locator: 'Slide 1', text: 'Loop diuretics inhibit NKCC2 in the thick ascending limb.' }],
    });

    const blob = new Blob([new Uint8Array([0x52, 0x49, 0x46, 0x46])], { type: 'image/webp' });
    const pages = await readSourceAsset({
      name: 'renal-slide.webp',
      mimeType: undefined,
      size: blob.size,
      uri: 'file:///renal-slide.webp',
      file: blob,
    });

    expect(mockedExtractImage).toHaveBeenCalledWith(expect.objectContaining({
      name: 'renal-slide.webp',
      mimeType: 'image/webp',
      sizeBytes: blob.size,
      file: blob,
    }));
    expect(pages).toEqual([
      { locator: 'Slide 1', text: 'Loop diuretics inhibit NKCC2 in the thick ascending limb.' },
    ]);
  });

  it('rejects unsupported non-document file types without invoking image OCR', async () => {
    const blob = new Blob([new Uint8Array([0x00, 0x01, 0x02])], { type: 'application/octet-stream' });

    await expect(readSourceAsset({
      name: 'binary.exe',
      mimeType: 'application/octet-stream',
      size: blob.size,
      uri: 'file:///binary.exe',
      file: blob,
    })).rejects.toThrow(SourceActionRequiredError);

    expect(mockedExtractImage).not.toHaveBeenCalled();
  });
});
