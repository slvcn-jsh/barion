import type { StudyProfile } from '@/domain/types';
import { syncStudyReminders, reconcileStudyReminders } from '@/notifications/studyReminders.native';

jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));
const mockGet = jest.fn();
const mockCancel = jest.fn();
const mockSchedule = jest.fn();
const mockPermissions = jest.fn();
const mockRequest = jest.fn();
const mockProfile = jest.fn();
jest.mock('@/storage/repositories/studyRepository', () => ({ getStudyProfile: () => mockProfile() }));
jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(), getAllScheduledNotificationsAsync: () => mockGet(),
  cancelScheduledNotificationAsync: (id: string) => mockCancel(id),
  scheduleNotificationAsync: (options: unknown) => mockSchedule(options),
  setNotificationChannelAsync: jest.fn(), AndroidImportance: { DEFAULT: 3 },
  getPermissionsAsync: () => mockPermissions(), requestPermissionsAsync: () => mockRequest(),
  SchedulableTriggerInputTypes: { WEEKLY: 'weekly' },
}));
const profile = (hour = 8) => ({ reminderEnabled: true, reminderHour: hour, weeklyStudyDays: [1] }) as StudyProfile;
const old = { identifier: 'previous', content: { data: { kind: 'barion-study-reminder' } } };
beforeEach(() => {
  jest.clearAllMocks(); mockGet.mockResolvedValue([old]); mockPermissions.mockResolvedValue({ status: 'granted' });
  mockSchedule.mockResolvedValue('replacement'); mockCancel.mockResolvedValue(undefined);
});
it('keeps previous reminders if replacement scheduling fails', async () => {
  mockSchedule.mockRejectedValueOnce(new Error('OS scheduling failure'));
  await expect(syncStudyReminders(profile())).rejects.toThrow('OS scheduling failure');
  expect(mockCancel).not.toHaveBeenCalled();
});
it('serializes concurrent updates and cancels old reminders after replacement exists', async () => {
  const order: string[] = [];
  mockSchedule.mockImplementation(async (value: { trigger: { hour: number } }) => { order.push('schedule:'+value.trigger.hour); return 'new-'+value.trigger.hour; });
  mockCancel.mockImplementation(async () => { order.push('cancel'); });
  await Promise.all([syncStudyReminders(profile(8)), syncStudyReminders(profile(20))]);
  expect(order).toEqual(['schedule:8', 'cancel', 'schedule:20', 'cancel']);
});
it('does not request notification permissions during startup or restore', async () => {
  mockProfile.mockResolvedValue(profile()); mockPermissions.mockResolvedValueOnce({ status: 'denied' });
  expect(await reconcileStudyReminders()).toBe('denied');
  expect(mockRequest).not.toHaveBeenCalled(); expect(mockCancel).not.toHaveBeenCalled();
});

it('reports denied when permission is revoked even if an existing matching schedule is present', async () => {
  const matchingKey = JSON.stringify({ days: [1], hour: 8 });
  mockGet.mockResolvedValueOnce([{
    identifier: 'existing-matching',
    content: { data: { kind: 'barion-study-reminder', scheduleKey: matchingKey, weekday: 2 } },
  }]);
  mockPermissions.mockResolvedValueOnce({ status: 'denied' });

  expect(await syncStudyReminders(profile(8), false)).toBe('denied');
  expect(mockSchedule).not.toHaveBeenCalled();
  expect(mockCancel).not.toHaveBeenCalled();
});

it('recovers from partial schedule replacement by reusing matching days and cancelling stale reminders', async () => {
  const target = { reminderEnabled: true, reminderHour: 9, weeklyStudyDays: [1, 3] } as StudyProfile;
  const targetKey = JSON.stringify({ days: [1, 3], hour: 9 });
  mockGet.mockResolvedValueOnce([
    { identifier: 'keep-day-1', content: { data: { kind: 'barion-study-reminder', scheduleKey: targetKey, weekday: 2 } } },
    { identifier: 'stale-old', content: { data: { kind: 'barion-study-reminder', scheduleKey: JSON.stringify({ days: [5], hour: 20 }), weekday: 6 } } },
  ]);

  expect(await syncStudyReminders(target)).toBe('scheduled');
  expect(mockSchedule).toHaveBeenCalledTimes(1);
  expect(mockSchedule).toHaveBeenCalledWith(expect.objectContaining({
    trigger: expect.objectContaining({ weekday: 4, hour: 9 }),
  }));
  expect(mockCancel).toHaveBeenCalledTimes(1);
  expect(mockCancel).toHaveBeenCalledWith('stale-old');
});
