import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { getStudyProfile } from '@/storage/repositories/studyRepository';

import type { StudyProfile } from '@/domain/types';

const REMINDER_KIND = 'barion-study-reminder';
const CHANNEL_ID = 'barion-study-plan';

export type ReminderSyncResult = 'scheduled' | 'disabled' | 'denied' | 'unsupported';

let syncTail: Promise<unknown> = Promise.resolve();

/** Serialize replacement so concurrent preference changes cannot interleave cancel/schedule. */
export function syncStudyReminders(profile: StudyProfile, requestPermission = true): Promise<ReminderSyncResult> {
  const task = syncTail.catch(() => undefined).then(() => replaceStudyReminders(profile, requestPermission));
  syncTail = task;
  return task;
}

/** Reconcile restored/startup settings without unexpectedly prompting for permission. */
export async function reconcileStudyReminders(): Promise<ReminderSyncResult> {
  if (Platform.OS === 'web') return 'unsupported';
  const task = syncTail.catch(() => undefined).then(async () => replaceStudyReminders(await getStudyProfile(), false));
  syncTail = task;
  return task;
}

async function replaceStudyReminders(profile: StudyProfile, requestPermission: boolean): Promise<ReminderSyncResult> {
  if (Platform.OS === 'web') return 'unsupported';

  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldPlaySound: false,
      shouldSetBadge: false,
      shouldShowBanner: true,
      shouldShowList: true,
    }),
  });

  const scheduled = (await Notifications.getAllScheduledNotificationsAsync())
    .filter((request) => request.content.data?.kind === REMINDER_KIND);
  if (!profile.reminderEnabled) {
    await Promise.all(scheduled.map((request) => Notifications.cancelScheduledNotificationAsync(request.identifier)));
    return 'disabled';
  }
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
      name: 'Study plan reminders',
      importance: Notifications.AndroidImportance.DEFAULT,
      vibrationPattern: [0, 180],
      lightColor: '#3B82F6',
    });
  }

  const existing = await Notifications.getPermissionsAsync();
  const permission = existing.status === 'granted' || !requestPermission ? existing : await Notifications.requestPermissionsAsync();
  if (permission.status !== 'granted') return 'denied';

  const days = [...new Set(profile.weeklyStudyDays)].filter((day) => Number.isInteger(day) && day >= 0 && day <= 6).sort();
  if (!days.length) throw new Error('Choose at least one study reminder day.');
  const scheduleKey = JSON.stringify({ days, hour: profile.reminderHour });
  const matching = scheduled.filter((request) => request.content.data?.scheduleKey === scheduleKey);
  const retained = new Set<string>();
  const retainedDays = new Set<number>();
  // Accept a complete legacy schedule once; newly created entries carry weekday
  // identity so interrupted replacements can reuse partial sets deterministically.
  if (matching.length === days.length && matching.every((request) => request.content.data?.weekday === undefined)) {
    matching.forEach((request) => retained.add(request.identifier));
    days.forEach((day) => retainedDays.add(day));
  } else {
    for (const request of matching) {
      const weekday = Number(request.content.data?.weekday) - 1;
      if (days.includes(weekday) && !retainedDays.has(weekday)) {
        retainedDays.add(weekday);
        retained.add(request.identifier);
      }
    }
  }
  const replacements: string[] = [];
  try {
    for (const day of days) {
      if (retainedDays.has(day)) continue;
      const identifier = await Notifications.scheduleNotificationAsync({
        content: {
          title: 'Your Barion plan is ready',
          body: 'A short, focused medical review is waiting — open Barion to continue.',
          data: { kind: REMINDER_KIND, scheduleKey, weekday: day + 1, url: '/' },
        },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.WEEKLY,
          weekday: day + 1,
          hour: profile.reminderHour,
          minute: 0,
          channelId: CHANNEL_ID,
        },
      });
      replacements.push(identifier);
      retained.add(identifier);
    }
  } catch (error) {
    await Promise.allSettled(replacements.map((identifier) => Notifications.cancelScheduledNotificationAsync(identifier)));
    throw error;
  }
  const cleanup = await Promise.allSettled(scheduled.filter((request) => !retained.has(request.identifier))
    .map((request) => Notifications.cancelScheduledNotificationAsync(request.identifier)));
  if (cleanup.some((result) => result.status === 'rejected')) {
    throw new Error('The new reminder schedule is saved, but older reminders could not all be removed. Retry to finish cleanup.');
  }
  return 'scheduled';
}
