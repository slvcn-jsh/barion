import type { StudyProfile } from '@/domain/types';

export type ReminderSyncResult = 'scheduled' | 'disabled' | 'denied' | 'unsupported';

/** Browser reminders are unsupported; the native file owns OS notification APIs. */
export async function syncStudyReminders(_profile: StudyProfile, _requestPermission = true): Promise<ReminderSyncResult> {
  return 'unsupported';
}

export async function reconcileStudyReminders(): Promise<ReminderSyncResult> {
  return 'unsupported';
}
