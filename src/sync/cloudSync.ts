import { Platform } from 'react-native';

import { restoreSession } from '@/auth/sessionProvider';
import { getSupabaseClient } from '@/auth/supabaseClient';
import type { BarionBackupEnvelope } from '@/backup/format';
import { requireCloudTransmission } from '@/privacy/preferences';
import { createBarionBackup, inspectBarionBackup, restoreBarionBackup } from '@/storage/backup';
import { getDatabase } from '@/storage/database';
import { runWriteTransaction } from '@/storage/repositories/shared';

export const MAX_CLOUD_SYNC_BYTES = 10 * 1024 * 1024;
export const CLOUD_SYNC_TABLE = 'barion_library_snapshots';
const CLOUD_SYNC_META_KEY = 'cloud-sync-meta-v1';

export type CloudSyncMeta = {
  lastSyncedAt: string | null;
  lastChecksum: string | null;
};

export type CloudSyncResult = {
  direction: 'push' | 'pull' | 'sync';
  pulledCount: number;
  pushed: boolean;
  checksum: string;
  syncedAt: string;
};

type RemoteSnapshotRow = {
  user_id?: string;
  backup_version: number;
  checksum_sha256: string;
  payload_json: unknown;
  device_label?: string | null;
  updated_at?: string | null;
};

export type CloudSyncDeps = {
  requireConsent?: () => Promise<void>;
  getSession?: () => ReturnType<typeof restoreSession>;
  getClient?: typeof getSupabaseClient;
  createBackup?: typeof createBarionBackup;
  inspectBackup?: typeof inspectBarionBackup;
  restoreBackup?: typeof restoreBarionBackup;
  getMeta?: () => Promise<CloudSyncMeta>;
  saveMeta?: (meta: CloudSyncMeta) => Promise<void>;
  now?: () => string;
  deviceLabel?: string;
};

export async function getCloudSyncMeta(): Promise<CloudSyncMeta> {
  const db = await getDatabase();
  const row = await db.getFirstAsync<{ value: string }>(
    'SELECT value FROM workspace_preferences WHERE key = ?',
    CLOUD_SYNC_META_KEY,
  );
  if (!row) return { lastSyncedAt: null, lastChecksum: null };
  try {
    const parsed = JSON.parse(row.value) as Partial<CloudSyncMeta>;
    return {
      lastSyncedAt: typeof parsed.lastSyncedAt === 'string' ? parsed.lastSyncedAt : null,
      lastChecksum: typeof parsed.lastChecksum === 'string' ? parsed.lastChecksum : null,
    };
  } catch {
    return { lastSyncedAt: null, lastChecksum: null };
  }
}

async function saveCloudSyncMeta(meta: CloudSyncMeta): Promise<void> {
  const db = await getDatabase();
  await runWriteTransaction(db, async (txn) => {
    await txn.runAsync(
      'INSERT INTO workspace_preferences (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      CLOUD_SYNC_META_KEY,
      JSON.stringify(meta),
    );
  });
}

async function resolveAuthorizedSyncContext(deps: CloudSyncDeps) {
  await (deps.requireConsent ?? (() => requireCloudTransmission('cloud-sync')))();
  const client = (deps.getClient ?? getSupabaseClient)();
  if (!client) {
    throw new Error('Cloud sync requires Supabase authentication configuration on this build.');
  }
  const session = await (deps.getSession ?? restoreSession)();
  if (!session?.user?.id) {
    throw new Error('Sign in with your Supabase account before syncing across devices.');
  }
  return { client, userId: session.user.id };
}

async function mergeRemoteSnapshotRow(
  row: RemoteSnapshotRow,
  deps: CloudSyncDeps,
): Promise<{ insertedCount: number; checksum: string }> {
  const serialized = typeof row.payload_json === 'string'
    ? row.payload_json
    : JSON.stringify(row.payload_json);
  const inspected = await (deps.inspectBackup ?? inspectBarionBackup)(serialized);
  const checksumValue = inspected.envelope.checksum?.value;
  if (!checksumValue || (row.checksum_sha256 && checksumValue !== row.checksum_sha256)) {
    throw new Error('Remote cloud snapshot checksum did not match its verified payload.');
  }
  const restored = await (deps.restoreBackup ?? restoreBarionBackup)(serialized);
  return { insertedCount: restored.insertedCount, checksum: checksumValue };
}

async function pushAuthorizedSnapshot(
  deps: CloudSyncDeps,
  client: NonNullable<ReturnType<typeof getSupabaseClient>>,
  userId: string,
  direction: 'push' | 'sync',
  pulledCount: number,
  remoteChecksum?: string | null,
): Promise<CloudSyncResult> {
  const backup = await (deps.createBackup ?? createBarionBackup)();
  if (backup.serialized.length > MAX_CLOUD_SYNC_BYTES) {
    throw new Error('Local learning backup exceeds the 10 MB cloud sync snapshot limit.');
  }
  const envelope = JSON.parse(backup.serialized) as Partial<BarionBackupEnvelope>;
  const checksumValue = envelope.checksum?.value;
  if (typeof checksumValue !== 'string' || typeof envelope.formatVersion !== 'number') {
    throw new Error('Prepared backup envelope is invalid for cloud sync.');
  }
  const syncedAt = (deps.now ?? (() => new Date().toISOString()))();
  if (direction === 'sync' && pulledCount === 0 && remoteChecksum && checksumValue === remoteChecksum) {
    await (deps.saveMeta ?? saveCloudSyncMeta)({
      lastSyncedAt: syncedAt,
      lastChecksum: checksumValue,
    });
    return {
      direction,
      pulledCount: 0,
      pushed: false,
      checksum: checksumValue,
      syncedAt,
    };
  }
  const { error } = await client
    .from(CLOUD_SYNC_TABLE)
    .upsert(
      {
        user_id: userId,
        backup_version: envelope.formatVersion,
        checksum_sha256: checksumValue,
        payload_json: envelope,
        device_label: deps.deviceLabel ?? Platform.OS,
        updated_at: syncedAt,
      },
      { onConflict: 'user_id' },
    );
  if (error) {
    throw new Error(error.message || 'Could not upload cloud sync snapshot.');
  }
  await (deps.saveMeta ?? saveCloudSyncMeta)({
    lastSyncedAt: syncedAt,
    lastChecksum: checksumValue,
  });
  return {
    direction,
    pulledCount,
    pushed: true,
    checksum: checksumValue,
    syncedAt,
  };
}

/** Upload verified portable backup snapshot to the authenticated user's Supabase row. */
export async function pushCloudSyncSnapshot(deps: CloudSyncDeps = {}): Promise<CloudSyncResult> {
  const { client, userId } = await resolveAuthorizedSyncContext(deps);
  return pushAuthorizedSnapshot(deps, client, userId, 'push', 0);
}

/** Fetch user's remote snapshot if present, validate checksum, and non-destructively merge into SQLite. */
export async function pullAndMergeCloudSyncSnapshot(deps: CloudSyncDeps = {}): Promise<CloudSyncResult> {
  const { client, userId } = await resolveAuthorizedSyncContext(deps);
  const { data, error } = await client
    .from(CLOUD_SYNC_TABLE)
    .select('backup_version, checksum_sha256, payload_json, updated_at')
    .eq('user_id', userId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message || 'Could not read cloud sync snapshot.');
  }

  const syncedAt = (deps.now ?? (() => new Date().toISOString()))();
  if (!data) {
    return {
      direction: 'pull',
      pulledCount: 0,
      pushed: false,
      checksum: '',
      syncedAt,
    };
  }

  const merged = await mergeRemoteSnapshotRow(data as RemoteSnapshotRow, deps);
  await (deps.saveMeta ?? saveCloudSyncMeta)({
    lastSyncedAt: syncedAt,
    lastChecksum: merged.checksum,
  });
  return {
    direction: 'pull',
    pulledCount: merged.insertedCount,
    pushed: false,
    checksum: merged.checksum,
    syncedAt,
  };
}

/** Pull and merge remote changes when checksum differs, skipping unchanged uploads and downloads. */
export async function syncCloudLibrary(deps: CloudSyncDeps = {}): Promise<CloudSyncResult> {
  const { client, userId } = await resolveAuthorizedSyncContext(deps);
  const localMeta = await (deps.getMeta ?? getCloudSyncMeta)();

  const { data: metaRow, error: metaError } = await client
    .from(CLOUD_SYNC_TABLE)
    .select('checksum_sha256, updated_at')
    .eq('user_id', userId)
    .maybeSingle();

  if (metaError) {
    throw new Error(metaError.message || 'Could not check remote cloud sync state.');
  }

  const remoteChecksum =
    metaRow && typeof (metaRow as { checksum_sha256?: unknown }).checksum_sha256 === 'string'
      ? (metaRow as { checksum_sha256: string }).checksum_sha256
      : null;

  let pulledCount = 0;
  if (remoteChecksum && (!localMeta.lastChecksum || remoteChecksum !== localMeta.lastChecksum)) {
    const { data: payloadRow, error: payloadError } = await client
      .from(CLOUD_SYNC_TABLE)
      .select('backup_version, checksum_sha256, payload_json, updated_at')
      .eq('user_id', userId)
      .maybeSingle();

    if (payloadError) {
      throw new Error(payloadError.message || 'Could not download changed cloud sync snapshot.');
    }
    if (payloadRow) {
      const merged = await mergeRemoteSnapshotRow(payloadRow as RemoteSnapshotRow, deps);
      pulledCount = merged.insertedCount;
    }
  }

  return pushAuthorizedSnapshot(deps, client, userId, 'sync', pulledCount, remoteChecksum);
}
