/// <reference types="node" />
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type * as SQLite from 'expo-sqlite';

let mockDatabase: ReturnType<typeof createInMemoryDb>;
let mockSequence = 0;

const mockDiscardPersistedSource = jest.fn(async (_uri: string) => true);
const mockStorageKind = jest.fn((uri: string) => (
  uri.startsWith('file:///app-docs/') ? 'device' : uri.startsWith('browser-source://') ? 'browser' : 'external'
));
const mockReconcileReminders = jest.fn(async () => 'disabled' as const);
const mockWaitForGenerationIdle = jest.fn(async () => undefined);
const mockRestoreSession = jest.fn(async () => null);

jest.mock('expo-sqlite', () => ({ openDatabaseAsync: jest.fn(async () => mockDatabase) }));
jest.mock('@/storage/seed', () => ({ seedDatabaseIfNeeded: jest.fn(async () => undefined) }));
jest.mock('@/storage/files', () => ({
  discardPersistedSource: (uri: string) => mockDiscardPersistedSource(uri),
  sourceFileStorageKind: (uri: string) => mockStorageKind(uri),
}));
jest.mock('@/notifications/studyReminders', () => ({
  reconcileStudyReminders: () => mockReconcileReminders(),
}));
jest.mock('@/storage/repositories/generationRepository', () => ({
  waitForGenerationIdle: () => mockWaitForGenerationIdle(),
}));
jest.mock('@/auth/sessionProvider', () => ({
  restoreSession: () => mockRestoreSession(),
}));
jest.mock('@/domain/ids', () => ({
  createId: (prefix: string) => `${prefix}-${++mockSequence}`,
  nowIso: () => '2026-03-01T09:00:00.000Z',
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
      const result = sqlite.prepare(sql).run(...params(args));
      return { ...result, changes: Number(result.changes) };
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

describe('clearLocalLearningData', () => {
  beforeEach(() => {
    jest.resetModules();
    mockSequence = 0;
    mockDiscardPersistedSource.mockReset().mockResolvedValue(true);
    mockStorageKind.mockClear();
    mockReconcileReminders.mockReset().mockResolvedValue('disabled');
    mockWaitForGenerationIdle.mockReset().mockResolvedValue(undefined);
    mockRestoreSession.mockReset().mockResolvedValue(null);
    mockDatabase = createInMemoryDb();
  });

  afterEach(() => {
    mockDatabase.sqlite.close();
  });

  it('clears tables, disables cloud sharing, skips external/seed URIs cleanly, and prevents auto-reseeding', async () => {
    const database = jest.requireActual<typeof import('@/storage/database')>('@/storage/database');
    await database.initializeDatabase();

    await mockDatabase.execAsync(`
      INSERT INTO decks (id, title, description, color, icon, created_at, updated_at)
      VALUES ('deck-1', 'Cardiology', '', '#000000', 'book', '2026-01-01', '2026-01-01');
      INSERT INTO sources (id, title, filename, mime_type, sha256, local_uri, size_bytes, status, default_deck_id, created_at)
      VALUES
        ('src-seed', 'Demo', 'demo.txt', 'text/plain', 'sha-seed', 'seed://barion-demo-notes.txt', 100, 'ready', 'deck-1', '2026-01-01'),
        ('src-backup', 'Restored', 'restored.txt', 'text/plain', 'sha-bak', 'backup://source/src-backup', 100, 'ready', 'deck-1', '2026-01-01'),
        ('src-owned', 'Owned', 'owned.pdf', 'application/pdf', 'sha-own', 'file:///app-docs/medstudy-sources/src-owned-owned.pdf', 100, 'ready', 'deck-1', '2026-01-01');
      INSERT INTO bari_conversations (id, context_type, context_id, title, created_at, updated_at)
      VALUES ('conv-1', 'general', NULL, 'Chat', '2026-01-01', '2026-01-01');
      INSERT INTO sync_operations (id, entity_type, entity_id, operation, payload_json, status, created_at)
      VALUES ('sync-1', 'source', 'src-owned', 'create', '{}', 'local-only', '2026-01-01');
      INSERT INTO workspace_preferences (key, value)
      VALUES ('cloud-transmission-v1', '{"aiEnabled":true,"nativeExtractionEnabled":true,"authorizedSubject":null}');
    `);

    const { clearLocalLearningData } = jest.requireActual<typeof import('@/privacy/dataControls')>('@/privacy/dataControls');
    const result = await clearLocalLearningData();

    expect(result.warnings).toEqual([]);
    expect(mockWaitForGenerationIdle).toHaveBeenCalledTimes(1);
    expect(mockReconcileReminders).toHaveBeenCalledTimes(1);
    expect(mockDiscardPersistedSource).toHaveBeenCalledTimes(1);
    expect(mockDiscardPersistedSource).toHaveBeenCalledWith('file:///app-docs/medstudy-sources/src-owned-owned.pdf');

    expect(mockDatabase.sqlite.prepare('SELECT COUNT(*) AS c FROM decks').get()).toEqual({ c: 0 });
    expect(mockDatabase.sqlite.prepare('SELECT COUNT(*) AS c FROM sources').get()).toEqual({ c: 0 });
    expect(mockDatabase.sqlite.prepare('SELECT COUNT(*) AS c FROM bari_conversations').get()).toEqual({ c: 0 });
    expect(mockDatabase.sqlite.prepare('SELECT COUNT(*) AS c FROM sync_operations').get()).toEqual({ c: 0 });
    expect(mockDatabase.sqlite.prepare("SELECT id FROM study_profiles WHERE id = 'default'").get()).toEqual({ id: 'default' });

    const { getCloudPreferences } = jest.requireActual<typeof import('@/privacy/preferences')>('@/privacy/preferences');
    expect(await getCloudPreferences()).toEqual({
      aiEnabled: false,
      nativeExtractionEnabled: false,
      cloudSyncEnabled: false,
      authorizedSubject: null,
    });

    const erasedPref = mockDatabase.sqlite.prepare("SELECT value FROM workspace_preferences WHERE key = 'library-erased'").get() as { value: string };
    expect(erasedPref.value).toBe('true');

    // Subsequent seeding respects the erased marker and does not repopulate demo cards.
    const { seedDatabaseIfNeeded } = jest.requireActual<typeof import('@/storage/seed')>('@/storage/seed');
    await seedDatabaseIfNeeded(mockDatabase as unknown as SQLite.SQLiteDatabase);
    expect(mockDatabase.sqlite.prepare('SELECT COUNT(*) AS c FROM decks').get()).toEqual({ c: 0 });
  });

  it('warns when an app-owned document copy fails to delete after commit', async () => {
    const database = jest.requireActual<typeof import('@/storage/database')>('@/storage/database');
    await database.initializeDatabase();

    await mockDatabase.execAsync(`
      INSERT INTO decks (id, title, description, color, icon, created_at, updated_at)
      VALUES ('deck-1', 'Cardiology', '', '#000000', 'book', '2026-01-01', '2026-01-01');
      INSERT INTO sources (id, title, filename, mime_type, sha256, local_uri, size_bytes, status, default_deck_id, created_at)
      VALUES ('src-owned', 'Owned', 'owned.pdf', 'application/pdf', 'sha-own', 'file:///app-docs/medstudy-sources/src-owned-owned.pdf', 100, 'ready', 'deck-1', '2026-01-01');
    `);
    mockDiscardPersistedSource.mockResolvedValueOnce(false);

    const { clearLocalLearningData } = jest.requireActual<typeof import('@/privacy/dataControls')>('@/privacy/dataControls');
    const result = await clearLocalLearningData();

    expect(result.warnings).toEqual(['An app-owned document copy could not be removed.']);
  });
});
