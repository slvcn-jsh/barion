import * as Crypto from 'expo-crypto';
import * as SQLite from 'expo-sqlite';

import {
  BARION_BACKUP_FORMAT,
  BARION_BACKUP_VERSION,
  backupTableNames,
  parseBackupFile,
  payloadForChecksum,
  summarizeBackupTables,
  type BackupRow,
  type BackupSummary,
  type BackupTableName,
  type BackupTables,
  type BarionBackupEnvelope,
  type BarionBackupPayload,
} from '@/backup/format';
import {
  DATABASE_VERSION,
  getDatabase,
  initializeDatabase,
  recoverInterruptedGenerationJobs,
  refreshSearchIndex,
} from '@/storage/database';
import { runWriteTransaction } from '@/storage/repositories/shared';
import { replayFsrsReviews, schedulerVersion } from '@/scheduler/fsrs';
import { nextShortTermDue } from '@/study/engine';
import { decideTestEvidence } from '@/testing/evidencePolicy';
import type { ReviewRating, StudyActivityOutcome, TestConfidence } from '@/domain/types';
import { reconcileStudyReminders } from '@/notifications/studyReminders';

export type OfflineDataSummary = {
  courseCount: number;
  deckCount: number;
  sourceCount: number;
  cardCount: number;
  reviewCount: number;
  testCount: number;
  pendingSyncCount: number;
  deviceFileCount: number;
  recoveredSourceCount: number;
  lastBackupAt: string | null;
  lastRestoreAt: string | null;
};

export type CreatedBackup = {
  filename: string;
  serialized: string;
  summary: BackupSummary;
  exportedAt: string;
};

export type InspectedBackup = {
  envelope: BarionBackupEnvelope;
  summary: BackupSummary;
};

export type RestoreResult = {
  warnings?: string[];
  insertedCount: number;
  skippedCount: number;
  summary: BackupSummary;
};

export async function getOfflineDataSummary(): Promise<OfflineDataSummary> {
  await initializeDatabase();
  const db = await getDatabase();
  const row = await db.getFirstAsync<{
    courseCount: number;
    deckCount: number;
    sourceCount: number;
    cardCount: number;
    reviewCount: number;
    testCount: number;
    pendingSyncCount: number;
    deviceFileCount: number;
    recoveredSourceCount: number;
    lastBackupAt: string | null;
    lastRestoreAt: string | null;
  }>(`
    SELECT
      (SELECT COUNT(*) FROM courses WHERE deleted_at IS NULL) AS courseCount,
      (SELECT COUNT(*) FROM decks WHERE deleted_at IS NULL) AS deckCount,
      (SELECT COUNT(*) FROM sources WHERE deleted_at IS NULL) AS sourceCount,
      (SELECT COUNT(*) FROM cards WHERE deleted_at IS NULL) AS cardCount,
      (SELECT COUNT(*) FROM review_events) AS reviewCount,
      (SELECT COUNT(*) FROM test_sessions) AS testCount,
      (SELECT COUNT(*) FROM sync_operations WHERE status IN ('pending', 'local-only')) AS pendingSyncCount,
      (SELECT COUNT(*) FROM sources
       WHERE deleted_at IS NULL
         AND local_uri NOT LIKE 'seed:%'
         AND local_uri NOT LIKE 'backup:%') AS deviceFileCount,
      (SELECT COUNT(*) FROM sources
       WHERE deleted_at IS NULL AND local_uri LIKE 'backup:%') AS recoveredSourceCount,
      (SELECT value FROM app_metadata WHERE key = 'last_backup_at') AS lastBackupAt,
      (SELECT value FROM app_metadata WHERE key = 'last_restore_at') AS lastRestoreAt
  `);

  return {
    courseCount: Number(row?.courseCount ?? 0),
    deckCount: Number(row?.deckCount ?? 0),
    sourceCount: Number(row?.sourceCount ?? 0),
    cardCount: Number(row?.cardCount ?? 0),
    reviewCount: Number(row?.reviewCount ?? 0),
    testCount: Number(row?.testCount ?? 0),
    pendingSyncCount: Number(row?.pendingSyncCount ?? 0),
    deviceFileCount: Number(row?.deviceFileCount ?? 0),
    recoveredSourceCount: Number(row?.recoveredSourceCount ?? 0),
    lastBackupAt: row?.lastBackupAt ?? null,
    lastRestoreAt: row?.lastRestoreAt ?? null,
  };
}

export async function createBarionBackup(): Promise<CreatedBackup> {
  await initializeDatabase();
  const db = await getDatabase();
  const tables = {} as BackupTables;

  const selects: string[] = [];
  for (const tableName of backupTableNames) {
    tables[tableName] = [];
    const columns = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${tableName})`);
    if (!columns.length) throw new Error('The local library is missing a backup table. No backup was created.');
    const fields = columns.map(({ name }) => `'${name.replace(/'/g, "''")}', "${name.replace(/"/g, '""')}"`).join(', ');
    selects.push(`SELECT '${tableName}' AS tableName, json_object(${fields}) AS rowJson FROM ${tableName}`);
  }
  // One SQL statement reads all tables from the same snapshot, including on web
  // where unrelated single statements can enter a connection-wide transaction.
  await runWriteTransaction(db, async (txn) => {
    const rows = await txn.getAllAsync<{ tableName: BackupTableName; rowJson: string }>(selects.join(' UNION ALL '));
    for (const row of rows) {
      tables[row.tableName].push(sanitizeExportRow(row.tableName, JSON.parse(row.rowJson) as BackupRow));
    }
  });

  const exportedAt = new Date().toISOString();
  const payload: BarionBackupPayload = {
    app: 'barion',
    schemaVersion: DATABASE_VERSION,
    exportedAt,
    includesSourceFiles: false,
    tables,
  };
  const checksum = await checksumPayload(payload);
  const envelope: BarionBackupEnvelope = {
    format: BARION_BACKUP_FORMAT,
    formatVersion: BARION_BACKUP_VERSION,
    checksum: { algorithm: 'SHA-256', value: checksum },
    payload,
  };

  await db.runAsync(
    `INSERT OR REPLACE INTO app_metadata (key, value) VALUES ('last_backup_at', ?)`,
    exportedAt,
  );

  return {
    filename: `barion-backup-${exportedAt.slice(0, 10)}.barion.json`,
    serialized: JSON.stringify(envelope),
    summary: summarizeBackupTables(tables),
    exportedAt,
  };
}

export async function inspectBarionBackup(serialized: string): Promise<InspectedBackup> {
  const { envelope, originalPayload } = parseBackupFile(serialized);
  if (envelope.payload.schemaVersion > DATABASE_VERSION) {
    throw new Error('This backup was created by a newer Barion version. Update Barion before restoring it.');
  }

  const expected = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, originalPayload);
  if (expected.toLowerCase() !== envelope.checksum.value.toLowerCase()) {
    throw new Error('The backup integrity check failed. The file may be incomplete or changed.');
  }

  // The inspected envelope is normalized to the current format; give that
  // normalized payload its own valid checksum after verifying the original.
  envelope.checksum.value = await checksumPayload(envelope.payload);
  return { envelope, summary: summarizeBackupTables(envelope.payload.tables) };
}

export async function restoreBarionBackup(serialized: string): Promise<RestoreResult> {
  const inspected = await inspectBarionBackup(serialized);
  await initializeDatabase();
  const db = await getDatabase();
  const columnsByTable = new Map<BackupTableName, string[]>();

  for (const tableName of backupTableNames) {
    const columns = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${tableName})`);
    columnsByTable.set(tableName, columns.map((column) => column.name));
  }

  let insertedCount = 0;
  let skippedCount = 0;

  await runWriteTransaction(db, async (txn) => {
    const changedHistoryCards = new Set<string>();
    const changedReviewSessions = new Set<string>();
    const changedLearningCards = new Set<string>();
    const changedActivityCards = new Set<string>();
    const priorMemory = new Map<string, { initialFsrsCardJson: string | null }>();
    const incomingCardIds = new Set([
      ...inspected.envelope.payload.tables.memory_states.map((row) => String(row.card_id)),
      ...inspected.envelope.payload.tables.review_events.map((row) => String(row.card_id)),
    ]);
    for (const cardId of incomingCardIds) {
      const existing = await txn.getFirstAsync<{ initialFsrsCardJson: string | null }>(
        'SELECT initial_fsrs_card_json AS initialFsrsCardJson FROM memory_states WHERE card_id = ?', cardId,
      );
      if (existing) priorMemory.set(cardId, existing);
    }
    for (const tableName of backupTableNames) {
      const allowedColumns = columnsByTable.get(tableName) ?? [];
      for (const row of inspected.envelope.payload.tables[tableName]) {
        const entries = allowedColumns
          .filter((column) => Object.prototype.hasOwnProperty.call(row, column))
          .map((column) => [column, row[column]] as const);

        if (!entries.length) throw new Error(`The ${tableName} backup rows do not match this Barion version.`);

        const columnSql = entries.map(([column]) => column).join(', ');
        const placeholders = entries.map(() => '?').join(', ');
        const values = entries.map(([, value]) => value as SQLite.SQLiteBindValue);
        if (tableName === 'memory_states') {
          const previous = priorMemory.get(String(row.card_id));
          if (previous?.initialFsrsCardJson && row.initial_fsrs_card_json
            && previous.initialFsrsCardJson !== row.initial_fsrs_card_json) {
            throw new Error('This backup has a conflicting scheduling origin for an existing card. Restore it on a separate device.');
          }
        }
        if (tableName === 'review_events' || tableName === 'study_activity_events') {
          await assertCompatibleEvent(txn, tableName, row);
        }
        const conflictSql = tableName === 'study_profiles'
          ? buildStudyProfileConflict(entries.map(([column]) => column))
          : tableName === 'review_events' || tableName === 'study_activity_events'
            ? `(id) DO UPDATE SET reverted_at = excluded.reverted_at
               WHERE ${tableName}.reverted_at IS NULL AND excluded.reverted_at IS NOT NULL`
            : 'DO NOTHING';
        const result = await txn.runAsync(
          `INSERT INTO ${tableName} (${columnSql}) VALUES (${placeholders}) ON CONFLICT ${conflictSql}`,
          values,
        );

        if (result.changes > 0) {
          insertedCount += result.changes;
          if (tableName === 'review_events') {
            changedHistoryCards.add(String(row.card_id));
            changedLearningCards.add(String(row.card_id));
            if (row.study_session_id) changedReviewSessions.add(String(row.study_session_id));
          } else if (tableName === 'test_responses' && row.card_id) {
            changedLearningCards.add(String(row.card_id));
          } else if (tableName === 'study_activity_events' && row.card_id) {
            changedActivityCards.add(String(row.card_id));
          }
        } else skippedCount += 1;
      }
    }

    for (const cardId of changedHistoryCards) {
      await reconcileRestoredMemory(txn, cardId, priorMemory.has(cardId));
    }
    for (const sessionId of changedReviewSessions) {
      await reconcileRestoredSession(txn, sessionId);
    }
    for (const cardId of changedLearningCards) {
      await reconcileRestoredLearningState(txn, cardId);
    }
    for (const cardId of changedActivityCards) {
      await reconcileRestoredModeMastery(txn, cardId);
    }
    await recoverInterruptedGenerationJobs(txn);
    if ((await txn.getAllAsync('PRAGMA foreign_key_check')).length) {
      throw new Error('This backup would leave broken library references. No data was restored.');
    }
    const restoredAt = new Date().toISOString();
    await txn.runAsync(
      `INSERT OR REPLACE INTO app_metadata (key, value) VALUES ('last_restore_at', ?)`,
      restoredAt,
    );
    await txn.runAsync(
      `INSERT OR REPLACE INTO app_metadata (key, value) VALUES ('last_restore_inserted_count', ?)`,
      String(insertedCount),
    );
  });

  await refreshSearchIndex();
  const warnings: string[] = [];
  try {
    const reminderStatus = await reconcileStudyReminders();
    if (reminderStatus === 'denied') {
      warnings.push('Learning data was restored, but notification permission is denied. Enable notifications to receive study reminders.');
    }
  } catch {
    warnings.push('Learning data was restored, but study reminders could not be updated. Check reminder settings.');
  }
  return { insertedCount, skippedCount, summary: inspected.summary, ...(warnings.length ? { warnings } : {}) };
}

async function assertCompatibleEvent(
  db: SQLite.SQLiteDatabase,
  table: 'review_events' | 'study_activity_events',
  incoming: BackupRow,
) {
  const existing = await db.getFirstAsync<BackupRow>(`SELECT * FROM ${table} WHERE id = ?`, incoming.id);
  if (!existing) return;
  const immutable = table === 'review_events'
    ? ['card_id', 'deck_id', 'reviewed_at', 'rating', 'response_time_ms', 'study_mode', 'scheduler_version', 'study_session_id']
    : ['session_id', 'card_id', 'activity_mode', 'outcome', 'response_time_ms', 'affects_fsrs', 'occurred_at'];
  if (immutable.some((key) => Object.prototype.hasOwnProperty.call(incoming, key) && incoming[key] !== existing[key])) {
    throw new Error('This backup has conflicting learning history. Restore it on a separate device to preserve both copies.');
  }
}

async function reconcileRestoredMemory(db: SQLite.SQLiteDatabase, cardId: string, existedBefore: boolean) {
  const memory = await db.getFirstAsync<{ initialFsrsCardJson: string | null }>(
    'SELECT initial_fsrs_card_json AS initialFsrsCardJson FROM memory_states WHERE card_id = ?', cardId,
  );
  if (!memory) throw new Error('The backup contains review history without card memory. No data was restored.');
  if (!memory.initialFsrsCardJson) {
    // An old backup may preserve a complete current snapshot without its origin.
    // It is safe to import intact, but cannot be merged with an existing history.
    if (existedBefore) throw new Error('This older backup cannot safely merge scheduling history for an existing card. Restore it separately.');
    return;
  }
  const reviews = await db.getAllAsync<{ rating: ReviewRating; reviewedAt: string; studyMode: string }>(
    `SELECT rating, reviewed_at AS reviewedAt, study_mode AS studyMode FROM review_events
     WHERE card_id = ? AND reverted_at IS NULL ORDER BY reviewed_at ASC, rowid ASC`, cardId,
  );
  const next = replayFsrsReviews(memory.initialFsrsCardJson, reviews);
  const last = reviews.at(-1);
  await db.runAsync(
    `UPDATE memory_states SET fsrs_card_json = ?, difficulty = ?, stability = ?, retrievability = ?,
     due_at = ?, last_reviewed_at = ?, scheduler_version = ? WHERE card_id = ?`,
    next.cardJson, next.difficulty, next.stability, next.retrievability, next.dueAt,
    last?.reviewedAt ?? null, schedulerVersion, cardId,
  );
}

async function reconcileRestoredSession(db: SQLite.SQLiteDatabase, sessionId: string) {
  await db.runAsync(
    `UPDATE study_session_items SET
       status = CASE WHEN EXISTS (SELECT 1 FROM review_events r WHERE r.study_session_id = session_id
         AND r.card_id = study_session_items.card_id AND r.reverted_at IS NULL) THEN 'completed' ELSE 'pending' END,
       completed_at = (SELECT MAX(r.reviewed_at) FROM review_events r WHERE r.study_session_id = session_id
         AND r.card_id = study_session_items.card_id AND r.reverted_at IS NULL)
     WHERE session_id = ? AND EXISTS (SELECT 1 FROM review_events r WHERE r.study_session_id = session_id
       AND r.card_id = study_session_items.card_id)`, sessionId,
  );
  await db.runAsync(
    `UPDATE study_sessions SET completed_count = (SELECT COUNT(*) FROM study_session_items
       WHERE session_id = study_sessions.id AND status = 'completed'),
       status = CASE WHEN status = 'abandoned' THEN status WHEN NOT EXISTS (SELECT 1 FROM study_session_items
         WHERE session_id = study_sessions.id AND status = 'pending') THEN 'completed' ELSE 'active' END,
       completed_at = CASE WHEN NOT EXISTS (SELECT 1 FROM study_session_items WHERE session_id = study_sessions.id
         AND status = 'pending') THEN (SELECT MAX(completed_at) FROM study_session_items
         WHERE session_id = study_sessions.id) ELSE NULL END
     WHERE id = ?`, sessionId,
  );
}

async function reconcileRestoredLearningState(db: SQLite.SQLiteDatabase, cardId: string) {
  const existing = await db.getFirstAsync<{
    isFlagged: number | null;
    isSuspended: number | null;
    buriedUntil: string | null;
  }>(
    `SELECT is_flagged AS isFlagged, is_suspended AS isSuspended, buried_until AS buriedUntil
     FROM card_learning_state WHERE card_id = ?`,
    cardId,
  );
  const reviewLapses = await db.getAllAsync<{ occurredAt: string }>(
    `SELECT reviewed_at AS occurredAt FROM review_events
     WHERE card_id = ? AND reverted_at IS NULL AND study_mode != 'practice-test' AND rating = 'again'
     ORDER BY reviewed_at ASC, rowid ASC`,
    cardId,
  );
  const testResponses = await db.getAllAsync<{
    isCorrect: number;
    confidence: string;
    occurredAt: string;
  }>(
    `SELECT is_correct AS isCorrect, confidence, answered_at AS occurredAt
     FROM test_responses WHERE card_id = ?
     ORDER BY answered_at ASC, rowid ASC`,
    cardId,
  );
  if (!existing && !reviewLapses.length && !testResponses.length) return;

  const timeline = [
    ...reviewLapses.map((item) => ({ kind: 'review' as const, occurredAt: item.occurredAt })),
    ...testResponses.map((item) => ({
      kind: 'test' as const,
      occurredAt: item.occurredAt,
      isCorrect: Boolean(Number(item.isCorrect)),
      confidence: item.confidence as TestConfidence,
    })),
  ].sort((left, right) => {
    if (left.occurredAt !== right.occurredAt) return left.occurredAt < right.occurredAt ? -1 : 1;
    if (left.kind === right.kind) return 0;
    return left.kind === 'review' ? -1 : 1;
  });

  let weakScore = 0;
  let lapseCount = 0;
  let testCorrectCount = 0;
  let testIncorrectCount = 0;
  let misconceptionCount = 0;
  let lastConfidentMissAt: string | null = null;
  let lastTestedAt: string | null = null;

  for (const item of timeline) {
    if (item.kind === 'review') {
      weakScore += 2;
      lapseCount += 1;
    } else {
      const { weakDelta, confidentMiss } = decideTestEvidence(item.isCorrect, item.confidence);
      weakScore = Math.max(0, weakScore + weakDelta);
      if (item.isCorrect) {
        testCorrectCount += 1;
      } else {
        testIncorrectCount += 1;
        lapseCount += 1;
      }
      if (confidentMiss) {
        misconceptionCount += 1;
        lastConfidentMissAt = item.occurredAt;
      }
      lastTestedAt = item.occurredAt;
    }
  }

  const isLeech = lapseCount >= 8 ? 1 : 0;
  const isFlagged = (existing?.isFlagged ? 1 : 0) || isLeech ? 1 : 0;
  const isSuspended = existing?.isSuspended ? 1 : 0;
  const buriedUntil = existing?.buriedUntil ?? null;

  await db.runAsync(
    `INSERT INTO card_learning_state
       (card_id, weak_score, test_correct_count, test_incorrect_count, is_flagged, is_suspended,
        lapse_count, is_leech, misconception_count, last_confident_miss_at, buried_until, last_tested_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(card_id) DO UPDATE SET
       weak_score = excluded.weak_score,
       test_correct_count = excluded.test_correct_count,
       test_incorrect_count = excluded.test_incorrect_count,
       is_flagged = excluded.is_flagged,
       is_suspended = excluded.is_suspended,
       lapse_count = excluded.lapse_count,
       is_leech = excluded.is_leech,
       misconception_count = excluded.misconception_count,
       last_confident_miss_at = excluded.last_confident_miss_at,
       buried_until = excluded.buried_until,
       last_tested_at = excluded.last_tested_at`,
    cardId,
    weakScore,
    testCorrectCount,
    testIncorrectCount,
    isFlagged,
    isSuspended,
    lapseCount,
    isLeech,
    misconceptionCount,
    lastConfidentMissAt,
    buriedUntil,
    lastTestedAt,
  );
}

function activityOutcomeDelta(outcome: string) {
  switch (outcome) {
    case 'learning':
    case 'again':
      return -1;
    case 'hard':
      return -0.25;
    case 'known':
    case 'good':
      return 1;
    case 'easy':
      return 2;
    case 'viewed':
    default:
      return 0;
  }
}

async function reconcileRestoredModeMastery(db: SQLite.SQLiteDatabase, cardId: string) {
  const events = await db.getAllAsync<{
    activityMode: string;
    outcome: string;
    occurredAt: string;
  }>(
    `SELECT activity_mode AS activityMode, outcome, occurred_at AS occurredAt
     FROM study_activity_events
     WHERE card_id = ? AND affects_fsrs = 0 AND reverted_at IS NULL AND activity_mode != 'browse'
     ORDER BY occurred_at ASC, rowid ASC`,
    cardId,
  );
  if (!events.length) return;

  let familiarity = 0;
  let learningCount = 0;
  let knownCount = 0;
  let lastOutcome: string | null = null;
  let shortDueAt: string | null = null;
  let updatedAt = events[0].occurredAt;

  for (const event of events) {
    if (event.activityMode === 'match') {
      familiarity = Math.min(10, familiarity + 0.25);
      knownCount += 1;
      lastOutcome = 'known';
      shortDueAt = null;
      updatedAt = event.occurredAt;
    } else {
      const delta = activityOutcomeDelta(event.outcome);
      familiarity = Math.max(-10, Math.min(10, familiarity + delta));
      if (event.outcome === 'learning' || event.outcome === 'again') learningCount += 1;
      if (event.outcome === 'known' || event.outcome === 'good' || event.outcome === 'easy') knownCount += 1;
      lastOutcome = event.outcome;
      shortDueAt = nextShortTermDue(event.outcome as StudyActivityOutcome, new Date(event.occurredAt));
      updatedAt = event.occurredAt;
    }
  }

  await db.runAsync(
    `INSERT INTO card_mode_mastery
       (card_id, familiarity, short_due_at, learning_count, known_count, last_outcome, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(card_id) DO UPDATE SET
       familiarity = excluded.familiarity,
       short_due_at = excluded.short_due_at,
       learning_count = excluded.learning_count,
       known_count = excluded.known_count,
       last_outcome = excluded.last_outcome,
       updated_at = excluded.updated_at`,
    cardId,
    familiarity,
    shortDueAt,
    learningCount,
    knownCount,
    lastOutcome,
    updatedAt,
  );
}

function sanitizeExportRow(tableName: BackupTableName, row: BackupRow): BackupRow {
  if (tableName !== 'sources') return row;

  return {
    ...row,
    local_uri: `backup://source/${String(row.id ?? 'unknown')}`,
  };
}

function buildStudyProfileConflict(columns: string[]) {
  const updatable = columns.filter((column) => column !== 'id');
  if (!updatable.length) return 'DO NOTHING';
  const assignments = updatable.map((column) => `${column} = excluded.${column}`).join(', ');
  return `(id) DO UPDATE SET ${assignments}
    WHERE excluded.updated_at >= study_profiles.updated_at`;
}

async function checksumPayload(payload: BarionBackupPayload) {
  return Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    payloadForChecksum(payload),
  );
}
