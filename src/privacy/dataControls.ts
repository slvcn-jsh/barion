import { backupTableNames } from '@/backup/format';
import { getDatabase } from '@/storage/database';
import { discardPersistedSource, sourceFileStorageKind } from '@/storage/files';
import { runWriteTransaction } from '@/storage/transactions';
import { waitForGenerationIdle } from '@/storage/repositories/generationRepository';
import { reconcileStudyReminders } from '@/notifications/studyReminders';
import { nowIso } from '@/domain/ids';
import { updateCloudPreferences } from './preferences';

/** Called only after the UI's explicit destructive confirmation. No cloud account is deleted. */
export async function clearLocalLearningData(): Promise<{ warnings: string[] }> {
  await updateCloudPreferences({ aiEnabled: false, nativeExtractionEnabled: false });
  await waitForGenerationIdle();
  const db = await getDatabase();
  let files: { localUri: string }[] = [];
  await runWriteTransaction(db, async (txn) => {
    files = await txn.getAllAsync<{ localUri: string }>('SELECT local_uri AS localUri FROM sources');
    await txn.execAsync('PRAGMA defer_foreign_keys = ON;');
    for (const table of [...backupTableNames].reverse()) await txn.execAsync(`DELETE FROM ${table};`);
    await txn.execAsync('DELETE FROM sync_operations;');
    try { await txn.execAsync('DELETE FROM cards_fts;'); } catch { /* Some SQLite builds omit FTS5. */ }
    await txn.execAsync("DELETE FROM app_metadata WHERE key IN ('last_backup_at','last_restore_at','last_restore_inserted_count');");
    await txn.runAsync(`INSERT INTO study_profiles
      (id, review_style, difficulty, session_length, feedback_timing, evidence_display, daily_new_limit, daily_review_limit, exam_goal, reminder_enabled, updated_at)
      VALUES ('default', 'clinical-reasoning', 'standard', 10, 'immediate', 'compact', 10, 40, 'clinical-recall', 0, ?)`, nowIso());
    await txn.runAsync("INSERT INTO workspace_preferences (key,value) VALUES ('library-erased','true') ON CONFLICT(key) DO UPDATE SET value = 'true'");
  });
  // File deletion follows database commit and is restricted to app-owned URIs.
  const warnings: string[] = [];
  for (const file of files) {
    if (sourceFileStorageKind(file.localUri) === 'external') continue;
    if (!await discardPersistedSource(file.localUri)) warnings.push('An app-owned document copy could not be removed.');
  }
  try { await reconcileStudyReminders(); } catch { warnings.push('Study reminders could not be cancelled. Review notification settings.'); }
  return { warnings: [...new Set(warnings)] };
}
