import { restoreSession } from '@/auth/sessionProvider';
import { getDatabase } from '@/storage/database';
import { runWriteTransaction } from '@/storage/transactions';

export type CloudPreferences = {
  aiEnabled: boolean;
  nativeExtractionEnabled: boolean;
  cloudSyncEnabled: boolean;
  authorizedSubject: string | null;
};
export type CloudTransmissionKind = 'ai' | 'native-extraction' | 'cloud-sync';
const KEY = 'cloud-transmission-v1';
const DEFAULTS: CloudPreferences = { aiEnabled: false, nativeExtractionEnabled: false, cloudSyncEnabled: false, authorizedSubject: null };

/** Device consent is intentionally absent from portable learning backups. */
export async function getCloudPreferences(): Promise<CloudPreferences> {
  const db = await getDatabase();
  const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM workspace_preferences WHERE key = ?', KEY);
  if (!row) return { ...DEFAULTS };
  try {
    const value = JSON.parse(row.value);
    if (typeof value.aiEnabled !== 'boolean' || typeof value.nativeExtractionEnabled !== 'boolean'
        || !(value.cloudSyncEnabled === undefined || typeof value.cloudSyncEnabled === 'boolean')
        || !(value.authorizedSubject === null || typeof value.authorizedSubject === 'string')) return { ...DEFAULTS };
    return {
      aiEnabled: value.aiEnabled,
      nativeExtractionEnabled: value.nativeExtractionEnabled,
      cloudSyncEnabled: Boolean(value.cloudSyncEnabled),
      authorizedSubject: value.authorizedSubject,
    };
  } catch { return { ...DEFAULTS }; }
}

export async function updateCloudPreferences(patch: Partial<CloudPreferences>): Promise<CloudPreferences> {
  const subject = (await restoreSession())?.user.id ?? null;
  if (patch.authorizedSubject !== undefined && patch.authorizedSubject !== subject) {
    throw new Error('Your account changed. Review cloud sharing again.');
  }
  const db = await getDatabase();
  let next = { ...DEFAULTS };
  await runWriteTransaction(db, async (txn) => {
    const row = await txn.getFirstAsync<{ value: string }>('SELECT value FROM workspace_preferences WHERE key = ?', KEY);
    let current = { ...DEFAULTS };
    try { if (row) current = { ...current, ...JSON.parse(row.value) }; } catch { /* Invalid settings fail closed. */ }
    const sameAccount = current.authorizedSubject === subject;
    next = {
      aiEnabled: patch.aiEnabled ?? (sameAccount && current.aiEnabled === true),
      nativeExtractionEnabled: patch.nativeExtractionEnabled ?? (sameAccount && current.nativeExtractionEnabled === true),
      cloudSyncEnabled: patch.cloudSyncEnabled ?? (sameAccount && current.cloudSyncEnabled === true),
      authorizedSubject: subject,
    };
    await txn.runAsync('INSERT INTO workspace_preferences (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', KEY, JSON.stringify(next));
  });
  return next;
}

export async function cloudTransmissionAllowed(kind: CloudTransmissionKind = 'ai'): Promise<boolean> {
  const preferences = await getCloudPreferences();
  const enabled = kind === 'ai'
    ? preferences.aiEnabled
    : kind === 'native-extraction'
      ? preferences.nativeExtractionEnabled
      : preferences.cloudSyncEnabled;
  if (!enabled) return false;
  const subject = (await restoreSession())?.user.id ?? null;
  return subject === preferences.authorizedSubject;
}

export async function requireCloudTransmission(kind: CloudTransmissionKind = 'ai'): Promise<void> {
  if (!await cloudTransmissionAllowed(kind)) {
    throw new Error(kind === 'ai'
      ? 'Cloud AI is off for this account. Review Privacy and cloud sharing to enable it. Your local cards remain available.'
      : kind === 'native-extraction'
        ? 'Remote PDF extraction is off for this account. Enable it in Privacy and cloud sharing, or import text locally.'
        : 'Cloud sync is off for this account. Review Privacy and cloud sharing to enable cross-device sync.');
  }
}
