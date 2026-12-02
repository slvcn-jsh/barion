import {
  CLOUD_SYNC_TABLE,
  MAX_CLOUD_SYNC_BYTES,
  pullAndMergeCloudSyncSnapshot,
  pushCloudSyncSnapshot,
  syncCloudLibrary,
  type CloudSyncDeps,
} from '@/sync/cloudSync';

jest.mock('react-native', () => ({ Platform: { OS: 'web' } }));
jest.mock('@/privacy/preferences', () => ({ requireCloudTransmission: jest.fn() }));
jest.mock('@/auth/sessionProvider', () => ({ restoreSession: jest.fn() }));
jest.mock('@/auth/supabaseClient', () => ({ getSupabaseClient: jest.fn() }));
jest.mock('@/storage/backup', () => ({
  createBarionBackup: jest.fn(),
  inspectBarionBackup: jest.fn(),
  restoreBarionBackup: jest.fn(),
}));
jest.mock('@/storage/database', () => ({ getDatabase: jest.fn() }));

function makeEnvelope(checksumValue: string, serializedOverride?: string) {
  const envelope = {
    format: 'barion-learning-backup' as const,
    formatVersion: 5 as const,
    checksum: {
      algorithm: 'SHA-256' as const,
      value: checksumValue,
    },
    payload: {
      app: 'barion' as const,
      schemaVersion: 29,
      exportedAt: '2026-12-02T00:00:00.000Z',
      includesSourceFiles: false as const,
      tables: {},
    },
  };
  return {
    filename: 'barion-backup.json',
    serialized: serializedOverride ?? JSON.stringify(envelope),
    summary: { courseCount: 0, folderCount: 0, deckCount: 1, sourceCount: 1, cardCount: 5, reviewCount: 2, testCount: 0, totalRows: 10 },
    exportedAt: envelope.payload.exportedAt,
    envelope,
  };
}

function makeSupabaseMock(initialRow: unknown = null) {
  const upsert = jest.fn(async () => ({ error: null }));
  const maybeSingle = jest.fn(async () => ({ data: initialRow, error: null }));
  const eq = jest.fn(() => ({ maybeSingle }));
  const select = jest.fn(() => ({ eq }));
  const from = jest.fn(() => ({ upsert, select }));
  return { client: { from } as unknown as ReturnType<NonNullable<CloudSyncDeps['getClient']>>, upsert, maybeSingle, from };
}

describe('cloudSync', () => {
  it('makes zero Supabase calls when cloud sync consent is off or user is signed out', async () => {
    const { client, from } = makeSupabaseMock();

    await expect(pushCloudSyncSnapshot({
      requireConsent: async () => { throw new Error('Cloud sync is off'); },
      getClient: () => client,
      getSession: async () => ({ user: { id: 'user-1' } } as never),
    })).rejects.toThrow('Cloud sync is off');

    await expect(pullAndMergeCloudSyncSnapshot({
      requireConsent: async () => undefined,
      getClient: () => client,
      getSession: async () => null,
    })).rejects.toThrow('Sign in');

    expect(from).not.toHaveBeenCalled();
  });

  it('rejects oversized backup snapshots before uploading', async () => {
    const { client, upsert } = makeSupabaseMock();
    const oversized = 'x'.repeat(MAX_CLOUD_SYNC_BYTES + 10);

    await expect(pushCloudSyncSnapshot({
      requireConsent: async () => undefined,
      getClient: () => client,
      getSession: async () => ({ user: { id: 'user-1' } } as never),
      createBackup: async () => makeEnvelope('sha-big', oversized) as never,
      saveMeta: async () => undefined,
    })).rejects.toThrow('10 MB');

    expect(upsert).not.toHaveBeenCalled();
  });

  it('pushes checksummed snapshot to user row and records metadata', async () => {
    const { client, upsert, from } = makeSupabaseMock();
    const saveMeta = jest.fn(async () => undefined);
    const { filename, serialized, summary, exportedAt } = makeEnvelope('chk-1');

    const result = await pushCloudSyncSnapshot({
      requireConsent: async () => undefined,
      getClient: () => client,
      getSession: async () => ({ user: { id: 'user-1' } } as never),
      createBackup: async () => ({ filename, serialized, summary, exportedAt }) as never,
      saveMeta,
      now: () => '2026-12-02T05:00:00.000Z',
      deviceLabel: 'web',
    });

    expect(from).toHaveBeenCalledWith(CLOUD_SYNC_TABLE);
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: 'user-1',
        backup_version: 5,
        checksum_sha256: 'chk-1',
        device_label: 'web',
      }),
      { onConflict: 'user_id' },
    );
    expect(saveMeta).toHaveBeenCalledWith({ lastSyncedAt: '2026-12-02T05:00:00.000Z', lastChecksum: 'chk-1' });
    expect(result).toEqual({
      direction: 'push',
      pulledCount: 0,
      pushed: true,
      checksum: 'chk-1',
      syncedAt: '2026-12-02T05:00:00.000Z',
    });
  });

  it('validates checksum and non-destructively merges remote snapshot on pull', async () => {
    const remoteEnvelope = makeEnvelope('chk-remote').envelope;
    const { client } = makeSupabaseMock({
      backup_version: 5,
      checksum_sha256: 'chk-remote',
      payload_json: remoteEnvelope,
    });
    const inspectBackup = jest.fn(async () => ({ envelope: remoteEnvelope, summary: makeEnvelope('chk-remote').summary }));
    const restoreBackup = jest.fn(async () => ({ insertedCount: 4, skippedCount: 1, summary: makeEnvelope('chk-remote').summary }));
    const saveMeta = jest.fn(async () => undefined);

    const result = await pullAndMergeCloudSyncSnapshot({
      requireConsent: async () => undefined,
      getClient: () => client,
      getSession: async () => ({ user: { id: 'user-1' } } as never),
      inspectBackup: inspectBackup as never,
      restoreBackup: restoreBackup as never,
      saveMeta,
      now: () => '2026-12-02T05:05:00.000Z',
    });

    expect(restoreBackup).toHaveBeenCalledWith(expect.any(String));
    expect(result).toEqual({
      direction: 'pull',
      pulledCount: 4,
      pushed: false,
      checksum: 'chk-remote',
      syncedAt: '2026-12-02T05:05:00.000Z',
    });
  });

  it('syncs two devices by pulling differing remote checksum then pushing merged snapshot', async () => {
    const remoteEnvelope = makeEnvelope('chk-remote-2').envelope;
    const { client, upsert } = makeSupabaseMock({
      backup_version: 5,
      checksum_sha256: 'chk-remote-2',
      payload_json: remoteEnvelope,
    });
    const mergedBackup = makeEnvelope('chk-merged-3');

    const result = await syncCloudLibrary({
      requireConsent: async () => undefined,
      getClient: () => client,
      getSession: async () => ({ user: { id: 'user-1' } } as never),
      getMeta: async () => ({ lastSyncedAt: null, lastChecksum: 'chk-old' }),
      inspectBackup: async () => ({ envelope: remoteEnvelope, summary: mergedBackup.summary }) as never,
      restoreBackup: async () => ({ insertedCount: 3, skippedCount: 0, summary: mergedBackup.summary }) as never,
      createBackup: async () => mergedBackup as never,
      saveMeta: async () => undefined,
      now: () => '2026-12-02T05:10:00.000Z',
    });

    expect(upsert).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      direction: 'sync',
      pulledCount: 3,
      pushed: true,
      checksum: 'chk-merged-3',
      syncedAt: '2026-12-02T05:10:00.000Z',
    });
  });

  it('skips full snapshot download and skips upsert when local and remote checksums already match', async () => {
    const upsert = jest.fn(async () => ({ error: null }));
    const selects: string[] = [];
    const maybeSingle = jest.fn(async () => ({
      data: { checksum_sha256: 'chk-same', updated_at: '2026-12-02T05:00:00.000Z' },
      error: null,
    }));
    const eq = jest.fn(() => ({ maybeSingle }));
    const select = jest.fn((columns: string) => {
      selects.push(columns);
      return { eq };
    });
    const from = jest.fn(() => ({ upsert, select }));
    const client = { from } as unknown as ReturnType<NonNullable<CloudSyncDeps['getClient']>>;
    const unchangedBackup = makeEnvelope('chk-same');
    const restoreBackup = jest.fn(async () => ({ insertedCount: 0, skippedCount: 1, summary: unchangedBackup.summary }));
    const saveMeta = jest.fn(async () => undefined);

    const result = await syncCloudLibrary({
      requireConsent: async () => undefined,
      getClient: () => client,
      getSession: async () => ({ user: { id: 'user-1' } } as never),
      getMeta: async () => ({ lastSyncedAt: '2026-12-02T05:00:00.000Z', lastChecksum: 'chk-same' }),
      restoreBackup: restoreBackup as never,
      createBackup: async () => unchangedBackup as never,
      saveMeta,
      now: () => '2026-12-02T06:00:00.000Z',
    });

    expect(selects).toEqual(['checksum_sha256, updated_at']);
    expect(restoreBackup).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
    expect(result).toEqual({
      direction: 'sync',
      pulledCount: 0,
      pushed: false,
      checksum: 'chk-same',
      syncedAt: '2026-12-02T06:00:00.000Z',
    });
  });
});
