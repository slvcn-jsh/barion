import { File } from 'expo-file-system';
import { extractTextFromSlideImage } from './ocr';
import { requestPdfExtraction, resolveIngestionServiceUrl } from './service';

import { SourceActionRequiredError, type ExtractedPage, type SourceAssetInput } from './types';

export async function readSourceAsset(asset: SourceAssetInput): Promise<ExtractedPage[]> {
  if (isPdf(asset)) {
    return extractPdfWithService(asset);
  }

  if (isSlideImage(asset)) {
    const ocr = await extractTextFromSlideImage({
      name: asset.name,
      mimeType: asset.mimeType || inferImageMime(asset.name),
      sizeBytes: asset.size ?? undefined,
      uri: asset.uri,
    });
    return ocr.pages;
  }

  if (!isPlainText(asset)) {
    throw new SourceActionRequiredError(
      'This file type is saved safely, but local extraction currently supports PDF, plain text, Markdown, and PNG/JPEG/WEBP slide images.',
    );
  }

  const source = new File(asset.uri);
  if (!source.exists) {
    throw new SourceActionRequiredError('The selected file is no longer available. Please import it again.');
  }

  const text = await source.text();
  return [{ locator: 'Document', text }];
}

async function extractPdfWithService(asset: SourceAssetInput) {
  const serviceUrl = resolveIngestionServiceUrl(process.env.EXPO_PUBLIC_BARION_INGESTION_URL);

  const form = new FormData();
  form.append('file', {
    name: asset.name,
    type: asset.mimeType || 'application/pdf',
    uri: asset.uri,
  } as unknown as Blob);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60_000);
  try {
    const response = await requestPdfExtraction(serviceUrl, form, controller.signal);
    const result = await response.json() as { detail?: string; pages?: ExtractedPage[] };
    if (!response.ok) {
      throw new SourceActionRequiredError(result.detail || 'The PDF extraction service could not read this file.');
    }
    if (!result.pages?.length) {
      throw new SourceActionRequiredError('No selectable text was returned for this PDF. It may need OCR.');
    }
    return result.pages;
  } catch (error) {
    if (error instanceof SourceActionRequiredError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new SourceActionRequiredError('PDF extraction timed out. Check the service connection and try again.');
    }
    throw new SourceActionRequiredError('Barion could not reach the configured PDF extraction service.');
  } finally {
    clearTimeout(timeout);
  }
}

function isPdf(asset: SourceAssetInput) {
  return asset.mimeType === 'application/pdf' || asset.name.toLowerCase().endsWith('.pdf');
}

function isSlideImage(asset: SourceAssetInput) {
  const mime = asset.mimeType?.toLowerCase() ?? '';
  return mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/webp' || /\.(png|jpe?g|webp)$/i.test(asset.name);
}

function inferImageMime(filename: string): 'image/png' | 'image/jpeg' | 'image/webp' {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  return 'image/png';
}

function isPlainText(asset: SourceAssetInput) {
  const name = asset.name.toLowerCase();
  return (
    asset.mimeType?.startsWith('text/') ||
    name.endsWith('.txt') ||
    name.endsWith('.md') ||
    name.endsWith('.markdown')
  );
}
