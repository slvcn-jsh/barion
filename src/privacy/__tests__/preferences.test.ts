import { restoreSession } from '@/auth/sessionProvider';
import { getDatabase } from '@/storage/database';
import { cloudTransmissionAllowed, getCloudPreferences, updateCloudPreferences } from '@/privacy/preferences';

jest.mock('@/auth/sessionProvider', () => ({ restoreSession: jest.fn() }));
jest.mock('@/storage/database', () => ({ getDatabase: jest.fn() }));
jest.mock('@/storage/transactions', () => ({ runWriteTransaction: async (db: unknown, task: (value: unknown) => Promise<void>) => task(db) }));
let stored: string | undefined;
beforeEach(() => {
  stored = undefined;
  jest.mocked(restoreSession).mockResolvedValue(null);
  jest.mocked(getDatabase).mockResolvedValue({
    getFirstAsync: jest.fn(async () => stored === undefined ? null : { value: stored }),
    runAsync: jest.fn(async (_sql, _key, value) => { stored = value; }),
  } as never);
});

test('a new device or malformed preference never grants transmission', async () => {
  expect(await cloudTransmissionAllowed()).toBe(false);
  stored = '{bad';
  expect(await getCloudPreferences()).toEqual({ aiEnabled: false, nativeExtractionEnabled: false, cloudSyncEnabled: false, authorizedSubject: null });
  expect(await cloudTransmissionAllowed('native-extraction')).toBe(false);
  expect(await cloudTransmissionAllowed('cloud-sync')).toBe(false);
});

test('AI and PDF extraction need separate explicit consent', async () => {
  await updateCloudPreferences({ aiEnabled: true, authorizedSubject: null });
  expect(await cloudTransmissionAllowed()).toBe(true);
  expect(await cloudTransmissionAllowed('native-extraction')).toBe(false);
  await updateCloudPreferences({ aiEnabled: false });
  expect(await cloudTransmissionAllowed()).toBe(false);
});

test('another account cannot reuse prior account permission', async () => {
  jest.mocked(restoreSession).mockResolvedValue({ user: { id: 'A' } } as never);
  await updateCloudPreferences({ aiEnabled: true, nativeExtractionEnabled: true, authorizedSubject: 'A' });
  jest.mocked(restoreSession).mockResolvedValue({ user: { id: 'B' } } as never);
  expect(await cloudTransmissionAllowed()).toBe(false);
  await expect(updateCloudPreferences({ aiEnabled: true, authorizedSubject: 'A' })).rejects.toThrow('account changed');
  await updateCloudPreferences({ aiEnabled: true, authorizedSubject: 'B' });
  expect(await cloudTransmissionAllowed()).toBe(true);
  expect(await cloudTransmissionAllowed('native-extraction')).toBe(false);
});

test('cloud sync needs separate explicit consent bound to current account', async () => {
  jest.mocked(restoreSession).mockResolvedValue({ user: { id: 'sync-user' } } as never);
  await updateCloudPreferences({ cloudSyncEnabled: true, authorizedSubject: 'sync-user' });
  expect(await cloudTransmissionAllowed('cloud-sync')).toBe(true);
  expect(await cloudTransmissionAllowed('ai')).toBe(false);
});

test('sign-out does not inherit signed-in consent', async () => {
  jest.mocked(restoreSession).mockResolvedValue({ user: { id: 'A' } } as never);
  await updateCloudPreferences({ aiEnabled: true });
  jest.mocked(restoreSession).mockResolvedValue(null);
  expect(await cloudTransmissionAllowed()).toBe(false);
});
