import { requireCloudTransmission } from '@/privacy/preferences';
import { createSupabaseAccessTokenProvider } from '@/auth/sessionProvider';
import { SourceActionRequiredError } from '@/ingestion/types';

export function resolveIngestionServiceUrl(value: string | undefined): string {
  if (!value) throw new SourceActionRequiredError('Mobile PDF extraction is not configured. Use Barion Web or configure the extraction service.');
  try {
    const url = new URL(value);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))) throw new Error('Invalid service URL');
    return url.toString().replace(/\/$/, '');
  } catch {
    throw new SourceActionRequiredError('PDF extraction requires an HTTPS service or local loopback connection. Check the service address.');
  }
}

/** The local extraction service permits loopback; deployed services use user JWTs. */
export async function requestPdfExtraction(serviceUrl: string, form: FormData, signal: AbortSignal): Promise<Response> {
  await requireCloudTransmission('native-extraction');
  const accessTokenProvider = createSupabaseAccessTokenProvider();
  const send = async (token: string | null) => {
    await requireCloudTransmission('native-extraction');
    return fetch(`${serviceUrl}/v1/extract`, {
    body: form,
    method: 'POST',
    signal,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  };
  let response = await send(await accessTokenProvider(false));
  if (response.status === 401) {
    await response.body?.cancel();
    const refreshed = await accessTokenProvider(true);
    if (!refreshed) throw new SourceActionRequiredError('Sign in again to extract PDFs with this service.');
    response = await send(refreshed);
    if (response.status === 401) throw new SourceActionRequiredError('Your session cannot access PDF extraction. Sign in again.');
  }
  return response;
}
