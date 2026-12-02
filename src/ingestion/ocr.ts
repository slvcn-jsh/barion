import { createSupabaseAccessTokenProvider } from '@/auth/sessionProvider';
import { resolveIngestionServiceUrl } from '@/ingestion/service';
import { SourceActionRequiredError, type ExtractedPage } from '@/ingestion/types';
import { requireCloudTransmission } from '@/privacy/preferences';

export const MAX_SLIDE_IMAGE_BYTES = 15 * 1024 * 1024;
const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const ALLOWED_IMAGE_EXT_RE = /\.(png|jpe?g|webp)$/i;

export type SlideImageOcrInput = {
  uri?: string;
  name: string;
  mimeType?: string;
  sizeBytes?: number;
  file?: Blob;
};

export type SlideImageOcrResult = {
  filename: string;
  pageCount: number;
  extractionMethod: 'ocr';
  pages: ExtractedPage[];
};

export type SlideImageOcrOptions = {
  serviceUrl?: string;
  fetchImplementation?: typeof fetch;
  accessTokenProvider?: (forceRefresh?: boolean) => Promise<string | null>;
  requireConsent?: () => Promise<void>;
  timeoutMs?: number;
};

/** Upload an authorized lecture slide image to the bounded ingestion OCR endpoint. */
export async function extractTextFromSlideImage(
  input: SlideImageOcrInput,
  options: SlideImageOcrOptions = {},
): Promise<SlideImageOcrResult> {
  const filename = input.name?.trim() || 'slide.png';
  const mime = input.mimeType?.trim().toLowerCase() || '';
  if (!ALLOWED_IMAGE_MIME_TYPES.has(mime) && !ALLOWED_IMAGE_EXT_RE.test(filename)) {
    throw new SourceActionRequiredError('Only PNG, JPEG, or WEBP slide images are supported for OCR.');
  }
  if (typeof input.sizeBytes === 'number' && input.sizeBytes > MAX_SLIDE_IMAGE_BYTES) {
    throw new SourceActionRequiredError('Slide images must be 15 MB or smaller before OCR upload.');
  }

  const baseUrl = resolveIngestionServiceUrl(
    options.serviceUrl ?? process.env.EXPO_PUBLIC_BARION_INGESTION_URL ?? process.env.EXPO_PUBLIC_BARION_AI_GATEWAY_URL,
  );
  const ensureConsent = options.requireConsent ?? (() => requireCloudTransmission('native-extraction'));
  const verifyConsent = async () => {
    try {
      await ensureConsent();
    } catch (error) {
      if (error instanceof SourceActionRequiredError) throw error;
      throw new SourceActionRequiredError(
        error instanceof Error && error.message ? error.message : 'Remote slide OCR is turned off in Privacy Controls.',
      );
    }
  };
  await verifyConsent();

  const form = new FormData();
  if (input.file) {
    form.append('file', input.file, filename);
  } else if (input.uri) {
    form.append('file', {
      name: filename,
      type: mime || 'image/png',
      uri: input.uri,
    } as unknown as Blob);
  } else {
    throw new SourceActionRequiredError('Selected slide image has no readable payload.');
  }

  const fetchImpl = options.fetchImplementation ?? fetch;
  const tokenProvider = options.accessTokenProvider ?? createSupabaseAccessTokenProvider();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 45_000);

  try {
    const send = async (token: string | null) => {
      await verifyConsent();
      return fetchImpl(`${baseUrl}/v1/extract-image`, {
        method: 'POST',
        body: form,
        signal: controller.signal,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
    };

    let response = await send(await tokenProvider(false));
    if (response.status === 401) {
      await response.body?.cancel?.();
      const refreshed = await tokenProvider(true);
      if (!refreshed) {
        throw new SourceActionRequiredError('Sign in again to run slide image OCR.');
      }
      response = await send(refreshed);
      if (response.status === 401) {
        throw new SourceActionRequiredError('Your session cannot access image OCR. Sign in again.');
      }
    }

    const body = await response.json().catch(() => ({})) as {
      detail?: string;
      filename?: string;
      pageCount?: number;
      pages?: ExtractedPage[];
    };

    if (!response.ok) {
      throw new SourceActionRequiredError(body.detail || `Slide OCR failed with HTTP ${response.status}.`);
    }
    if (!Array.isArray(body.pages) || body.pages.length === 0) {
      throw new SourceActionRequiredError('No readable text was extracted from this slide image.');
    }

    return {
      filename: body.filename || filename,
      pageCount: typeof body.pageCount === 'number' ? body.pageCount : body.pages.length,
      extractionMethod: 'ocr',
      pages: body.pages,
    };
  } catch (error) {
    if (error instanceof SourceActionRequiredError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new SourceActionRequiredError('Slide OCR timed out. Retry with a clearer cropped image.');
    }
    throw new SourceActionRequiredError('Barion could not reach the OCR extraction service.');
  } finally {
    clearTimeout(timer);
  }
}
