/// <reference types="node" />
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type * as SQLite from 'expo-sqlite';

let mockDatabase: ReturnType<typeof createDatabase>;
let mockSequence = 0;
let mockNow = '2026-01-05T08:00:00.000Z';

jest.mock('expo-sqlite', () => ({ openDatabaseAsync: jest.fn(async () => mockDatabase) }));
jest.mock('@/storage/seed', () => ({ seedDatabaseIfNeeded: jest.fn(async () => undefined) }));
jest.mock('@/notifications/studyReminders', () => ({ reconcileStudyReminders: jest.fn(async () => undefined) }));
jest.mock('@/domain/ids', () => ({
  createId: (prefix: string) => `${prefix}-${++mockSequence}`,
  nowIso: () => mockNow,
}));

/** Execute production SQL in disposable SQLite, with the Expo async adapter contract. */
function createDatabase() {
  const sqlite = new DatabaseSync(':memory:');
  const events: string[] = [];
  let failStatement: string | null = null;
  const parameters = (args: unknown[]): SQLInputValue[] =>
    (Array.isArray(args[0]) ? args[0] : args) as SQLInputValue[];
  const db = {
    sqlite,
    events,
    failOn: (value: string | null) => { failStatement = value; },
    execAsync: jest.fn(async (sql: string) => {
      if (failStatement && sql.includes(failStatement)) throw new Error('Injected migration interruption');
      sqlite.exec(sql);
    }),
    getFirstAsync: jest.fn(async (sql: string, ...args: unknown[]) =>
      sqlite.prepare(sql).get(...parameters(args)) ?? null),
    getAllAsync: jest.fn(async (sql: string, ...args: unknown[]) =>
      sqlite.prepare(sql).all(...parameters(args))),
    runAsync: jest.fn(async (sql: string, ...args: unknown[]) => {
      const result = sqlite.prepare(sql).run(...parameters(args));
      return { ...result, changes: Number(result.changes) };
    }),
    withTransactionAsync: async (task: () => Promise<void>) => transaction(task),
    withExclusiveTransactionAsync: async (task: (txn: SQLite.SQLiteDatabase) => Promise<void>) =>
      transaction(() => task(db as unknown as SQLite.SQLiteDatabase)),
  };
  async function transaction(task: () => Promise<void>) {
    sqlite.exec('BEGIN IMMEDIATE');
    events.push('BEGIN');
    try {
      await task();
      sqlite.exec('COMMIT');
      events.push('COMMIT');
    } catch (error) {
      sqlite.exec('ROLLBACK');
      events.push('ROLLBACK');
      throw error;
    }
  }
  return db;
}

async function setup() {
  const database = jest.requireActual<typeof import('@/storage/database')>('@/storage/database');
  await database.initializeDatabase();
  const scheduler = jest.requireActual<typeof import('@/scheduler/fsrs')>('@/scheduler/fsrs');
  const initial = scheduler.createInitialFsrsCard(new Date('2026-01-01T08:00:00.000Z'));
  await mockDatabase.execAsync(`
    INSERT INTO decks (id,title,description,color,icon,created_at,updated_at)
      VALUES ('deck-1','Synthetic deck','','#000000','book','2026-01-01','2026-01-01');
    INSERT INTO notes (id,deck_id,title,body,created_at,updated_at)
      VALUES ('note-1','deck-1','Synthetic note','','2026-01-01','2026-01-01');
    INSERT INTO cards (id,deck_id,note_id,card_type,prompt,answer,status,created_at,updated_at)
      VALUES ('card-1','deck-1','note-1','basic','Synthetic question','Synthetic answer','verified','2026-01-01','2026-01-01');
  `);
  await mockDatabase.runAsync(
    `INSERT INTO memory_states (card_id,initial_fsrs_card_json,fsrs_card_json,due_at,scheduler_version)
     VALUES ('card-1',?,?,?,?)`, initial, initial, '2026-01-01T08:00:00.000Z', scheduler.schedulerVersion,
  );
  const card = { id: 'card-1', deckId: 'deck-1', fsrsCardJson: initial } as import('@/domain/types').StudyCard;
  return { database, scheduler, card, initial };
}

function checksum(envelope: { payload: unknown; checksum: { value: string } }) {
  envelope.checksum.value = createHash('sha256').update(JSON.stringify(envelope.payload)).digest('hex');
  return JSON.stringify(envelope);
}

describe('production data recovery with SQLite', () => {
  beforeEach(() => {
    jest.resetModules();
    mockSequence = 0;
    mockNow = '2026-01-05T08:00:00.000Z';
    mockDatabase = createDatabase();
  });
  afterEach(() => mockDatabase.sqlite.close());

  it('refuses a newer database before changing connection settings or learner schema', async () => {
    mockDatabase.sqlite.exec('PRAGMA user_version = 999; CREATE TABLE preserved(value TEXT); INSERT INTO preserved VALUES (\'keep\');');
    const { initializeDatabase } = jest.requireActual<typeof import('@/storage/database')>('@/storage/database');
    await expect(initializeDatabase()).rejects.toThrow('newer Barion version');
    expect(mockDatabase.execAsync).not.toHaveBeenCalled();
    expect(mockDatabase.sqlite.prepare('PRAGMA user_version').get()).toEqual({ user_version: 999 });
    expect(mockDatabase.sqlite.prepare('SELECT value FROM preserved').get()).toEqual({ value: 'keep' });
  });

  it('rolls back interrupted migration DDL and version, then safely retries', async () => {
    const { initializeDatabase, DATABASE_VERSION } = jest.requireActual<typeof import('@/storage/database')>('@/storage/database');
    mockDatabase.failOn('CREATE INDEX');
    await expect(initializeDatabase()).rejects.toThrow('Injected migration interruption');
    expect(mockDatabase.events).toEqual(['BEGIN', 'ROLLBACK']);
    expect(mockDatabase.sqlite.prepare('PRAGMA user_version').get()).toEqual({ user_version: 0 });
    expect(mockDatabase.sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'cards'").get()).toBeUndefined();
    mockDatabase.failOn(null);
    await expect(initializeDatabase()).resolves.toBeUndefined();
    expect(mockDatabase.sqlite.prepare('PRAGMA user_version').get()).toEqual({ user_version: DATABASE_VERSION });
    expect(mockDatabase.events).toEqual(['BEGIN', 'ROLLBACK', 'BEGIN', 'COMMIT']);
  });

  it('preserves an existing library when additive upgrade fails and succeeds on retry', async () => {
    await setup();
    mockDatabase.sqlite.exec('ALTER TABLE generation_jobs DROP COLUMN candidate_checkpoint_json; PRAGMA user_version = 26;');
    jest.resetModules();
    const { initializeDatabase } = jest.requireActual<typeof import('@/storage/database')>('@/storage/database');
    mockDatabase.failOn('CREATE INDEX');
    await expect(initializeDatabase()).rejects.toThrow('Injected migration interruption');
    expect(mockDatabase.sqlite.prepare('PRAGMA user_version').get()).toEqual({ user_version: 26 });
    expect(mockDatabase.sqlite.prepare('PRAGMA table_info(generation_jobs)').all().some((row) => row.name === 'candidate_checkpoint_json')).toBe(false);
    expect(mockDatabase.sqlite.prepare('SELECT prompt FROM cards').get()).toEqual({ prompt: 'Synthetic question' });
    mockDatabase.failOn(null);
    await initializeDatabase();
    expect(mockDatabase.sqlite.prepare('PRAGMA table_info(generation_jobs)').all().some((row) => row.name === 'candidate_checkpoint_json')).toBe(true);
    expect(mockDatabase.sqlite.prepare('SELECT prompt FROM cards').get()).toEqual({ prompt: 'Synthetic question' });
  });

  it.each([1, 2, 3, 4, 5])('verifies and restores authentic format %i checksums before normalization', async (version) => {
    await setup();
    const { createBarionBackup, inspectBarionBackup, restoreBarionBackup } = jest.requireActual<typeof import('@/storage/backup')>('@/storage/backup');
    const envelope = JSON.parse((await createBarionBackup()).serialized);
    envelope.formatVersion = version;
    if (version < 5) for (const table of ['card_tags', 'card_revisions']) delete envelope.payload.tables[table];
    if (version < 4) for (const table of ['bari_conversations', 'bari_messages']) delete envelope.payload.tables[table];
    if (version < 3) delete envelope.payload.tables.source_study_guides;
    if (version < 2) for (const table of ['card_mode_mastery', 'study_activity_events', 'study_blocks', 'game_sessions', 'game_events']) delete envelope.payload.tables[table];
    const serialized = checksum(envelope);
    await expect(inspectBarionBackup(serialized)).resolves.toMatchObject({ envelope: { formatVersion: 5 } });
    await expect(restoreBarionBackup(serialized)).resolves.toMatchObject({ summary: { cardCount: 1 } });
    envelope.payload.tables.cards[0].answer = 'tampered';
    await expect(inspectBarionBackup(JSON.stringify(envelope))).rejects.toThrow('integrity check failed');
  });

  it('exports one transaction snapshot and queues concurrent review writes behind it', async () => {
    const { card } = await setup();
    const { createBarionBackup } = jest.requireActual<typeof import('@/storage/backup')>('@/storage/backup');
    const { recordCardReview } = jest.requireActual<typeof import('@/storage/repositories/reviewRepository')>('@/storage/repositories/reviewRepository');
    const before = mockDatabase.events.length;
    const [backup] = await Promise.all([createBarionBackup(), recordCardReview(card, 'good', 100)]);
    const data = JSON.parse(backup.serialized).payload.tables;
    const memory = JSON.parse(data.memory_states[0].fsrs_card_json);
    expect(data.review_events).toHaveLength(memory.reps);
    expect(mockDatabase.events.slice(before)).toEqual(['BEGIN', 'COMMIT', 'BEGIN', 'COMMIT']);
    expect(mockDatabase.sqlite.prepare('SELECT COUNT(*) AS n FROM review_events').get()).toEqual({ n: 1 });
  });

  it('coalesces duplicate undo calls and matches activities sharing a timestamp', async () => {
    const { card } = await setup();
    const { recordCardReview, undoLastReview } = jest.requireActual<typeof import('@/storage/repositories/reviewRepository')>('@/storage/repositories/reviewRepository');
    await recordCardReview(card, 'good', 100);
    await recordCardReview(card, 'again', 200);
    // An unrelated latest activity must not be reverted with the rating.
    await mockDatabase.runAsync(`INSERT INTO study_activity_events
      (id,card_id,activity_mode,outcome,response_time_ms,affects_fsrs,occurred_at)
      VALUES ('unrelated','card-1','fsrs','easy',300,1,?)`, mockNow);
    await expect(Promise.all([undoLastReview(card.id), undoLastReview(card.id)])).resolves.toEqual([true, true]);
    const reviews = mockDatabase.sqlite.prepare('SELECT rating,reverted_at FROM review_events ORDER BY rowid').all();
    expect(reviews[0].reverted_at).toBeNull();
    expect(reviews[1].reverted_at).not.toBeNull();
    const activities = mockDatabase.sqlite.prepare('SELECT outcome,reverted_at FROM study_activity_events ORDER BY rowid').all();
    expect(activities[0].reverted_at).toBeNull();
    expect(activities[1].reverted_at).not.toBeNull();
    expect(activities[2].reverted_at).toBeNull();
    expect(mockDatabase.sqlite.prepare('SELECT weak_score,lapse_count FROM card_learning_state').get())
      .toMatchObject({ weak_score: 0, lapse_count: 0 });
  });

  it('reverts only one matching event when timestamp, rating and response time are identical', async () => {
    const { card } = await setup();
    const { recordCardReview, undoLastReview } = jest.requireActual<typeof import('@/storage/repositories/reviewRepository')>('@/storage/repositories/reviewRepository');
    await recordCardReview(card, 'again', 100);
    await recordCardReview(card, 'again', 100);
    await Promise.all([undoLastReview(card.id), undoLastReview(card.id)]);
    const reviews = mockDatabase.sqlite.prepare('SELECT reverted_at FROM review_events ORDER BY rowid').all();
    const activities = mockDatabase.sqlite.prepare('SELECT reverted_at FROM study_activity_events ORDER BY rowid').all();
    expect(reviews.map((row) => row.reverted_at)).toEqual([null, mockNow]);
    expect(activities.map((row) => row.reverted_at)).toEqual([null, mockNow]);
    expect(mockDatabase.sqlite.prepare('SELECT weak_score,lapse_count FROM card_learning_state').get())
      .toMatchObject({ weak_score: 2, lapse_count: 1 });
  });

  it('rolls back review and activity reverts when restoring memory fails', async () => {
    const { card } = await setup();
    const { recordCardReview, undoLastReview } = jest.requireActual<typeof import('@/storage/repositories/reviewRepository')>('@/storage/repositories/reviewRepository');
    await recordCardReview(card, 'good', 100);
    mockDatabase.sqlite.exec(`CREATE TRIGGER fail_memory BEFORE UPDATE ON memory_states BEGIN
      SELECT RAISE(ABORT, 'Injected memory failure'); END;`);
    await expect(undoLastReview(card.id)).rejects.toThrow('Injected memory failure');
    expect(mockDatabase.sqlite.prepare('SELECT reverted_at FROM review_events').get()).toEqual({ reverted_at: null });
    expect(mockDatabase.sqlite.prepare('SELECT reverted_at FROM study_activity_events').get()).toEqual({ reverted_at: null });
    expect(mockDatabase.events.at(-1)).toBe('ROLLBACK');
  });

  it('preserves legacy history when an initial scheduling origin is unavailable for undo', async () => {
    const { card } = await setup();
    const { recordCardReview, undoLastReview } = jest.requireActual<typeof import('@/storage/repositories/reviewRepository')>('@/storage/repositories/reviewRepository');
    await recordCardReview(card, 'good', 100);
    mockDatabase.sqlite.exec('UPDATE memory_states SET initial_fsrs_card_json = NULL');
    const memory = mockDatabase.sqlite.prepare('SELECT fsrs_card_json FROM memory_states').get();
    await expect(undoLastReview(card.id)).rejects.toThrow('no scheduling origin');
    expect(mockDatabase.sqlite.prepare('SELECT reverted_at FROM review_events').get()).toEqual({ reverted_at: null });
    expect(mockDatabase.sqlite.prepare('SELECT fsrs_card_json FROM memory_states').get()).toEqual(memory);
  });

  it('replays merged history instead of retaining stale memory and never resurrects reverted reviews', async () => {
    const { card, initial, scheduler } = await setup();
    const { recordCardReview, undoLastReview } = jest.requireActual<typeof import('@/storage/repositories/reviewRepository')>('@/storage/repositories/reviewRepository');
    const { createBarionBackup, restoreBarionBackup } = jest.requireActual<typeof import('@/storage/backup')>('@/storage/backup');
    await recordCardReview(card, 'good', 100);
    const older = JSON.parse((await createBarionBackup()).serialized);
    mockNow = '2026-01-06T08:00:00.000Z';
    await recordCardReview(card, 'again', 200);
    const newer = (await createBarionBackup()).serialized;
    const expected = mockDatabase.sqlite.prepare('SELECT fsrs_card_json FROM memory_states').get();
    // Simulate an earlier copy of the same library, then merge the later history.
    mockDatabase.sqlite.exec('DELETE FROM review_events WHERE rating = \'again\'; DELETE FROM study_activity_events WHERE outcome = \'again\';');
    const first = scheduler.applyFsrsReview(initial, 'good', new Date('2026-01-05T08:00:00.000Z'));
    await mockDatabase.runAsync('UPDATE memory_states SET fsrs_card_json = ?, due_at = ?', first.cardJson, first.dueAt);
    await restoreBarionBackup(newer);
    expect(mockDatabase.sqlite.prepare('SELECT fsrs_card_json FROM memory_states').get()).toEqual(expected);
    await undoLastReview(card.id);
    await restoreBarionBackup(newer);
    expect(mockDatabase.sqlite.prepare("SELECT reverted_at FROM review_events WHERE rating = 'again'").get()?.reverted_at).not.toBeNull();
    await expect(restoreBarionBackup(checksum(older))).resolves.toBeDefined();
  });

  it('rolls back an entire merge when an existing event ID has conflicting content', async () => {
    const { card } = await setup();
    const { recordCardReview } = jest.requireActual<typeof import('@/storage/repositories/reviewRepository')>('@/storage/repositories/reviewRepository');
    const { createBarionBackup, restoreBarionBackup } = jest.requireActual<typeof import('@/storage/backup')>('@/storage/backup');
    await recordCardReview(card, 'good', 100);
    const envelope = JSON.parse((await createBarionBackup()).serialized);
    envelope.payload.tables.decks.push({ ...envelope.payload.tables.decks[0], id: 'must-rollback' });
    envelope.payload.tables.review_events[0].rating = 'easy';
    await expect(restoreBarionBackup(checksum(envelope))).rejects.toThrow('conflicting learning history');
    expect(mockDatabase.sqlite.prepare("SELECT id FROM decks WHERE id = 'must-rollback'").get()).toBeUndefined();
    expect(mockDatabase.sqlite.prepare('SELECT rating FROM review_events').get()).toEqual({ rating: 'good' });
  });

  it('rejects broken restored references even when the native connection does not enforce foreign keys', async () => {
    await setup();
    const { createBarionBackup, restoreBarionBackup } = jest.requireActual<typeof import('@/storage/backup')>('@/storage/backup');
    const envelope = JSON.parse((await createBarionBackup()).serialized);
    envelope.payload.tables.source_segments.push({ id: 'orphan', source_id: 'missing', locator: 'Document',
      section_path: '', text: 'Synthetic text', created_at: '2026-01-01' });
    mockDatabase.sqlite.exec('PRAGMA foreign_keys = OFF');
    await expect(restoreBarionBackup(checksum(envelope))).rejects.toThrow('broken library references');
    expect(mockDatabase.sqlite.prepare("SELECT id FROM source_segments WHERE id = 'orphan'").get()).toBeUndefined();
  });

  it('reports reminder failure after a committed restore as a warning', async () => {
    await setup();
    const { createBarionBackup, restoreBarionBackup } = jest.requireActual<typeof import('@/storage/backup')>('@/storage/backup');
    const { reconcileStudyReminders } = jest.requireMock<typeof import('@/notifications/studyReminders')>('@/notifications/studyReminders');
    (reconcileStudyReminders as jest.Mock).mockRejectedValueOnce(new Error('notification unavailable'));
    const result = await restoreBarionBackup((await createBarionBackup()).serialized);
    expect(result.warnings?.[0]).toContain('Learning data was restored');
    expect(mockDatabase.sqlite.prepare("SELECT value FROM app_metadata WHERE key = 'last_restore_at'").get()).toBeDefined();
  });

  it.each(['denied', 'unsupported'])('distinguishes restored reminder status %s from data failure', async (status) => {
    await setup();
    const { createBarionBackup, restoreBarionBackup } = jest.requireActual<typeof import('@/storage/backup')>('@/storage/backup');
    const { reconcileStudyReminders } = jest.requireMock<typeof import('@/notifications/studyReminders')>('@/notifications/studyReminders');
    (reconcileStudyReminders as jest.Mock).mockResolvedValueOnce(status);
    const result = await restoreBarionBackup((await createBarionBackup()).serialized);
    if (status === 'denied') expect(result.warnings?.[0]).toContain('notification permission is denied');
    else expect(result.warnings).toBeUndefined();
    expect(mockDatabase.sqlite.prepare("SELECT value FROM app_metadata WHERE key = 'last_restore_at'").get()).toBeDefined();
  });

  it('reconciles learning-state counters and mode mastery idempotently while preserving manual flags and suspension', async () => {
    const { card } = await setup();
    const { recordCardReview } = jest.requireActual<typeof import('@/storage/repositories/reviewRepository')>('@/storage/repositories/reviewRepository');
    const { createBarionBackup, restoreBarionBackup } = jest.requireActual<typeof import('@/storage/backup')>('@/storage/backup');
    const { recordStudyActivity } = jest.requireActual<typeof import('@/study/repository')>('@/study/repository');

    await mockDatabase.execAsync(`
      INSERT INTO card_learning_state (card_id, is_flagged, is_suspended) VALUES ('card-1', 1, 1);
      INSERT INTO test_sessions (id, deck_id, format, direction, scope, question_limit, total_count, questions_json, answered_count, correct_count, status, created_at, updated_at)
      VALUES ('ts-1', 'deck-1', 'clinical', 'term-to-definition', 'all', 1, 1, '[]', 1, 0, 'completed', '2026-01-05T08:05:00.000Z', '2026-01-05T08:05:00.000Z');
      INSERT INTO study_sessions (id, mode, deck_id, total_count, completed_count, status, created_at, updated_at)
      VALUES ('ss-1', 'learn', 'deck-1', 1, 0, 'active', '2026-01-05T08:00:00.000Z', '2026-01-05T08:00:00.000Z');
      INSERT INTO study_session_items (session_id, card_id, position, status, attempt_count, learning_state)
      VALUES ('ss-1', 'card-1', 1, 'pending', 0, 'unseen');
    `);

    await recordCardReview(card, 'again', 150);
    mockNow = '2026-01-05T08:06:00.000Z';
    await mockDatabase.runAsync(
      `INSERT INTO test_responses (id, session_id, card_id, response_text, is_correct, confidence, rating, answered_at)
       VALUES ('tr-1', 'ts-1', 'card-1', 'wrong', 0, 'confident', 'again', '2026-01-05T08:06:00.000Z')`,
    );
    await recordStudyActivity({
      sessionId: 'ss-1',
      card,
      engineMode: 'learn',
      learningGoal: 'long-term',
      outcome: 'known',
      responseTimeMs: 300,
    });
    await mockDatabase.runAsync(
      `INSERT INTO study_activity_events (id, session_id, card_id, activity_mode, outcome, response_time_ms, affects_fsrs, occurred_at)
       VALUES ('act-match', NULL, 'card-1', 'match', 'known', 200, 0, '2026-01-05T08:07:00.000Z')`,
    );

    const fullBackup = (await createBarionBackup()).serialized;
    // Simulate earlier device with manual suspension/flag intact, missing the newer events & derived state.
    mockDatabase.sqlite.exec(`
      DELETE FROM test_responses;
      DELETE FROM study_activity_events;
      DELETE FROM review_events;
      DELETE FROM card_mode_mastery;
      UPDATE card_learning_state SET weak_score = 0, lapse_count = 0, test_correct_count = 0,
        test_incorrect_count = 0, misconception_count = 0, last_confident_miss_at = NULL, last_tested_at = NULL;
    `);

    await restoreBarionBackup(fullBackup);
    const firstState = mockDatabase.sqlite.prepare('SELECT * FROM card_learning_state WHERE card_id = ?').get('card-1');
    const firstMastery = mockDatabase.sqlite.prepare('SELECT * FROM card_mode_mastery WHERE card_id = ?').get('card-1');
    expect(firstState).toEqual(expect.objectContaining({
      weak_score: 6,
      lapse_count: 2,
      test_correct_count: 0,
      test_incorrect_count: 1,
      misconception_count: 1,
      last_confident_miss_at: '2026-01-05T08:06:00.000Z',
      last_tested_at: '2026-01-05T08:06:00.000Z',
      is_flagged: 1,
      is_suspended: 1,
    }));
    expect(firstMastery).toEqual(expect.objectContaining({
      familiarity: 1.25,
      known_count: 2,
      learning_count: 0,
      last_outcome: 'known',
    }));

    // Idempotent second restore produces identical derived rows.
    await restoreBarionBackup(fullBackup);
    expect(mockDatabase.sqlite.prepare('SELECT * FROM card_learning_state WHERE card_id = ?').get('card-1')).toEqual(firstState);
    expect(mockDatabase.sqlite.prepare('SELECT * FROM card_mode_mastery WHERE card_id = ?').get('card-1')).toEqual(firstMastery);
  });

  it('serializes concurrent study profile patch updates without clobbering unrelated fields', async () => {
    await setup();
    const { updateStudyProfile, getStudyProfile } = jest.requireActual<typeof import('@/storage/repositories/studyRepository')>('@/storage/repositories/studyRepository');
    await Promise.all([
      updateStudyProfile({ sessionLength: 35 }),
      updateStudyProfile({ reminderHour: 8 }),
    ]);
    const profile = await getStudyProfile();
    expect(profile.sessionLength).toBe(35);
    expect(profile.reminderHour).toBe(8);
  });

  it('keeps initial database seeding idempotent across repeated invocations', async () => {
    await setup();
    mockSequence = 10;
    const { seedDatabaseIfNeeded } = jest.requireActual<typeof import('@/storage/seed')>('@/storage/seed');
    await seedDatabaseIfNeeded(mockDatabase as unknown as SQLite.SQLiteDatabase);
    const firstCounts = {
      decks: (mockDatabase.sqlite.prepare('SELECT COUNT(*) AS c FROM decks').get() as { c: number }).c,
      sources: (mockDatabase.sqlite.prepare('SELECT COUNT(*) AS c FROM sources').get() as { c: number }).c,
      cards: (mockDatabase.sqlite.prepare('SELECT COUNT(*) AS c FROM cards').get() as { c: number }).c,
    };
    await seedDatabaseIfNeeded(mockDatabase as unknown as SQLite.SQLiteDatabase);
    expect(mockDatabase.sqlite.prepare('SELECT COUNT(*) AS c FROM decks').get()).toEqual({ c: firstCounts.decks });
    expect(mockDatabase.sqlite.prepare('SELECT COUNT(*) AS c FROM sources').get()).toEqual({ c: firstCounts.sources });
    expect(mockDatabase.sqlite.prepare('SELECT COUNT(*) AS c FROM cards').get()).toEqual({ c: firstCounts.cards });
  });

  it.each([
    ['v1-backup.json', 'v1-deck', 'v1-card'],
    ['v2-backup.json', 'v2-deck', 'v2-card'],
    ['v3-backup.json', 'v3-deck', 'v3-card'],
  ])('restores frozen historical backup fixture %s with original checksum and zero FK issues', async (fixture, deckId, cardId) => {
    const database = jest.requireActual<typeof import('@/storage/database')>('@/storage/database');
    await database.initializeDatabase();
    const { restoreBarionBackup } = jest.requireActual<typeof import('@/storage/backup')>('@/storage/backup');
    const raw = readFileSync(join(process.cwd(), 'src', 'backup', '__tests__', 'fixtures', fixture), 'utf8');

    const result = await restoreBarionBackup(raw);
    expect(result.insertedCount).toBeGreaterThanOrEqual(6);
    expect(mockDatabase.sqlite.prepare('SELECT id FROM decks WHERE id = ?').get(deckId)).toEqual({ id: deckId });
    expect(mockDatabase.sqlite.prepare('SELECT id FROM cards WHERE id = ?').get(cardId)).toEqual({ id: cardId });
    expect(mockDatabase.sqlite.prepare('SELECT COUNT(*) AS c FROM review_events WHERE card_id = ?').get(cardId)).toEqual({ c: 1 });
  });
});
