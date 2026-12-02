import {
  AUTO_SYNC_COOLDOWN_MS,
  resetAutoSyncStateForTest,
  triggerAutoCloudSyncIfEnabled,
} from '@/sync/autoSync';

describe('triggerAutoCloudSyncIfEnabled', () => {
  beforeEach(() => {
    resetAutoSyncStateForTest();
  });

  it('skips when cloud sync is disabled or session is signed out', async () => {
    const syncNow = jest.fn(async () => ({ pulledCount: 0 }));

    await expect(
      triggerAutoCloudSyncIfEnabled({
        deps: {
          isCloudSyncAllowed: async () => false,
          getSession: async () => ({ access_token: 'jwt' }),
          syncNow,
        },
      }),
    ).resolves.toEqual({ outcome: 'skipped-disabled' });

    await expect(
      triggerAutoCloudSyncIfEnabled({
        deps: {
          isCloudSyncAllowed: async () => true,
          getSession: async () => null,
          syncNow,
        },
      }),
    ).resolves.toEqual({ outcome: 'skipped-signed-out' });

    expect(syncNow).not.toHaveBeenCalled();
  });

  it('syncs once, respects cooldown, and supports force bypass', async () => {
    let clock = 1_000_000;
    const syncNow = jest.fn(async () => ({ pulledCount: 3 }));
    const deps = {
      isCloudSyncAllowed: async () => true,
      getSession: async () => ({ access_token: 'jwt' }),
      syncNow,
      now: () => clock,
    };

    await expect(triggerAutoCloudSyncIfEnabled({ deps })).resolves.toEqual({
      outcome: 'synced',
      pulledCount: 3,
    });

    clock += 10_000;
    await expect(triggerAutoCloudSyncIfEnabled({ deps })).resolves.toEqual({
      outcome: 'skipped-cooldown',
    });

    await expect(triggerAutoCloudSyncIfEnabled({ force: true, deps })).resolves.toEqual({
      outcome: 'synced',
      pulledCount: 3,
    });

    clock += AUTO_SYNC_COOLDOWN_MS + 1;
    await expect(triggerAutoCloudSyncIfEnabled({ deps })).resolves.toEqual({
      outcome: 'synced',
      pulledCount: 3,
    });
    expect(syncNow).toHaveBeenCalledTimes(3);
  });

  it('deduplicates concurrent invocations and absorbs failures cleanly', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slowSync = jest.fn(async () => {
      await gate;
      return { pulledCount: 1 };
    });

    const first = triggerAutoCloudSyncIfEnabled({
      deps: {
        isCloudSyncAllowed: async () => true,
        getSession: async () => ({ access_token: 'jwt' }),
        syncNow: slowSync,
      },
    });
    const second = triggerAutoCloudSyncIfEnabled({
      deps: {
        isCloudSyncAllowed: async () => true,
        getSession: async () => ({ access_token: 'jwt' }),
        syncNow: slowSync,
      },
    });

    await expect(second).resolves.toEqual({ outcome: 'skipped-busy' });
    release();
    await expect(first).resolves.toEqual({ outcome: 'synced', pulledCount: 1 });

    await expect(
      triggerAutoCloudSyncIfEnabled({
        force: true,
        deps: {
          isCloudSyncAllowed: async () => true,
          getSession: async () => ({ access_token: 'jwt' }),
          syncNow: async () => {
            throw new Error('offline');
          },
        },
      }),
    ).resolves.toEqual({ outcome: 'failed' });
  });
});
