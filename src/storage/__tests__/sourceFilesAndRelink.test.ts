/// <reference types="node" />
import { createHash } from 'node:crypto';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type * as SQLite from 'expo-sqlite';

const mockDocRoot = 'file:///app-docs';
const mockDeletedUris: string[] = [];
const mockFiles = new Map<string, Uint8Array>();
let mockCopyShouldFail = false;
let mockCopyCorruptBytes = false;
let mockSequence = 0;

function sha256Hex(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

function mockJoinUri(base: string, segment: string) {
  return `${base.replace(/\/$/, '')}/${segment.replace(/^\//, '')}`;
}

jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));

jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  digest: jest.fn(async (_alg: string, bytes: ArrayBuffer) => {
    const { createHash: nodeCreateHash } = jest.requireActual<typeof import('node:crypto')>('node:crypto');
    const hash = nodeCreateHash('sha256').update(Buffer.from(bytes)).digest();
    return hash.buffer.slice(hash.byteOffset, hash.byteOffset + hash.byteLength);
  }),
}));

jest.mock('expo-file-system', () => {
  class MockDirectory {
    uri: string;
    constructor(parent: { uri: string } | string, name?: string) {
      const base = typeof parent === 'string' ? parent : parent.uri;
      this.uri = name ? mockJoinUri(base, name) : base;
    }
    create() {}
  }

  class MockFile {
    uri: string;
    constructor(parent: { uri: string } | string, name?: string) {
      const base = typeof parent === 'string' ? parent : parent.uri;
      this.uri = name ? mockJoinUri(base, name) : base;
    }
    get exists() {
      return mockFiles.has(this.uri);
    }
    get size() {
      return mockFiles.get(this.uri)?.byteLength ?? 0;
    }
    async arrayBuffer() {
      const data = mockFiles.get(this.uri);
      if (!data) throw new Error('File not found');
      return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    }
    async copy(destination: MockFile) {
      if (mockCopyShouldFail) throw new Error('Simulated native copy failure');
      const data = mockFiles.get(this.uri);
      if (!data) throw new Error('Missing source');
      mockFiles.set(destination.uri, mockCopyCorruptBytes ? new Uint8Array([0, 1, 2]) : new Uint8Array(data));
    }
    delete() {
      mockDeletedUris.push(this.uri);
      mockFiles.delete(this.uri);
    }
  }

  return {
    Directory: MockDirectory,
    File: MockFile,
    Paths: { document: mockDocRoot, cache: 'file:///app-cache' },
  };
});

jest.mock('expo-document-picker', () => ({
  getDocumentAsync: jest.fn(),
}));

const mockGenerateLocalFirst = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock('@/ingestion/readSource', () => ({ readSourceAsset: jest.fn() }));
jest.mock('@/ingestion/segmenter', () => ({ segmentExtractedPages: jest.fn() }));
jest.mock('@/ingestion/studyGuide', () => ({ createStudyGuide: jest.fn() }));
jest.mock('@/storage/repositories/generationRepository', () => ({
  generateLocalFirstStudySetForSource: (...args: unknown[]) => mockGenerateLocalFirst(...args),
}));

let mockDatabase: ReturnType<typeof createInMemoryDb>;
jest.mock('expo-sqlite', () => ({ openDatabaseAsync: jest.fn(async () => mockDatabase) }));
jest.mock('@/storage/seed', () => ({ seedDatabaseIfNeeded: jest.fn(async () => undefined) }));
jest.mock('@/domain/ids', () => ({
  createId: (prefix: string) => `${prefix}-${++mockSequence}`,
  nowIso: () => '2026-02-01T10:00:00.000Z',
}));

function createInMemoryDb() {
  const sqlite = new DatabaseSync(':memory:');
  const params = (args: unknown[]): SQLInputValue[] => (Array.isArray(args[0]) ? args[0] : args) as SQLInputValue[];
  const db = {
    sqlite,
    execAsync: jest.fn(async (sql: string) => { sqlite.exec(sql); }),
    getFirstAsync: jest.fn(async (sql: string, ...args: unknown[]) =>
      sqlite.prepare(sql).get(...params(args)) ?? null),
    getAllAsync: jest.fn(async (sql: string, ...args: unknown[]) =>
      sqlite.prepare(sql).all(...params(args))),
    runAsync: jest.fn(async (sql: string, ...args: unknown[]) => {
      const res = sqlite.prepare(sql).run(...params(args));
      return { ...res, changes: Number(res.changes) };
    }),
    withTransactionAsync: async (task: () => Promise<void>) => tx(task),
    withExclusiveTransactionAsync: async (task: (txn: SQLite.SQLiteDatabase) => Promise<void>) =>
      tx(() => task(db as unknown as SQLite.SQLiteDatabase)),
  };
  async function tx(task: () => Promise<void>) {
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      await task();
      sqlite.exec('COMMIT');
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  }
  return db;
}

describe('source file ownership protection and relinking', () => {
  beforeEach(() => {
    jest.resetModules();
    mockDeletedUris.length = 0;
    mockFiles.clear();
    mockCopyShouldFail = false;
    mockCopyCorruptBytes = false;
    mockSequence = 0;
    mockGenerateLocalFirst.mockClear();
    mockDatabase = createInMemoryDb();
  });

  afterEach(() => {
    mockDatabase.sqlite.close();
  });

  it('distinguishes app-owned URIs and refuses to delete external or backup URIs', async () => {
    const { discardPersistedSource, sourceFileStorageKind } = jest.requireActual<typeof import('@/storage/files')>('@/storage/files');
    const ownedUri = `${mockDocRoot}/medstudy-sources/src-1-notes.pdf`;
    const externalFileUri = 'file:///external/picker/doc.pdf';
    const contentUri = 'content://com.android.providers.downloads/document/42';
    const backupUri = 'backup://source/src-1';

    mockFiles.set(ownedUri, new Uint8Array([1, 2, 3]));
    mockFiles.set(externalFileUri, new Uint8Array([4, 5, 6]));

    expect(sourceFileStorageKind(ownedUri)).toBe('device');
    expect(sourceFileStorageKind(externalFileUri)).toBe('external');
    expect(sourceFileStorageKind(contentUri)).toBe('external');
    expect(sourceFileStorageKind(backupUri)).toBe('external');

    await expect(discardPersistedSource(externalFileUri)).resolves.toBe(false);
    await expect(discardPersistedSource(contentUri)).resolves.toBe(false);
    await expect(discardPersistedSource(backupUri)).resolves.toBe(false);
    expect(mockDeletedUris).toEqual([]);
    expect(mockFiles.has(externalFileUri)).toBe(true);

    await expect(discardPersistedSource(ownedUri)).resolves.toBe(true);
    expect(mockDeletedUris).toEqual([ownedUri]);
    expect(mockFiles.has(ownedUri)).toBe(false);
  });

  it('never deletes the picker URI when native copy or copy verification fails', async () => {
    const { persistImportedSource } = jest.requireActual<typeof import('@/storage/files')>('@/storage/files');
    const pickerUri = 'file:///picker-cache/original-lecture.pdf';
    mockFiles.set(pickerUri, new Uint8Array([10, 20, 30, 40]));

    mockCopyShouldFail = true;
    await expect(persistImportedSource('src-fail-copy', { name: 'original-lecture.pdf', uri: pickerUri }))
      .rejects.toThrow('could not be saved safely');
    expect(mockDeletedUris).not.toContain(pickerUri);
    expect(mockFiles.has(pickerUri)).toBe(true);

    mockCopyShouldFail = false;
    mockCopyCorruptBytes = true;
    await expect(persistImportedSource('src-bad-hash', { name: 'original-lecture.pdf', uri: pickerUri }))
      .rejects.toThrow('could not be saved safely');
    expect(mockDeletedUris).not.toContain(pickerUri);
    expect(mockDeletedUris).toEqual([`${mockDocRoot}/medstudy-sources/src-bad-hash-original-lecture.pdf`]);
    expect(mockFiles.has(pickerUri)).toBe(true);
  });

  it('relinks a restored ready source on matching byte reimport without duplicating decks or altering review history', async () => {
    const database = jest.requireActual<typeof import('@/storage/database')>('@/storage/database');
    await database.initializeDatabase();

    const originalBytes = new TextEncoder().encode('Restored medical lecture notes.');
    const matchingSha = sha256Hex(originalBytes);

    await mockDatabase.execAsync(`
      INSERT INTO decks (id, title, description, color, icon, created_at, updated_at)
      VALUES ('deck-restored', 'Restored Deck', '', '#000000', 'book', '2026-01-01', '2026-01-01');
      INSERT INTO sources (id, title, filename, mime_type, sha256, local_uri, size_bytes, status, default_deck_id, created_at)
      VALUES ('src-restored', 'Restored Notes', 'notes.txt', 'text/plain', '${matchingSha}', 'backup://source/src-restored', ${originalBytes.byteLength}, 'ready', 'deck-restored', '2026-01-01');
      INSERT INTO notes (id, deck_id, title, body, created_at, updated_at)
      VALUES ('note-1', 'deck-restored', 'Note', '', '2026-01-01', '2026-01-01');
      INSERT INTO cards (id, deck_id, note_id, card_type, prompt, answer, status, created_at, updated_at)
      VALUES ('card-1', 'deck-restored', 'note-1', 'basic', 'Q', 'A', 'verified', '2026-01-01', '2026-01-01');
      INSERT INTO review_events (id, card_id, deck_id, reviewed_at, rating, response_time_ms, study_mode, scheduler_version)
      VALUES ('rev-1', 'card-1', 'deck-restored', '2026-01-02T00:00:00.000Z', 'good', 250, 'scheduled', '1.0');
    `);

    const pickerUri = 'file:///picker/relink-notes.txt';
    mockFiles.set(pickerUri, originalBytes);

    const DocumentPicker = jest.requireMock<typeof import('expo-document-picker')>('expo-document-picker');
    (DocumentPicker.getDocumentAsync as jest.Mock).mockResolvedValueOnce({
      canceled: false,
      assets: [{ name: 'notes.txt', uri: pickerUri, mimeType: 'text/plain', size: originalBytes.byteLength }],
    });

    const { importSourceFromPicker } = jest.requireActual<typeof import('@/storage/repositories/sourceRepository')>('@/storage/repositories/sourceRepository');
    const relinkResult = await importSourceFromPicker(['text']);

    expect(relinkResult).toEqual({ sourceId: 'src-restored', duplicate: true, relinked: true });
    expect(mockDatabase.sqlite.prepare('SELECT COUNT(*) AS count FROM decks').get()).toEqual({ count: 1 });
    expect(mockDatabase.sqlite.prepare('SELECT COUNT(*) AS count FROM sources').get()).toEqual({ count: 1 });
    expect(mockDatabase.sqlite.prepare('SELECT COUNT(*) AS count FROM review_events').get()).toEqual({ count: 1 });
    const updated = mockDatabase.sqlite.prepare('SELECT local_uri FROM sources WHERE id = ?').get('src-restored') as { local_uri: string };
    expect(updated.local_uri).toBe(`${mockDocRoot}/medstudy-sources/src-1-notes.txt`);
    expect(mockGenerateLocalFirst).not.toHaveBeenCalled();

    const differentBytes = new TextEncoder().encode('Updated medical lecture notes revision.');
    const otherPickerUri = 'file:///picker/new-notes.txt';
    mockFiles.set(otherPickerUri, differentBytes);
    (DocumentPicker.getDocumentAsync as jest.Mock).mockResolvedValueOnce({
      canceled: false,
      assets: [{ name: 'new-notes.txt', uri: otherPickerUri, mimeType: 'text/plain', size: differentBytes.byteLength }],
    });
    const newResult = await importSourceFromPicker(['text']);
    expect(newResult).toEqual({ sourceId: 'src-3', duplicate: false, relinked: false });
    expect(mockDatabase.sqlite.prepare('SELECT COUNT(*) AS count FROM sources').get()).toEqual({ count: 2 });
  });
});
