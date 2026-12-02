import { restoreSession } from '@/auth/sessionProvider';
import { cloudTransmissionAllowed } from '@/privacy/preferences';
import { syncCloudLibrary } from '@/sync/cloudSync';

export const AUTO_SYNC_COOLDOWN_MS = 120_000;

export type AutoSyncOutcome =
  | 'synced'
  | 'skipped-disabled'
  | 'skipped-signed-out'
  | 'skipped-cooldown'
  | 'skipped-busy'
  | 'failed';

export type AutoSyncResult = {
  outcome: AutoSyncOutcome;
  pulledCount?: number;
};

export type AutoSyncDeps = {
  isCloudSyncAllowed: () => Promise<boolean>;
  getSession: () => Promise<{ access_token?: string } | null>;
  syncNow: () => Promise<{ pulledCount: number }>;
  now: () => number;
};

let inFlight: Promise<AutoSyncResult> | null = null;
let lastCompletedMs = 0;

/** Reset auto-sync in-flight/cooldown state for unit tests. */
export function resetAutoSyncStateForTest(): void {
  inFlight = null;
  lastCompletedMs = 0;
}

/**
 * Trigger a bounded background snapshot sync only when the user explicitly
 * opted into cloud sync and holds an active signed-in session.
 */
export async function triggerAutoCloudSyncIfEnabled(options: {
  force?: boolean;
  deps?: Partial<AutoSyncDeps>;
} = {}): Promise<AutoSyncResult> {
  if (inFlight) {
    return { outcome: 'skipped-busy' };
  }

  const nowFn = options.deps?.now ?? Date.now;
  const elapsed = nowFn() - lastCompletedMs;
  if (!options.force && lastCompletedMs > 0 && elapsed >= 0 && elapsed < AUTO_SYNC_COOLDOWN_MS) {
    return { outcome: 'skipped-cooldown' };
  }

  const run = async (): Promise<AutoSyncResult> => {
    try {
      const checkConsent = options.deps?.isCloudSyncAllowed ?? (() => cloudTransmissionAllowed('cloud-sync'));
      if (!await checkConsent()) {
        return { outcome: 'skipped-disabled' };
      }

      const fetchSession = options.deps?.getSession ?? (() => restoreSession());
      const session = await fetchSession();
      if (!session?.access_token) {
        return { outcome: 'skipped-signed-out' };
      }

      const executeSync = options.deps?.syncNow ?? (() => syncCloudLibrary());
      const res = await executeSync();
      lastCompletedMs = nowFn();
      return { outcome: 'synced', pulledCount: res.pulledCount };
    } catch {
      return { outcome: 'failed' };
    }
  };

  inFlight = run().finally(() => {
    inFlight = null;
  });
  return inFlight;
}
