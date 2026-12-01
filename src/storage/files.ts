import * as Crypto from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

type PersistableAsset = {
  name: string;
  uri: string;
  mimeType?: string | null;
  size?: number | null;
  file?: Blob | null;
};

type BrowserSource = { id: string; bytes: ArrayBuffer; sha256: string };
const BROWSER_SOURCE_PREFIX = 'browser-source://';
const MAX_SOURCE_BYTES = 30 * 1024 * 1024;

export function sourceFileStorageKind(uri: string): 'browser' | 'device' | 'external' {
  if (browserSourceId(uri)) return 'browser';
  return isAppOwnedSourceUri(uri) ? 'device' : 'external';
}

/** A successful result always identifies actual bytes, never picker metadata. */
export async function persistImportedSource(sourceId: string, asset: PersistableAsset) {
  if (!/^[A-Za-z0-9_-]+$/.test(sourceId)) throw new Error('Source identity is invalid.');
  if (Platform.OS === 'web') {
    let bytes: ArrayBuffer;
    try {
      if (asset.file) bytes = await asset.file.arrayBuffer();
      else if (browserSourceId(asset.uri)) bytes = await readPersistedSourceBytes(asset.uri);
      else {
        const response = await fetch(asset.uri);
        if (!response.ok) throw new Error('Source bytes are unavailable.');
        bytes = await response.arrayBuffer();
      }
      assertSourceSize(bytes.byteLength);
    } catch {
      throw new Error('The original file could not be read. Select it again; no source was imported.');
    }
    const sha256 = await hashBytes(bytes);
    try {
      await browserStore('readwrite', (store) => store.put({ id: sourceId, bytes, sha256 } satisfies BrowserSource));
    } catch {
      throw new Error('The browser could not save the original file. Check site storage space and permissions, then import again.');
    }
    return { localUri: `${BROWSER_SOURCE_PREFIX}${sourceId}`, sha256, sizeBytes: bytes.byteLength, storageKind: 'browser' as const };
  }

  const directory = new Directory(Paths.document, 'medstudy-sources');
  const destination = new File(directory, `${sourceId}-${sanitizeFilename(asset.name)}`);
  try {
    const source = new File(asset.uri);
    if (!source.exists) throw new Error('Source file is no longer accessible.');
    assertSourceSize(source.size);
    const sha256 = await hashFile(source);
    directory.create({ idempotent: true, intermediates: true });
    await source.copy(destination, { overwrite: true });
    if (!destination.exists || await hashFile(destination) !== sha256) throw new Error('Source copy did not verify.');
    return { localUri: destination.uri, sha256, sizeBytes: destination.size, storageKind: 'device' as const };
  } catch {
    await discardPersistedSource(destination.uri);
    throw new Error('The original file could not be saved safely on this device. Check storage space and select the file again.');
  }
}

/** Cleanup may remove only bytes owned by Barion, never the user's picked file. */
export async function discardPersistedSource(localUri: string): Promise<boolean> {
  try {
    const id = browserSourceId(localUri);
    if (id) {
      await browserStore('readwrite', (store) => store.delete(id));
      return true;
    }
    if (Platform.OS === 'web' || !isAppOwnedSourceUri(localUri)) return false;
    const file = new File(localUri);
    if (file.exists) file.delete();
    return true;
  } catch {
    // A failed cleanup can leave an owned orphan; never delete an external URI.
    return false;
  }
}

export async function isPersistedSourceAvailable(localUri: string, sha256: string): Promise<boolean> {
  try {
    const bytes = browserSourceId(localUri)
      ? await readPersistedSourceBytes(localUri)
      : isAppOwnedSourceUri(localUri) ? await new File(localUri).arrayBuffer() : null;
    return !!bytes && await hashBytes(bytes) === sha256;
  } catch { return false; }
}

export async function readPersistedSourceBytes(localUri: string): Promise<ArrayBuffer> {
  const id = browserSourceId(localUri);
  if (!id) throw new Error('This URI does not identify a saved browser source.');
  const stored = await browserStore<BrowserSource | undefined>('readonly', (store) => store.get(id));
  if (!stored?.bytes || !stored.sha256 || await hashBytes(stored.bytes) !== stored.sha256) {
    throw new Error('This saved original file is missing or damaged. Import the original file again to relink it.');
  }
  return stored.bytes;
}

function browserSourceId(uri: string): string | null {
  return /^browser-source:\/\/([A-Za-z0-9_-]+)$/.exec(uri)?.[1] ?? null;
}

function isAppOwnedSourceUri(uri: string): boolean {
  if (Platform.OS === 'web') return false;
  try {
    const root = new URL(new Directory(Paths.document, 'medstudy-sources').uri);
    const candidate = new URL(uri);
    if (candidate.protocol !== 'file:' || root.protocol !== 'file:' || candidate.host !== root.host || candidate.search || candidate.hash) return false;
    const prefix = decodeURIComponent(root.pathname).replace(/\/$/, '') + '/';
    const path = decodeURIComponent(candidate.pathname);
    if (!path.startsWith(prefix)) return false;
    return /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(path.slice(prefix.length));
  } catch { return false; }
}

async function browserStore<T = unknown>(mode: IDBTransactionMode, request: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  if (!globalThis.indexedDB) throw new Error('Browser source storage is unavailable.');
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const opened = globalThis.indexedDB.open('barion-source-files', 1);
    opened.onupgradeneeded = () => opened.result.createObjectStore('files', { keyPath: 'id' });
    opened.onsuccess = () => resolve(opened.result);
    opened.onerror = () => reject(opened.error ?? new Error('Browser source storage could not open.'));
    opened.onblocked = () => reject(new Error('Close other Barion tabs before importing.'));
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction('files', mode);
      const pending = request(transaction.objectStore('files'));
      transaction.oncomplete = () => resolve(pending.result);
      transaction.onerror = () => reject(transaction.error ?? pending.error ?? new Error('Source storage failed.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Source storage was interrupted.'));
    });
  } finally { database.close(); }
}

async function hashFile(file: File) {
  return hashBytes(await file.arrayBuffer());
}

async function hashBytes(bytes: ArrayBuffer) {
  const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes);
  return Array.from(new Uint8Array(digest)).map((value) => value.toString(16).padStart(2, '0')).join('');
}

function assertSourceSize(size: number) {
  if (!Number.isFinite(size) || size < 0 || size > MAX_SOURCE_BYTES) throw new Error('Source file exceeds the 30 MB limit.');
}

function sanitizeFilename(name: string) {
  return name.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'source-file';
}
